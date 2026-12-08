import type { WebFeature } from '../registry.ts';
import { lazy } from 'react';
const OwlbearPage = lazy(() => import('./OwlbearPage.tsx'));

// GM → Setup → Owlbear Rodeo: link an Owlbear Rodeo room to this world (see librarian/src/features/owlbear).
const feature: WebFeature = {
  id: 'owlbear',
  gmRoutes: [{ path: 'owlbear', element: <OwlbearPage /> }],
  gmNav: [{ to: 'owlbear' }],
};
export default feature;
