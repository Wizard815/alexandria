// Rests on the sheet. When the GM takes a rest on the world clock (features/clock emits `rest` to server listeners):
//   short rest: counters that come back on a short rest refill (Second Wind, pact slots...), and each player gets a
//               "spend hit dice" card: roll in the app or tap the rolls made at the table (several dice at once), and the HP is added.
//   long rest:  full HP, temporary HP gone, one level of Exhaustion off, every counter that comes back on a rest refills (spell slots,
//               uses), and hit dice come back: all of them (5e 2024) or half the total (the older rule, sheetHitDiceLong).
// Mana is the spells feature's own (it listens to the same event). Counters the player made by hand without a reset
// are left alone. Every HP change is logged like any other.
import type { DB } from '../../core/db.ts';
import { all, one, run, tx } from '../../core/db.ts';
import { HttpError, id, now, parseJson } from '../../core/util.ts';
import type { Module } from './modules.ts';
import { changeVitals, vitalsOf } from './vitals.ts';

export type Reset = 'short' | 'long';
export const RESTS_SCHEMA = `
    CREATE TABLE IF NOT EXISTS sheet_rests (
      id TEXT PRIMARY KEY,
      world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
      account_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      at TEXT NOT NULL,
      done_at TEXT
    );
    CREATE INDEX IF NOT EXISTS sheet_rests_player ON sheet_rests (world_id, account_id, at);
`;

/** A counter's reset: what it says, or what its label means (imported slots, pact slots). Hit dice have their own rule. */
export function resetOf(e: { label: string; reset?: string }): Reset | 'hitdice' | null {
  if (HIT_DIE.test(e.label)) return 'hitdice';
  if (e.reset === 'short' || e.reset === 'long') return e.reset;
  if (/^pact slots/i.test(e.label)) return 'short';
  if (/^spell slots L\d/i.test(e.label)) return 'long';
  return null;
}
/** What D&D Beyond's reset text means here. "Dawn" comes back on a long rest. */
export const ddbReset = (r: string): Reset | undefined => (/short/i.test(r) ? 'short' : /long|dawn/i.test(r) ? 'long' : undefined);
export const HIT_DIE = /^hit dice \(d(\d+)\)/i;

const modulesOf = (db: DB, w: string, a: string): Module[] => parseJson<Module[]>(one<any>(db, 'SELECT modules FROM sheets WHERE world_id = ? AND account_id = ?', w, a)?.modules, []) ?? [];
const saveModules = (db: DB, w: string, a: string, mods: Module[]) => run(db, 'UPDATE sheets SET modules = ?, updated_at = ? WHERE world_id = ? AND account_id = ?', JSON.stringify(mods), now(), w, a);
const conMod = (mods: Module[]) => {
  const con = mods.find((m) => m.type === 'character')?.data?.abilities?.con;
  return typeof con === 'number' ? Math.floor((con - 10) / 2) : 0;
};

/** One player's rest. Returns what came back, for the log and the tests. */
export function restSheet(db: DB, w: string, a: string, kind: Reset, hitDiceLong: 'all' | 'half', by: string | null): { refilled: string[]; hp: boolean; exhaustion: boolean } {
  return tx(db, () => {
    const mods = modulesOf(db, w, a);
    const refilled: string[] = [];
    // Hit dice on a long rest: all, or half the total (at least one), the biggest dice first.
    const ci = mods.findIndex((m) => m.type === 'counters');
    const entries: any[] = ci >= 0 ? [...(mods[ci].data?.entries ?? [])] : [];
    const dice = entries.filter((e) => resetOf(e) === 'hitdice');
    let budget = hitDiceLong === 'all' ? Infinity : Math.max(1, Math.floor(dice.reduce((n, e) => n + (e.max ?? 0), 0) / 2));
    const back = new Map<string, number>();
    if (kind === 'long') {
      for (const e of [...dice].sort((x, y) => Number(HIT_DIE.exec(y.label)![1]) - Number(HIT_DIE.exec(x.label)![1]))) {
        const gain = Math.min(Math.max(0, (e.max ?? 0) - e.value), budget);
        if (gain > 0) { back.set(e.id, gain); budget -= gain; }
      }
    }
    const next = entries.map((e) => {
      const r = resetOf(e);
      if (r === 'hitdice') { const g = back.get(e.id); if (!g) return e; refilled.push(e.label); return { ...e, value: e.value + g }; }
      if (r && (r === kind || kind === 'long') && e.max !== null && e.max !== undefined && e.value < e.max) { refilled.push(e.label); return { ...e, value: e.max }; }
      return e;
    });
    // The Character module keeps the imported numbers: what came back is unused there too.
    const out = mods.map((m, i) => {
      if (i === ci) return { ...m, data: { ...m.data, entries: next } };
      if (m.type !== 'character' || !m.data) return m;
      const c = m.data;
      const fresh = (u: any) => ((ddbReset(u.reset ?? '') === kind || (kind === 'long' && ddbReset(u.reset ?? ''))) ? { ...u, used: 0 } : u);
      const left = { n: hitDiceLong === 'all' ? Infinity : Math.max(1, Math.floor((c.hitDice ?? []).reduce((n: number, h: any) => n + (h.total ?? 0), 0) / 2)) };
      return { ...m, data: {
        ...c,
        uses: (c.uses ?? []).map(fresh),
        ...(c.pact ? { pact: kind === 'short' || kind === 'long' ? { ...c.pact, used: 0 } : c.pact } : {}),
        slots: kind === 'long' ? (c.slots ?? []).map((s: any) => ({ ...s, used: 0 })) : c.slots,
        hitDice: kind === 'long' ? (c.hitDice ?? []).slice().sort((x: any, y: any) => y.die - x.die).map((h: any) => { const g = Math.min(h.used ?? 0, left.n); left.n -= g; return { ...h, used: (h.used ?? 0) - g }; }) : c.hitDice,
      } };
    });
    if (out.length) saveModules(db, w, a, out);
    let hp = false, exhaustion = false;
    if (kind === 'long') {
      const v = vitalsOf(db, w, a);
      const conditions = v.conditions.flatMap((c) => {
        const m = /^exhaustion\s*(\d+)$/i.exec(c.trim());
        if (!m && !/^exhaustion$/i.test(c.trim())) return [c];
        exhaustion = true;
        const lv = m ? Number(m[1]) - 1 : 0;
        return lv > 0 ? [`Exhaustion ${lv}`] : [];
      });
      const full = v.maxHp !== null && (v.hp ?? 0) < v.maxHp;
      // Temporary HP last until they are used up or the next long rest.
      hp = full || v.tempHp > 0;
      if (hp || exhaustion) changeVitals(db, w, a, { ...(full ? { hp: v.maxHp } : {}), ...(v.tempHp > 0 ? { setTempHp: 0 } : {}), ...(exhaustion ? { conditions } : {}) }, 'gm', by, 'Long rest');
    }
    // A short rest asks the player about hit dice (the latest one only).
    if (kind === 'short') {
      run(db, 'UPDATE sheet_rests SET done_at = ? WHERE world_id = ? AND account_id = ? AND done_at IS NULL', now(), w, a);
      if (dice.some((e) => e.value > 0)) run(db, 'INSERT INTO sheet_rests (id, world_id, account_id, kind, at) VALUES (?, ?, ?, ?, ?)', id('rst_'), w, a, 'short', now());
    } else run(db, 'UPDATE sheet_rests SET done_at = ? WHERE world_id = ? AND account_id = ? AND done_at IS NULL', now(), w, a);
    return { refilled, hp, exhaustion };
  });
}

/** The short rest waiting for this player to spend hit dice, with the dice they have left. */
export function pendingRest(db: DB, w: string, a: string): { id: string; kind: 'short'; at: string; dice: { id: string; die: number; left: number; max: number }[]; con: number } | null {
  const r = one<any>(db, 'SELECT * FROM sheet_rests WHERE world_id = ? AND account_id = ? AND done_at IS NULL ORDER BY at DESC LIMIT 1', w, a);
  if (!r) return null;
  const mods = modulesOf(db, w, a);
  const dice = ((mods.find((m) => m.type === 'counters')?.data?.entries ?? []) as any[]).filter((e) => resetOf(e) === 'hitdice')
    .map((e) => ({ id: e.id, die: Number(HIT_DIE.exec(e.label)![1]), left: e.value, max: e.max ?? e.value }));
  return { id: r.id, kind: 'short', at: r.at, dice, con: conMod(mods) };
}

/**
 * Spend hit dice of one size: `rolls` are the dice as rolled at the table (one number per die), or `count` dice are
 * rolled here. Each die heals its roll + CON (at least 0 each), as the rules have it.
 */
export function spendHitDice(db: DB, w: string, a: string, counterId: string, spend: { rolls: number[] } | { count: number } | { sum: number; count: number }, by: string | null) {
  return tx(db, () => {
    const mods = modulesOf(db, w, a);
    const ci = mods.findIndex((m) => m.type === 'counters');
    const entries: any[] = ci >= 0 ? [...(mods[ci].data?.entries ?? [])] : [];
    const j = entries.findIndex((e) => e.id === counterId && resetOf(e) === 'hitdice');
    if (j < 0) throw new HttpError(404, 'No such hit die on your sheet');
    const die = Number(HIT_DIE.exec(entries[j].label)![1]);
    const table = 'rolls' in spend;
    const summed = 'sum' in spend;
    const n = table ? spend.rolls.length : spend.count;
    if (!Number.isInteger(n) || n < 1 || n > 20) throw new HttpError(400, 'Spend 1 to 20 hit dice at a time');
    if (entries[j].value < n) throw new HttpError(409, entries[j].value > 0 ? `Only ${entries[j].value} d${die} hit ${entries[j].value === 1 ? 'die' : 'dice'} left` : `No d${die} hit dice left`);
    if (table && spend.rolls.some((r) => !Number.isInteger(r) || r < 1 || r > die)) throw new HttpError(400, `A d${die} rolls 1 to ${die}`);
    if (summed && (!Number.isInteger(spend.sum) || spend.sum < n || spend.sum > n * die)) throw new HttpError(400, `${n}d${die} total ${n} to ${n * die}`);
    // A big pool rolled at the table may come as one total: the dice are not known one by one, so CON is added n times.
    const rolled = table ? spend.rolls : summed ? [] : Array.from({ length: n }, () => 1 + Math.floor(Math.random() * die));
    const con = conMod(mods);
    const heal = summed ? Math.max(0, spend.sum + n * con) : rolled.reduce((t, r) => t + Math.max(0, r + con), 0);
    entries[j] = { ...entries[j], value: entries[j].value - n };
    const out = mods.map((m, i) => {
      if (i === ci) return { ...m, data: { ...m.data, entries } };
      if (m.type === 'character' && m.data?.hitDice) {
        let more = n;
        return { ...m, data: { ...m.data, hitDice: m.data.hitDice.map((h: any) => { if (h.die !== die || more < 1) return h; const k = Math.min(more, h.total - h.used); more -= k; return { ...h, used: h.used + k }; }) } };
      }
      return m;
    });
    saveModules(db, w, a, out);
    const conText = con ? ` ${con > 0 ? '+' : '−'} ${Math.abs(con)} CON each` : '';
    const v = changeVitals(db, w, a, { heal }, 'sheet', by, `Short rest: ${n}d${die} (${summed ? `rolled at the table: total ${spend.sum}` : `${table ? 'rolled at the table' : 'rolled here'}: ${rolled.join(', ')}`}${conText})`);
    return { die, n, rolled, ...(summed ? { sum: spend.sum } : {}), con, heal, hp: v.after.hp, maxHp: v.after.maxHp, left: entries[j].value, combat: v.combat };
  });
}

export const finishRest = (db: DB, w: string, a: string) => run(db, 'UPDATE sheet_rests SET done_at = ? WHERE world_id = ? AND account_id = ? AND done_at IS NULL', now(), w, a);
export const playersOf = (db: DB, w: string): string[] => all<any>(db, "SELECT account_id FROM members WHERE world_id = ? AND role = 'player'", w).map((r) => r.account_id);
