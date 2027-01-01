// The module whose prices are the standard was turned off, on again or removed: the item database follows the one the
// Money page now names. Only in worlds where the GM picked a standard; the others keep the prices they have.
import type { Deps } from '../../app.ts';
import { all, one } from '../../core/db.ts';
import { priceBook } from '../../core/money.ts';
import { parseJson } from '../../core/util.ts';
import { basisOf } from './examples.ts';

/** Players' open shop pages load their prices again. */
export function shopsReload(d: Deps, worldId: string) {
  if (!priceBook(d.db, worldId)) return;
  for (const s of all<{ id: string; status: string }>(d.db, 'SELECT id, status FROM shops WHERE world_id = ?', worldId)) d.hub.emit(worldId, 'shop', { id: s.id }, (v) => v.role === 'gm' || (v.role === 'player' && s.status !== 'hidden'));
}

export function modulesChanged(d: Deps, worldId: string) {
  const picked = String(parseJson<any>(one<any>(d.db, 'SELECT settings FROM worlds WHERE id = ?', worldId)?.settings, {}).moneyPriceModule ?? '');
  if (!picked) return;
  if (priceBook(d.db, worldId)?.rebase(d, worldId, basisOf(d.db, worldId, picked))) shopsReload(d, worldId);
}
