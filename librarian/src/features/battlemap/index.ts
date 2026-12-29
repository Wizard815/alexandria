// Battle board (a plugin of the Maps addon): where every token stands on the map the table fights on, for Minerva.
// The VTT bridges (Foundry, Roll20, Owlbear Rodeo, Table Link for Arkenforge and real minis) feed it; creature turns
// (features/active/turns.ts) and the read_board tool read it. See board.ts and docs/BATTLE_BOARD.md.
//
//   GET  /battlemap                  every board, the one in use, and where each combatant stands on it (GM)
//   GET  /battlemap/read             the board as text, from one combatant's place (the read_board tool)
//   PUT  /battlemap/links/:combatant {token: "<source>:<board>:<token>" | null}: this combatant is that token
//   POST /battlemap/move             {board, token, x, y}: move a token (in squares) through its VTT
//   /battlemap/grid, /battlemap/pieces  the square or hex grid on Alexandria's own map and its tokens (grid.ts)
import { Router } from 'express';
import type { Deps } from '../../app.ts';
import { requireGM } from '../../core/auth.ts';
import { all, one } from '../../core/db.ts';
import { COMBAT_ORDER } from '../../core/combatView.ts';
import { HttpError, str } from '../../core/util.ts';
import { ctx, settings } from '../../routes/_shared.ts';
import type { Feature } from '../types.ts';
import { GRID_SCHEMA, gridRoutes } from './grid.ts';
import { setBoardReader } from '../../core/grid.ts';
import { BOARD_SCHEMA, allBoards, boardKey, currentBoard, diagonalsOf, feetBetween, ruleFor, matchTokens, moveToken, setLink, sourceLabel, type Board, type BoardToken } from './board.ts';

const W = (res: any) => ctx(res).world.id;

export interface Placed { id: string; name: string; is_pc: boolean; hidden: boolean; hp: number | null; token: BoardToken }

/** The board in use and where each combatant is on it. */
export function placed(d: Deps, worldId: string, s: any): { board: Board | null; list: Placed[]; loose: BoardToken[] } {
  const board = currentBoard(d, worldId, s);
  if (!board) return { board: null, list: [], loose: [] };
  const cs = all<any>(d.db, `SELECT id, name, account_id, is_pc, hidden, hp FROM combatants WHERE world_id = ? ORDER BY ${COMBAT_ORDER}`, worldId);
  const m = matchTokens(d.db, worldId, board, cs.map((c) => ({ id: c.id, name: c.name, account_id: c.account_id, is_pc: !!c.is_pc })));
  const list = cs.filter((c) => m.has(c.id)).map((c) => ({ id: c.id, name: c.name, is_pc: !!c.is_pc, hidden: !!c.hidden, hp: c.hp, token: m.get(c.id)! }));
  const used = new Set(list.map((p) => p.token.id));
  return { board, list, loose: board.tokens.filter((t) => !used.has(t.id)) };
}

const sq = (n: number) => Math.round(n * 10) / 10;

/** The board as lines of text: who stands where, and how far each is from `from` (a combatant id; default: whose turn it is). */
export function describeBoard(d: Deps, worldId: string, s: any, from?: string | null): string {
  const { board, list, loose } = placed(d, worldId, s);
  if (!board) return 'No battle board: no map has tokens on it (a map with a grid in Alexandria, Foundry VTT, Roll20, Owlbear Rodeo or Table Link).';
  const rule = ruleFor(board, s);
  const st = one<any>(d.db, 'SELECT active, turn FROM combat WHERE world_id = ?', worldId);
  const order = all<any>(d.db, `SELECT id FROM combatants WHERE world_id = ? ORDER BY ${COMBAT_ORDER}`, worldId);
  const me = list.find((p) => p.id === from) ?? (st?.active ? list.find((p) => p.id === order[st.turn]?.id) : undefined);
  const out = [`Board: ${board.name} (${sourceLabel(board.source)}), ${board.feet} ft ${board.grid?.startsWith('hex') ? 'hexes' : 'squares'}${board.cols ? `, ${sq(board.cols)} x ${sq(board.rows ?? 0)} ${board.grid?.startsWith('hex') ? 'hex widths' : 'squares'}` : ''}. Distances are straight lines; walls and difficult terrain are not known.`];
  for (const p of list) {
    const far = me && me.id !== p.id ? `, ${feetBetween(me.token, p.token, board.feet, rule)} ft from ${me.name}` : '';
    out.push(`- ${p.name}${p.is_pc ? ' (player character)' : ''}${p.hidden ? ' (hidden from players)' : ''} at (${sq(p.token.x)}, ${sq(p.token.y)})${p.token.w > 1 ? `, ${sq(p.token.w)} cells wide` : ''}${far}`);
  }
  if (loose.length) out.push(`Tokens not in the fight: ${loose.slice(0, 20).map((t) => t.name).join(', ')}`);
  if (!list.length) out.push('No combatant is matched to a token yet (names differ): link them on the Battle board panel or with link_token.');
  return out.join('\n');
}

function worldRoutes(d: Deps) {
  const r = Router();
  // The map grid and its tokens: players read the grid and move their own token, so these come before the GM gate.
  r.use(gridRoutes(d));
  r.use(requireGM);
  r.get('/', (_req, res) => {
    const w = W(res);
    const s = settings(res);
    const { board, list, loose } = placed(d, w, s);
    res.json({
      boards: allBoards(d, w).map((b) => ({ key: boardKey(b), source: b.source, label: sourceLabel(b.source), name: b.name, cols: b.cols, rows: b.rows, feet: b.feet, at: b.at, tokens: b.tokens.length, canMove: b.canMove })),
      pinned: (s as any).battleBoard ?? '',
      current: board ? { key: boardKey(board), name: board.name, label: sourceLabel(board.source), feet: board.feet, cols: board.cols, rows: board.rows, canMove: board.canMove, tokens: board.tokens, grid: board.grid ?? 'square' } : null,
      placed: list.map((p) => ({ combatant: p.id, name: p.name, token: p.token.id, tokenName: p.token.name, x: p.token.x, y: p.token.y })),
      loose: loose.map((t) => ({ id: t.id, name: t.name, key: board ? `${boardKey(board)}:${t.id}` : '' })),
      diagonals: diagonalsOf(s),
    });
  });
  r.get('/read', (req, res) => {
    const from = typeof req.query.combatant === 'string' ? req.query.combatant : null;
    const w = W(res);
    let id = from;
    if (from && !one(d.db, 'SELECT 1 FROM combatants WHERE world_id = ? AND id = ?', w, from)) id = one<any>(d.db, 'SELECT id FROM combatants WHERE world_id = ? AND lower(name) = lower(?)', w, from)?.id ?? null;
    res.json({ text: describeBoard(d, w, settings(res), id) });
  });
  r.put('/links/:combatant', (req, res) => {
    const w = W(res);
    const c = one<any>(d.db, 'SELECT id FROM combatants WHERE world_id = ? AND id = ?', w, req.params.combatant);
    if (!c) throw new HttpError(404, 'No such combatant');
    const key = req.body?.token === null || req.body?.token === '' ? null : str(req.body?.token, 'token', { max: 300 });
    setLink(d.db, w, c.id, key);
    d.hub.emit(w, 'battlemap', { kind: 'links' }, (v) => v.role === 'gm');
    res.json({ ok: true });
  });
  r.post('/move', (req, res) => {
    const w = W(res);
    const b = req.body ?? {};
    const key = str(b.board ?? '', 'board', { max: 200, optional: true }) || '';
    const board = key ? allBoards(d, w).find((x) => boardKey(x) === key) : currentBoard(d, w, settings(res));
    if (!board) throw new HttpError(404, 'No such board');
    const ref = str(b.token, 'token', { max: 120 });
    const t = board.tokens.find((x) => x.id === ref) ?? board.tokens.find((x) => x.name.toLowerCase() === ref.toLowerCase());
    if (!t) throw new HttpError(404, 'No such token on that board');
    const x = Number(b.x), y = Number(b.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new HttpError(400, 'x and y are squares from the top left');
    try { moveToken(d, w, board, t.id, x, y); } catch (e: any) { throw e instanceof HttpError ? e : new HttpError(e?.status ?? 400, e?.message ?? String(e)); }
    d.hub.emit(w, 'battlemap', { kind: 'move' }, (v) => v.role === 'gm');
    res.json({ ok: true, board: boardKey(board), token: t.id, name: t.name, from: { x: t.x, y: t.y }, to: { x, y } });
  });
  return r;
}

// Minerva's creature turns read the fight's board through core/grid.ts, so they never import the battle board.
setBoardReader({
  part: 'battlemap',
  read(d, worldId, s, list) {
    const board = currentBoard(d, worldId, s);
    return board ? { board, matched: matchTokens(d.db, worldId, board, list), rule: ruleFor(board, s) } : null;
  },
  label: sourceLabel,
});

const feature: Feature = {
  id: 'battlemap',
  schema: BOARD_SCHEMA + GRID_SCHEMA,
  settings: {
    // The board in use ("<source>:<board id>"); empty: whichever board's tokens moved last.
    battleBoard: { type: 'string', default: '', max: 200 },
    // How diagonals count: every one 5 ft (5e default), 5-10-5, or a straight line.
    boardDiagonals: { type: 'enum', default: 'five', values: ['five', 'alternate', 'euclid'] },
    // A creature turn card also moves the creature's token (on Approve, or at once with auto). Off: the card only says where.
    boardMoveTokens: { type: 'boolean', default: false },
  },
  worldMount: 'battlemap',
  worldRoutes,
  mcpTools: [
    { name: 'read_board', gmOnly: true, description: 'GM: the battle board, where every combatant stands on the map the table fights on (Foundry VTT, Roll20, Owlbear Rodeo, or Arkenforge/real minis through Table Link) and how far each is, in feet, from one combatant (default: whose turn it is). Use it for "who can the ogre reach?", "is anyone next to the wizard?".', props: { combatant: { type: 'string', description: 'Combatant id or name to measure from (optional)' } }, call: (a) => ({ method: 'GET', path: `/battlemap/read${a.combatant ? `?combatant=${encodeURIComponent(String(a.combatant))}` : ''}` }) },
    { name: 'board_move_token', write: true, description: 'Move a token on the battle board, through its VTT (Foundry VTT, Roll20 with the Mod script, Owlbear Rodeo). x and y are squares from the top left (token center). board is "<source>:<board id>" from read_board (optional: the board in use); token is its id or exact name.', props: { board: { type: 'string' }, token: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' } }, required: ['token', 'x', 'y'], call: (a) => ({ method: 'POST', path: '/battlemap/move', body: { board: a.board, token: a.token, x: a.x, y: a.y } }) },
    { name: 'link_token', write: true, description: 'Say which token on the battle board is which combatant, when their names differ ("the red dragon token is Ember"). token is "<source>:<board id>:<token id>"; empty unlinks.', props: { combatant: { type: 'string' }, token: { type: 'string' } }, required: ['combatant'], call: (a) => ({ method: 'PUT', path: `/battlemap/links/${encodeURIComponent(String(a.combatant ?? ''))}`, body: { token: a.token || null } }) },
  ],
};
export default feature;
