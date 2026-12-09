import type { WebFeature } from '../registry.ts';
import { PreflightBlock } from './Preflight.tsx';

// The top-bar button is placed by layouts/GMLayout.tsx next to Start session; the Table block shows the same list.
const feature: WebFeature = {
  id: 'preflight',
  gmTable: [{ id: 'preflight', label: 'Pre-flight, then Minerva in session', zone: 'now', order: 5, component: PreflightBlock }],
};
export default feature;
