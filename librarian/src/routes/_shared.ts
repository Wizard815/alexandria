import type { Request, Response } from 'express';
import type { WorldCtx } from '../core/auth.ts';
import { type DB, all } from '../core/db.ts';
import { DEFAULT_SETTINGS, type Viewer, type WorldSettings } from '../core/policy.ts';
import { parseJson } from '../core/util.ts';

export const ctx = (res: Response) => res.locals.w as WorldCtx;
export const isGM = (res: Response) => ctx(res).viewer.role === 'gm';
export const me = (res: Response) => ctx(res).viewer.accountId;

/**
 * Who a read is answered for. A GM who adds ?view=players gets exactly what a player gets: the screen lying on the table is
 * seen by the players, so it asks for their copy instead of trusting the page to hide things. `keepAccount` keeps the GM's
 * account id (for a signed picture address) while still dropping the role; otherwise the id goes too, so nothing the GM
 * authored or owns ("only me" marks, the GM's own combatant) can match. Anyone else always gets their own view.
 */
export function readerFor(req: Request, res: Response, keepAccount = false): Viewer {
  const v = ctx(res).viewer;
  if (v.role !== 'gm' || req.query.view !== 'players') return v;
  return { accountId: keepAccount ? v.accountId : '', role: 'player' };
}

export function settings(res: Response): WorldSettings {
  return { ...DEFAULT_SETTINGS, ...parseJson(ctx(res).world.settings, {}) };
}

export function memberIds(db: DB, worldId: string, roles: string[] = ['gm', 'player', 'guest']): string[] {
  return all<{ account_id: string; role: string }>(db, 'SELECT account_id, role FROM members WHERE world_id = ?', worldId)
    .filter((m) => roles.includes(m.role))
    .map((m) => m.account_id);
}

/**
 * A member named the way people (and small models) name them: the account id, the character name, the display name or
 * the username, any case. A name two members share matches nobody, so a guess never lands on the wrong purse.
 */
export function memberRef(db: DB, worldId: string, raw: string, roles: string[] = ['gm', 'player', 'guest']): string | null {
  const rows = all<any>(db, 'SELECT m.account_id, m.role, m.character_name, a.display_name, a.username FROM members m JOIN accounts a ON a.id = m.account_id WHERE m.world_id = ?', worldId)
    .filter((m) => roles.includes(m.role));
  const v = String(raw ?? '').trim();
  if (rows.some((m) => m.account_id === v)) return v;
  const k = v.toLowerCase().replace(/^@/, '');
  if (!k) return null;
  const hit = rows.filter((m) => [m.character_name, m.display_name, m.username].some((n) => typeof n === 'string' && n.trim().toLowerCase() === k));
  return hit.length === 1 ? hit[0].account_id : null;
}

/** "Player not found" that says who is there, so the next try (often a model's) can get it right. */
export function noSuchMember(db: DB, worldId: string, raw: string): string {
  const who = all<any>(db, "SELECT m.account_id, m.character_name, a.display_name FROM members m JOIN accounts a ON a.id = m.account_id WHERE m.world_id = ? AND m.role = 'player' ORDER BY m.character_name", worldId)
    .map((m) => `${m.character_name || m.display_name} (${m.account_id})`).slice(0, 30);
  return `Player not found: ${String(raw).slice(0, 60)}.${who.length ? ` Players: ${who.join(', ')}.` : ''}`;
}

export function names(db: DB, worldId: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of all<any>(db, 'SELECT a.id, a.display_name, m.character_name FROM members m JOIN accounts a ON a.id = m.account_id WHERE m.world_id = ?', worldId)) {
    out[m.id] = m.character_name || m.display_name;
  }
  return out;
}
