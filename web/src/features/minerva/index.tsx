import type { WebFeature } from '../registry.ts';
import { lazy } from 'react';
const Journal = lazy(() => import('./Journal.tsx'));
const MinervaPage = lazy(() => import('./MinervaPage.tsx'));

// The GM's page is Minerva's. Players get their own notebook (journal, goals,
// what they know), kept for them by the broker: its route and label never name her.
const feature: WebFeature = {
  id: 'minerva',
  gmRoutes: [{ path: 'minerva', element: <MinervaPage /> }],
  gmNav: [{ to: 'minerva' }],
  playerRoutes: [{ path: 'journal', element: <Journal /> }],
  playerNav: [{ to: 'journal', label: 'My journal', icon: 'fa-book-open' }],
};
export default feature;
