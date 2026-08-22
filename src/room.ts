// mist-quilt — GameRoom Durable Object.
// The live heart: ingests ticks from the game (≤2/sec), evaluates formula
// cells (quilt cascade), keeps the in-memory tape at full 2 Hz resolution,
// checkpoints decimated tape + snapshot to D1 every ~5 s, broadcasts to
// WebSocket subscribers, and answers /predict with a cheap forward-sim.

import { CELLS, CELL_IDS, EDGES, evalFormulas, type CellValue, type TickCell } from './sheet';
import { predictAhead } from './predict';
import { DurableObject } from 'cloudflare:workers';

export interface Env {
  DB: D1Database;
}

interface TapePoint { t: number; v: CellValue; }

const TAPE_MAX = 480;            // in-memory ticks (~4 min at 2 Hz)
const TRACKED = [                // cells persisted to D1 tape (DAW channels)
  'dog.x', 'dog.y', 'dog.heading', 'dog.speed',
  'flock.count', 'flock.inPen', 'flock.centroidX', 'flock.centroidY', 'flock.spread',
  'weather.intensity', 'audio.events', 'tts.state', 'teach.unlocked', 'score.total',
];
const CHECKPOINT_EVERY_TICKS = 10; // ~5 s

interface TickRow { sheet_id: string; cell_id: string; old_value: string; new_value: string; t: number; author: string; created_at: number; }

export class GameRoom extends DurableObject<Env> {
  private pendingRows: TickRow[] = [];
  private values: Record<string, CellValue> = {};
  private lamport = 0;
  private tickCount = 0;
  private tape = new Map<string, TapePoint[]>();   // cellId → newest-last
  private wsClients = new Set<WebSocket>();
  private loaded = false;
  private lastWallMs = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
  }

  // ------------------------------------------------------------------ helpers
  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      // 1) D1 (cells snapshot + decimated tape — survives deploys)
      const rows = await this.env.DB.prepare('SELECT id, value, t FROM cells WHERE sheet_id = ?').bind('mist').all();
      for (const row of rows.results as any[]) {
        try { this.values[row.id] = JSON.parse(row.value); } catch { /* skip */ }
        this.lamport = Math.max(this.lamport, row.t ?? 0);
      }
      // 2) DO storage (full-res snapshot + tape — survives evictions)
      const snap = await this.ctx.storage.get<{ values: Record<string, CellValue>; lamport: number; tickCount: number; wallMs: number }>('snapshot');
      if (snap && snap.lamport >= this.lamport) {
        this.values = snap.values;
        this.lamport = snap.lamport;
        this.tickCount = snap.tickCount;
        this.lastWallMs = snap.wallMs;
      }
      const tapeKeys = TRACKED.map(id => `tape:${id}`);
      const stored = await this.ctx.storage.get<TapePoint[]>(tapeKeys);
      for (const [key, pts] of stored) {
        const id = key.slice(5);
        this.tape.set(id, (pts ?? []).slice(-TAPE_MAX));
      }
      // 3) D1 history fills the tape further back than storage
      const hist = await this.env.DB.prepare(
        `SELECT cell_id, new_value, t, created_at FROM history WHERE sheet_id = ? AND t > ? ORDER BY t ASC`,
      ).bind('mist', Math.max(0, this.lamport - TAPE_MAX)).all();
      for (const row of hist.results as any[]) {
        if ((this.tape.get(row.cell_id)?.length ?? 0) > TAPE_MAX * 0.5) continue;
        let v: CellValue; try { v = JSON.parse(row.new_value); } catch { v = row.new_value; }
        const arr = this.tape.get(row.cell_id) ?? [];
        if (!arr.some(p => p.t === row.t)) arr.push({ t: row.t, v });
        this.tape.set(row.cell_id, arr);
      }
      for (const [id, arr] of this.tape) this.tape.set(id, arr.slice(-TAPE_MAX));
      if (this.lamport === 0) {
        // fresh sheet: seed defaults so /state renders before the first tick
        for (const c of CELLS) if (c.kind === 'value') this.values[c.id] = c.fmt === 'int' || c.fmt === 'num' || c.fmt === 'pct' ? 0 : c.fmt === 'bool' ? false : c.fmt === 'list' ? [] : '—';
      }
      this.values = evalFormulas(this.values);
    } catch (e) {
      console.error('GameRoom load failed', e);
    }
  }

  private async persistToStorage(): Promise<void> {
    // Durable across DO evictions (memory is not). Cheap local SQLite writes.
    const data: Record<string, unknown> = {
      snapshot: { values: this.values, lamport: this.lamport, tickCount: this.tickCount, wallMs: this.lastWallMs },
    };
    for (const id of TRACKED) {
      const pts = this.tape.get(id);
      if (pts?.length) data[`tape:${id}`] = pts.slice(-TAPE_MAX);
    }
    try { await this.ctx.storage.put(data); } catch (e) { console.error('storage persist failed', e); }
  }

  private pushTape(id: string, t: number, v: CellValue): void {
    const arr = this.tape.get(id) ?? [];
    arr.push({ t, v });
    if (arr.length > TAPE_MAX) arr.splice(0, arr.length - TAPE_MAX);
    this.tape.set(id, arr);
  }

  private broadcast(msg: unknown): void {
    const data = JSON.stringify(msg);
    for (const ws of this.wsClients) {
      try { if (ws.readyState === WebSocket.READY_STATE_OPEN) ws.send(data); else if (ws.readyState >= WebSocket.READY_STATE_CLOSED) this.wsClients.delete(ws); } catch { this.wsClients.delete(ws); }
    }
  }

  private snapshotCells(): Record<string, TickCell> {
    const out: Record<string, TickCell> = {};
    for (const id of CELL_IDS) out[id] = { v: this.values[id], t: this.lamport, ch: false };
    return out;
  }

  private async checkpoint(historyRows: TickRow[]): Promise<void> {
    const now = Date.now();
    const stmts: D1PreparedStatement[] = [];
    // snapshot upsert (only cells that exist)
    for (const id of CELL_IDS) {
      if (this.values[id] === undefined) continue;
      stmts.push(
        this.env.DB.prepare(
          `INSERT INTO cells (sheet_id, id, kind, value, value_type, t, author, created_at, updated_at, metadata)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (sheet_id, id) DO UPDATE SET value = excluded.value, value_type = excluded.value_type,
             t = excluded.t, author = excluded.author, updated_at = excluded.updated_at`,
        ).bind('mist', id, CELLS.find(c => c.id === id)?.kind ?? 'value', JSON.stringify(this.values[id]), typeof this.values[id], this.lamport, 'game', now, now, '{}'),
      );
    }
    for (const r of historyRows) {
      stmts.push(
        this.env.DB.prepare(
          `INSERT INTO history (sheet_id, cell_id, old_value, new_value, t, author, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).bind(r.sheet_id, r.cell_id, r.old_value, r.new_value, r.t, r.author, r.created_at),
      );
    }
    stmts.push(
      this.env.DB.prepare(
        `INSERT INTO sheet_meta (sheet_id, t, tick_count, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (sheet_id) DO UPDATE SET t = excluded.t, tick_count = excluded.tick_count, updated_at = excluded.updated_at`,
      ).bind('mist', this.lamport, this.tickCount, now),
    );
    try { await this.env.DB.batch(stmts); } catch (e) { console.error('checkpoint failed', e); }
  }

  // ------------------------------------------------------------------ fetch
  async fetch(request: Request): Promise<Response> {
    await this.ensureLoaded();
    const url = new URL(request.url);
    const CORS = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    };

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

    // ---- POST /tick ----
    if (url.pathname === '/tick' && request.method === 'POST') {
      let body: { cells?: Record<string, CellValue> };
      try { body = await request.json(); } catch { return Response.json({ error: 'invalid json' }, { status: 400, headers: CORS }); }
      const incoming = body.cells ?? {};

      this.lamport += 1;
      this.tickCount += 1;
      this.lastWallMs = Date.now();

      const out = evalFormulas({ ...this.values, ...incoming });
      const result: Record<string, TickCell> = {};
      const historyRows: TickRow[] = [];
      const changedIds: string[] = [];

      for (const id of CELL_IDS) {
        const prev = this.values[id];
        const next = out[id];
        const changed = !Object.is(prev, next) && JSON.stringify(prev) !== JSON.stringify(next);
        result[id] = { v: next, t: this.lamport, ch: changed };
        if (changed) {
          changedIds.push(id);
          this.pushTape(id, this.lamport, next);
          if (TRACKED.includes(id)) {
            historyRows.push({ sheet_id: 'mist', cell_id: id, old_value: JSON.stringify(prev ?? null), new_value: JSON.stringify(next), t: this.lamport, author: 'game', created_at: this.lastWallMs });
          }
        }
      }
      this.values = out;

      this.broadcast({ type: 'tick', t: this.lamport, cells: result, changed: changedIds });

      // durable snapshot every 2nd tick (survives DO evictions); decimated D1
      // tape + cells snapshot every 10th (survives deploys, feeds long history)
      if (this.tickCount % 2 === 0) await this.persistToStorage();
      let flushed = false;
      if (this.tickCount % CHECKPOINT_EVERY_TICKS === 0) {
        await this.checkpoint(historyRows);
        flushed = true;
      } else if (historyRows.length) {
        // keep recent history rows for the next checkpoint so nothing is lost
        this.pendingRows.push(...historyRows);
        if (this.pendingRows.length > 400) { await this.checkpoint(this.pendingRows.splice(0, this.pendingRows.length)); flushed = true; }
      }
      if (flushed && this.pendingRows.length) await this.checkpoint(this.pendingRows.splice(0, this.pendingRows.length));

      return Response.json({ ok: true, t: this.lamport, tickCount: this.tickCount, cells: result }, { headers: CORS });
    }

    // ---- GET /state ----
    if (url.pathname === '/state' && request.method === 'GET') {
      return Response.json({
        sheetId: 'mist',
        t: this.lamport,
        tickCount: this.tickCount,
        wallMs: this.lastWallMs,
        cells: this.snapshotCells(),
      }, { headers: CORS });
    }

    // ---- GET /history ----
    if (url.pathname === '/history' && request.method === 'GET') {
      const cellsParam = url.searchParams.get('cells');
      const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') ?? '120', 10) || 120, 10), TAPE_MAX);
      const ids = cellsParam ? cellsParam.split(',').filter(c => CELL_IDS.includes(c)) : TRACKED;
      // merge memory tape with older D1 rows (per-cell sparse points)
      const oldestT = Math.min(...ids.map(id => this.tape.get(id)?.[0]?.t ?? Infinity), Infinity);
      const points: Record<string, TapePoint[]> = {};
      for (const id of ids) points[id] = (this.tape.get(id) ?? []).slice(-limit);
      if (!Number.isFinite(oldestT) || oldestT > this.lamport - limit) {
        try {
          const from = this.lamport - limit - 1;
          const placeholders = ids.map(() => '?').join(',');
          const rows = await this.env.DB.prepare(
            `SELECT cell_id, new_value, t FROM history WHERE sheet_id = ? AND t > ? AND cell_id IN (${placeholders}) ORDER BY t ASC`,
          ).bind('mist', from, ...ids).all();
          for (const row of rows.results as any[]) {
            let v: CellValue; try { v = JSON.parse(row.new_value); } catch { v = row.new_value; }
            const arr = points[row.cell_id] ?? [];
            if (!arr.some(p => p.t === row.t)) arr.push({ t: row.t, v });
            points[row.cell_id] = arr;
          }
        } catch (e) { console.error('history D1 fallback failed', e); }
      }
      for (const id of ids) (points[id] ??= []).sort((a, b) => a.t - b.t);
      // Build an ALIGNED t axis (union) and forward-fill each series so every
      // channel has one value per column — the DAW/sparkline contract.
      const tSet = new Set<number>();
      for (const arr of Object.values(points)) for (const p of arr) tSet.add(p.t);
      const ts = [...tSet].sort((a, b) => a - b).slice(-limit);
      const series: Record<string, CellValue[]> = {};
      for (const id of ids) {
        const cols: CellValue[] = [];
        let cursor = 0;
        const pts = points[id] ?? [];
        let last: CellValue | null = null;
        for (const t of ts) {
          while (cursor < pts.length && pts[cursor].t <= t) { last = pts[cursor].v; cursor++; }
          cols.push(last as CellValue);
        }
        series[id] = cols;
      }
      return Response.json({ t: ts, series }, { headers: CORS });
    }

    // ---- POST /predict ----
    if (url.pathname === '/predict' && request.method === 'POST') {
      let body: { ticks?: number } = {};
      try { body = await request.json(); } catch { /* default */ }
      const ticks = Math.min(Math.max(body.ticks ?? 10, 5), 30);
      const ghosts = predictAhead(this.values, this.tape, ticks);
      return Response.json({ base_t: this.lamport, dt_ms: 500, ghosts }, { headers: CORS });
    }

    // ---- GET /ws ----
    if (url.pathname === '/ws') {
      if (request.headers.get('Upgrade') !== 'websocket') {
        return Response.json({ error: 'expected websocket' }, { status: 400, headers: CORS });
      }
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      this.wsClients.add(server as WebSocket);
      (server as WebSocket).send(JSON.stringify({
        type: 'snapshot', t: this.lamport, tickCount: this.tickCount, cells: this.snapshotCells(),
      }));
      return new Response(null, { status: 101, webSocket: client });
    }

    return Response.json({ error: 'not found', path: url.pathname }, { status: 404, headers: CORS });
  }


  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    try {
      const msg = typeof message === 'string' ? JSON.parse(message) : {};
      if (msg.type === 'ping') ws.send(JSON.stringify({ type: 'pong', t: this.lamport }));
    } catch { /* ignore */ }
  }

  webSocketClose(ws: WebSocket): void { this.wsClients.delete(ws); }
  webSocketError(ws: WebSocket): void { this.wsClients.delete(ws); }
}

// Re-export edges for /state layout consumers.
export { EDGES };
