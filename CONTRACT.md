# MIST QUILT VIEW — Worker↔Overlay contract (v1, 2026-08-22)

The game IS the lesson. Every game subsystem becomes a **cell** in a live quilt
sheet. Three views: SHEET (spreadsheet top view), DAW (channels through time),
CHAT (AI side panel that explains what's happening).

- Worker: `mist-quilt` (Cloudflare Worker + Durable Object `GameRoom` + D1 + Workers AI + KV pincher cache)
- Game: `mist-game` (Next.js static export) posts ticks at **2 Hz**; overlay subscribes via WebSocket.

## Cells (canonical set)

Groups: `dog 🐕`, `flock 🐑`, `weather 🌦`, `level 🎯`, `tts 🗣`, `audio 🔊`, `teach 🎓`, `score 🏆`

Input cells (game writes these):

| id | type | meaning |
|----|------|---------|
| `dog.x` / `dog.y` | number | puppy position on meadow grid |
| `dog.heading` | number 0–360 | compass heading of facing (0 = up) |
| `dog.vx` / `dog.vy` | number | velocity components (cells/sec) |
| `dog.stamina` | 0–100 | energy |
| `dog.isBarking` | bool | bark ring active |
| `dog.barksUsed` | int | barks spent this level |
| `flock.count` | int | sheep in meadow |
| `flock.inPen` | int | penned (goal) |
| `flock.lost` | int | lost sheep |
| `flock.px` / `flock.py` | number[] | all sheep x / y positions |
| `weather.current` | string | clear/rain/fog/snow/storm |
| `weather.intensity` | 0–1 | strength |
| `weather.windX` / `weather.windY` | number | wind vector |
| `level.timer` | number | seconds since level start |
| `level.name` | string | current level name |
| `quest.discoveries` | int | discoveries this level |
| `teach.unlocked` | int | teachings (skill nodes) unlocked |
| `tts.state` | 'idle'\|'speaking' | voice box state |
| `tts.speaker` | string | e.g. elder_bark |
| `tts.text` | string | current line |
| `audio.lastEvent` | string | newest sound event name |
| `audio.events` | int | sounds played this tick |

Formula cells (worker computes on every tick; dependencies form the arrow graph):

| id | expr (pseudo) | plain-English |
|----|----|----|
| `flock.centroidX` | avg(flock.px) | middle of the flock, x |
| `flock.centroidY` | avg(flock.py) | middle of the flock, y |
| `flock.spread` | RMS dist from centroid | how stretched-out the flock is |
| `dog.speed` | √(vx²+vy²) | how fast the puppy runs |
| `weather.mood` | intensity<0.3 calm, <0.6 breezy, else wild | sky in one word |
| `score.total` | inPen·100 + discoveries·50 + teach·75 | the big scoreboard |

Every cell also carries UI metadata: `label`, `emoji`, `description` (kid-plain English), `group`, `kind` (value|formula).

## Endpoints (all CORS \*)

### POST /tick
Game → worker, ≤2/sec.
```json
{ "cells": { "dog.x": 4.2, "flock.px": [1,2,3], ... } }
```
Response: `{ "ok": true, "t": <lamport>, "cells": { "dog.x": {"v":4.2,"t":12,"ch":true}, ... } }`
— `ch` = changed this tick (drives amber flash). Includes formula cells, computed server-side.
Broadcast to all WS subscribers: `{"type":"tick","t":12,"cells":{...}}`.
Changed cells are appended to D1 `history` (the tape).

### GET /state
Full snapshot: `{ "sheetId":"mist", "t":<lamport>, "tickCount":N, "cells":{id:{v,t}}, "layout":[CELL_META...] }`
`layout` = ordered cell metadata (see Cells above) — overlay renders the grid from this.

### GET /history?cells=a,b&limit=120
Aligned tape: `{ "t":[...], "series": { "dog.x":[v,v,...] } }` oldest→newest. (Cells omitted from `cells=` = all tracked cells.)

### GET /ws  (WebSocket via DO `GameRoom`)
On connect server sends `{"type":"snapshot", t, cells:{...}}`, then every tick as above. Client may send `{"type":"ping"}`.

### POST /chat  (pincher-cached LLM)
```json
{ "question": "why did the sheep scatter?" }
```
→ `{ "answer": "...", "cached": false, "model": "@cf/meta/llama-3.1-8b-instruct", "took_ms": 800 }`
Cache key = SHA-256(normalized question + quantized live-sheet digest). Same question + similar state → `cached:true`, instant.
The system prompt gives the model the live sheet + last N history rows; it's told to write for a 10-year-old and to mention cells by id. The answer may reference cells like `flock.spread` — the client renders a sparkline chip for any known cell id mentioned.

### GET /dashboard?cells=a,b,c&limit=60
→ `{ "series": { "a": [{"t":1,"v":3}, ...] } }` — sparkline data.

### POST /predict
```json
{ "ticks": 10 }   // 5–30, default 10 (each tick = 500ms of game time)
```
→ `{ "base_t": 42, "dt_ms": 500, "ghosts": [ {"t":43,"cells":{"dog.x":...,"flock.centroidX":...}}, ... ] }`
Forward-sim: constant-velocity dog, flock drift from recent velocity, weather sinusoid, formulas recomputed per ghost tick. Client renders ghosts dashed/ghosted beyond the playhead.

## Overlay ↔ game wiring (mist-game)
- `src/lib/mist/quiltConfig.ts` — `QUILT_URL` (one place), `TICK_MS=500`.
- `src/lib/mist/quiltSheet.ts` — cell defs + snapshot builder + `quiltBus` (tiny pub/sub; emits authoritative tick payloads locally the instant /tick responds).
- Overlay reads: `quiltBus` for live cells (instant local echo) + WebSocket for cross-viewer confirmation (dedupe by lamport t), falls back to polling `/state` if WS fails.
- DAW tab loads `/history` on open; ghosts from `/predict` (refresh every 5s while visible). Scrub = pause game + show tape at that t.
- CHAT tab: POST /chat, typewriter render, sparkline chips for mentioned cells (via `/dashboard`).
