import type { WebFeature } from '../registry.ts';
import TableModels from './TableBlock.tsx';
import HealthBand from './HealthBand.tsx';
import { lazy } from 'react';
const ModelsPage = lazy(() => import('./ModelsPage.tsx'));
const SwitchPage = lazy(() => import('./SwitchPage.tsx'));

const feature: WebFeature = {
  id: 'models',
  adminRoutes: [{ path: 'models', element: <ModelsPage /> }],
  adminNav: [{ to: 'models', label: 'Models' }],
  // The GM's own model switcher, and the notice when a model goes down mid-session.
  gmRoutes: [{ path: 'models', element: <SwitchPage /> }],
  gmNav: [{ to: 'models' }],
  gmBand: HealthBand,
  gmTable: [{ id: 'ai', label: 'AI & templates', zone: 'side', order: 5, component: TableModels }],
};
export default feature;
