import type { WebFeature } from '../registry.ts';
import WorldLoreSettings from './WorldLoreSettings.tsx';
import { lazy } from 'react';
const WorldLorePage = lazy(() => import('./WorldLorePage.tsx'));

const feature: WebFeature = {
  id: 'worldlore',
  gmRoutes: [{ path: 'worldlore', element: <WorldLorePage /> }],
  gmNav: [{ to: 'worldlore' }],
  settings: { title: 'WorldLore', component: WorldLoreSettings },
};
export default feature;
