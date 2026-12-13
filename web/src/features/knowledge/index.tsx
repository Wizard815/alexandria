import type { WebFeature } from '../registry.ts';
import { lazy } from 'react';
const KnowledgePage = lazy(() => import('./KnowledgePage.tsx'));

const feature: WebFeature = {
  id: 'knowledge',
  gmRoutes: [{ path: 'knowledge', element: <KnowledgePage /> }],
  gmNav: [{ to: 'knowledge' }],
};
export default feature;
