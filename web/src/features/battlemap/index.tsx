import type { WebFeature } from '../registry.ts';
import { lazy } from 'react';
const BoardPage = lazy(() => import('./BoardPage.tsx'));

// GM → Play → Battle board: where every token stands on the map the table fights on (see librarian/src/features/battlemap).
const feature: WebFeature = {
  id: 'battlemap',
  gmRoutes: [{ path: 'board', element: <BoardPage /> }],
  gmNav: [{ to: 'board' }],
};
export default feature;
