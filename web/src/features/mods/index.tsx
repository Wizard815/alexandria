// House rules (mods): World settings → House rules, the GM's grants page, the
// player's page and home card, and Reroll under chat rolls. See docs/MODS.md.
import type { WebFeature } from '../registry.ts';
import { GMHouseRules, MyHouseRulesCard, PlayerHouseRules } from './Pages.tsx';
import HouseRulesSettings from './Settings.tsx';
import { HomebrewRollsCard } from './Homebrew.tsx';
import { RerollAction } from './shared.tsx';
import { PromptOverlay, ViewsFor } from './System.tsx';

const SheetViews = () => <ViewsFor place="sheet" />;

const feature: WebFeature = {
  id: 'mods',
  gmRoutes: [{ path: 'house-rules', element: <GMHouseRules /> }],
  playerRoutes: [{ path: 'house-rules', element: <PlayerHouseRules /> }],
  gmNav: [{ to: 'house-rules' }],
  playerNav: [{ to: 'house-rules', label: 'Mods & rules', icon: 'fa-dice' }],
  settings: { title: 'Mods & rules', component: HouseRulesSettings },
  playerHome: [MyHouseRulesCard, HomebrewRollsCard, SheetViews],
  overlay: PromptOverlay,
  chatActions: [RerollAction],
};
export default feature;
