// Party travel (librarian/src/features/travel): the Travel page, where the party is on the GM's Table and the player
// home page, and World settings → Travel. The map tools live in map.tsx, used by the Map page.
import type { WebFeature } from '../registry.ts';
import { useTravel } from './api.ts';
import TravelPage, { TravelSettings, WhereCard } from './TravelPage.tsx';
import { TRAVEL_CSS } from './map.tsx';

/** A small "where the party is" card; nothing until the party is somewhere or on a route. */
function WhereNow() {
  const travel = useTravel();
  const d = travel.data;
  if (!d?.on && !d?.where) return null;
  if (!d.where.placeLabel && !d.where.route && d.where.x == null) return null;
  return <><style>{TRAVEL_CSS}</style><WhereCard data={d} reload={() => void travel.reload()} compact /></>;
}

const feature: WebFeature = {
  id: 'travel',
  gmRoutes: [{ path: 'travel', element: <TravelPage /> }],
  playerRoutes: [{ path: 'travel', element: <TravelPage /> }],
  gmNav: [{ to: 'travel', group: 'run', label: 'Travel', icon: 'fa-route', desc: 'Where the party is, routes, travel log and points of interest' }],
  playerNav: [{ to: 'travel', label: 'Travel', icon: 'fa-route' }],
  settings: { title: 'Travel', component: TravelSettings },
  gmTable: [{ id: 'travel-where', label: 'Where the party is', zone: 'now', order: 40, component: WhereNow }],
  playerHome: [WhereNow],
};
export default feature;
