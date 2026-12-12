// The moves for one seat whose turn it is: the dice (tap to pick some to re-roll), then big buttons. Used on the
// player's phone and on the House screen for an NPC the GM runs. With real dice on (a player's seat), a roll opens
// the shared roll prompt: tap the faces you rolled at the table, or let the app roll.
import { useEffect, useState } from 'react';
import { parseCoins } from '../../lib/format.ts';
import { DiceRoll, type DiceSpend } from '../../ui/DiceRoll.tsx';
import { Die, money, pocket } from './Dice.tsx';
import { RouletteTable, standardWheel } from './Roulette.tsx';
import type { Move, Seat, Table } from './types.ts';

export function SeatDice({ table, seat, pick, setPick, size = 'lg' }: { table: Table; seat: Seat; pick?: number[]; setPick?: (p: number[]) => void; size?: 'sm' | 'md' | 'lg' }) {
  const h = seat.hand;
  if (!h || !h.dice.length) return <p className="small muted">{table.phase === 'stake' ? 'Waiting on bets.' : table.phase === 'roll' ? 'Waiting on the dice.' : table.phase === 'bet' ? 'Betting first.' : 'No dice yet.'}</p>;
  const toggle = (i: number) => setPick?.(pick?.includes(i) ? pick.filter((x) => x !== i) : [...(pick ?? []), i].sort((a, b) => a - b));
  return (
    <span className={`tv-dice${table.game.dice.kind === 'cards' ? ' cards' : ''}`}>
      {h.dice.map((v, i) => <Die key={`${i}:${v}`} dice={table.game.dice} v={v} size={size} on={pick?.includes(i)} onClick={setPick ? () => toggle(i) : undefined} rollKey={`${table.round}:${h.rerolls}:${h.pushes}:${i}:${v}`} />)}
    </span>
  );
}

/** Odds for the bet picked, from the server's numbers (the wheel and the reels). */
function Odds({ table, pick }: { table: Table; pick: string }) {
  const o = table.game.odds;
  if (!o) return null;
  const line = pick.startsWith('n:') && !table.game.picks?.some((p) => p.id === pick) ? o.lines.find((l) => l.label === 'One number') : o.lines.find((l) => l.label === table.game.picks?.find((p) => p.id === pick)?.label);
  return <p className="tv-odds">{line ? <>Pays <b>×{line.x}</b> · wins <b>{line.chancePct}%</b> of the time · </> : null}The House keeps {o.edgePct}%.</p>;
}

function StakeBoard({ table, stakes, play, busy, big }: { table: Table; stakes: { move: Extract<Move, { type: 'stake' }>; label: string }[]; play: (m: Move) => void; busy: boolean; big: boolean }) {
  const g = table.game;
  const picks = g.picks;
  const [pickId, setPickId] = useState<string>(picks?.[0]?.id ?? '');
  const [amount, setAmount] = useState('');
  const amounts = [...new Set(stakes.map((m) => m.move.cp))].sort((a, b) => a - b);
  const [cp, setCp] = useState<number>(amounts[0] ?? g.stake?.minCp ?? 100);
  const typed = amount.trim() ? parseCoins(amount) : null;
  const want = typed ?? cp;
  const max = Math.min(g.stake?.maxCp ?? Infinity, Math.max(...amounts, 0) || Infinity);
  const tooBig = !!g.stake && (want < g.stake.minCp || want > g.stake.maxCp);
  const btn = `btn${big ? ' tv-big' : ' small'}`;
  const pickLabel = pickId.startsWith('n:') ? pickId.slice(2) : pickId === 'green' && g.wheel ? '0' : picks?.find((p) => p.id === pickId)?.label;
  const send = () => play({ type: 'stake', cp: want, ...(picks || g.numberX ? { pick: pickId } : {}) });
  return (
    <div className="stack tight" data-testid="tavern-stake">
      {g.wheel && standardWheel(g.wheel) && picks ? (
        <RouletteTable picks={picks} numberX={g.numberX} pickId={pickId} setPick={setPickId} chipCp={want || g.stake?.minCp || 0} />
      ) : (
        <>
          {picks && (
            <div className="row tv-picks" role="radiogroup" aria-label="Bet on">
              {picks.map((p) => <button key={p.id} type="button" role="radio" aria-checked={pickId === p.id} className={`btn small${pickId === p.id ? ' primary' : ''}`} onClick={() => setPickId(p.id)}>{p.label} ×{p.x}</button>)}
            </div>
          )}
          {g.numberX && g.wheel && (
            <details className="tv-more">
              <summary>One number (pays ×{g.numberX})</summary>
              <div className="tv-board" role="radiogroup" aria-label="Bet on one number">
                {[...Array(g.wheel.length).keys()].map((n) => <button key={n} type="button" role="radio" aria-checked={pickId === `n:${n}`} className={pocket(n)} onClick={() => setPickId(`n:${n}`)} data-testid={`tavern-number-${n}`}>{n}</button>)}
              </div>
            </details>
          )}
        </>
      )}
      <Odds table={table} pick={pickId} />
      <div className="row tv-amounts" role="radiogroup" aria-label="Stake">
        {amounts.map((a) => <button key={a} type="button" role="radio" aria-checked={!typed && cp === a} className={`btn small${!typed && cp === a ? ' primary' : ''}`} onClick={() => { setCp(a); setAmount(''); }}>{money(a)}</button>)}
      </div>
      <label className="tv-stake-amount small">Or type a stake
        <input className="input" inputMode="text" value={amount} placeholder={`${money(g.stake?.minCp ?? 0)} to ${money(Number.isFinite(max) ? max : g.stake?.maxCp ?? 0)}`} onChange={(e) => setAmount(e.target.value)} data-testid="tavern-stake-amount" />
      </label>
      <div className="tv-move-row big">
        <button type="button" className={`${btn} primary`} disabled={busy || !want || tooBig || ((!!picks || !!g.numberX) && !pickId)} onClick={send} data-testid="tavern-bet">
          Bet {want ? money(want) : '…'}{pickLabel ? ` on ${pickLabel}` : ''}
        </button>
        {stakes.length > 0 && <button type="button" className={btn} disabled={busy} onClick={() => play({ type: 'sit' })}>Sit this one out</button>}
      </div>
    </div>
  );
}

export function MoveBar({ table, seat, play, busy, big = true, hideHand = false }: { table: Table; seat: Seat; play: (m: Move) => void; busy: boolean; big?: boolean; hideHand?: boolean }) {
  const moves = table.moves[seat.id] ?? [];
  const [pick, setPick] = useState<number[]>([]);
  // With real dice: the move waiting for the faces rolled at the table.
  const [ask, setAsk] = useState<{ move: Move; count: number; label: string } | null>(null);
  // A new roll clears the dice picked for a re-roll.
  const key = `${table.round}:${seat.hand?.dice.join(',')}:${seat.hand?.rerolls}:${table.phase}`;
  useEffect(() => { setPick([]); setAsk(null); }, [key]);
  if (!moves.length) return null;
  const g = table.game;
  const real = !!table.options.tableDice && seat.kind === 'player';
  const rerolls = moves.filter((m) => m.move.type === 'reroll');
  const stakes = moves.filter((m) => m.move.type === 'stake') as { move: Extract<Move, { type: 'stake' }>; label: string }[];
  const rest = moves.filter((m) => m.move.type !== 'reroll' && m.move.type !== 'stake' && !(stakes.length && m.move.type === 'sit'));
  const btn = `btn${big ? ' tv-big' : ' small'}`;
  const cost = (g.reroll?.costCp ?? 0) * pick.length;
  const order = ['roll', 'bank', 'push', 'double', 'call', 'raise', 'fold', 'sit'];
  rest.sort((a, b) => order.indexOf(a.move.type) - order.indexOf(b.move.type));
  /** A roll, push or re-roll: with real dice, ask for the faces first. */
  const go = (m: Move, label: string) => {
    const count = m.type === 'roll' ? g.dice.count : m.type === 'push' ? g.push?.dice ?? 0 : m.type === 'reroll' ? m.dice.length : 0;
    if (real && count) setAsk({ move: m, count, label });
    else play(m);
  };
  if (ask) {
    const spend = (s: DiceSpend) => {
      const faces = 'rolls' in s ? s.rolls : undefined;
      setAsk(null);
      play({ ...ask.move, ...(faces ? { faces } : {}) } as Move);
    };
    return (
      <div className="stack tight tv-moves" data-testid={`moves-${seat.id}`}>
        <DiceRoll die={g.dice.sides} max={ask.count} fixed label={`${ask.count}d${g.dice.sides}`} busy={busy} onRoll={spend} sumAbove={99} testid="tavern-dice"
          hint={`Roll ${ask.count}d${g.dice.sides} at the table and tap what each die shows, or let the app roll.`}
          extra={<button type="button" className="btn small ghost" onClick={() => setAsk(null)}>Back</button>} />
      </div>
    );
  }
  const h = seat.hand;
  return (
    <div className="stack tight tv-moves" data-testid={`moves-${seat.id}`}>
      {!rerolls.length && !hideHand && h && h.dice.length > 0 && (
        <span className="row"><SeatDice table={table} seat={seat} size={big ? 'lg' : 'md'} />{h.value !== null && <span className="tv-value">{h.value}</span>}</span>
      )}
      {rerolls.length > 0 && (
        <>
          <SeatDice table={table} seat={seat} pick={pick} setPick={setPick} size={big ? 'lg' : 'md'} />
          <span className="tiny muted">Tap dice to pick them, then re-roll{g.reroll?.costCp ? ` (${money(g.reroll.costCp)} a die, into the pot)` : ''}.</span>
          <button type="button" className={`${btn} gold`} disabled={busy || !pick.length} onClick={() => go({ type: 'reroll', dice: pick }, `Re-roll ${pick.length} ${pick.length === 1 ? 'die' : 'dice'}`)}>
            <i className="fa-solid fa-rotate" aria-hidden="true" /> Re-roll {pick.length ? `${pick.length} ${pick.length === 1 ? 'die' : 'dice'}` : '…'}{cost ? ` · ${money(cost)}` : ''}
          </button>
        </>
      )}
      {stakes.length > 0 && <StakeBoard table={table} stakes={stakes} play={play} busy={busy} big={big} />}
      {h?.bustPct !== undefined && rest.some((m) => m.move.type === 'push') && (
        <p className={`tv-bust${h.bustPct >= 50 ? ' high' : ''}`} data-testid="tavern-bust">{h.bustPct}% chance the next {g.dice.kind === 'cards' ? 'card' : 'roll'} busts you</p>
      )}
      <div className={`tv-move-row${big ? ' big' : ''}`}>
        {rest.map((m, i) => (
          <button key={i} type="button" className={`${btn}${m.move.type === 'bank' || m.move.type === 'call' || m.move.type === 'roll' ? ' primary' : ''}${m.move.type === 'double' ? ' gold' : ''}${m.move.type === 'fold' ? ' danger' : ''}`} disabled={busy} onClick={() => go(m.move, m.label)} data-testid={`tavern-move-${m.move.type}`}>
            {(m.move.type === 'push' || m.move.type === 'roll') && <i className={`fa-solid ${g.dice.kind === 'cards' ? 'fa-clone' : 'fa-dice'}`} aria-hidden="true" />} {m.label}
          </button>
        ))}
      </div>
    </div>
  );
}
