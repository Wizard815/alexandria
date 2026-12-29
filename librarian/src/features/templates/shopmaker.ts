// The Shop addon makes shops from a shop generation template (POST /templates/:id/shop). Templates are part of the
// generators and do not import the shop: the shop registers its maker here, and the route answers 409 without it.
import type { Deps } from '../../app.ts';
import { isPartOn } from '../../core/liveparts.ts';
import { partOffIn } from '../../core/worldaddons.ts';
import type { Template } from './store.ts';

export type ShopMaker = (d: Deps, worldId: string, t: Template, opts: Record<string, unknown>) => Promise<{ name: string }>;
let maker: { part: string; make: ShopMaker } | null = null;

export function setShopMaker(part: string, make: ShopMaker) { maker = { part, make }; }

/** The shop maker for this world, or null when the Shop addon is not here (or off in this world). */
export function shopMakerFor(d: Deps, worldId: string): ShopMaker | null {
  if (!maker || !isPartOn(maker.part) || partOffIn(d.db, worldId, maker.part)) return null;
  return maker.make;
}
