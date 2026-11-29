// Initiative rolls with a crit check. The GM's parts live on the Combat page
// (pages/gm/Combat.tsx imports them); a player gets a Roll initiative card on
// their home page and in the combat panel. Server:
// librarian/src/features/initiative; the house rule: mods/initiative-crits.alxmod.json.
import type { WebFeature } from '../registry.ts';
import { MyInitiative } from './parts.tsx';

const feature: WebFeature = {
  id: 'initiative',
  playerHome: [MyInitiative],
};
export default feature;
