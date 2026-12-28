import type { WebFeature } from '../registry.ts';
import TableScenes from './TableBlock.tsx';
import PhoneScenes from './PhoneScenes.tsx';
import ScenePanel from './ScenePanel.tsx';
import { lazy } from 'react';
const ScenesPage = lazy(() => import('./ScenesPage.tsx'));

const feature: WebFeature = {
  id: 'scenes',
  gmRoutes: [{ path: 'scenes', element: <ScenesPage /> }],
  gmNav: [{ to: 'scenes' }],
  gmTable: [{ id: 'scenes', label: 'Scenes', zone: 'main', order: 30, component: TableScenes }],
  // Base pages that show scenes without importing them: the GM phone, and the stand-alone panels (screens/panels.tsx).
  slots: { phoneScenes: PhoneScenes, panelScenes: ScenePanel },
};
export default feature;
