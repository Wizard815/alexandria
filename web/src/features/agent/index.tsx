import type { WebFeature } from '../registry.ts';
import AgentPanel from './Panel.tsx';
import AskPage from './AskPage.tsx';
import SquireDock from './SquireDock.tsx';

const feature: WebFeature = {
  id: 'agent',
  playerRoutes: [{ path: 'assistant', element: <AskPage /> }],
  playerNav: [{ to: 'assistant', label: 'Assistant', icon: 'fa-wand-magic-sparkles' }],
  // The GM's assistant panel, and each player's Squire in the dock (each renders nothing for the other).
  overlay: () => <><AgentPanel /><SquireDock /></>,
};
export default feature;
