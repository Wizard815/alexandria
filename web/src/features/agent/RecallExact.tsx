// "Exact words": a moment the Squire recalled from the table transcript (librarian/src/features/playerhelp/recall.ts).
// The Squire tells the gist for free; the words themselves are a History check (Intelligence) when the world asks for
// one: the shared roll prompt, the server adds the History bonus from the sheet. A pass shows the lines; a miss shows
// who spoke and when, and that moment stays out of reach until the next session. Shown under a Squire chat answer
// (ChatParts.tsx, citations marked recall) and under a quick answer (QuickHelp.tsx).
import { useState } from 'react';
import { useWorld } from '../../lib/world.tsx';
import { DiceRoll, type DiceSpend } from '../../ui/DiceRoll.tsx';
import { showDice } from '../../ui/DiceTray.tsx';

interface Check { roll: boolean; dc: number; bonus: number; known: boolean; adv: 'adv' | 'dis' | 'fail' | null; locked: boolean; remembered: boolean; tried: { total: number; dc: number; pass: boolean } | null }
interface MomentView { moment: { id: string; session: string; at: string; current: boolean; speakers: string[] }; check: Check; lines?: { speaker: string; text: string }[] }
interface Settled { pass: boolean; roll?: { d20: number; bonus: number; total: number | null; dc: number }; lines?: { speaker: string; text: string }[]; hint?: string; speakers?: string[] }

const d20 = () => 1 + Math.floor(Math.random() * 20);
const signed = (n: number) => (n >= 0 ? `+${n}` : String(n));

export function RecallExact({ id, title, compact }: { id: string; title: string; compact?: boolean }) {
  const { w } = useWorld();
  const [view, setView] = useState<MomentView | null>(null);
  const [done, setDone] = useState<Settled | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const open = async () => {
    setBusy(true); setError('');
    try { setView(await w.call<MomentView>('GET', `/helper/recall/moment/${encodeURIComponent(id)}`)); } catch (e: any) { setError(e?.message ?? String(e)); } finally { setBusy(false); }
  };
  const roll = async (s: DiceSpend) => {
    if (!view) return;
    // Rolled here: one d20, or two with advantage or disadvantage (the server keeps the right one). Tapped: the faces.
    const two = view.check.adv === 'adv' || view.check.adv === 'dis';
    const d20s = 'rolls' in s ? s.rolls : 'sum' in s ? [s.sum] : two ? [d20(), d20()] : [d20()];
    setBusy(true); setError('');
    try {
      const r = await w.call<Settled>('POST', '/helper/recall/exact', { line: id, d20s });
      if (!('rolls' in s) && !('sum' in s)) showDice({ dice: [{ sides: 20, faces: d20s }], total: r.roll?.total ?? undefined, bonus: r.roll?.bonus, label: 'History' });
      setDone(r);
    } catch (e: any) { setError(e?.message ?? String(e)); } finally { setBusy(false); }
  };
  const lines = done?.lines ?? view?.lines;
  return (
    <div className="recall-exact" data-testid="recall-exact">
      {!view && (
        <button type="button" className={`btn small ghost${compact ? ' quick-link' : ''}`} onClick={() => void open()} disabled={busy} data-testid="recall-open">
          <i className={`fa-solid ${busy ? 'fa-spinner fa-spin' : 'fa-quote-left'}`} aria-hidden /> Exact words ({title})
        </button>
      )}
      {view && !lines && !done && (
        view.check.locked
          ? <p className="small muted" data-testid="recall-locked">You tried to remember {title} word for word this session and it slipped away. It may come back next session.</p>
          : (
            <div className="small">
              <p style={{ margin: '4px 0' }}>
                Remember {title} word for word: History check, DC {view.check.dc}{view.moment.current ? '' : ' (an earlier session)'}.
                {view.check.known ? ` Your History is ${signed(view.check.bonus)}.` : ' Your sheet has no History bonus yet, so it counts as +0.'}
              </p>
              <DiceRoll die={20} label="History" bonus={view.check.bonus} advantage={view.check.adv} busy={busy} onRoll={(s) => void roll(s)} testid="recall-roll" />
            </div>
          )
      )}
      {done && !done.pass && (
        <p className="small" data-testid="recall-miss">
          {done.roll ? `${done.roll.d20} ${signed(done.roll.bonus)} = ${done.roll.total ?? 'fail'} against DC ${done.roll.dc}. ` : ''}{done.hint} {done.speakers?.length ? `It was ${done.speakers.join(', ')} talking.` : ''}
        </p>
      )}
      {lines && (
        <blockquote className="small recall-lines" data-testid="recall-lines" style={{ margin: '4px 0' }}>
          {done?.roll ? <p className="muted" style={{ margin: '0 0 4px' }}>{done.roll.d20} {signed(done.roll.bonus)} = {done.roll.total} against DC {done.roll.dc}: you remember it.</p> : null}
          {lines.map((l, i) => <p key={i} style={{ margin: 0 }}><strong>{l.speaker}:</strong> {l.text}</p>)}
        </blockquote>
      )}
      {error && <p className="error small" role="alert">{error}</p>}
    </div>
  );
}
