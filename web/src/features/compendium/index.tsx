// The Compendium page: every spell, weapon, item, monster and rule in the world, from every source. See docs/COMPENDIUM.md.
import type { WebFeature } from '../registry.ts';
import CompendiumPage from './Compendium.tsx';

const feature: WebFeature = {
  id: 'compendium',
  gmRoutes: [{ path: 'compendium', element: <CompendiumPage /> }],
  playerRoutes: [{ path: 'compendium', element: <CompendiumPage /> }],
  gmNav: [{ to: 'compendium' }],
  playerNav: [{ to: 'compendium', label: 'Compendium', icon: 'fa-book-atlas' }],
};
export default feature;
