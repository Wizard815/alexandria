// Who in a world may connect an AI app (an MCP client) of their own. The GM always may. Players may only once the GM
// turns on "Players can connect AI apps" (the world setting aiPlayers); off, a player's keys stop working on /mcp,
// no AI key is made when they join, and they cannot approve an app. Their keys still work for calendar sync.
import type { DB } from '../../core/db.ts';
import { one } from '../../core/db.ts';
import { parseJson } from '../../core/util.ts';

export const PLAYERS_OFF = "Your GM has not turned on AI apps for players in this world. Ask them to switch on 'Players can connect AI apps' under Connect an AI.";

export function aiPlayersOn(db: DB, worldId: string): boolean {
  const s = parseJson<Record<string, unknown>>(one<{ settings: string }>(db, 'SELECT settings FROM worlds WHERE id = ?', worldId)?.settings ?? '{}', {});
  return s.aiPlayers === true;
}

/** May this member connect an AI app here? GMs always; players and guests when the GM allows. */
export const mayConnect = (db: DB, worldId: string, role: string) => role === 'gm' || aiPlayersOn(db, worldId);
