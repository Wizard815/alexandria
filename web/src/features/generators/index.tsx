import type { WebFeature } from '../registry.ts';
import { lazy } from 'react';
const GeneratorsPage = lazy(() => import('./GeneratorsPage.tsx'));

const feature: WebFeature = {
  id: 'generators',
  gmRoutes: [{ path: 'generators', element: <GeneratorsPage /> }],
  gmNav: [{ to: 'generators' }],
};
export default feature;
