// mist-quilt — /chat: the AI side panel brain.
// Pincher-cached like mist-voice: "model call heavy at first, then more and
// more canned responses." Cache key = SHA-256(normalized question + quantized
// live-sheet digest) so the same question in a similar game state is instant.
// Context: live sheet snapshot + last N tape points. Audience: kids (10-ish)
// and AI beginners; the model is told to reference cells by id.

export interface ChatEnv {
  AI: Ai;
  INDEX: KVNamespace;
  DB: D1Database;
}

export const CHAT_MODEL = '@cf/deepseek-ai/deepseek-v4-flash-0731';
const KV_TTL = 60 * 60 * 6; // 6 h — game states evolve, don't serve stale forever

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

async function sha256(parts: string[]): Promise<string> {
  const enc = new TextEncoder().encode(parts.join('\u0001'));
  const digest = await crypto.subtle.digest('SHA-256', enc);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

// Quantize the volatile sheet into a coarse digest: same question in a
// "similar enough" state hits the cache — that's the teaching moment.
function stateDigest(cells: Record<string, { v: unknown }>): string {
  const q = (id: string, step: number): string => {
    const v = cells[id]?.v;
    return typeof v === 'number' ? String(Math.round(v / step) * step) : String(v ?? '');
  };
  return [
    q('dog.x', 2), q('dog.y', 2), q('dog.heading', 45), q('flock.count', 1), q('flock.inPen', 1),
    q('flock.lost', 1), q('flock.spread', 1), q('weather.current', 1), q('weather.mood', 1),
    q('level.name', 1), q('tts.state', 1), q('teach.unlocked', 1), q('score.total', 100),
    q('dog.isBarking', 1), q('dog.barksUsed', 5), q('quest.discoveries', 1),
  ].join('|');
}

function systemPrompt(): string {
  return [
    'You are the friendly guide inside "MIST Quilt View" — a live spreadsheet that shows a sheepdog-herding game as a system of talking cells.',
    'Your audience is curious kids (about age 10) and AI beginners.',
    'Explain what is happening and WHY, using the live cell data provided. Be warm, concrete, and short: 3-6 sentences, or a few short bullet points.',
    'When you mention a specific cell, write its id exactly (like `flock.spread` or `dog.stamina`) so the app can draw a little chart next to it.',
    'Use one tiny analogy max. Never mention JSON, prompts, or that you are a language model. If the data shows something notable (barking, weather, sheep penned, score), point at the evidence by cell id.',
  ].join(' ');
}

function contextBlock(sheetState: { t: number; cells: Record<string, { v: unknown }> }, history: { t: number[]; series: Record<string, unknown[]> }): string {
  const lines = Object.entries(sheetState.cells).map(([id, c]) => `  ${id} = ${JSON.stringify(c.v)}`).join('\n');
  const tapeLines = Object.entries(history.series).slice(0, 6).map(([id, vals]) => {
    const tail = (vals ?? []).slice(-6).map(v => JSON.stringify(v)).filter(v => v !== 'null' && v !== 'undefined').join(' → ');
    return `  ${id}: ${tail}`;
  }).join('\n');
  return `LIVE SHEET (lamport t=${sheetState.t}):\n${lines}\n\nRECENT TAPE (newest last):\n${tapeLines}`;
}

export interface ChatResult {
  answer: string;
  cached: boolean;
  model: string;
  took_ms: number;
  hash: string;
}

export async function handleChat(
  env: ChatEnv,
  question: string,
  sheetState: { t: number; cells: Record<string, { v: unknown }> },
  history: { t: number[]; series: Record<string, unknown[]> },
): Promise<ChatResult> {
  const q = normalize(question);
  const digest = stateDigest(sheetState.cells);
  const hash = await sha256(['chat', CHAT_MODEL, q, digest]);
  const started = Date.now();

  // 1) pincher hit?
  const cached = await env.INDEX.get<{ a: string; m: string; ts: number }>(`chat:${hash}`, 'json');
  if (cached?.a) {
    env.DB.prepare('UPDATE chat_ledger SET hits = hits + 1 WHERE hash = ?1').bind(hash).run().catch(() => {});
    return { answer: cached.a, cached: true, model: cached.m, took_ms: Date.now() - started, hash };
  }

  // 2) miss → Workers AI
  const prompt = `${contextBlock(sheetState, history)}\n\nKID ASKS: ${question}\n\nAnswer as the Quilt guide:`;
  let answer = '';
  try {
    const res: any = await env.AI.run(CHAT_MODEL as never, {
      messages: [
        { role: 'system', content: systemPrompt() },
        { role: 'user', content: prompt },
      ],
      max_tokens: 500,
    } as never);
    answer = res?.response ?? res?.choices?.[0]?.message?.content ?? res?.output ?? '';
  } catch (e) {
    throw new Error(`ai call failed: ${(e as Error).message}`);
  }
  if (!answer) throw new Error('ai returned empty answer');
  answer = answer.trim();
  const took_ms = Date.now() - started;

  // 3) can it
  await env.INDEX.put(`chat:${hash}`, JSON.stringify({ a: answer, m: CHAT_MODEL, ts: started }), { expirationTtl: KV_TTL });
  env.DB.prepare(
    `INSERT INTO chat_ledger (hash, question, answer, model, tokens, hits, created_at)
     VALUES (?1,?2,?3,?4,?5,0,?6)
     ON CONFLICT(hash) DO UPDATE SET hits = hits + 1`,
  ).bind(hash, q, answer, CHAT_MODEL, answer.length, started).run().catch(() => {});

  return { answer, cached: false, model: CHAT_MODEL, took_ms, hash };
}
