// Your-turn help in the Squire card (assistant mode's turn help, librarian features/playerhelp/turn.ts): when the
// combat tracker reaches this player's character, their Squire offers 2 or 3 options from their own sheet. Only this
// player gets them. An option with a roll opens the one roll prompt every player roll uses (ui/DiceRoll.tsx, or the
// sheet's version that starts from a check's bonus); the server rolls it, or takes the faces rolled at the table, and
// posts it to the table chat when a session is open.
import { useState } from 'react';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { DiceRoll, type DiceSpend } from '../../ui/DiceRoll.tsx';
import { showDice } from '../../ui/DiceTray.tsx';
import { SheetDiceRoll } from '../sheet/bonuses.tsx';

export interface TurnRoll { die: number; count: number; bonus?: number; check?: string; label: string; kind: 'attack' | 'check' | 'save' | 'damage' | 'heal'; damage?: string }
export interface TurnOption { text: string; roll?: TurnRoll }
export interface TurnOffer { key: string; round: number; character: string; squire: string; options: TurnOption[]; scripted: boolean; model: string | null; ms: number; at: string }
interface Rolled { total: number; faces: number[]; bonus: number; label: string; posted: boolean; natural: number | null }

/** This player's offer for their turn now (null when it is not their turn), kept fresh by the live events. */
export function useTurnOffer() {
  const { w, isGM } = useWorld();
  return useLoad<{ on: boolean; offer: TurnOffer | null }>(() => (isGM ? Promise.resolve({ on: false, offer: null }) : w.call('GET', '/helper/turn')), [w, isGM], ['squire-turn', 'combat']);
}

export default function TurnHelp() {
  const { w } = useWorld();
  const t = useTurnOffer();
  const [rolling, setRolling] = useState<number | null>(null);
  const [rolled, setRolled] = useState<Record<string, Rolled>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const offer = t.data?.offer;
  if (!t.data?.on || !offer) return null;
  const go = async (fn: () => Promise<void>) => { setBusy(true); setError(''); try { await fn(); } catch (e: any) { setError(e?.message ?? String(e)); } finally { setBusy(false); } };
  const roll = (i: number, spend: DiceSpend) => go(async () => {
    const r = await w.call<Rolled>('POST', '/helper/turn/roll', { option: i, spend });
    const asked = offer.options[i]?.roll;
    if (asked && !('rolls' in spend) && !('sum' in spend)) showDice({ dice: [{ sides: asked.die, faces: r.faces }], bonus: r.bonus, label: r.label });
    setRolled((x) => ({ ...x, [`${offer.key}:${i}`]: r }));
    setRolling(null);
  });
  const again = () => go(async () => { await w.call('POST', '/helper/turn', {}); await t.reload(); });
  const sign = (n: number) => (n >= 0 ? `+ ${n}` : `− ${Math.abs(n)}`);
  return (
    <div className="quick-turn" data-testid="squire-turn" role="status">
      <div className="row between">
        <strong><i className="fa-solid fa-dice-d20" aria-hidden /> Your turn, {offer.character}</strong>
        <button type="button" className="btn small ghost" disabled={busy} onClick={() => void again()} title={`Ask ${offer.squire} again`}>Again</button>
      </div>
      <ul className="quick-turn-list">
        {offer.options.map((o, i) => {
          const r = rolled[`${offer.key}:${i}`];
          return (
            <li key={i} data-testid="squire-turn-option">
              <span>{o.text}</span>
              {o.roll && !r && rolling !== i && <button type="button" className="btn small" disabled={busy} onClick={() => setRolling(i)} data-testid="squire-turn-roll">Roll {o.roll.label}</button>}
              {o.roll && rolling === i && (o.roll.check
                ? <SheetDiceRoll check={o.roll.check} die={o.roll.die} max={o.roll.count} label={o.roll.label} editBonus busy={busy} onRoll={(s) => void roll(i, s)} extra={<button type="button" className="btn small ghost" onClick={() => setRolling(null)}>Cancel</button>} testid="turn-roll" />
                : <DiceRoll die={o.roll.die} max={o.roll.count} label={o.roll.label} bonus={o.roll.bonus} editBonus={o.roll.bonus === undefined} busy={busy} onRoll={(s) => void roll(i, s)} extra={<button type="button" className="btn small ghost" onClick={() => setRolling(null)}>Cancel</button>} testid="turn-roll" />)}
              {r && (
                <span className="small" data-testid="squire-turn-result"><strong>{r.label}: {r.total}</strong>{r.faces.length ? ` (${r.faces.join(' + ')}${r.bonus ? ` ${sign(r.bonus)}` : ''})` : ''}{r.natural === 20 ? ', a natural 20!' : r.natural === 1 ? ', a natural 1' : ''}{o.roll?.kind === 'attack' && o.roll.damage ? `. On a hit: ${o.roll.damage}` : ''}{r.posted ? '. Shown at the table.' : ''}</span>
              )}
            </li>
          );
        })}
      </ul>
      <p className="muted tiny" style={{ margin: 0 }}>{offer.scripted ? 'From your sheet' : `${(offer.ms / 1000).toFixed(1)} s`} · only you see this</p>
      {error && <p className="error small" role="alert">{error}</p>}
    </div>
  );
}
