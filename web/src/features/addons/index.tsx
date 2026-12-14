// Admin → Addons (librarian/src/features/addons, docs/ADDONS.md): install, turn off, update and remove addon packages.
import type { WebFeature } from '../registry.ts';
import AdminAddons from './AdminAddons.tsx';

const feature: WebFeature = {
  id: 'addons',
  adminRoutes: [{ path: 'addons', element: <AdminAddons /> }],
  adminNav: [{ to: 'addons', label: 'Addons' }],
};
export default feature;
