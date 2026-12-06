// The crew: everyone travelling with the party who is not a player. Pets, companions (NPCs who travel with the party),
// mounts and other NPCs, each with an owner (a player, or the party as a whole), and optional HP, AC and a short note.
// Together with the players they make the Crew page: the Players area's home for the GM, and a page every player sees.
//
// Nothing here is secret: players see every row, so there is no GM note. The GM adds, changes and removes rows; players
// only read. Live event `crew` (everyone) on any change; clients refetch.
import { Router } from 'express';
import type { Feature } from '../types.ts';
import type { Deps } from '../../app.ts';
import { all, one, run } from '../../core/db.ts';
import { requireGM, requirePlayerOrGM } from '../../core/auth.ts';
import { everyone } from '../../core/events.ts';
import { HttpError, id as newId, int, now, str } from '../../core/util.ts';
import { ctx } from '../../routes/_shared.ts';

const schema = `
CREATE TABLE IF NOT EXISTS crew_members (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  owner TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  hp INTEGER, max_hp INTEGER, ac INTEGER,
  pos INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS crew_members_world ON crew_members (world_id, pos);
`;

export const KINDS = ['pet', 'companion', 'mount', 'npc'] as const;
const MAX = 200;

interface Row { id: string; kind: string; name: string; owner: string; note: string; hp: number | null; max_hp: number | null; ac: number | null; pos: number; updated_at: string }
const out = (r: Row) => ({ id: r.id, kind: r.kind, name: r.name, owner: r.owner || 'party', note: r.note, hp: r.hp, maxHp: r.max_hp, ac: r.ac, pos: r.pos, updatedAt: r.updated_at });

const feature: Feature = {
  id: 'crew',
  schema,
  worldMount: 'crew',
  worldRoutes: (d: Deps) => {
    const { db } = d;
    const r = Router();
    const W = (res: any) => ctx(res).world.id;
    const kindOf = (v: unknown) => {
      const k = str(v, 'kind', { max: 20 });
      if (!(KINDS as readonly string[]).includes(k)) throw new HttpError(400, `kind must be one of ${KINDS.join(', ')}`);
      return k;
    };
    /** '' is the party; anything else must be a player in this world. */
    const ownerOf = (res: any, v: unknown) => {
      const o = str(v ?? 'party', 'owner', { max: 64 });
      if (!o || o === 'party') return '';
      if (!one(db, "SELECT 1 FROM members WHERE world_id = ? AND account_id = ? AND role = 'player'", W(res), o)) throw new HttpError(400, 'owner must be a player in this world, or the party');
      return o;
    };
    const nameOf = (v: unknown) => { const n = str(v, 'name', { max: 80 }).trim(); if (!n) throw new HttpError(400, 'name is required'); return n; };
    const stat = (v: unknown, field: string, max: number) => (v === null || v === '' ? null : int(v, field, { min: 0, max, optional: true }));
    const changed = (res: any) => d.hub.emit(W(res), 'crew', {}, everyone);

    r.get('/', requirePlayerOrGM, (_req, res) => {
      res.json({ kinds: KINDS, crew: all<Row>(db, 'SELECT * FROM crew_members WHERE world_id = ? ORDER BY pos, created_at', W(res)).map(out) });
    });

    r.post('/', requireGM, (req, res) => {
      const b = req.body ?? {};
      const kind = kindOf(b.kind);
      const name = nameOf(b.name);
      const owner = ownerOf(res, b.owner);
      const count = one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM crew_members WHERE world_id = ?', W(res))!.n;
      if (count >= MAX) throw new HttpError(400, `A crew holds at most ${MAX}`);
      const maxHp = stat(b.maxHp, 'maxHp', 100000);
      const hp = b.hp === undefined ? maxHp : stat(b.hp, 'hp', 100000);
      const row = { id: newId('crw_'), at: now() };
      run(db, 'INSERT INTO crew_members (id, world_id, kind, name, owner, note, hp, max_hp, ac, pos, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        row.id, W(res), kind, name, owner, str(b.note, 'note', { max: 400, optional: true }).trim(), hp, maxHp, stat(b.ac, 'ac', 100), count, row.at, row.at);
      changed(res);
      res.status(201).json(out(one<Row>(db, 'SELECT * FROM crew_members WHERE id = ?', row.id)!));
    });

    r.patch('/:id', requireGM, (req, res) => {
      const cur = one<Row>(db, 'SELECT * FROM crew_members WHERE id = ? AND world_id = ?', String(req.params.id), W(res));
      if (!cur) throw new HttpError(404, 'Not in the crew');
      const b = req.body ?? {};
      const next = {
        kind: b.kind === undefined ? cur.kind : kindOf(b.kind),
        name: b.name === undefined ? cur.name : nameOf(b.name),
        owner: b.owner === undefined ? cur.owner : ownerOf(res, b.owner),
        note: b.note === undefined ? cur.note : str(b.note, 'note', { max: 400, optional: true }).trim(),
        hp: b.hp === undefined ? cur.hp : stat(b.hp, 'hp', 100000),
        max_hp: b.maxHp === undefined ? cur.max_hp : stat(b.maxHp, 'maxHp', 100000),
        ac: b.ac === undefined ? cur.ac : stat(b.ac, 'ac', 100),
      };
      run(db, 'UPDATE crew_members SET kind = ?, name = ?, owner = ?, note = ?, hp = ?, max_hp = ?, ac = ?, updated_at = ? WHERE id = ?',
        next.kind, next.name, next.owner, next.note, next.hp, next.max_hp, next.ac, now(), cur.id);
      changed(res);
      res.json(out(one<Row>(db, 'SELECT * FROM crew_members WHERE id = ?', cur.id)!));
    });

    r.delete('/:id', requireGM, (req, res) => {
      const n = run(db, 'DELETE FROM crew_members WHERE id = ? AND world_id = ?', String(req.params.id), W(res));
      if (!n) throw new HttpError(404, 'Not in the crew');
      changed(res);
      res.json({ ok: true });
    });
    return r;
  },
  mcpTools: [
    { name: 'list_crew', description: 'List the party\'s crew besides the players: pets, companions, mounts and NPCs travelling with them, each with its owner, HP, AC and a note.', props: {}, call: () => ({ method: 'GET', path: '/crew' }) },
    { name: 'add_crew_member', write: true, description: 'Add a pet, companion, mount or NPC to the party\'s crew. owner is a player account id, or "party".', props: { kind: { type: 'string', enum: [...KINDS] }, name: { type: 'string' }, owner: { type: 'string' }, maxHp: { type: 'integer' }, ac: { type: 'integer' }, note: { type: 'string' } }, required: ['kind', 'name'], call: (a) => ({ method: 'POST', path: '/crew', body: a }) },
  ],
};
export default feature;
