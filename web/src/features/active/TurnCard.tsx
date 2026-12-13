// A creature-turn card (assistant mode's turn help, librarian features/active/turns.ts): what the creature does this
// turn, the temper a real d100 picked, and the dice already rolled. Approve applies what the tracker can (damage, a
// condition), Reroll rolls a fresh temper and pick, Dismiss lets it go. Used by the overlay cards, the GM phone and
// Minerva's thoughts window, so the three agree.
import type { LogRow } from './shared.tsx';

interface Proposal {
  combatant: { id: string; name: string }; temper: string; temperRoll: number; action: string; target: { id: string; name: string } | null;
  movement: string; narration: string; dice: string[]; damage: number; condition: string | null; needsSave: boolean; calls: unknown[]; source: 'model' | 'rules';
}

export const isTurnCard = (c: LogRow) => c.trigger === 'turn';

export function TurnCardBody({ c }: { c: LogRow }) {
  const p = c.args as Proposal;
  if (!p?.combatant) return <div className="act-card-sum">{c.summary}</div>;
  return (
    <div className="stack tight" data-testid="turn-card">
      <div className="act-card-sum">{p.combatant.name}: {p.action}{p.target ? ` on ${p.target.name}` : ''}</div>
      <div className="tiny"><span className="chip">{p.temper}</span> <span className="muted">d100 rolled {p.temperRoll}{p.source === 'rules' ? ' · picked by the rules' : ''}</span></div>
      <div className="tiny">{p.movement}.</div>
      {p.narration && <div className="tiny muted">“{p.narration}”</div>}
      {p.dice.map((d, i) => <div key={i} className="tiny">{d}</div>)}
      {p.needsSave && p.calls.length > 0 && <div className="tiny muted">Approve if the save fails.</div>}
      {!p.calls.length && <div className="tiny muted">Nothing for the tracker to change: Approve just logs it.</div>}
    </div>
  );
}

export function TurnCardButtons({ c, busy, decide }: { c: LogRow; busy: boolean; decide: (c: LogRow, verb: 'approve' | 'dismiss' | 'reroll') => void }) {
  return (
    <div className="row">
      <button type="button" className="btn small primary" disabled={busy} onClick={() => decide(c, 'approve')}>Approve</button>
      <button type="button" className="btn small" disabled={busy} title="Roll a new temper and pick again" onClick={() => decide(c, 'reroll')}><i className="fa-solid fa-dice" aria-hidden="true" /> Reroll</button>
      <button type="button" className="btn small ghost" disabled={busy} onClick={() => decide(c, 'dismiss')}>Dismiss</button>
    </div>
  );
}
