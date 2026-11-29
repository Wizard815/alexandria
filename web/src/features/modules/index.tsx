import type { WebFeature } from '../registry.ts';
import CompendiumPage from '../compendium/Compendium.tsx';
import ModuleSettings from './Settings.tsx';

// The old Rules page is now the Compendium (it lists the modules' terms and everything else); links to rules?term=<id> still work.
const feature: WebFeature = {
  id: 'modules',
  gmRoutes: [{ path: 'rules', element: <CompendiumPage /> }],
  playerRoutes: [{ path: 'rules', element: <CompendiumPage /> }],
  settings: { title: 'Game module', component: ModuleSettings },
};
export default feature;
