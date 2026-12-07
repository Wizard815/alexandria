// What players may see of one creature in the combat tracker, chosen per
// creature by the GM: its armour class (hidden, the exact number, or a range
// like 13-17 that holds it) and its health (the world's setting, nothing,
// words, a bar, its maximum HP only, or current and maximum HP). Both start
// hidden / at the world's setting; core/combatView.ts applies them.
import { Router } from 'express';
import type { Deps } from '../../app.ts';
import { requireGM } from '../../core/auth.ts';
import { combatViewFor, setAllyExtra } from '../../core/combatView.ts';
import { featureSetting } from '../../core/policy.ts';
import { manaRules } from '../spells/index.ts';
import { character } from '../spells/store.ts';
import { poolMax, poolNow } from '../spells/mana.ts';
import { all, one, run } from '../../core/db.ts';
import { HttpError } from '../../core/util.ts';
import { ctx, settings } from '../../routes/_shared.ts';
import type { Feature } from '../types.ts';

export const AC_SHOW = ['hidden', 'exact', 'range'] as const;
export const HP_SHOW = ['default', 'none', 'words', 'bar', 'max', 'exact'] as const;
/** A range is this many numbers wide. */
export const AC_RANGE = 5;

/** The low end of a range that holds the AC, at a random place in it so the middle is not the answer. */
export const rangeLow = (ac: number, rng: () => number = Math.random) => ac - Math.min(AC_RANGE - 1, Math.floor(rng() * AC_RANGE));

/** The test's RNG hook. */
export const reveal = { rng: Math.random as () => number };

function routes(d: Deps) {
  const r = Router({ mergeParams: true });
  const { db } = d;
  r.put('/:cid', requireGM, (req, res) => {
    const w = ctx(res).world.id;
    const x = one<any>(db, 'SELECT * FROM combatants WHERE id = ? AND world_id = ?', String(req.params.cid), w);
    if (!x) throw new HttpError(404, 'Combatant not found');
    const b = req.body ?? {};
    let showAc = x.show_ac ?? 'hidden', acLo = x.ac_lo ?? null, showHp = x.show_hp ?? 'default';
    if (b.ac !== undefined) {
      if (!AC_SHOW.includes(b.ac)) throw new HttpError(400, `ac must be one of ${AC_SHOW.join(', ')}`);
      showAc = b.ac;
      // A new range each time the GM picks it, kept until then so it does not jump about.
      if (b.ac === 'range' && x.ac !== null) acLo = rangeLow(x.ac, reveal.rng);
    }
    if (b.hp !== undefined) {
      if (!HP_SHOW.includes(b.hp)) throw new HttpError(400, `hp must be one of ${HP_SHOW.join(', ')}`);
      showHp = b.hp;
    }
    run(db, 'UPDATE combatants SET show_ac = ?, ac_lo = ?, show_hp = ? WHERE id = ?', showAc, acLo, showHp, x.id);
    const s = settings(res);
    d.hub.emitPer(w, 'combat', (v) => combatViewFor(db, w, v, s));
    res.json({ ok: true, showAc, showHp });
  });
  return r;
}

// Allies' mana in the turn order, when the GM shows it.
setAllyExtra((db, worldId, accountId, s) => {
  if (featureSetting<boolean>(s, 'combatAllyMana') !== true) return {};
  const rules = manaRules(s);
  if (!rules.on) return {};
  const max = poolMax(character(db, worldId, accountId), rules);
  return max === null ? {} : { mana: `${poolNow(character(db, worldId, accountId), max)}/${max}` };
});

const feature: Feature = {
  id: 'combatreveal',
  settings: {
    // What players see of each other in the turn order: none (as before), a health bar, or the numbers; and mana.
    combatAllyHealth: { type: 'enum', values: ['none', 'bar', 'exact'], default: 'none' },
    combatAllyMana: { type: 'boolean', default: false },
    // House rule hidden-death-saves: players see a dying character only as down (core/combatView.ts).
    deathSavesHidden: { type: 'boolean', default: false },
  },
  migrate(db) {
    const cols = all<any>(db, 'PRAGMA table_info(combatants)').map((c) => c.name);
    if (!cols.includes('show_ac')) db.exec("ALTER TABLE combatants ADD COLUMN show_ac TEXT NOT NULL DEFAULT 'hidden'");
    if (!cols.includes('ac_lo')) db.exec('ALTER TABLE combatants ADD COLUMN ac_lo INTEGER');
    if (!cols.includes('show_hp')) db.exec("ALTER TABLE combatants ADD COLUMN show_hp TEXT NOT NULL DEFAULT 'default'");
  },
  worldMount: 'combat-reveal',
  worldRoutes: routes,
};
export default feature;
