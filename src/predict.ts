// mist-quilt — cheap forward simulation for ghost states (the DAW's future).
// Re-runs the sheet's own formulas each step and extrapolates moving cells:
// dog at constant velocity, flock drifting at its recent centroid velocity,
// weather as a slow sinusoid, the voice box going quiet, time marching on.

import { evalFormulas, type CellValue } from './sheet';

interface TapePoint { t: number; v: CellValue; }

function velocity(tape: TapePoint[] | undefined): number {
  const pts = (tape ?? []).slice(-8);
  if (pts.length < 2) return 0;
  const nums = pts.map(p => typeof p.v === 'number' ? p.v : 0);
  // average per-tick delta over the window
  let sum = 0;
  for (let i = 1; i < nums.length; i++) sum += nums[i] - nums[i - 1];
  return sum / (nums.length - 1);
}

function clamp(v: number, lo: number, hi: number): number { return Math.min(Math.max(v, lo), hi); }

export function predictAhead(
  current: Record<string, CellValue>,
  tape: Map<string, TapePoint[]>,
  ticks: number,
): Array<{ t?: number; tick: number; cells: Record<string, CellValue> }> {
  let s: Record<string, CellValue> = { ...current };

  const dvx = velocity(tape.get('dog.x'));
  const dvy = velocity(tape.get('dog.y'));
  const cvx = velocity(tape.get('flock.centroidX'));
  const cvy = velocity(tape.get('flock.centroidY'));

  // weather sinusoid parameters from recent intensity tape
  const wx = (tape.get('weather.intensity') ?? []).slice(-16).map(p => typeof p.v === 'number' ? p.v : 0);
  const wMean = wx.length ? wx.reduce((a, b) => a + b, 0) / wx.length : 0.5;
  const wAmp = wx.length ? Math.max(0.05, Math.max(...wx) - Math.min(...wx)) / 2 : 0.15;
  const wPhase = wx.length ? (wx.length / Math.PI) : 1; // rough phase continuation

  const speakingNow = s['tts.state'] === 'speaking';
  const ghosts: Array<{ tick: number; cells: Record<string, CellValue> }> = [];

  for (let k = 1; k <= ticks; k++) {
    const next: Record<string, CellValue> = { ...s };

    // puppy: constant velocity, stamina burn/recover
    const dx = typeof s['dog.x'] === 'number' ? s['dog.x'] : 0;
    const dy = typeof s['dog.y'] === 'number' ? s['dog.y'] : 0;
    next['dog.x'] = +(dx + dvx).toFixed(2);
    next['dog.y'] = +(dy + dvy).toFixed(2);
    const speed = Math.hypot(dvx, dvy);
    if (typeof next['dog.stamina'] === 'number') {
      next['dog.stamina'] = Math.round(clamp((next['dog.stamina'] as number) + (speed > 0.15 ? -0.8 : +0.5), 0, 100));
    }
    next['dog.vx'] = +dvx.toFixed(2);
    next['dog.vy'] = +dvy.toFixed(2);

    // flock: drift every sheep by the centroid velocity (shape preserved)
    const px = (s['flock.px'] as number[]) ?? [];
    const py = (s['flock.py'] as number[]) ?? [];
    if (px.length) {
      next['flock.px'] = px.map(v => +(v + cvx).toFixed(1));
      next['flock.py'] = py.map(v => +(v + cvy).toFixed(1));
    }

    // weather: slow sinusoid around the recent mean
    next['weather.intensity'] = +clamp(wMean + wAmp * Math.sin((wPhase + k) / 6), 0, 1).toFixed(2);

    // clock + audio + voice box
    if (typeof next['level.timer'] === 'number') next['level.timer'] = +((next['level.timer'] as number) + 0.5).toFixed(1);
    next['audio.events'] = k > 1 ? 0 : (typeof s['audio.events'] === 'number' ? s['audio.events'] : 0);
    if (speakingNow && k > 4) { next['tts.state'] = 'idle'; next['tts.text'] = ''; }

    // cascade the sheet's own formulas (centroid, spread, speed, mood, score…)
    next['dog.x'] = next['dog.x']; // (already set)
    s = evalFormulas(next);
    ghosts.push({ tick: k, cells: { ...s } });
  }
  return ghosts;
}
