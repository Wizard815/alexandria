// The moves for one seat whose turn it is: the dice (tap to pick some to re-roll), then big buttons. Used on the
// player's phone and on the House screen for an NPC the GM runs.
import { useEffect, useState } from 'react';
import { Die, money } from './Dice.tsx';
import type { Move, Seat, Table } from './types.ts';

export function SeatDice({ table, seat, pick, setPick, size = 'lg' }: { table: Table; seat: Seat; pick?: number[]; setPick?: (p: number[]) => void; size?: 'sm' | 'md' | 'lg' }) {
  const h = seat.hand;
  if (!h || !h.dice.length) return <p className="small muted">{table.phase === 'stake' ? 'Waiting on bets.' : table.phase === 'bet' ? 'Betting first.' : 'No dice yet.'}</p>;
  const toggle = (i: number) => setPick?.(pick?.includes(i) ? pick.filter((x) => x !== i) : [...(pick ?? []), i].sort((a, b) => a - b));
  return (
    <span className="tv-dice">
      {h.dice.map((v, i) => <Die key={i} dice={table.game.dice} v={v} size={size} on={pick?.includes(i)} onClick={setPick ? () => toggle(i) : undefined} />)}
    </span>
  );
}

export function MoveBar({ table, seat, play, busy, big = true }: { table: Table; seat: Seat; play: (m: Move) => void; busy: boolean; big?: boolean }) {
  const moves = table.moves[seat.id] ?? [];
  const [pick, setPick] = useState<number[]>([]);
  const [pickId, setPickId] = useState<string>('');
  // A new roll clears the dice picked for a re-roll.
  const key = `${table.round}:${seat.hand?.dice.join(',')}:${seat.hand?.rerolls}`;
  useEffect(() => setPick([]), [key]);
  if (!moves.length) return null;
  const rerolls = moves.filter((m) => m.move.type === 'reroll');
  const stakes = moves.filter((m) => m.move.type === 'stake') as { move: Extract<Move, { type: 'stake' }>; label: string }[];
  const rest = moves.filter((m) => m.move.type !== 'reroll' && m.move.type !== 'stake');
  const picks = table.game.picks;
  const curPick = pickId || picks?.[0]?.id || '';
  const btn = `btn${big ? ' tv-big' : ' small'}`;
  const cost = (table.game.reroll?.costCp ?? 0) * pick.length;
  const order = ['bank', 'push', 'call', 'raise', 'fold', 'sit'];
  rest.sort((a, b) => order.indexOf(a.move.type) - order.indexOf(b.move.type));
  return (
    <div className="stack tight tv-moves" data-testid={`moves-${seat.id}`}>
      {!rerolls.length && seat.hand && seat.hand.dice.length > 0 && (
        <span className="row"><SeatDice table={table} seat={seat} size={big ? 'lg' : 'md'} />{seat.hand.value !== null && <span className="tv-value">{seat.hand.value}</span>}</span>
      )}
      {rerolls.length > 0 && (
        <>
          <SeatDice table={table} seat={seat} pick={pick} setPick={setPick} size={big ? 'lg' : 'md'} />
          <span className="tiny muted">Tap dice to pick them, then re-roll{table.game.reroll?.costCp ? ` (${money(table.game.reroll.costCp)} a die, into the pot)` : ''}.</span>
          <button type="button" className={`${btn} gold`} disabled={busy || !pick.length} onClick={() => play({ type: 'reroll', dice: pick })}>
            <i className="fa-solid fa-rotate" aria-hidden="true" /> Re-roll {pick.length ? `${pick.length} ${pick.length === 1 ? 'die' : 'dice'}` : '…'}{cost ? ` · ${money(cost)}` : ''}
          </button>
        </>
      )}
      {stakes.length > 0 && (
        <>
          {picks && (
            <div className="row tv-picks" role="radiogroup" aria-label="Bet on">
              {picks.map((p) => <button key={p.id} type="button" role="radio" aria-checked={curPick === p.id} className={`btn small${curPick === p.id ? ' primary' : ''}`} onClick={() => setPickId(p.id)}>{p.label} ×{p.x}</button>)}
            </div>
          )}
          <div className="row tv-amounts">
            {stakes.filter((m) => !picks || m.move.pick === curPick).map((m, i) => <button key={i} type="button" className={`${btn}`} disabled={busy} onClick={() => play(m.move)}>Bet {money(m.move.cp)}</button>)}
          </div>
        </>
      )}
      <div className={`tv-move-row${big ? ' big' : ''}`}>
        {rest.map((m, i) => (
          <button key={i} type="button" className={`${btn}${m.move.type === 'bank' || m.move.type === 'call' ? ' primary' : ''}${m.move.type === 'fold' ? ' danger' : ''}`} disabled={busy} onClick={() => play(m.move)}>
            {m.move.type === 'push' && <i className="fa-solid fa-dice" aria-hidden="true" />} {m.label}
          </button>
        ))}
      </div>
    </div>
  );
}
