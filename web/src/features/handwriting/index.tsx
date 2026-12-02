// Handwriting intake: handwritten pages (a PDF, phone photos, a reMarkable/Scrybble or Obsidian folder) read by Oracle
// into searchable notes, for the Game Master and for players. Server: librarian/src/features/handwriting; the house
// rule that turns it on: mods/handwriting-intake.alxmod.json; docs/HANDWRITING.md.
import type { WebFeature } from '../registry.ts';
import { HandwritingDoc, HandwritingPage, HandwritingTable } from './Pages.tsx';

const feature: WebFeature = {
  id: 'handwriting',
  gmRoutes: [{ path: 'handwriting', element: <HandwritingPage /> }, { path: 'handwriting/:id', element: <HandwritingDoc /> }],
  playerRoutes: [{ path: 'handwriting', element: <HandwritingPage /> }, { path: 'handwriting/:id', element: <HandwritingDoc /> }],
  gmNav: [{ to: 'handwriting' }],
  playerNav: [{ to: 'handwriting', label: 'Handwriting', icon: 'fa-pen-nib' }],
  gmTable: [{ id: 'handwriting', label: 'Handwriting', zone: 'side', order: 60, component: HandwritingTable }],
};
export default feature;
