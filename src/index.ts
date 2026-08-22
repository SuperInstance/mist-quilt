// mist-quilt — the game-as-quilt-sheet worker.
// D1-backed quilt sheet (cells + history tape), Durable Object GameRoom for
// live ticks over WebSocket, pincher-cached /chat, and /predict ghost states.
// See CONTRACT.md for the full API.

import { cellMeta, groups, FEEDS, EDGES } from './sheet';
import { GameRoom, type Env as RoomEnv } from './room';
import { handleChat, CHAT_MODEL, type ChatEnv } from './chat';

export interface Env extends RoomEnv, ChatEnv {
  ROOM: DurableObjectNamespace<GameRoom>;
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data, null, 2), { status, headers: { 'Content-Type': 'application/json', ...CORS } });
}

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

    const room = () => {
      const id = env.ROOM.idFromName('mist');
      return env.ROOM.get(id);
    };

    try {
      // ---- game → sheet -------------------------------------------------
      if (url.pathname === '/tick' && request.method === 'POST') {
        return room().fetch(request);
      }

      // ---- live views ---------------------------------------------------
      if (url.pathname === '/state' && request.method === 'GET') {
        return room().fetch(request);
      }
      if (url.pathname === '/history' && request.method === 'GET') {
        return room().fetch(request);
      }
      if (url.pathname === '/ws') {
        return room().fetch(request);
      }
      if (url.pathname === '/predict' && request.method === 'POST') {
        return room().fetch(request);
      }
      if (url.pathname === '/dashboard' && request.method === 'GET') {
        // sparkline data — aligned tape from the room, as {t, v} points
        const cells = url.searchParams.get('cells') ?? '';
        const limit = url.searchParams.get('limit') ?? '60';
        const target = new URL(request.url);
        target.pathname = '/history';
        target.searchParams.set('cells', cells);
        target.searchParams.set('limit', limit);
        const res = await room().fetch(new Request(target.toString()));
        const data = await res.json<{ t: number[]; series: Record<string, unknown[]> }>();
        const ts = data.t ?? [];
        const series: Record<string, Array<{ t: number; v: unknown }>> = {};
        for (const [id, vals] of Object.entries(data.series ?? {})) {
          series[id] = (vals ?? []).map((v, i) => ({ t: ts[i], v })).filter(p => p.v !== null && p.v !== undefined);
        }
        return json({ series });
      }

      // ---- AI side panel --------------------------------------------------
      if (url.pathname === '/chat' && request.method === 'POST') {
        let body: { question?: string };
        try { body = await request.json(); } catch { return json({ error: 'invalid json body' }, 400); }
        const question = String(body.question ?? '').trim();
        if (!question) return json({ error: 'question is required' }, 400);
        if (question.length > 400) return json({ error: 'question too long (max 400 chars)' }, 400);

        const stateUrl = new URL(request.url); stateUrl.pathname = '/state';
        const histUrl = new URL(request.url); histUrl.pathname = '/history';
        histUrl.searchParams.set('limit', '12');
        const [stateRes, histRes] = await Promise.all([
          room().fetch(new Request(stateUrl.toString())),
          room().fetch(new Request(histUrl.toString())),
        ]);
        const sheetState = await stateRes.json<{ t: number; cells: Record<string, { v: unknown }> }>();
        const history = await histRes.json<{ t: number[]; series: Record<string, unknown[]> }>();

        const result = await handleChat(env, question, sheetState, history);
        return json(result);
      }

      if (url.pathname === '/chat/stats' && request.method === 'GET') {
        const res = await env.DB.prepare(
          'SELECT COUNT(*) AS entries, SUM(hits) AS hits FROM chat_ledger',
        ).first();
        const recent = await env.DB.prepare(
          'SELECT substr(question,1,80) AS question, substr(answer,1,120) AS answer, hits, model, created_at FROM chat_ledger ORDER BY created_at DESC LIMIT 10',
        ).all();
        return json({ doctrine: 'model-call heavy at first, then more and more canned responses', totals: res, recent: recent.results });
      }

      // ---- meta -----------------------------------------------------------
      if (url.pathname === '/health') return json({ ok: true, service: 'mist-quilt' });

      if (url.pathname === '/view') {
        const html = (await import('../ui/view.html')).default;
        return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...CORS } });
      }

      if ((url.pathname === '/' || url.pathname === '') && request.method === 'GET') {
        return json({
          service: 'mist-quilt',
          tagline: 'the game IS the lesson — a live spreadsheet of cells talking to each other',
          sheet: 'mist',
          layout: cellMeta().map(c => ({ ...c, feeds: FEEDS[c.id] ?? [] })),
          groups: groups(),
          edges: EDGES,
          chat_model: CHAT_MODEL,
          endpoints: {
            'POST /tick': 'game → sheet: {cells:{id:value}} (≤2/sec) → authoritative snapshot + formula cascade + WS broadcast',
            'GET /state': 'full live snapshot',
            'GET /ws': 'WebSocket: snapshot on join, then tick deltas',
            'GET /history?cells=&limit=': 'aligned tape for DAW + sparklines',
            'GET /dashboard?cells=&limit=': 'sparkline series',
            'POST /chat': '{question} → pincher-cached answer (X-Cache via cached field)',
            'POST /predict': '{ticks:5..30} → ghost states (forward-sim + formula re-run)',
            'GET /chat/stats': 'pincher ledger',
          },
        });
      }

      return json({ error: 'not found', path: url.pathname }, 404);
    } catch (e) {
      return json({ error: (e as Error).message }, 500);
    }
  },
};

export { GameRoom };
