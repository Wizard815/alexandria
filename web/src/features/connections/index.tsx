import type { WebFeature } from '../registry.ts';
import { lazy } from 'react';
const SetupFlow = lazy(() => import('./SetupFlow.tsx'));
const WorldPage = lazy(() => import('./WorldPage.tsx'));

// Admin → Connections, and the world pages under Admin → Worlds (the list is pages/admin/Worlds.tsx).
const feature: WebFeature = {
  id: 'connections',
  adminRoutes: [
    { path: 'worlds/setup', element: <SetupFlow /> },
    { path: 'worlds/:id', element: <WorldPage /> },
  ],
};
export default feature;
