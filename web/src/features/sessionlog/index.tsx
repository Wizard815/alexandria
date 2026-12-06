import type { WebFeature } from '../registry.ts';
import { ClosingSettings, TableEnding } from './closing.tsx';
import { SessionLogGM, SessionLogPlayer } from './pages.tsx';
import { WrapUpPage } from './wrapup.tsx';

const feature: WebFeature = {
  id: 'sessionlog',
  gmRoutes: [{ path: 'sessionlog', element: <SessionLogGM /> }, { path: 'wrapup', element: <WrapUpPage /> }],
  playerRoutes: [{ path: 'log', element: <SessionLogPlayer /> }],
  gmNav: [{ to: 'sessionlog' }, { to: 'wrapup' }],
  playerNav: [{ to: 'log', label: 'Session log', icon: 'fa-scroll' }],
  gmHome: [TableEnding],
  settings: { title: 'Ending a session', component: ClosingSettings },
};
export default feature;
