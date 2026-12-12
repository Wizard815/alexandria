// Tavern games: dice games at the tavern with the players and NPC gamblers (the Tavern games house rule). The House
// screen for the GM, a phone-first page for players, a block on the GM's Table and the table on the players' screen.
// Server: librarian/src/features/tavern; the rule that turns it on: mods/tavern-games.alxmod.json.
import type { WebFeature } from '../registry.ts';
import { addScreenLayer } from '../playerscreen/layers.ts';
import TavernGM from './TavernGM.tsx';
import TavernBlock from './TableBlock.tsx';
import TavernScreen from './ScreenLayer.tsx';
import { PlayerTavern, TavernCard } from './PlayerTavern.tsx';

addScreenLayer(TavernScreen);

const feature: WebFeature = {
  id: 'tavern',
  gmRoutes: [{ path: 'tavern', element: <TavernGM /> }],
  gmNav: [{ to: 'tavern', group: 'run', label: 'Tavern games', icon: 'fa-dice', desc: 'Dice games at the tavern: tables with the players and NPC gamblers, purses, tells and cheats. The House sees everything.' }],
  playerRoutes: [{ path: 'tavern', element: <PlayerTavern /> }],
  playerNav: [{ to: 'tavern', label: 'Tavern', icon: 'fa-dice' }],
  playerHome: [TavernCard],
  gmTable: [{ id: 'tavern', label: 'Tavern games', zone: 'side', order: 40, component: TavernBlock }],
};
export default feature;
