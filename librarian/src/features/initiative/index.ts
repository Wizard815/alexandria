// Initiative rolls with a crit check. The Roll (d20) button rolls on the
// server: d20 plus the Dexterity modifier for a known monster, or the
// Initiative on a player's sheet. A player rolls once for their own character
// from their phone. The house rule "Initiative crits"
// (mods/initiative-crits.alxmod.json) adds the crit prompt (critMode: a
// manual "Crit?" toggle for physical dice, or by itself on a natural 20 or 1)
// and what a crit does (critEffect: a mark on the chip, first / last in the
// order, or advantage on the first attack / off guard). The mark stays on the
// combatant for the whole encounter.
import { Router, type Response } from 'express';
import type { Deps } from '../../app.ts';
import { requireGM, requirePlayerOrGM } from '../../core/auth.ts';
import { COMBAT_ORDER, combatViewFor } from '../../core/combatView.ts';
import { all, one, run, type DB } from '../../core/db.ts';
import { featureSetting, type WorldSettings } from '../../core/policy.ts';
import { HttpError, now, parseJson, str } from '../../core/util.ts';
import type { Effect } from '../../core/combatRules.ts';
import { dexModifier, findMonster } from '../modules/search.ts';
import { ctx, isGM, me, settings } from '../../routes/_shared.ts';
import type { Feature } from '../types.ts';
import { CRIT_EFFECTS, CRIT_MODES, asksAfterRoll, edgeEffects, parseMod, rankFor, rollInit, rollText, type Crit, type CritEffect, type CritMode, type InitRoll } from './roll.ts';

/** The dice. Tests swap in a fixed RNG. */
export const dice = { rng: Math.random as () => number };

export interface Rules { on: boolean; mode: CritMode; effect: CritEffect }
/** The crit rules in force: with the house rule off there are no prompts and a crit is only a mark. */
export function rulesOf(s: WorldSettings): Rules {
  const on = featureSetting<boolean>(s, 'initCrits') === true;
  const mode = featureSetting<string>(s, 'initCritMode') as CritMode;
  const effect = featureSetting<string>(s, 'initCritEffect') as CritEffect;
  return { on, mode: on && CRIT_MODES.includes(mode) ? mode : 'off', effect: on && CRIT_EFFECTS.includes(effect) ? effect : 'mark' };
}

/** A player's initiative modifier from their sheet: the Stats module's Initiative row, else the imported character's. */
export function pcModifier(db: DB, worldId: string, accountId: string): number | null {
  const mods = parseJson<any[]>(one<any>(db, 'SELECT modules FROM sheets WHERE world_id = ? AND account_id = ?', worldId, accountId)?.modules, []);
  if (!Array.isArray(mods)) return null;
  const row = mods.find((m) => m?.type === 'stats')?.data?.entries?.find((e: any) => String(e?.label ?? '').trim().toLowerCase() === 'initiative');
  const fromStats = parseMod(row?.value);
  if (fromStats !== null) return fromStats;
  return parseMod(mods.find((m) => m?.type === 'character')?.data?.initiative);
}

/** A creature's modifier: a player's from their sheet, a monster's Dexterity from its rules statblock, else unknown. */
export function modifierFor(db: DB, worldId: string, who: { accountId?: string | null; name?: string | null }): number | null {
  if (who.accountId) return pcModifier(db, worldId, who.accountId);
  if (!who.name) return null;
  try { const t = findMonster(db, worldId, who.name); return t ? dexModifier(t) : null; } catch { return null; }
}

const ORDER = COMBAT_ORDER;
const currentId = (db: DB, worldId: string): string | null => {
  const st = one<any>(db, 'SELECT active, turn FROM combat WHERE world_id = ?', worldId);
  if (!st?.active) return null;
  const l = all<any>(db, `SELECT id FROM combatants WHERE world_id = ? ORDER BY ${ORDER}`, worldId);
  return l.length ? l[st.turn % l.length].id : null;
};

/** What the GM and the player see of a combatant's roll. */
const rollOut = (x: any) => ({
  id: x.id, name: x.name, initiative: x.initiative,
  d20: x.init_d20 ?? null, mod: x.init_mod ?? null,
  // The detail only while it still adds up: the GM may have typed a new number since.
  text: x.init_d20 !== null && x.init_d20 !== undefined && x.init_d20 + (x.init_mod ?? 0) === x.initiative ? rollText(x.init_d20, x.init_mod ?? null) : null,
  crit: x.init_crit ?? null, ask: !!x.init_ask, by: x.init_by ?? null,
});

const audit = (db: DB, worldId: string, accountId: string, action: string, detail: string) => run(db, 'INSERT INTO audit (world_id, account_id, action, detail, at) VALUES (?, ?, ?, ?, ?)', worldId, accountId, action, detail.slice(0, 500), now());

function routes(d: Deps) {
  const r = Router({ mergeParams: true });
  const { db } = d;
  const W = (res: Response) => ctx(res).world.id as string;
  const push = (res: Response) => { const w = W(res); const s = settings(res); d.hub.emitPer(w, 'combat', (v) => combatViewFor(db, w, v, s)); };
  const row = (w: string, cid: string) => {
    const x = one<any>(db, 'SELECT * FROM combatants WHERE id = ? AND world_id = ?', cid, w);
    if (!x) throw new HttpError(404, 'Combatant not found');
    return x;
  };

  /** Save a roll on a combatant: its initiative, the bare face and modifier; a new roll clears the old crit. */
  const saveRoll = (w: string, x: any, roll: { d20: number; mod: number | null; total: number }, by: 'gm' | 'player', s: WorldSettings) => {
    const rules = rulesOf(s);
    const effects = edgeEffects(parseJson<Effect[]>(x.effects, []), x.id, rules.effect, null);
    run(db, 'UPDATE combatants SET initiative = ?, init_d20 = ?, init_mod = ?, init_by = ?, init_crit = NULL, init_rank = 0, init_ask = ?, effects = ? WHERE id = ?',
      roll.total, roll.d20, roll.mod, by, asksAfterRoll(rules.mode, roll.d20) ? 1 : 0, JSON.stringify(effects), x.id);
    return row(w, x.id);
  };

  /** Mark (or clear) a crit and apply what the rule says it does. */
  const setCrit = (w: string, x: any, crit: Crit | null, s: WorldSettings) => {
    const rules = rulesOf(s);
    const effects = edgeEffects(parseJson<Effect[]>(x.effects, []), x.id, rules.effect, crit, currentId(db, w) === x.id);
    run(db, 'UPDATE combatants SET init_crit = ?, init_rank = ?, init_ask = 0, effects = ? WHERE id = ?', crit, rankFor(rules.effect, crit), JSON.stringify(effects), x.id);
    return row(w, x.id);
  };

  // The rules in force, for every screen that shows a Roll button.
  r.get('/', (_req, res) => res.json(rulesOf(settings(res))));

  // GM: roll for one combatant, or (with no combatant) for the add form, which saves it with the new combatant.
  r.post('/roll', requireGM, (req, res) => {
    const w = W(res);
    const b = req.body ?? {};
    const rules = rulesOf(settings(res));
    if (b.combatant) {
      const x = row(w, str(b.combatant, 'combatant', { max: 60 }));
      const roll = rollInit(modifierFor(db, w, { accountId: x.account_id, name: x.name }), dice.rng);
      const saved = saveRoll(w, x, roll, 'gm', settings(res));
      push(res);
      return res.json({ ...roll, ask: asksAfterRoll(rules.mode, roll.d20), combatant: rollOut(saved) });
    }
    const accountId = b.accountId ? str(b.accountId, 'accountId', { max: 60 }) : null;
    if (accountId && !one(db, "SELECT 1 FROM members WHERE world_id = ? AND account_id = ? AND role = 'player'", w, accountId)) throw new HttpError(400, 'Player not found');
    const name = b.name ? str(b.name, 'name', { max: 80 }) : null;
    const roll: InitRoll = rollInit(modifierFor(db, w, { accountId, name }), dice.rng);
    res.json({ ...roll, ask: asksAfterRoll(rules.mode, roll.d20) });
  });

  // GM: Roll all. Every monster and NPC; player characters too with { pcs: true }, except one whose player rolled it.
  r.post('/roll-all', requireGM, (req, res) => {
    const w = W(res);
    const pcs = req.body?.pcs === true;
    const s = settings(res);
    const out: any[] = [];
    for (const x of all<any>(db, `SELECT * FROM combatants WHERE world_id = ? ORDER BY ${ORDER}`, w)) {
      if (x.account_id && (!pcs || x.init_by === 'player')) continue;
      const roll = rollInit(modifierFor(db, w, { accountId: x.account_id, name: x.name }), dice.rng);
      out.push({ ...roll, combatant: rollOut(saveRoll(w, x, roll, 'gm', s)) });
    }
    audit(db, w, me(res), 'initiative.roll_all', out.map((o) => `${o.combatant.name} ${o.text}`).join('; '));
    push(res);
    res.json({ rolled: out, asks: out.filter((o) => o.combatant.ask).map((o) => o.combatant.id) });
  });

  // GM: keep a roll made in the add form ({ d20, mod }), and/or set the crit ({ crit: 'high' | 'low' | null }).
  r.put('/:cid', requireGM, (req, res) => {
    const w = W(res);
    const b = req.body ?? {};
    let x = row(w, String(req.params.cid));
    if (b.d20 !== undefined) {
      const die = Number(b.d20);
      if (!Number.isInteger(die) || die < 1 || die > 20) throw new HttpError(400, 'd20 must be a whole number from 1 to 20');
      const mod = b.mod === null || b.mod === undefined ? null : Number(b.mod);
      if (mod !== null && (!Number.isInteger(mod) || mod < -20 || mod > 40)) throw new HttpError(400, 'mod must be a whole number from -20 to 40');
      x = saveRoll(w, x, { d20: die, mod, total: Math.max(-20, Math.min(60, die + (mod ?? 0))) }, 'gm', settings(res));
    }
    if (b.crit !== undefined) {
      if (b.crit !== null && b.crit !== 'high' && b.crit !== 'low') throw new HttpError(400, 'crit must be "high", "low" or null');
      x = setCrit(w, x, b.crit, settings(res));
      if (b.crit) audit(db, w, me(res), 'initiative.crit', `${x.name}: ${b.crit === 'high' ? 'critical success' : 'critical fail'}`);
    } else if (b.dismiss === true) {
      run(db, 'UPDATE combatants SET init_ask = 0 WHERE id = ?', x.id);
      x = row(w, x.id);
    }
    push(res);
    res.json({ combatant: rollOut(x) });
  });

  // A player: their own character's initiative, and whether they may still roll it.
  r.get('/mine', (_req, res) => {
    if (isGM(res)) return res.json({ combatant: null, canRoll: false });
    const x = one<any>(db, 'SELECT * FROM combatants WHERE world_id = ? AND account_id = ?', W(res), me(res));
    // A character the GM hid from players stays hidden from its own player too, like the turn order.
    if (!x || x.hidden) return res.json({ combatant: null, canRoll: false });
    const canRoll = x.init_d20 === null || x.init_d20 === undefined;
    // The bonus the roll adds (from the sheet), so a d20 rolled at the table shows what it comes to.
    res.json({ combatant: rollOut(x), canRoll, mod: canRoll ? pcModifier(db, W(res), me(res)) : null });
  });

  // A player rolls once for their own character: the server picks the character, so nobody rolls for anyone else.
  // { d20 } is the face of a die rolled at the table; without it the server rolls.
  r.post('/mine/roll', requirePlayerOrGM, (req, res) => {
    if (isGM(res)) throw new HttpError(400, 'The GM rolls with POST /initiative/roll');
    const w = W(res);
    const x = one<any>(db, 'SELECT * FROM combatants WHERE world_id = ? AND account_id = ?', w, me(res));
    if (!x || x.hidden) throw new HttpError(404, 'Your character is not in the fight yet');
    if (x.init_d20 !== null && x.init_d20 !== undefined) throw new HttpError(409, 'Initiative is already rolled for your character. Ask the GM to roll again.');
    // { bonus } is the player's own: the sheet's number with a one-off added (a potion, an item). Logged when changed.
    const sheetMod = pcModifier(db, w, me(res));
    const bonus = req.body?.bonus;
    if (bonus !== undefined && bonus !== null && (!Number.isInteger(bonus) || bonus < -10 || bonus > 30)) throw new HttpError(400, 'The bonus must be a whole number from -10 to 30');
    const mod: number | null = bonus === undefined || bonus === null ? sheetMod : bonus;
    const face = req.body?.d20;
    if (face !== undefined && face !== null && (!Number.isInteger(face) || face < 1 || face > 20)) throw new HttpError(400, 'A d20 rolls 1 to 20');
    const roll: InitRoll = face === undefined || face === null ? rollInit(mod, dice.rng) : rollInit(mod, () => (face - 1) / 20);
    const saved = saveRoll(w, x, roll, 'player', settings(res));
    audit(db, w, me(res), 'initiative.player_roll', `${x.name} ${roll.text}${mod !== sheetMod ? ` (own bonus; sheet says ${sheetMod === null ? 'nothing' : sheetMod >= 0 ? `+${sheetMod}` : sheetMod})` : ''}`);
    push(res);
    res.json({ ...roll, combatant: rollOut(saved) });
  });

  return r;
}

const feature: Feature = {
  id: 'initiative',
  migrate(db) {
    const cols = all<any>(db, 'PRAGMA table_info(combatants)').map((c) => c.name);
    const add = (name: string, type: string) => { if (!cols.includes(name)) db.exec(`ALTER TABLE combatants ADD COLUMN ${name} ${type}`); };
    add('init_d20', 'INTEGER');
    add('init_mod', 'INTEGER');
    add('init_by', 'TEXT');
    add('init_crit', 'TEXT');
    add('init_rank', 'INTEGER NOT NULL DEFAULT 0');
    add('init_ask', 'INTEGER NOT NULL DEFAULT 0');
  },
  settings: {
    // Set by the house rule "Initiative crits" (mods/initiative-crits.alxmod.json).
    initCrits: { type: 'boolean', default: false },
    initCritMode: { type: 'enum', values: CRIT_MODES, default: 'natural' },
    initCritEffect: { type: 'enum', values: CRIT_EFFECTS, default: 'mark' },
    // Who goes first among equals: off (by roll, then name), ties (a player character wins a tie), always (every player character first).
    initPlayersFirst: { type: 'enum', values: ['off', 'ties', 'always'], default: 'off' },
  },
  houseRules: ['initiative-crits'],
  worldMount: 'initiative',
  worldRoutes: routes,
};
export default feature;
