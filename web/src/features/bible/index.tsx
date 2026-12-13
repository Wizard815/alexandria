import type { WebFeature } from '../registry.ts';
import BibleSettings from './BibleSettings.tsx';
import { lazy } from 'react';
const BiblePage = lazy(() => import('./BiblePage.tsx'));

const feature: WebFeature = {
  id: 'bible',
  gmRoutes: [{ path: 'bible', element: <BiblePage /> }],
  playerRoutes: [{ path: 'bible', element: <BiblePage /> }],
  gmNav: [{ to: 'bible' }],
  settings: { title: 'Background model work', component: BibleSettings },
  playerNav: [{ to: 'bible', label: 'Story bible', icon: 'fa-book-open' }],
};
export default feature;
