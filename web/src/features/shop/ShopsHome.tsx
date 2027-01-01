// The shops a player can walk into right now, on their home page: the ones in the town the party is in, else any open
// shop. One tap goes straight in. Nothing shows when there is no shop to visit.
import { Link } from 'react-router-dom';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { kindIcon, type Here, type Shop } from './types.ts';

export default function ShopsHome() {
  const { w, info } = useWorld();
  const player = info.role === 'player';
  const list = useLoad<{ shops: Shop[]; here?: Here | null } | null>(() => (player ? w.call('GET', '/shop/shops') : Promise.resolve(null)), [w, player], ['shop', 'settings', 'shop-here', 'clock']);
  const shops = list.data?.shops ?? [];
  const local = shops.filter((s) => s.here);
  const pool = local.length ? local : shops.filter((s) => s.status === 'open');
  if (!pool.length) return null;
  const shown = [...pool].sort((a, b) => Number(b.status === 'open') - Number(a.status === 'open')).slice(0, 4);
  const base = `/w/${info.slug}/shop`;
  return (
    <section className="card stack tight shops-home" aria-labelledby="shops-home-h" data-testid="shops-home">
      <div className="card-head"><h2 id="shops-home-h">{local.length && list.data?.here ? `Shops in ${list.data.here.name}` : 'Open shops'}</h2><Link to={base} className="small">{shops.length > shown.length ? `All ${shops.length} shops` : 'All shops'} →</Link></div>
      <div className="shop-tiles">
        {shown.map((s) => (
          <Link key={s.id} to={`${base}?shop=${encodeURIComponent(s.id)}`} className="shop-tile" data-testid="shops-home-shop">
            <i className={`fa-solid ${kindIcon(s.kind)} shop-ico`} aria-hidden="true" />
            <span className="stack tight grow"><strong>{s.name}</strong><span className="tiny muted">{s.sign || (s.status === 'closed' ? 'Closed for now' : s.kindLabel)}</span></span>
            <i className="fa-solid fa-chevron-right tiny faint" aria-hidden="true" />
          </Link>
        ))}
      </div>
    </section>
  );
}
