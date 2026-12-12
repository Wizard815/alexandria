// Giant's Twenty-One laid out like a blackjack table: the House deals at the top (its hole card face down until the
// hand ends), every other gambler's spot along the felt with their bet and the cards they drew, your own spot at the
// bottom, and the shoe in the corner (cards left, the cut card, shuffles). No pot: each spot plays the House alone.
import { DiceRow, money } from './Dice.tsx';
import type { Seat, Table } from './types.ts';

export function ShoeMeter({ shoe }: { shoe: NonNullable<Table['shoe']> }) {
  const pct = Math.round((shoe.left / shoe.size) * 100);
  const cut = Math.round((shoe.cutAt / shoe.size) * 100);
  return (
    <div className="tv-shoe" role="meter" aria-valuemin={0} aria-valuemax={shoe.size} aria-valuenow={shoe.left} aria-label={`The shoe: ${shoe.left} of ${shoe.size} cards left; the cut card comes out at ${shoe.cutAt}`} data-testid="tavern-shoe">
      <span className="tiny">Shoe {shoe.left}/{shoe.size}</span>
      <span className="tv-shoe-bar"><span style={{ width: `${pct}%` }} /><i style={{ left: `${cut}%` }} title="The cut card" /></span>
      <span className="tiny muted">{shoe.left <= shoe.cutAt ? 'Cut card out: shuffle next hand' : `Shuffle at the cut card (${shoe.cutAt} left)`}{shoe.shuffles > 1 ? ` · shuffle ${shoe.shuffles}` : ''}</span>
    </div>
  );
}

/** The cards a seat ended the last hand with (shown faded while bets go down for the next). */
const lastHand = (t: Table, s: Seat) => (s.hand?.dice.length ? null : [...(s.history ?? ((s as any).last ? [(s as any).last] : []))].reverse().find((r) => r.round === t.round - 1) ?? null);

function Spot({ table: t, seat: s, you, turn }: { table: Table; seat: Seat; you?: boolean; turn: boolean }) {
  const h = s.hand;
  const prev = lastHand(t, s);
  const state = !h ? (s.sitOut ? 'Sitting out' : '') : h.waiting || h.bust ? '' : h.value === 21 && h.dice.length === 2 ? 'Twenty-one!' : h.done ? (h.revealed ? '' : 'Stands') : turn ? 'Deciding…' : '';
  const result = h?.revealed && h.stakeCp ? (h.paidCp > h.stakeCp ? `Won ${money(h.paidCp - h.stakeCp)}` : h.paidCp === h.stakeCp ? 'Push' : 'Lost') : '';
  return (
    <div className={`tv-bj-spot${you ? ' you' : ''}${turn ? ' turn' : ''}${s.status !== 'in' ? ' out' : ''}`} data-testid={you ? 'tavern-bj-you' : undefined}>
      <div className="tv-bj-cards">{h && h.dice.length > 0 ? <DiceRow dice={t.game.dice} values={h.dice} size={you ? 'lg' : 'md'} /> : prev ? <span className="tv-bj-prev" title="Last hand"><DiceRow dice={t.game.dice} values={prev.dice} size="sm" /> <span className="tiny">{prev.bust ? 'bust' : prev.value}</span></span> : <span className="tv-bj-empty" aria-hidden="true" />}</div>
      <div className="tv-bj-name">
        {!!h?.stakeCp && <span className="tv-chip inline" title={`Bet ${money(h.stakeCp)}`}>{money(h.stakeCp).replace(/ /g, ' ')}</span>}
        <b>{you ? 'You' : s.name}</b>
        {h && h.value !== null && h.dice.length > 0 && <span className="tv-bj-value">{h.bust ? 'bust' : h.value}</span>}
      </div>
      {(state || result) && <span className={`tiny ${result.startsWith('Won') ? 'ok' : result === 'Lost' ? 'tv-bad' : 'muted'}`}>{result || state}{h?.doubled ? ' · doubled' : ''}</span>}
    </div>
  );
}

export function BlackjackTable({ table: t, me }: { table: Table; me?: Seat }) {
  const house = t.seats.find((s) => s.kind === 'house');
  const others = t.seats.filter((s) => s.kind !== 'house' && s.id !== me?.id && s.status !== 'out');
  const hv = house?.hand;
  const hp = house ? lastHand(t, house) : null;
  return (
    <div className="tv-bj" data-testid="tavern-blackjack">
      <div className="tv-bj-dealer">
        <div className="tv-bj-cards">{hv && hv.dice.length > 0 ? <DiceRow dice={t.game.dice} values={hv.dice} size="md" /> : hp ? <span className="tv-bj-prev" title="Last hand"><DiceRow dice={t.game.dice} values={hp.dice} size="sm" /> <span className="tiny">{hp.bust ? 'bust' : hp.value}</span></span> : <span className="tv-bj-empty" aria-hidden="true" />}</div>
        <span className="tv-bj-name"><b>The House</b>{hv && hv.value !== null && hv.dice.length > 0 && <span className="tv-bj-value">{hv.bust ? 'bust' : hv.value}</span>}</span>
        {t.shoe && <ShoeMeter shoe={t.shoe} />}
      </div>
      <p className="tv-bj-rule">Blackjack pays 3 to 2 · The House draws to 16 and stands on 17</p>
      {others.length > 0 && <div className="tv-bj-row">{others.map((s) => <Spot key={s.id} table={t} seat={s} turn={t.pending.includes(s.id)} />)}</div>}
      {me && <Spot table={t} seat={me} you turn={t.pending.includes(me.id)} />}
    </div>
  );
}
