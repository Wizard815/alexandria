// The player sheet: a small, modular companion to the paper character sheet
// that each player arranges and fills in, and the GM's status bar with every
// player's health and mana. See librarian/src/features/sheet.
import PartyStatusBar from './StatusBar.tsx';
import RestPrompt from './RestPrompt.tsx';
import SleightNotice from './SleightNotice.tsx';
import { useSearchParams } from 'react-router-dom';
import type { WebFeature } from '../registry.ts';
import { useWorld } from '../../lib/world.tsx';
import { Empty, PageHead, Tabs } from '../../ui/index.tsx';
import Sheet from './Sheet.tsx';
import DdbHomeCard from './DdbHomeCard.tsx';
import { SheetSettings } from './rerolls.tsx';
import { CSS, ChangeLog } from './shared.tsx';
import { lazy } from 'react';

function PlayerSheetPage() {
  return (
    <div className="page">
      <style>{CSS}</style>
      <Sheet account="me" page />
    </div>
  );
}

function GMSheetsPage() {
  const { members } = useWorld();
  const [q, setQ] = useSearchParams();
  const players = members.filter((m) => m.role === 'player');
  const pick = q.get('player');
  const cur = players.find((p) => p.id === pick)?.id ?? 'log';
  return (
    <div className="page">
      <style>{CSS}</style>
      <PageHead title="Player sheets" lead="Each player's sheet as they arranged it (private modules stay private), and every HP and mana change." />
      {!players.length ? <Empty>No players in this world yet.</Empty> : <>
        <Tabs label="Player" value={cur} onChange={(v) => setQ(v === 'log' ? {} : { player: v }, { replace: true })}
          items={[['log', 'All changes'], ...players.map((p) => [p.id, p.character_name || p.display_name] as [string, string])]} />
        {cur === 'log' ? <section className="card"><ChangeLog account={null} limit={200} /></section> : <Sheet key={cur} account={cur} />}
      </>}
    </div>
  );
}

function Band() {
  return <><style>{CSS}</style><PartyStatusBar /></>;
}

const feature: WebFeature = {
  id: 'sheet',
  playerRoutes: [{ path: 'sheet', element: <PlayerSheetPage /> }],
  gmRoutes: [{ path: 'sheets', element: <GMSheetsPage /> }],
  playerNav: [{ to: 'sheet', label: 'Sheet', icon: 'fa-id-card' }],
  gmNav: [{ to: 'sheets' }],
  gmBand: Band,
  overlay: () => <><RestPrompt /><SleightNotice /></>,
  settings: { title: 'Player sheets', component: SheetSettings },
  playerHome: [DdbHomeCard],
};
export default feature;
