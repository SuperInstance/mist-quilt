// mist-quilt — sheet definition + mini quilt engine (worker side).
// Mirrors mist-game/src/lib/mist/quiltSheet.ts (canonical). Keep in sync.

export interface CellMeta {
  id: string;
  group: 'dog' | 'flock' | 'weather' | 'level' | 'tts' | 'audio' | 'teach' | 'score';
  label: string;
  emoji: string;
  description: string;
  kind: 'value' | 'formula';
  expr?: string;        // underscores reference other cells (dog.x → dog_x)
  deps?: string[];      // explicit dependencies (input cell ids)
  fmt?: 'int' | 'deg' | 'pct' | 'str' | 'bool' | 'num' | 'list';
}

export const GROUPS: Record<string, { label: string; emoji: string; color: string }> = {
  dog: { label: 'Puppy', emoji: '🐕', color: '#f59e0b' },
  flock: { label: 'Flock', emoji: '🐑', color: '#38bdf8' },
  weather: { label: 'Weather', emoji: '🌦', color: '#a78bfa' },
  level: { label: 'Quest', emoji: '🎯', color: '#34d399' },
  tts: { label: 'Voice', emoji: '🗣', color: '#fb7185' },
  audio: { label: 'Sound', emoji: '🔊', color: '#fbbf24' },
  teach: { label: 'Teachings', emoji: '🎓', color: '#c084fc' },
  score: { label: 'Score', emoji: '🏆', color: '#facc15' },
};

// NOTE: expr identifiers use underscores (dog_x); flock_cx/flock_cy are
// special aliases bound to the centroid cells when evaluating flock.spread.
export const CELLS: CellMeta[] = [
  { id: 'dog.x', group: 'dog', label: 'Puppy X', emoji: '🐕', kind: 'value', fmt: 'num', description: 'Where the puppy is, left→right on the meadow. This number grows when she runs right.' },
  { id: 'dog.y', group: 'dog', label: 'Puppy Y', emoji: '🐕', kind: 'value', fmt: 'num', description: 'Where the puppy is, top→bottom. Grows when she runs down.' },
  { id: 'dog.heading', group: 'dog', label: 'Heading', emoji: '🧭', kind: 'value', fmt: 'deg', description: 'The way the puppy faces, like a compass needle. 0° = up, 90° = right.' },
  { id: 'dog.vx', group: 'dog', label: 'Speed X', emoji: '↔️', kind: 'value', fmt: 'num', description: 'Left/right part of the puppy\'s step. Negative = moving left.' },
  { id: 'dog.vy', group: 'dog', label: 'Speed Y', emoji: '↕️', kind: 'value', fmt: 'num', description: 'Up/down part of the puppy\'s step. Negative = moving up.' },
  { id: 'dog.speed', group: 'dog', label: 'Speed', emoji: '⚡', kind: 'formula', fmt: 'num', deps: ['dog.vx', 'dog.vy'], expr: 'Math.sqrt(dog_vx*dog_vx + dog_vy*dog_vy)', description: 'How fast the puppy runs right now = the length of her step arrow.' },
  { id: 'dog.stamina', group: 'dog', label: 'Stamina', emoji: '🔋', kind: 'value', fmt: 'pct', description: 'The puppy\'s energy battery. Running spends it; standing still recharges it.' },
  { id: 'dog.isBarking', group: 'dog', label: 'Barking?', emoji: '📢', kind: 'value', fmt: 'bool', description: 'TRUE while a bark ring is spreading. Sheep inside the ring get pushed away from the puppy.' },
  { id: 'dog.barksUsed', group: 'dog', label: 'Barks Used', emoji: '📢', kind: 'value', fmt: 'int', description: 'How many barks the puppy spent this level. Some levels only allow a few!' },

  { id: 'flock.count', group: 'flock', label: 'Flock Size', emoji: '🐑', kind: 'value', fmt: 'int', description: 'How many sheep are in the meadow right now.' },
  { id: 'flock.inPen', group: 'flock', label: 'In Pen', emoji: '🏠', kind: 'value', fmt: 'int', description: 'Sheep safely home in the pen. This is the main goal of every level!' },
  { id: 'flock.lost', group: 'flock', label: 'Lost', emoji: '💔', kind: 'value', fmt: 'int', description: 'Sheep that wandered off the meadow. They are gone for this level.' },
  { id: 'flock.px', group: 'flock', label: 'All X', emoji: '📎', kind: 'value', fmt: 'list', description: 'Every sheep\'s left→right position packed into one list. Together with All Y, this is the flock\'s memory.' },
  { id: 'flock.py', group: 'flock', label: 'All Y', emoji: '📎', kind: 'value', fmt: 'list', description: 'Every sheep\'s top→bottom position. Feed both lists to the formula cells to find the flock\'s middle.' },
  { id: 'flock.centroidX', group: 'flock', label: 'Centroid X', emoji: '🎯', kind: 'formula', fmt: 'num', deps: ['flock.px'], expr: 'flock_px.reduce((a,b)=>a+b,0)/Math.max(flock_px.length,1)', description: 'The middle of the flock — the average of every sheep\'s X. The whole group acts like ONE sheep standing here.' },
  { id: 'flock.centroidY', group: 'flock', label: 'Centroid Y', emoji: '🎯', kind: 'formula', fmt: 'num', deps: ['flock.py'], expr: 'flock_py.reduce((a,b)=>a+b,0)/Math.max(flock_py.length,1)', description: 'The middle of the flock, top→bottom. When you herd, you really move THIS point.' },
  { id: 'flock.spread', group: 'flock', label: 'Spread', emoji: '📐', kind: 'formula', fmt: 'num', deps: ['flock.px', 'flock.py', 'flock.centroidX', 'flock.centroidY'], expr: 'Math.sqrt(flock_px.reduce((a,b,i)=>a+Math.pow(b-flock_cx,2)+Math.pow(flock_py[i]-flock_cy,2),0)/Math.max(flock_px.length,1))', description: 'How stretched-out the flock is. Small = a tight ball (great herding). Big = sheep scattering!' },

  { id: 'weather.current', group: 'weather', label: 'Sky', emoji: '🌦', kind: 'value', fmt: 'str', description: 'Today\'s sky: clear, rain, fog… It changes how sheep behave and how far they can see the puppy.' },
  { id: 'weather.intensity', group: 'weather', label: 'Intensity', emoji: '💨', kind: 'value', fmt: 'pct', description: 'How strong the weather is, 0 to 1. Strong wind pushes sheep around on its own.' },
  { id: 'weather.windX', group: 'weather', label: 'Wind X', emoji: '🌬', kind: 'value', fmt: 'num', description: 'Which way the wind blows, left→right. Sheep drift with the wind.' },
  { id: 'weather.windY', group: 'weather', label: 'Wind Y', emoji: '🌬', kind: 'value', fmt: 'num', description: 'Which way the wind blows, top→bottom.' },
  { id: 'weather.mood', group: 'weather', label: 'Mood', emoji: '🌤', kind: 'formula', fmt: 'str', deps: ['weather.intensity'], expr: 'weather_intensity < 0.3 ? "calm" : (weather_intensity < 0.6 ? "breezy" : "wild")', description: 'The whole sky in one word: calm, breezy, or wild. A formula that reads the intensity cell.' },

  { id: 'level.name', group: 'level', label: 'Level', emoji: '🗺', kind: 'value', fmt: 'str', description: 'The meadow you are playing right now.' },
  { id: 'level.timer', group: 'level', label: 'Clock', emoji: '⏱', kind: 'value', fmt: 'num', description: 'Seconds since the level started. The clock cell — every tick, time flows through the sheet.' },
  { id: 'quest.discoveries', group: 'level', label: 'Discoveries', emoji: '✨', kind: 'value', fmt: 'int', description: 'Sparkly secrets found this level. Each one teaches a tiny AI idea.' },

  { id: 'tts.state', group: 'tts', label: 'Voice Box', emoji: '🗣', kind: 'value', fmt: 'str', description: 'Is the voice box talking? SPEAKING lights up while Elder Bark is speaking to you. Watch this row glow!' },
  { id: 'tts.speaker', group: 'tts', label: 'Speaker', emoji: '👤', kind: 'value', fmt: 'str', description: 'Who is talking right now — usually Elder Bark, the wise old sheepdog.' },
  { id: 'tts.text', group: 'tts', label: 'Line', emoji: '💬', kind: 'value', fmt: 'str', description: 'The exact words being spoken. When this cell changes, sound comes out.' },

  { id: 'audio.lastEvent', group: 'audio', label: 'Last Sound', emoji: '🔊', kind: 'value', fmt: 'str', description: 'The newest sound the game played: a bark, a collect chime, a grassy footstep…' },
  { id: 'audio.events', group: 'audio', label: 'Sound Rate', emoji: '🎵', kind: 'value', fmt: 'int', description: 'How many sounds played this half-second. The game\'s heartbeat — you can literally hear this cell.' },

  { id: 'teach.unlocked', group: 'teach', label: 'Teachings', emoji: '🎓', kind: 'value', fmt: 'int', description: 'Lessons unlocked in the skill tree. Each teaches the puppy a new trick — and YOU a new idea about AI.' },
  { id: 'score.total', group: 'score', label: 'Score', emoji: '🏆', kind: 'formula', fmt: 'int', deps: ['flock.inPen', 'quest.discoveries', 'teach.unlocked'], expr: 'flock_inPen*100 + quest_discoveries*50 + teach_unlocked*75', description: 'The big scoreboard, computed from other cells: penned sheep ×100, discoveries ×50, teachings ×75.' },
];

export const CELL_IDS = CELLS.map(c => c.id);
const CELL_MAP = new Map<string, CellMeta>(CELLS.map(c => [c.id, c]));

// Edges: dependency → dependent (information flow direction).
export const EDGES: Array<[string, string]> = CELLS.flatMap(cell =>
  (cell.deps ?? []).map(dep => [dep, cell.id] as [string, string]),
);

// Dependents map for "feeds →" UI hints.
export const FEEDS: Record<string, string[]> = {};
for (const [from, to] of EDGES) (FEEDS[from] ??= []).push(to);

export type CellValue = number | string | boolean | number[];

export interface TickCell { v: CellValue; t: number; ch: boolean; }

// ---------------------------------------------------------------------------
// Formula evaluation — native implementations (Workers block dynamic eval /
// new Function, so each cell's `expr` string is mirrored by a compiled fn).
// The `expr` strings above are the human-readable source of truth for the UI.
// ---------------------------------------------------------------------------
const avg = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

const FORMULAS: Record<string, (v: Record<string, CellValue>) => CellValue> = {
  'dog.speed': v => +Math.hypot((v['dog.vx'] as number) ?? 0, (v['dog.vy'] as number) ?? 0).toFixed(2),
  'flock.centroidX': v => +avg((v['flock.px'] as number[]) ?? []).toFixed(2),
  'flock.centroidY': v => +avg((v['flock.py'] as number[]) ?? []).toFixed(2),
  'flock.spread': v => {
    const px = (v['flock.px'] as number[]) ?? [];
    const py = (v['flock.py'] as number[]) ?? [];
    const cx = avg(px), cy = avg(py);
    const s = px.reduce((a, b, i) => a + (b - cx) ** 2 + ((py[i] ?? 0) - cy) ** 2, 0) / Math.max(px.length, 1);
    return +Math.sqrt(s).toFixed(2);
  },
  'weather.mood': v => {
    const i = (v['weather.intensity'] as number) ?? 0;
    return i < 0.3 ? 'calm' : i < 0.6 ? 'breezy' : 'wild';
  },
  'score.total': v =>
    ((v['flock.inPen'] as number) ?? 0) * 100 +
    ((v['quest.discoveries'] as number) ?? 0) * 50 +
    ((v['teach.unlocked'] as number) ?? 0) * 75,
};

export function evalFormulas(values: Record<string, CellValue>): Record<string, CellValue> {
  const out: Record<string, CellValue> = { ...values };
  for (const cell of CELLS) {
    if (cell.kind !== 'formula') continue;
    const fn = FORMULAS[cell.id];
    if (!fn) continue;
    try { out[cell.id] = fn(out); } catch { /* keep previous value */ }
  }
  return out;
}

export function cellMeta(): CellMeta[] { return CELLS; }
export function groups(): typeof GROUPS { return GROUPS; }
export function metaFor(id: string): CellMeta | undefined { return CELL_MAP.get(id); }
