// Encounter dry run: how hard a fight looks on paper (an XP budget per character, 5e 2024 style) and a quick
// simulated fight, run many times, for the odds. Pure: no database. The fight model is deliberately small and our
// own: each side attacks the other once per creature per round, a hit chance from attack bonus against AC, damage
// from a damage-per-round figure with some spread. No spells, healing, movement or tactics, so it is a rough guide
// (docs/ENCOUNTER_DRY_RUN.md says what it leaves out).
import { CR_STEPS, crRow } from '../generators/cr.ts';

/** XP budget per character by level (1-20): low, moderate, high. */
export const BUDGET: Record<'low' | 'moderate' | 'high', number[]> = {
  low: [50, 100, 150, 250, 500, 600, 750, 1000, 1300, 1600, 1900, 2200, 2600, 2900, 3300, 3800, 4500, 5000, 5500, 6400],
  moderate: [75, 150, 225, 375, 750, 1000, 1300, 1700, 2000, 2300, 2900, 3700, 4200, 4900, 5400, 6100, 7200, 8700, 10700, 13200],
  high: [100, 200, 400, 500, 1100, 1400, 1700, 2100, 2600, 3100, 4100, 4700, 5400, 6200, 7800, 9800, 11700, 14200, 17200, 22000],
};

export interface Fighter { name: string; ac: number; hp: number; atk: number; dpr: number; xp?: number; level?: number; cr?: number }
export interface PartyIn { name?: string; level?: number; ac?: number; hp?: number; atk?: number; dpr?: number }
export interface FoeIn { name?: string; cr?: number; count?: number; ac?: number; hp?: number; atk?: number; dpr?: number }

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));
const prof = (level: number) => 2 + Math.floor((clamp(level, 1, 20) - 1) / 4);

/** A player character from its level, with any known numbers kept. Our own rough fit for a martial-ish character. */
export function pcFrom(p: PartyIn, i: number): Fighter {
  const level = clamp(Math.round(p.level ?? 1), 1, 20);
  const ability = level >= 8 ? 5 : level >= 4 ? 4 : 3;
  const dprByLevel = [8, 9, 10, 13, 18, 19, 20, 22, 23, 25, 30, 31, 32, 34, 35, 37, 40, 41, 43, 46];
  return {
    name: p.name?.trim() || `Character ${i + 1}`,
    level,
    ac: clamp(Math.round(p.ac ?? 14 + Math.floor(level / 5)), 5, 30),
    hp: clamp(Math.round(p.hp ?? 10 + (level - 1) * 7), 1, 999),
    atk: clamp(Math.round(p.atk ?? prof(level) + ability), -5, 20),
    dpr: clamp(p.dpr ?? dprByLevel[level - 1], 0, 400),
  };
}

/** The nearest CR for a creature with this many hit points (for combat tracker foes with no CR). */
export function crForHp(hp: number): number {
  return CR_STEPS.reduce((b, s) => (Math.abs(crRow(s).hp - hp) < Math.abs(crRow(b).hp - hp) ? s : b), 0);
}

/** Foes from CR (our CR table) or given numbers, one fighter per creature. */
export function foesFrom(list: FoeIn[]): Fighter[] {
  const out: Fighter[] = [];
  for (const f of list) {
    const cr = f.cr ?? (f.hp ? crForHp(f.hp) : 1);
    const row = crRow(cr);
    const n = clamp(Math.round(f.count ?? 1), 1, 30);
    for (let i = 0; i < n && out.length < 60; i++) {
      out.push({ name: `${f.name?.trim() || `CR ${row.label}`}${n > 1 ? ` ${i + 1}` : ''}`, cr: row.cr, xp: row.xp, ac: f.ac ?? row.ac, hp: f.hp ?? row.hp, atk: f.atk ?? row.atk, dpr: f.dpr ?? row.dmg });
    }
  }
  return out;
}

export interface Difficulty { xp: number; budget: { low: number; moderate: number; high: number }; label: 'trivial' | 'low' | 'moderate' | 'high' | 'over the top'; words: string }

/** The foes' XP against the party's budget. */
export function difficulty(party: Fighter[], foes: Fighter[]): Difficulty {
  const xp = foes.reduce((a, f) => a + (f.xp ?? 0), 0);
  const sum = (k: keyof typeof BUDGET) => party.reduce((a, p) => a + BUDGET[k][clamp(p.level ?? 1, 1, 20) - 1], 0);
  const budget = { low: sum('low'), moderate: sum('moderate'), high: sum('high') };
  const label = xp < budget.low * 0.5 ? 'trivial' : xp <= budget.low ? 'low' : xp <= budget.moderate ? 'moderate' : xp <= budget.high ? 'high' : 'over the top';
  const words = { trivial: 'barely a speed bump', low: 'a warm-up that may cost a few resources', moderate: 'a real fight; expect spent spells and hit dice', high: 'dangerous; someone may go down', 'over the top': 'beyond the high budget; a party wipe is possible' }[label];
  return { xp, budget, label, words };
}

export interface SimResult { runs: number; win: number; anyDown: number; wipe: number; stalemate: number; avgRounds: number; avgDown: number; foesLeft: number }

/** Run the fight `runs` times. `rng` returns [0, 1). */
export function simulate(party: Fighter[], foes: Fighter[], runs = 500, rng: () => number = Math.random, maxRounds = 20): SimResult {
  const n = clamp(Math.round(runs), 1, 5000);
  let win = 0, anyDown = 0, wipe = 0, stale = 0, rounds = 0, roundsWon = 0, down = 0, left = 0;
  const hitChance = (atk: number, ac: number) => clamp((21 - (ac - atk)) / 20, 0.05, 0.95);
  for (let r = 0; r < n; r++) {
    const pcs = party.map((p) => ({ ...p, cur: p.hp }));
    const fs = foes.map((f) => ({ ...f, cur: f.hp }));
    const order = [...pcs.map((x) => ({ x, side: 0, init: rng() })), ...fs.map((x) => ({ x, side: 1, init: rng() }))].sort((a, b) => b.init - a.init);
    let round = 0;
    let done = false;
    while (!done && round < maxRounds) {
      round++;
      for (const o of order) {
        if (o.x.cur <= 0) continue;
        const targets = (o.side === 0 ? fs : pcs).filter((t) => t.cur > 0);
        if (!targets.length) { done = true; break; }
        // Foes press the weakest-looking character half the time; characters finish the most hurt foe first.
        const t = o.side === 1 && rng() < 0.5 ? targets.reduce((a, b) => (b.cur < a.cur ? b : a)) : o.side === 0 ? targets.reduce((a, b) => (b.cur < a.cur ? b : a)) : targets[Math.floor(rng() * targets.length)];
        // dpr is what lands on an average AC; a hit carries dpr / 0.65 with spread, so damage over time stays near it.
        if (rng() < hitChance(o.x.atk, t.ac)) t.cur -= Math.max(1, Math.round((o.x.dpr / 0.65) * (0.6 + rng() * 0.8)));
      }
      if (!fs.some((f) => f.cur > 0) || !pcs.some((p) => p.cur > 0)) done = true;
    }
    const pcsDown = pcs.filter((p) => p.cur <= 0).length;
    const foesUp = fs.filter((f) => f.cur > 0).length;
    rounds += round;
    down += pcsDown;
    left += foesUp;
    if (pcsDown) anyDown++;
    if (pcsDown === pcs.length) wipe++;
    else if (!foesUp) { win++; roundsWon += round; }
    else stale++;
  }
  const pct = (k: number) => Math.round((k / n) * 1000) / 10;
  return { runs: n, win: pct(win), anyDown: pct(anyDown), wipe: pct(wipe), stalemate: pct(stale), avgRounds: win ? Math.round((roundsWon / win) * 10) / 10 : Math.round((rounds / n) * 10) / 10, avgDown: Math.round((down / n) * 10) / 10, foesLeft: Math.round((left / n) * 10) / 10 };
}

/** The result in a GM's words, for chat, Minerva and the tab. */
export function dryRunSays(d: Difficulty, s: SimResult): string {
  return `Looks ${d.label} (${d.xp.toLocaleString('en-US')} XP; budget low ${d.budget.low.toLocaleString('en-US')}, moderate ${d.budget.moderate.toLocaleString('en-US')}, high ${d.budget.high.toLocaleString('en-US')}): ${d.words}. `
    + `In ${s.runs} quick fights the party won ${s.win}% in about ${s.avgRounds} rounds; someone went down in ${s.anyDown}%, everyone in ${s.wipe}%.`;
}
