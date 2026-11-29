// Tavern games on the GM's Table: each table playing now, its pot and whose turn it is, and any trick waiting on you.
import { useLoad, useWorld } from '../../lib/world.tsx';
import { TableCard } from '../../ui/TableCard.tsx';
import { money, STATUS_LABEL } from './Dice.tsx';
import type { Table } from './types.ts';

export default function TavernBlock() {
  const { w, info } = useWorld();
  const on = (info.settings as any).tavernOn === true;
  const list = useLoad<{ tables: Table[] } | null>(() => (on ? w.call('GET', '/tavern/tables') : Promise.resolve(null)), [w, on], ['tavern', 'tavern-gm']);
  if (!on || !list.data) return null;
  const live = list.data.tables.filter((t) => t.status !== 'done');
  if (!live.length) return <TableCard id="tavern" title="Tavern games" icon="fa-dice" link={['tavern', 'Set up a table']} quiet="No dice game at the tavern." />;
  const asks = live.reduce((n, t) => n + (t.asks ?? []).filter((a) => a.kind === 'cheat' && a.status === 'pending').length, 0);
  return (
    <TableCard id="tavern" title="Tavern games" icon="fa-dice" tone={asks ? 'gold' : 'teal'} badge={asks ? `${asks} trick${asks > 1 ? 's' : ''}` : live.length} link={['tavern', 'The House']}>
      <ul className="tb-list">
        {live.slice(0, 4).map((t) => {
          const turn = t.pending.map((id) => t.seats.find((s) => s.id === id)?.name).filter(Boolean);
          return (
            <li key={t.id} data-testid="tb-tavern">
              <div className="row between"><span className="tb-ellipsis"><b>{t.name}</b> <span className="muted">{t.game.name}</span></span><span className="chip">{STATUS_LABEL[t.status]}{t.status === 'playing' ? ` · R${t.round}/${t.game.rounds}` : ''}</span></div>
              <span className="small muted tb-ellipsis">Pot {money(t.potCp)}{turn.length ? ` · waiting on ${turn.join(', ')}` : ''}{t.result ? ` · ${t.result.text}` : ''}</span>
            </li>
          );
        })}
      </ul>
    </TableCard>
  );
}
