// Accessibility and focus kit (docs/ACCESSIBILITY.md). Each person picks how Alexandria looks and reads for them; the
// choices belong to the account, so they follow the person into every world that has this addon on. Nobody else sees
// them, the GM included. The one thing that touches the game is extra time on timed prompts: a player asks, the GM
// decides, and the server's own timers follow it (core/extratime.ts).
//
//   GET  /api/worlds/:world/accessibility              { prefs, time: { factor, asked } }, for the GM also players
//   PUT  /api/worlds/:world/accessibility/mine         the choices to change (prefs.ts)
//   POST /api/worlds/:world/accessibility/time         { factor: 1.5|2|3, or 1 for none any more } (a player asks)
//   PUT  /api/worlds/:world/accessibility/time/:player { factor: 1|1.5|2|3 } (GM: allow, change or take away)
//
// Live event `accessibility` (no data): to the person themselves when they or the GM change something, and to the GM
// when a player asks for time.
import { Router } from 'express';
import type { Feature } from '../types.ts';
import { all, one, run, type DB } from '../../core/db.ts';
import { requireGM, requirePlayerOrGM } from '../../core/auth.ts';
import { addAlertSource } from '../../core/alerts.ts';
import { gmAnd, only } from '../../core/events.ts';
import { setTimeFactor } from '../../core/extratime.ts';
import { partOffIn } from '../../core/worldaddons.ts';
import { HttpError, now, parseJson } from '../../core/util.ts';
import { ctx, isGM, me, memberIds } from '../../routes/_shared.ts';
import { applyPrefs, DEFAULTS, type Prefs } from './prefs.ts';

const schema = `
CREATE TABLE IF NOT EXISTS a11y_prefs (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  prefs TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS a11y_time (
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  factor REAL NOT NULL DEFAULT 1,
  asked REAL,
  asked_at TEXT,
  PRIMARY KEY (world_id, account_id)
);
`;
const FACTORS = [1, 1.5, 2, 3];
interface TimeRow { account_id: string; factor: number; asked: number | null; asked_at: string | null }

const prefsOf = (db: DB, account: string): Prefs => applyPrefs(DEFAULTS, parseJson(one<{ prefs: string }>(db, 'SELECT prefs FROM a11y_prefs WHERE account_id = ?', account)?.prefs, {}), false);
const timeOf = (db: DB, w: string, account: string) => {
  const t = one<TimeRow>(db, 'SELECT * FROM a11y_time WHERE world_id = ? AND account_id = ?', w, account);
  return { factor: t?.factor ?? 1, asked: t?.asked ?? null };
};
const factorIn = (v: unknown): number => {
  if (typeof v !== 'number' || !FACTORS.includes(v)) throw new HttpError(400, `factor must be one of ${FACTORS.join(', ')}`);
  return v;
};

setTimeFactor('accessibility', (db, w, account) => timeOf(db, w, account).factor);

// The GM hears that a player asked for more time, like any other request.
addAlertSource((d, w, slug, _account, gm) => {
  if (!gm || partOffIn(d.db, w, 'accessibility')) return [];
  const players = new Set(memberIds(d.db, w, ['player']));
  return all<TimeRow>(d.db, 'SELECT * FROM a11y_time WHERE world_id = ? AND asked IS NOT NULL', w).filter((t) => players.has(t.account_id)).map((t) => ({
    id: `a11y-time:${w}:${t.account_id}:${t.asked_at}`, kind: 'request' as const, title: 'A player asks for more time',
    body: `${t.asked} times as long on timed prompts`, path: `/w/${slug}/gm/accessibility`,
  }));
});

const feature: Feature = {
  id: 'accessibility',
  schema,
  worldMount: 'accessibility',
  worldRoutes: (d) => {
    const { db } = d;
    const r = Router({ mergeParams: true });
    const W = (res: any) => ctx(res).world.id;
    const view = (res: any) => ({
      prefs: prefsOf(db, me(res)),
      time: timeOf(db, W(res), me(res)),
      ...(isGM(res) ? { players: memberIds(db, W(res), ['player']).map((a) => ({ accountId: a, ...timeOf(db, W(res), a) })) } : {}),
    });

    r.get('/', requirePlayerOrGM, (_req, res) => { res.json(view(res)); });

    r.put('/mine', requirePlayerOrGM, (req, res) => {
      const next = applyPrefs(prefsOf(db, me(res)), req.body, true);
      run(db, `INSERT INTO a11y_prefs (account_id, prefs, updated_at) VALUES (?, ?, ?)
        ON CONFLICT (account_id) DO UPDATE SET prefs = excluded.prefs, updated_at = excluded.updated_at`, me(res), JSON.stringify(next), now());
      d.hub.emit(W(res), 'accessibility', {}, only(me(res)));
      res.json(view(res));
    });

    r.post('/time', requirePlayerOrGM, (req, res) => {
      if (isGM(res)) throw new HttpError(400, 'The GM has no timed prompts to answer');
      const f = factorIn(req.body?.factor);
      const cur = timeOf(db, W(res), me(res));
      // Less than what is allowed needs nobody's yes; more waits for the GM.
      const ask = f > cur.factor ? f : null;
      run(db, `INSERT INTO a11y_time (world_id, account_id, factor, asked, asked_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (world_id, account_id) DO UPDATE SET factor = excluded.factor, asked = excluded.asked, asked_at = excluded.asked_at`,
      W(res), me(res), Math.min(f, cur.factor), ask, ask ? now() : null);
      d.hub.emit(W(res), 'accessibility', {}, gmAnd(me(res)));
      res.json(view(res));
    });

    r.put('/time/:player', requireGM, (req, res) => {
      const player = String(req.params.player);
      if (!memberIds(db, W(res), ['player']).includes(player)) throw new HttpError(404, 'No such player in this world');
      const f = factorIn(req.body?.factor);
      run(db, `INSERT INTO a11y_time (world_id, account_id, factor) VALUES (?, ?, ?)
        ON CONFLICT (world_id, account_id) DO UPDATE SET factor = excluded.factor, asked = NULL, asked_at = NULL`, W(res), player, f);
      d.hub.emit(W(res), 'accessibility', {}, gmAnd(player));
      res.json(view(res));
    });
    return r;
  },
};
export default feature;
