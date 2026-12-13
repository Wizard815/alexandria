// Admin → Code mods (librarian/src/core/codemods.ts, docs/CODE_MODS.md), and code mod pages in a world: GM pages are
// tabs on the Mods page (features/mods/Pages.tsx), pages open to everyone are listed on the player's home page.
import { Link, useParams } from 'react-router-dom';
import type { WebFeature } from '../registry.ts';
import AdminCodeMods from './AdminCodeMods.tsx';
import { PlayerModPage, useCodeModParts } from './ModPage.tsx';

function PlayerRoute() {
  const { mod = '', page = '' } = useParams();
  return <PlayerModPage mod={mod} page={page} />;
}

/** Player home: the code mod pages open to everyone in this world (nothing when there are none). */
function AddonPagesCard() {
  const parts = useCodeModParts();
  const pages = (parts.data?.mods ?? []).flatMap((m) => m.pages.filter((p) => p.audience === 'everyone').map((p) => ({ m, p })));
  if (!pages.length) return null;
  return (
    <section className="card" aria-labelledby="addon-pages">
      <div className="card-head"><h2 id="addon-pages">Addons</h2></div>
      <ul className="plain stack" style={{ gap: 4 }}>
        {pages.map(({ m, p }) => <li key={`${m.id}/${p.id}`}><Link to={`addon/${m.id}/${p.id}`}>{p.title}</Link> <span className="tiny muted">{m.name}</span></li>)}
      </ul>
    </section>
  );
}

const feature: WebFeature = {
  id: 'codemods',
  adminRoutes: [{ path: 'code-mods', element: <AdminCodeMods /> }],
  adminNav: [{ to: 'code-mods', label: 'Code mods' }],
  playerRoutes: [{ path: 'addon/:mod/:page', element: <PlayerRoute /> }],
  playerHome: [AddonPagesCard],
};
export default feature;
