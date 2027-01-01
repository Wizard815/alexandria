// A shopkeeper walks up: when the GM (or an NPC encounter) sends a shop to
// this player, a card pops up in the corner with the keeper's line and a
// button to browse. When the party arrives in a town with open shops, the
// same card says so. Players only; the GM never gets these.
import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useWorld } from '../../lib/world.tsx';
import type { Shop } from './types.ts';

interface Present { shopId: string; shopName: string; keeper: string | null; role: string | null; message: string | null }

export default function ShopPresent() {
  const { w, info, on } = useWorld();
  const loc = useLocation();
  const [town, setTown] = useState<{ name: string; open: number } | null>(null);
  const nav = useNavigate();
  const [cur, setCur] = useState<Present | null>(null);
  const player = info.role === 'player';
  useEffect(() => {
    if (!player) return;
    return on(['shop-present'], (e) => setCur(e.data as Present));
  }, [on, player]);
  useEffect(() => {
    if (!player) return;
    let live = true;
    const off = on(['shop-here'], (e) => {
      const name = (e.data as { town?: { name: string } | null })?.town?.name;
      if (!name) { setTown(null); return; }
      w.call<{ shops: Shop[] }>('GET', '/shop/shops').then((r) => { const open = r.shops.filter((s) => s.here && s.status === 'open').length; if (live) setTown(open ? { name, open } : null); }).catch(() => {});
    });
    return () => { live = false; off(); };
  }, [w, on, player]);
  if (!player) return null;
  // The Shops page already says where the party is.
  if (!cur && town && !loc.pathname.endsWith('/shop')) return (
    <div className="card stack tight shop-present" role="dialog" aria-live="polite" aria-label={`Shops in ${town.name}`} data-testid="shop-arrived">
      <strong>You arrive in {town.name}</strong>
      <span className="small">{town.open === 1 ? 'One shop is' : `${town.open} shops are`} open here.</span>
      <div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
        <button type="button" className="btn small ghost" onClick={() => setTown(null)}>Not now</button>
        <button type="button" className="btn small primary" onClick={() => { nav(`/w/${info.slug}/shop`); setTown(null); }}>See the shops</button>
      </div>
    </div>
  );
  if (!cur) return null;
  const who = cur.keeper ? `${cur.keeper}${cur.role ? `, ${cur.role},` : ''}` : 'A shopkeeper';
  return (
    <div className="card stack tight shop-present" role="dialog" aria-live="polite" aria-label={`${cur.shopName} offers its wares`} data-testid="shop-present">
      <strong>{cur.shopName}</strong>
      <span className="small">{who} waves you over.</span>
      {cur.message && <span className="small read">“{cur.message}”</span>}
      <div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
        <button type="button" className="btn small ghost" onClick={() => setCur(null)}>Not now</button>
        <button type="button" className="btn small primary" onClick={() => { nav(`/w/${info.slug}/shop?shop=${encodeURIComponent(cur.shopId)}`); setCur(null); }}>Browse</button>
      </div>
    </div>
  );
}
