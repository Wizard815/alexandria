import AgentPanel from './Panel.tsx';
import SquireDock from './SquireDock.tsx';
import QuickChat from './QuickChat.tsx';
import type { WebFeature } from '../registry.ts';
import { lazy } from 'react';
const AskPage = lazy(() => import('./AskPage.tsx'));
const SquireNotebook = lazy(() => import('./SquireNotebook.tsx'));
const SessionCache = lazy(() => import('./SessionCache.tsx'));

const feature: WebFeature = {
  id: 'agent',
  playerRoutes: [{ path: 'assistant', element: <AskPage /> }, { path: 'squire-notebook', element: <SquireNotebook /> }, { path: 'session-cache', element: <SessionCache /> }],
  // The GM reads any player's Squire notebook (read only).
  gmRoutes: [{ path: 'squire-notebook', element: <SquireNotebook /> }, { path: 'session-cache', element: <SessionCache /> }],
  playerNav: [{ to: 'assistant', label: 'Assistant', icon: 'fa-wand-magic-sparkles' }, { to: 'squire-notebook', label: 'Squire notebook', icon: 'fa-book-bookmark' }],
  // The GM's assistant panel, and each player's Squire in the dock (each renders nothing for the other).
  overlay: () => <><AgentPanel /><QuickChat /><SquireDock /></>,
};
export default feature;
