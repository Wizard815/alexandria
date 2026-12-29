// Rumour Mill and Broadsheet: what people are saying in each town, true, half true or false (only the GM knows
// which), who spreads it and which character it is aimed at. Players hear rumours by asking around (a button, or a
// "Gather rumours" downtime day) and keep the ones they heard. After each session the mill turns: a 2d6 roll per
// rumour suggests it dies out, spreads to another town, or grows, and the GM approves. One tap turns a rumour into a
// lead in the quest log. The broadsheet is a short paper the GM publishes for the party between sessions; it is
// checked against the GM's secrets (the leak judge) before it goes out.
//
//   GET    /api/worlds/:world/rumours                     GM: all, with truth; players: the ones they heard (no truth)
//   POST   /api/worlds/:world/rumours/r                   { text, truth?, truthNote?, town?, source?, about?, status? } (GM)
//   PATCH  /api/worlds/:world/rumours/r/:id               any field (GM)
//   DELETE /api/worlds/:world/rumours/r/:id               (GM)
//   POST   /api/worlds/:world/rumours/r/:id/tell          { to: <account id> | 'party' } the GM lets players hear it
//   POST   /api/worlds/:world/rumours/r/:id/quest         make it a lead in the quest log (GM)
//   POST   /api/worlds/:world/rumours/seed                { town?, count? } draft rumours from the "Rumour seed" table (GM)
//   POST   /api/worlds/:world/rumours/gather              { town? } a player asks around where the party is
//   POST   /api/worlds/:world/rumours/overhear            { town? } (GM) players overhear the town's rumours now
//
// Overheard on arrival: a rumour with a DC (`dc`) is heard, without asking, by each player whose passive Perception
// (sheet, else 10) meets it when the party arrives in its town (travel, or the shops' "Party is here"). At most two
// per player per arrival, the ones aimed at them first. The GM gets a note of who heard what.
//   GET    /api/worlds/:world/rumours/mill                the mill's waiting suggestions (GM)
//   POST   /api/worlds/:world/rumours/mill                turn the mill now (GM; it turns by itself when a session closes)
//   POST   /api/worlds/:world/rumours/mill/:id            { approve: true | false } (GM)
//   GET    /api/worlds/:world/rumours/sheets              broadsheets (players: published ones)
//   POST   /api/worlds/:world/rumours/sheets              { title?, body? } a draft; an empty body is written from the news (GM)
//   PATCH  /api/worlds/:world/rumours/sheets/:id          { title?, body? } (GM)
//   POST   /api/worlds/:world/rumours/sheets/:id/publish  { force? } leak check, then out to the party (GM)
//   DELETE /api/worlds/:world/rumours/sheets/:id          (GM)
//
// Live event `rumours` on every change (players refetch what they may see).
import { Router } from 'express';
import { randomInt } from 'node:crypto';
import type { Feature } from '../types.ts';
import type { Deps } from '../../app.ts';
import { all, one, run, tx, type DB } from '../../core/db.ts';
import { requireGM, requirePlayerOrGM } from '../../core/auth.ts';
import { everyone, gmAnd } from '../../core/events.ts';
import { leakCheck } from '../../core/leak.ts';
import { HttpError, id as newId, now, parseJson, str } from '../../core/util.ts';
import type { Viewer } from '../../core/policy.ts';
import { ctx } from '../../routes/_shared.ts';
import { addDowntimeLink } from '../downtime/hooks.ts';
import { NO_REWARD } from '../downtime/catalog.ts';
import { offerStoryLinks, storyLink } from '../../core/storylinks.ts';
import { rollTableByName } from '../tables/index.ts';
import { partyWhere } from '../travel/store.ts';
import { weatherNow } from '../weather/index.ts';
import { addHookRunner } from '../../core/hooks.ts';
import { passiveScore } from '../sheet/bonuses.ts';

const passiveOf = (db: DB, w: string, a: string, skill: string): number | null => { try { return passiveScore(db, w, a, skill); } catch { return null; } };

const schema = `
CREATE TABLE IF NOT EXISTS rumours (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  truth TEXT NOT NULL DEFAULT 'true',
  truth_note TEXT NOT NULL DEFAULT '',
  town TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  about TEXT,
  status TEXT NOT NULL DEFAULT 'circulating',
  heard TEXT NOT NULL DEFAULT '[]',
  quest_id TEXT,
  origin TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS rumours_world ON rumours (world_id, status);
CREATE TABLE IF NOT EXISTS rumours_place (
  world_id TEXT PRIMARY KEY REFERENCES worlds(id) ON DELETE CASCADE,
  last_place TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS rumours_mill (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  rumour_id TEXT NOT NULL REFERENCES rumours(id) ON DELETE CASCADE,
  roll INTEGER NOT NULL,
  change TEXT NOT NULL,
  town TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'waiting',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rumours_sheets (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  published_at TEXT,
  created_at TEXT NOT NULL
);
`;

export const TRUTHS = ['true', 'partial', 'false'] as const;
export const STATUSES = ['draft', 'circulating', 'spent', 'debunked'] as const;
const CHANGES = ['dies', 'stays', 'spreads', 'grows'] as const;
type Change = (typeof CHANGES)[number];
const MAX_RUMOURS = 2000;

interface RRow { id: string; world_id: string; text: string; truth: string; truth_note: string; town: string; source: string; about: string | null; status: string; heard: string; quest_id: string | null; origin: string; dc: number | null; created_at: string; updated_at: string }
/** An overhear DC: a whole number 1-30, or null for "only by asking around". */
const dcIn = (v: unknown): number | null => {
  if (v === null || v === '' || v === undefined) return null;
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < 1 || n > 30) throw new HttpError(400, 'dc must be a whole number from 1 to 30, or null');
  return n;
};

const heardOf = (r: RRow) => parseJson<string[]>(r.heard, []);
const hasHeard = (r: RRow, accountId: string) => { const h = heardOf(r); return h.includes('party') || h.includes(accountId); };
const canSee = (v: Viewer, r: RRow) => v.role === 'gm' || hasHeard(r, v.accountId);
/** 2d6 after a session: 2-5 it dies out, 6-8 it stays, 9-11 it spreads to another town, 12 it grows in the telling. */
export const millChange = (sum: number): Change => (sum <= 5 ? 'dies' : sum <= 8 ? 'stays' : sum <= 11 ? 'spreads' : 'grows');
/** About 4 in 5 rumours hold some truth: 60% true, 20% half true, 20% false. */
const truthRoll = (): (typeof TRUTHS)[number] => { const n = randomInt(0, 10); return n < 6 ? 'true' : n < 8 ? 'partial' : 'false'; };
const here = (db: DB, w: string) => { try { return partyWhere(db, w).placeLabel || ''; } catch { return ''; } };

function rumourOut(r: RRow, v: Viewer, nameOf: (id: string) => string) {
  const gm = v.role === 'gm';
  return {
    id: r.id, text: r.text, town: r.town, source: r.source, status: r.status,
    about: r.about ? { id: r.about, name: nameOf(r.about) } : null,
    ...(gm ? { truth: r.truth, truthNote: r.truth_note, heard: heardOf(r), questId: r.quest_id, origin: r.origin, dc: r.dc ?? null } : { mine: true }),
    updatedAt: r.updated_at,
  };
}

/** Add a rumour (other addons: a faction's move, the Auto-Life news). Returns its id. */
export function addRumour(d: Pick<Deps, 'db' | 'hub'>, worldId: string, b: { text: string; truth?: string; truthNote?: string; town?: string; source?: string; about?: string | null; status?: string; origin?: string; dc?: number | null }): string {
  const text = String(b.text ?? '').trim().slice(0, 600);
  if (!text) throw new HttpError(400, 'text is required');
  const truth = b.truth ?? 'true';
  if (!(TRUTHS as readonly string[]).includes(truth)) throw new HttpError(400, 'truth must be true, partial or false');
  const status = b.status ?? 'circulating';
  if (!(STATUSES as readonly string[]).includes(status)) throw new HttpError(400, `status must be one of ${STATUSES.join(', ')}`);
  if (b.about && !one(d.db, 'SELECT 1 FROM members WHERE world_id = ? AND account_id = ?', worldId, b.about)) throw new HttpError(400, 'about must be a member of this world');
  if (one<{ n: number }>(d.db, 'SELECT COUNT(*) AS n FROM rumours WHERE world_id = ?', worldId)!.n >= MAX_RUMOURS) throw new HttpError(409, `A world holds at most ${MAX_RUMOURS} rumours`);
  const rid = newId('rum_');
  const dc = dcIn(b.dc);
  run(d.db, 'INSERT INTO rumours (id, world_id, text, truth, truth_note, town, source, about, status, origin, dc, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    rid, worldId, text, truth, String(b.truthNote ?? '').slice(0, 1000), String(b.town ?? '').slice(0, 120), String(b.source ?? '').slice(0, 120), b.about ?? null, status, String(b.origin ?? '').slice(0, 60), dc, now(), now());
  d.hub.emit(worldId, 'rumours', {}, gmAnd());
  return rid;
}

/** A player hears one circulating rumour in a town they have not heard yet, if there is one. Rumours aimed at them come first. */
export function gatherFor(d: Pick<Deps, 'db' | 'hub'>, worldId: string, accountId: string, town: string): RRow | null {
  const pool = all<RRow>(d.db, "SELECT * FROM rumours WHERE world_id = ? AND status = 'circulating' AND (town = '' OR town = ? COLLATE NOCASE)", worldId, town)
    .filter((r) => !hasHeard(r, accountId));
  if (!pool.length) return null;
  const aimed = pool.filter((r) => r.about === accountId);
  const pick = (aimed.length ? aimed : pool)[randomInt(0, (aimed.length ? aimed : pool).length)];
  run(d.db, 'UPDATE rumours SET heard = ?, updated_at = ? WHERE id = ?', JSON.stringify([...heardOf(pick), accountId]), now(), pick.id);
  d.hub.emit(worldId, 'rumours', {}, gmAnd(accountId));
  return one<RRow>(d.db, 'SELECT * FROM rumours WHERE id = ?', pick.id)!;
}

const OVERHEAR_MAX = 2;
/**
 * The party is in `town`: every player whose passive Perception meets a circulating rumour's DC there hears it (at most
 * two each, aimed-at-them first). Returns who heard what; the GM gets one note.
 */
export function overhear(d: Pick<Deps, 'db' | 'hub'>, worldId: string, town: string): { accountId: string; rumourId: string; text: string }[] {
  if (!town.trim()) return [];
  const pool = all<RRow>(d.db, "SELECT * FROM rumours WHERE world_id = ? AND status = 'circulating' AND dc IS NOT NULL AND town = ? COLLATE NOCASE ORDER BY dc, updated_at", worldId, town.trim());
  if (!pool.length) return [];
  const players = all<{ account_id: string }>(d.db, "SELECT account_id FROM members WHERE world_id = ? AND role = 'player'", worldId).map((m) => m.account_id);
  const out: { accountId: string; rumourId: string; text: string }[] = [];
  tx(d.db, () => {
    for (const a of players) {
      const passive = passiveOf(d.db, worldId, a, 'Perception') ?? 10;
      const fresh = pool.map((r) => one<RRow>(d.db, 'SELECT * FROM rumours WHERE id = ?', r.id)!).filter((r) => !hasHeard(r, a) && passive >= (r.dc ?? 99));
      const pick = [...fresh.filter((r) => r.about === a), ...fresh.filter((r) => r.about !== a)].slice(0, OVERHEAR_MAX);
      for (const r of pick) {
        run(d.db, 'UPDATE rumours SET heard = ?, updated_at = ? WHERE id = ?', JSON.stringify([...heardOf(r), a]), now(), r.id);
        out.push({ accountId: a, rumourId: r.id, text: r.text });
      }
    }
  });
  if (!out.length) return out;
  for (const a of new Set(out.map((x) => x.accountId))) {
    d.hub.emit(worldId, 'rumour-overheard', { town, rumours: out.filter((x) => x.accountId === a).map((x) => ({ id: x.rumourId, text: x.text })) }, gmAnd(a));
    d.hub.emit(worldId, 'rumours', {}, gmAnd(a));
  }
  d.hub.emit(worldId, 'rumours', {}, gmAnd());
  return out;
}
/** Overhear once per new place: the party's place changed since we last looked. */
function arrivedAt(d: Pick<Deps, 'db' | 'hub'>, worldId: string, place: string) {
  const p = place.trim();
  if (!p) return;
  const last = one<{ last_place: string }>(d.db, 'SELECT last_place FROM rumours_place WHERE world_id = ?', worldId)?.last_place ?? '';
  if (last.toLowerCase() === p.toLowerCase()) return;
  run(d.db, 'INSERT INTO rumours_place (world_id, last_place) VALUES (?, ?) ON CONFLICT (world_id) DO UPDATE SET last_place = excluded.last_place', worldId, p);
  overhear(d, worldId, p);
}

// Arrivals: a travel change of place, or the shops' "Party is here" (the `arrived` hook). Once per app (database).
const listening = new WeakSet<object>();
function listenForArrivals(d: Pick<Deps, 'db' | 'hub'>) {
  if (listening.has(d.db)) return;
  listening.add(d.db);
  const soon = (w: string, place: () => string) => setImmediate(() => { try { arrivedAt(d, w, place()); } catch (e: any) { console.error('rumours: overhear failed', e?.message ?? e); } });
  addHookRunner(d.db, { arrived: (w, town) => { if (town) soon(w, () => town.name); } });
  d.hub.tap((w: string, type: string) => { if (type === 'travel') soon(w, () => here(d.db, w)); });
}

/** Turn the mill: a suggestion per circulating rumour (the GM approves). Replaces suggestions still waiting. */
export function turnMill(d: Pick<Deps, 'db' | 'hub'>, worldId: string): number {
  const towns = [...new Set(all<{ town: string }>(d.db, "SELECT DISTINCT town FROM rumours WHERE world_id = ? AND town != ''", worldId).map((x) => x.town))];
  let n = 0;
  tx(d.db, () => {
    run(d.db, "DELETE FROM rumours_mill WHERE world_id = ? AND status = 'waiting'", worldId);
    for (const r of all<RRow>(d.db, "SELECT * FROM rumours WHERE world_id = ? AND status = 'circulating'", worldId)) {
      const sum = randomInt(1, 7) + randomInt(1, 7);
      const change = millChange(sum);
      if (change === 'stays') continue;
      const others = towns.filter((t) => t.toLowerCase() !== r.town.toLowerCase());
      const town = change === 'spreads' ? (others.length ? others[randomInt(0, others.length)] : '') : '';
      if (change === 'spreads' && !town) continue;
      run(d.db, 'INSERT INTO rumours_mill (id, world_id, rumour_id, roll, change, town, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', newId('rml_'), worldId, r.id, sum, change, town, now());
      n++;
    }
  });
  d.hub.emit(worldId, 'rumours', {}, gmAnd());
  return n;
}

/** The broadsheet's first draft from what the party could know: circulating rumours they heard, posted jobs, the weather. */
function draftSheet(db: DB, w: string): string {
  const out: string[] = [];
  try { const s = weatherNow(db, w); if (s) out.push(`## Weather\n\n${s.label} over ${s.region}.`); } catch { /* no weather */ }
  const heard = all<RRow>(db, "SELECT * FROM rumours WHERE world_id = ? AND status = 'circulating' ORDER BY updated_at DESC LIMIT 40", w).filter((r) => heardOf(r).length).slice(0, 6);
  if (heard.length) out.push(`## Word on the street\n\n${heard.map((r) => `- ${r.town ? `**${r.town}:** ` : ''}${r.text}`).join('\n')}`);
  try {
    const jobs = all<{ title: string; place_label: string }>(db, "SELECT title, place_label FROM quests_quests WHERE world_id = ? AND visibility = 'party' AND status = 'posted' ORDER BY updated_at DESC LIMIT 6", w);
    if (jobs.length) out.push(`## Help wanted\n\n${jobs.map((j) => `- ${j.title}${j.place_label ? ` (${j.place_label})` : ''}`).join('\n')}`);
  } catch { /* no quests */ }
  return out.join('\n\n') || 'Nothing to report. Quiet times.';
}

// Downtime: a day asking around where the party is hears one rumour.
addDowntimeLink({
  kind: 'rumours',
  activities: () => [{
    id: 'gather-rumours', name: 'Gather rumours', tier: 'common', days: 1, hoursPerDay: 8, repeatable: true,
    summary: 'Spend a day in taverns, markets and doorways, listening. You hear one rumour going round where the party is (true or not).',
    reward: { ...NO_REWARD, text: 'Hear a rumour' }, link: { kind: 'rumours' }, tags: ['social'], group: false, events: [], eventChance: null,
  }],
  onComplete(d, worldId, task) {
    const r = gatherFor(d, worldId, task.account_id, here(d.db, worldId));
    return r ? `Heard: "${r.text}"` : 'Nobody had anything new to say';
  },
});

offerStoryLinks('rumours', { addRumour });

const feature: Feature = {
  id: 'rumours',
  schema,
  worldMount: 'rumours',
  worldRoutes: (d: Deps) => {
    const { db } = d;
    const r = Router();
    listenForArrivals(d);
    const W = (res: any) => ctx(res).world.id;
    const V = (res: any) => ctx(res).viewer;
    const changed = (w: string) => d.hub.emit(w, 'rumours', {}, everyone);
    const nameOf = (w: string) => (aid: string) => {
      const m = one<{ character_name: string | null; display_name: string }>(db, 'SELECT m.character_name, a.display_name FROM members m JOIN accounts a ON a.id = m.account_id WHERE m.world_id = ? AND m.account_id = ?', w, aid);
      return m?.character_name || m?.display_name || 'Someone';
    };
    const row = (res: any, rid: string) => {
      const x = one<RRow>(db, 'SELECT * FROM rumours WHERE id = ? AND world_id = ?', rid, W(res));
      if (!x || !canSee(V(res), x)) throw new HttpError(404, 'No such rumour');
      return x;
    };
    const sheetRow = (res: any, sid: string) => {
      const x = one<any>(db, 'SELECT * FROM rumours_sheets WHERE id = ? AND world_id = ?', sid, W(res));
      if (!x || (V(res).role !== 'gm' && x.status !== 'published')) throw new HttpError(404, 'No such broadsheet');
      return x;
    };
    const sheetOut = (x: any) => ({ id: x.id, number: x.number, title: x.title, body: x.body, status: x.status, publishedAt: x.published_at });

    r.get('/', requirePlayerOrGM, (_req, res) => {
      const w = W(res);
      const v = V(res);
      const rs = all<RRow>(db, "SELECT * FROM rumours WHERE world_id = ? ORDER BY CASE status WHEN 'circulating' THEN 0 WHEN 'draft' THEN 1 ELSE 2 END, updated_at DESC", w).filter((x) => canSee(v, x));
      res.json({
        here: here(db, w), towns: [...new Set(all<{ town: string }>(db, "SELECT DISTINCT town FROM rumours WHERE world_id = ? AND town != ''", w).map((x) => x.town))].sort(),
        rumours: rs.map((x) => rumourOut(x, v, nameOf(w))),
        ...(v.role === 'gm' ? { waiting: one<{ n: number }>(db, "SELECT COUNT(*) AS n FROM rumours_mill WHERE world_id = ? AND status = 'waiting'", w)!.n } : {}),
      });
    });

    r.post('/r', requireGM, (req, res) => {
      const b = req.body ?? {};
      const rid = addRumour(d, W(res), { text: b.text, truth: b.truth, truthNote: b.truthNote, town: b.town, source: b.source, about: b.about || null, status: b.status, origin: 'gm', dc: b.dc });
      changed(W(res));
      res.status(201).json(rumourOut(row(res, rid), V(res), nameOf(W(res))));
    });

    r.patch('/r/:id', requireGM, (req, res) => {
      const w = W(res);
      const x = row(res, String(req.params.id));
      const b = req.body ?? {};
      if (b.truth !== undefined && !(TRUTHS as readonly string[]).includes(b.truth)) throw new HttpError(400, 'truth must be true, partial or false');
      if (b.status !== undefined && !(STATUSES as readonly string[]).includes(b.status)) throw new HttpError(400, `status must be one of ${STATUSES.join(', ')}`);
      if (b.about && !one(db, 'SELECT 1 FROM members WHERE world_id = ? AND account_id = ?', w, b.about)) throw new HttpError(400, 'about must be a member of this world');
      const text = b.text === undefined ? x.text : str(b.text, 'text', { max: 600 }).trim();
      if (!text) throw new HttpError(400, 'text cannot be empty');
      const dc = b.dc === undefined ? x.dc : dcIn(b.dc);
      run(db, 'UPDATE rumours SET text = ?, truth = ?, truth_note = ?, town = ?, source = ?, about = ?, status = ?, dc = ?, updated_at = ? WHERE id = ?',
        text, b.truth ?? x.truth, b.truthNote === undefined ? x.truth_note : String(b.truthNote).slice(0, 1000), b.town === undefined ? x.town : String(b.town).slice(0, 120),
        b.source === undefined ? x.source : String(b.source).slice(0, 120), b.about === undefined ? x.about : b.about || null, b.status ?? x.status, dc, now(), x.id);
      changed(w);
      res.json(rumourOut(row(res, x.id), V(res), nameOf(w)));
    });

    r.delete('/r/:id', requireGM, (req, res) => {
      const x = row(res, String(req.params.id));
      run(db, 'DELETE FROM rumours WHERE id = ?', x.id);
      changed(W(res));
      res.json({ ok: true });
    });

    r.post('/r/:id/tell', requireGM, (req, res) => {
      const w = W(res);
      const x = row(res, String(req.params.id));
      const to = String(req.body?.to ?? 'party');
      if (to !== 'party' && !one(db, 'SELECT 1 FROM members WHERE world_id = ? AND account_id = ?', w, to)) throw new HttpError(400, 'to must be party or a member of this world');
      const heard = [...new Set([...heardOf(x), to])];
      run(db, "UPDATE rumours SET heard = ?, status = CASE status WHEN 'draft' THEN 'circulating' ELSE status END, updated_at = ? WHERE id = ?", JSON.stringify(heard), now(), x.id);
      changed(w);
      res.json(rumourOut(row(res, x.id), V(res), nameOf(w)));
    });

    r.post('/r/:id/quest', requireGM, (req, res) => {
      const w = W(res);
      const x = row(res, String(req.params.id));
      if (x.quest_id && one(db, 'SELECT 1 FROM quests_quests WHERE id = ?', x.quest_id)) throw new HttpError(409, 'This rumour is already in the quest log');
      const title = x.text.length > 70 ? `${x.text.slice(0, 67).trim()}…` : x.text;
      const qid = storyLink(d, w, 'createQuest')(d, w, { title, summary: `A rumour${x.town ? ` in ${x.town}` : ''}${x.source ? `, from ${x.source}` : ''}: "${x.text}"`, placeLabel: x.town, status: 'rumoured', source: 'rumours', gmNotes: x.truth === 'true' ? '' : `The rumour is ${x.truth === 'false' ? 'false' : 'only half true'}. ${x.truth_note}`.trim() }, V(res).accountId);
      run(db, 'UPDATE rumours SET quest_id = ?, updated_at = ? WHERE id = ?', qid, now(), x.id);
      changed(w);
      res.json({ questId: qid, rumour: rumourOut(row(res, x.id), V(res), nameOf(w)) });
    });

    r.post('/seed', requireGM, (req, res) => {
      const w = W(res);
      const count = Math.max(1, Math.min(10, Math.round(Number(req.body?.count ?? 3)) || 3));
      const town = str(req.body?.town, 'town', { max: 120, optional: true }) || here(db, w);
      const ids: string[] = [];
      for (let i = 0; i < count; i++) {
        let text = '';
        try { text = rollTableByName(db, w, 'Rumour seed')?.text ?? ''; } catch { /* no tables */ }
        if (!text) throw new HttpError(409, 'There is no "Rumour seed" table. Add the starter tables on the Tables page, or make your own.');
        ids.push(addRumour(d, w, { text, truth: truthRoll(), town, status: 'draft', origin: 'seed' }));
      }
      changed(w);
      res.json({ added: ids.length, rumours: ids.map((i) => rumourOut(row(res, i), V(res), nameOf(w))) });
    });

    r.post('/gather', requirePlayerOrGM, (req, res) => {
      const w = W(res);
      const v = V(res);
      if (v.role === 'gm') throw new HttpError(400, 'Players gather rumours; the GM tells them with /r/:id/tell');
      const town = str(req.body?.town, 'town', { max: 120, optional: true }) || here(db, w);
      const got = gatherFor(d, w, v.accountId, town);
      res.json({ heard: got ? rumourOut(got, v, nameOf(w)) : null, town });
    });

    r.get('/mill', requireGM, (_req, res) => {
      const w = W(res);
      res.json(all<any>(db, "SELECT m.*, r.text, r.town AS from_town FROM rumours_mill m JOIN rumours r ON r.id = m.rumour_id WHERE m.world_id = ? AND m.status = 'waiting' ORDER BY m.created_at", w)
        .map((m) => ({ id: m.id, rumourId: m.rumour_id, text: m.text, from: m.from_town, roll: m.roll, change: m.change, town: m.town })));
    });

    r.post('/mill', requireGM, (_req, res) => res.json({ suggestions: turnMill(d, W(res)) }));

    r.post('/mill/:id', requireGM, (req, res) => {
      const w = W(res);
      const m = one<any>(db, "SELECT * FROM rumours_mill WHERE id = ? AND world_id = ? AND status = 'waiting'", String(req.params.id), w);
      if (!m) throw new HttpError(404, 'No such suggestion');
      const yes = req.body?.approve === true;
      tx(db, () => {
        run(db, 'UPDATE rumours_mill SET status = ? WHERE id = ?', yes ? 'approved' : 'refused', m.id);
        if (!yes) return;
        const x = one<RRow>(db, 'SELECT * FROM rumours WHERE id = ?', m.rumour_id);
        if (!x) return;
        if (m.change === 'dies') run(db, "UPDATE rumours SET status = 'spent', updated_at = ? WHERE id = ?", now(), x.id);
        else if (m.change === 'spreads' && m.town) addRumour(d, w, { text: x.text, truth: x.truth, truthNote: x.truth_note, town: m.town, source: `travellers from ${x.town || 'elsewhere'}`, about: x.about, origin: 'mill' });
        else if (m.change === 'grows') run(db, 'UPDATE rumours SET text = ?, updated_at = ? WHERE id = ?', `${x.text} (and they say it is worse than that)`.slice(0, 600), now(), x.id);
      });
      changed(w);
      res.json({ ok: true });
    });

    r.post('/overhear', requireGM, (req, res) => {
      const w = W(res);
      const town = str(req.body?.town, 'town', { max: 120, optional: true }) || here(db, w);
      if (!town) throw new HttpError(400, 'Say which town (the party has no place set)');
      const heard = overhear(d, w, town);
      const nm = nameOf(w);
      res.json({ town, heard: heard.map((x) => ({ who: nm(x.accountId), accountId: x.accountId, rumourId: x.rumourId, text: x.text })) });
    });

    r.get('/sheets', requirePlayerOrGM, (_req, res) => {
      const gm = V(res).role === 'gm';
      res.json(all<any>(db, `SELECT * FROM rumours_sheets WHERE world_id = ? ${gm ? '' : "AND status = 'published'"} ORDER BY number DESC LIMIT 50`, W(res)).map(sheetOut));
    });

    r.post('/sheets', requireGM, (req, res) => {
      const w = W(res);
      const number = one<{ n: number }>(db, 'SELECT COALESCE(MAX(number), 0) + 1 AS n FROM rumours_sheets WHERE world_id = ?', w)!.n;
      const body = str(req.body?.body, 'body', { max: 20_000, optional: true }) || draftSheet(db, w);
      const sid = newId('rsh_');
      run(db, 'INSERT INTO rumours_sheets (id, world_id, number, title, body, created_at) VALUES (?, ?, ?, ?, ?, ?)', sid, w, number, str(req.body?.title, 'title', { max: 120, optional: true }) || `The Broadsheet, issue ${number}`, body, now());
      d.hub.emit(w, 'rumours', {}, gmAnd());
      res.status(201).json(sheetOut(sheetRow(res, sid)));
    });

    r.patch('/sheets/:id', requireGM, (req, res) => {
      const x = sheetRow(res, String(req.params.id));
      run(db, 'UPDATE rumours_sheets SET title = ?, body = ? WHERE id = ?', req.body?.title === undefined ? x.title : str(req.body.title, 'title', { max: 120 }), req.body?.body === undefined ? x.body : str(req.body.body, 'body', { max: 20_000 }), x.id);
      d.hub.emit(W(res), 'rumours', {}, x.status === 'published' ? everyone : gmAnd());
      res.json(sheetOut(sheetRow(res, x.id)));
    });

    r.post('/sheets/:id/publish', requireGM, (req, res) => {
      const w = W(res);
      const x = sheetRow(res, String(req.params.id));
      // The leak judge: a run of words shared with GM-only text stops it, unless the GM says it is fine.
      const verdict = leakCheck(db, w, `${x.title}\n${x.body}`);
      if (verdict.blocked && req.body?.force !== true) return res.status(409).json({ error: 'This broadsheet repeats words from GM-only text. Change it, or publish anyway.', match: verdict.match ?? '' });
      run(db, "UPDATE rumours_sheets SET status = 'published', published_at = ? WHERE id = ?", now(), x.id);
      changed(w);
      res.json(sheetOut(sheetRow(res, x.id)));
    });

    r.delete('/sheets/:id', requireGM, (req, res) => {
      const x = sheetRow(res, String(req.params.id));
      run(db, 'DELETE FROM rumours_sheets WHERE id = ?', x.id);
      changed(W(res));
      res.json({ ok: true });
    });

    return r;
  },
  migrate(db) {
    const cols = (db.prepare('PRAGMA table_info(rumours)').all() as { name: string }[]).map((c) => c.name);
    if (cols.length && !cols.includes('dc')) db.exec('ALTER TABLE rumours ADD COLUMN dc INTEGER');
  },
  // After a session closes, the mill turns (the GM approves each change on the Rumours page).
  start: (d: Deps) => {
    const off = d.hub.tap((w: string, type: string) => {
      if (type !== 'session-closed') return;
      try { if (one(d.db, "SELECT 1 FROM rumours WHERE world_id = ? AND status = 'circulating'", w)) turnMill(d, w); } catch (e: any) { console.error('rumours: mill failed', e?.message ?? e); }
    });
    return typeof off === 'function' ? off : () => {};
  },
  mcpTools: [
    { name: 'list_rumours', description: 'Rumours going round (town, who spreads it, who it is about). The GM also sees whether each is true, half true or false and what is really going on; a player sees only the rumours they heard, never whether they are true.', props: {}, call: () => ({ method: 'GET', path: '/rumours' }) },
    { name: 'make_rumour', write: true, gmOnly: true, description: 'GM: add a rumour. truth: true, partial or false; truthNote says what is really going on (GM only). town is where it goes round; about is a player\'s account id when it is aimed at their character. status draft keeps it from being heard yet. dc (1-30): players whose passive Perception meets it overhear it when the party arrives in its town; leave it out for rumours heard only by asking around.', props: { text: { type: 'string' }, truth: { type: 'string', enum: [...TRUTHS] }, truthNote: { type: 'string' }, town: { type: 'string' }, source: { type: 'string' }, about: { type: 'string' }, status: { type: 'string', enum: ['draft', 'circulating'] }, dc: { type: 'integer' } }, required: ['text'], call: (a) => ({ method: 'POST', path: '/rumours/r', body: a }) },
  ],
};

export default feature;
