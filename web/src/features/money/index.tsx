import type { WebFeature } from '../registry.ts';
import { lazy } from 'react';
const MoneyPage = lazy(() => import('./MoneyPage.tsx'));

const feature: WebFeature = {
  id: 'money',
  gmRoutes: [{ path: 'money', element: <MoneyPage /> }],
  gmNav: [{ to: 'money' }],
};
export default feature;
