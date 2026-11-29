// Custom blocks: a few steps saved under a name to drop into any event or encounter, like "build your own block" in
// block coding. A block is a small script (start + steps, the same shape the encounter engine plays); dropping it in
// copies its steps into the event with fresh ids and links the answer or outcome to its start. Links inside the
// block are kept; a block's loose ends simply end. Built-in blocks ship with the app; the GM's own (and the
// assistant's) live per world in encounter_blocks.
import { HttpError, now, id as newId, str } from '../../core/util.ts';
import { type DB, all, one, run } from '../../core/db.ts';
import { KINDS, parseScript, type EncounterKind, type Script } from './script.ts';

export const BLOCK_LIMITS = { nodes: 15, perWorld: 200 };
export type BlockKind = EncounterKind | 'any';

export interface EventBlock { id: string; name: string; note: string; kind: BlockKind; script: Script; builtin: boolean; updatedAt: string | null }

export const blockSchema = `
CREATE TABLE IF NOT EXISTS encounter_blocks (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'any',
  script TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS encounter_blocks_world ON encounter_blocks (world_id, name);
`;

const B = (id: string, name: string, note: string, kind: BlockKind, script: any): EventBlock => ({ id: `builtin-block:${id}`, name, note, kind, script: parseScript(script), builtin: true, updatedAt: null });

/** Ready-made blocks: the moves events use again and again. */
export const BUILTIN_BLOCKS: EventBlock[] = [
  B('chase', 'Chase', 'An Athletics check to catch someone; caught or got away.', 'any', { start: 'chase', nodes: [
    { id: 'chase', text: 'They bolt. You go after them through the crowd.', game: { kind: 'check', skill: 'Athletics', dc: 10, dcMax: 14, win: 'caught', lose: 'got-away' }, options: [] },
    { id: 'caught', text: 'You catch them by the collar.', options: [{ label: 'Let them go with a warning', next: null }, { label: 'Hand them to the watch', next: null, effects: [{ kind: 'gmnote', text: 'Handed a runaway to the watch' }] }] },
    { id: 'got-away', text: 'They vanish around a corner.', options: [{ label: 'Give up', next: null }] },
  ] }),
  B('haggle', 'Haggle', 'A Persuasion check for a better price.', 'any', { start: 'haggle', nodes: [
    { id: 'haggle', text: '"That is my best price," they say, not quite meaning it.', game: { kind: 'check', skill: 'Persuasion', dc: 11, dcMax: 15, win: 'deal', lose: 'no-deal' }, options: [{ label: 'Pay the asking price', next: null, effects: [{ kind: 'pay', cp: 20 }] }] },
    { id: 'deal', text: 'They sigh and knock the price down.', options: [{ label: 'Pay the lower price', next: null, effects: [{ kind: 'pay', cp: 10 }] }, { label: 'Walk away anyway', next: null }] },
    { id: 'no-deal', text: 'They fold their arms. The price stands.', options: [{ label: 'Pay it', next: null, effects: [{ kind: 'pay', cp: 20 }] }, { label: 'Walk away', next: null }] },
  ] }),
  B('spot', 'Spot something', 'A Perception check: notice it or miss it.', 'any', { start: 'spot', nodes: [
    { id: 'spot', text: 'Something here is not quite right.', game: { kind: 'check', skill: 'Perception', dc: 10, dcMax: 14, win: 'noticed', lose: 'missed' }, options: [] },
    { id: 'noticed', text: 'You notice it just in time.', options: [{ label: 'Take a closer look', next: null }] },
    { id: 'missed', text: 'Nothing seems out of place.', options: [{ label: 'Carry on', next: null }] },
  ] }),
  B('dodge', 'Quick dodge', 'A timed Dexterity save: 15 seconds or it fails.', 'event', { start: 'dodge', nodes: [
    { id: 'dodge', text: 'Something comes crashing down towards you!', game: { kind: 'check', skill: 'Dexterity save', dc: 11, dcMax: 14, win: 'dodged', lose: 'hit' }, options: [], timer: { secs: 15, fallback: -1 } },
    { id: 'dodged', text: 'You throw yourself clear.', options: [{ label: 'Dust yourself off', next: null }] },
    { id: 'hit', text: 'It clips you on the way down.', options: [{ label: 'Grit your teeth', next: null, effects: [{ kind: 'gmnote', text: 'Took a knock (GM: a little damage)' }] }] },
  ] }),
];

interface Row { id: string; world_id: string; name: string; note: string; kind: string; script: string; created_by: string; created_at: string; updated_at: string }
const view = (r: Row): EventBlock => ({ id: r.id, name: r.name, note: r.note, kind: (r.kind as BlockKind), script: JSON.parse(r.script), builtin: false, updatedAt: r.updated_at });

/** A block from a request: a name, a short note, which events it fits, and its steps. Throws 400. */
export function parseBlock(b: any): { name: string; note: string; kind: BlockKind; script: Script } {
  const name = str(b?.name, 'name', { max: 60 }).trim();
  if (!name) throw new HttpError(400, 'Give the block a name');
  const note = typeof b?.note === 'string' ? b.note.trim().slice(0, 200) : '';
  const kind: BlockKind = b?.kind === 'any' || b?.kind === undefined || b?.kind === null ? 'any' : (KINDS as readonly string[]).includes(b.kind) ? b.kind : (() => { throw new HttpError(400, 'kind must be any, npc or event'); })();
  const script = parseScript(b?.script);
  if (script.nodes.length > BLOCK_LIMITS.nodes) throw new HttpError(400, `A block can have at most ${BLOCK_LIMITS.nodes} steps`);
  return { name, note, kind, script };
}

export const listBlocks = (db: DB, w: string, kind?: EncounterKind | null): EventBlock[] => {
  const own = all<Row>(db, 'SELECT * FROM encounter_blocks WHERE world_id = ? ORDER BY name COLLATE NOCASE', w).map(view);
  const fits = (b: EventBlock) => !kind || b.kind === 'any' || b.kind === kind;
  return [...own, ...BUILTIN_BLOCKS].filter(fits);
};

export function createBlock(db: DB, w: string, by: string, b: any): EventBlock {
  const p = parseBlock(b);
  if (one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM encounter_blocks WHERE world_id = ?', w)!.n >= BLOCK_LIMITS.perWorld) throw new HttpError(409, `A world can keep at most ${BLOCK_LIMITS.perWorld} blocks`);
  const row: Row = { id: newId('blk_'), world_id: w, name: p.name, note: p.note, kind: p.kind, script: JSON.stringify(p.script), created_by: by, created_at: now(), updated_at: now() };
  run(db, 'INSERT INTO encounter_blocks (id, world_id, name, note, kind, script, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', row.id, row.world_id, row.name, row.note, row.kind, row.script, row.created_by, row.created_at, row.updated_at);
  return view(row);
}

export function updateBlock(db: DB, w: string, id: string, b: any): EventBlock {
  if (id.startsWith('builtin-block:')) throw new HttpError(400, 'A built-in block cannot be changed; save a copy instead');
  const old = one<Row>(db, 'SELECT * FROM encounter_blocks WHERE id = ? AND world_id = ?', id, w);
  if (!old) throw new HttpError(404, 'Block not found');
  const p = parseBlock({ name: old.name, note: old.note, kind: old.kind, script: JSON.parse(old.script), ...b });
  run(db, 'UPDATE encounter_blocks SET name = ?, note = ?, kind = ?, script = ?, updated_at = ? WHERE id = ?', p.name, p.note, p.kind, JSON.stringify(p.script), now(), id);
  return view(one<Row>(db, 'SELECT * FROM encounter_blocks WHERE id = ?', id)!);
}

export function deleteBlock(db: DB, w: string, id: string): void {
  if (!run(db, 'DELETE FROM encounter_blocks WHERE id = ? AND world_id = ?', id, w)) throw new HttpError(404, 'Block not found');
}

/**
 * Drop a block's steps into a script: every step gets a fresh id (the block's id with a number if taken), links
 * inside the block follow, and the new start's id comes back so the caller can link to it. Used by the server for the
 * assistant (and kept in step with the web's copy in features/encounters/Blocks.tsx).
 */
export function insertBlock(s: Script, block: Script): { script: Script; start: string } {
  const taken = new Set(s.nodes.map((n) => n.id));
  const ren = new Map<string, string>();
  for (const n of block.nodes) {
    let id = n.id, k = 2;
    while (taken.has(id)) id = `${n.id}-${k++}`.slice(0, 40);
    taken.add(id);
    ren.set(n.id, id);
  }
  const to = (x: string | null) => (x && ren.has(x) ? ren.get(x)! : null);
  const copied = block.nodes.map((n) => ({ ...structuredClone(n), id: ren.get(n.id)!, options: n.options.map((o) => ({ ...structuredClone(o), next: to(o.next) })), game: n.game && { ...n.game, win: to(n.game.win)!, lose: to(n.game.lose)! } }));
  return { script: { start: s.start, nodes: [...s.nodes, ...copied] }, start: ren.get(block.start)! };
}
