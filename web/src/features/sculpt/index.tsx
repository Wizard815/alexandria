import type { WebFeature } from '../registry.ts';
import { lazy } from 'react';
const SculptPage = lazy(() => import('./SculptPage.tsx'));

const feature: WebFeature = {
  id: 'sculpt',
  gmRoutes: [{ path: 'sculpt', element: <SculptPage /> }],
  gmNav: [{ to: 'sculpt' }],
};
export default feature;
