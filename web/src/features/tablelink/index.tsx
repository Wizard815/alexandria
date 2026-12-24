import type { WebFeature } from '../registry.ts';
import { lazy } from 'react';
const TableLinkPage = lazy(() => import('./TableLinkPage.tsx'));

// GM → Setup → Table Link: Arkenforge and real minis (Material Plane) through a companion app on the GM's PC.
const feature: WebFeature = {
  id: 'tablelink',
  gmRoutes: [{ path: 'tablelink', element: <TableLinkPage /> }],
  gmNav: [{ to: 'tablelink' }],
};
export default feature;
