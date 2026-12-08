import type { WebFeature } from '../registry.ts';
import PhoneBanner from './Banner.tsx';
import { lazy } from 'react';
const PhonePage = lazy(() => import('./PhonePage.tsx'));

const feature: WebFeature = {
  id: 'gmphone',
  gmRoutes: [{ path: 'phone', element: <PhonePage /> }],
  gmNav: [{ to: 'phone' }],
  gmHome: [PhoneBanner],
};
export default feature;
