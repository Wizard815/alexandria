// Admin → Code mods (librarian/src/core/codemods.ts, docs/CODE_MODS.md).
import type { WebFeature } from '../registry.ts';
import AdminCodeMods from './AdminCodeMods.tsx';

const feature: WebFeature = {
  id: 'codemods',
  adminRoutes: [{ path: 'code-mods', element: <AdminCodeMods /> }],
  adminNav: [{ to: 'code-mods', label: 'Code mods' }],
};
export default feature;
