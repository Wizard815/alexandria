// Admin → Addons (librarian/src/features/addons, docs/ADDONS.md): install, turn off, update and remove addon packages,
// and send them to worlds. World settings → Addons: the GM picks which of them this world has.
import type { WebFeature } from '../registry.ts';
import AdminAddons from './AdminAddons.tsx';
import WorldAddons from './WorldAddons.tsx';

const feature: WebFeature = {
  id: 'addons',
  adminRoutes: [{ path: 'addons', element: <AdminAddons /> }],
  adminNav: [{ to: 'addons', label: 'Addons' }],
  settings: { title: 'Addons', component: WorldAddons },
};
export default feature;
