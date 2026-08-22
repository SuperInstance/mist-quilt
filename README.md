# mist-quilt

**The game IS the lesson.** MIST's Quilt View backend: the sheepdog game rendered
as a live spreadsheet of cells talking to each other — for kids and AI beginners.

- **URL:** https://mist-quilt.casey-digennaro.workers.dev
- **Live viewer:** https://mist-quilt.casey-digennaro.workers.dev/view (vanilla sheet + chat)
- **Contract:** [CONTRACT.md](./CONTRACT.md) — the API the game overlay codes against

## What it is

Every game subsystem becomes a **cell** in a quilt sheet. The game (mist-game)
POSTs state ticks at ≤2/sec; the worker cascades formula cells, keeps the tape,
and broadcasts to subscribers. Three views teach systems thinking:

1. **SHEET (top view)** — live spreadsheet; value changes flash amber, dependency
   arrows light up as data flows, the TTS row glows while Elder Bark speaks.
2. **DAW (side view)** — channels-as-rows, time-as-columns; playhead follows the
   game clock; `/predict` ghost states render dashed beyond the head; scrub =
   space/time shift.
3. **CHAT (side panel)** — pincher-cached LLM (Workers AI) that reads the live
   sheet + tape and answers "what's happening and why", with sparkline chips.

## Architecture

| Piece | Tech |
|---|---|
| Live room | Durable Object `GameRoom` — in-memory sheet + full-res tape (480 ticks), WS broadcast |
| Persistence | D1 (`mist-quilt-db`): `cells` snapshot, `history` tape (decimated, ~2s), `chat_ledger` |
| Pincher cache | KV `mist-quilt-index`: SHA-256(question + quantized sheet digest) → canned answer |
| Formulas | Native TS evaluators (Workers block `eval`/`new Function`; exprs kept for display) |
| Prediction | Cheap forward-sim: dog at constant velocity, flock drift, weather sinusoid + formula re-run |

## Endpoints

```
POST /tick               game → sheet (≤2/sec) → cascade + broadcast
GET  /state              full live snapshot
GET  /ws                 WebSocket (snapshot on join, tick deltas)
GET  /history?cells=&limit=   aligned tape for DAW/sparklines
GET  /dashboard?cells=   sparkline series
POST /chat               pincher-cached guide answers
POST /predict            ghost states 5–30 ticks ahead
GET  /view               standalone live viewer (sheet + chat)
GET  /chat/stats         pincher ledger
```

## Deploy

```bash
npm install
wrangler d1 execute mist-quilt-db --remote --file=schema.sql
wrangler deploy
```

Cell definitions mirror `mist-game/src/lib/mist/quiltSheet.ts` (canonical) — keep in sync.
