// "What were these days?": when the GM passes several days, they split them up in order (2 downtime, 3 travel,
// 1 shopping, 1 stealing something). Downtime and travel days become Downtime rounds, one after another; the
// other days only go in the clock's log. Used by the Downtime button and the world clock (Table and Clock page).
import { useState } from 'react';
import { useWorld } from '../../lib/world.tsx';
import { ErrorBox, Modal, useAction } from '../../ui/index.tsx';
import { CSS } from './shared.tsx';

type Kind = 'downtime' | 'travel' | 'other';
interface Part { kind: Kind; days: number; label: string }
const KINDS: [Kind, string, string][] = [
  ['downtime', 'Downtime', 'fa-hourglass-half'],
  ['travel', 'Travel', 'fa-route'],
  ['other', 'Something else', 'fa-pen'],
];
const QUICK = ['Shopping', 'Resting', 'Stealing something', 'Waiting', 'In town'];
const plural = (n: number) => `${n} day${n === 1 ? '' : 's'}`;

export function DayPlan({ days, onClose, onDone }: { days: number; onClose: () => void; onDone?: (msg: string) => void }) {
  const { w, info } = useWorld();
  const act = useAction();
  const travelH = Number((info.settings as any).downtimeTravelHours ?? 2);
  const [parts, setParts] = useState<Part[]>([{ kind: 'downtime', days, label: '' }]);
  const used = parts.reduce((n, p) => n + p.days, 0);
  const left = days - used;
  const set = (i: number, p: Partial<Part>) => setParts(parts.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const add = (kind: Kind, label = '') => setParts([...parts, { kind, days: Math.max(1, left), label }]);
  const ok = left >= 0 && parts.every((p) => p.days >= 1 && (p.kind !== 'other' || p.label.trim()));
  const go = (list: Part[]) => act.run(async () => {
    const all = [...list.filter((p) => p.days > 0), ...(days - list.reduce((n, p) => n + p.days, 0) > 0 ? [{ kind: 'other' as Kind, days: days - list.reduce((n, p) => n + p.days, 0), label: 'Days pass' }] : [])];
    const x = await w.call<{ parts: { kind: Kind; status?: string }[] }>('POST', '/downtime/days', { parts: all.map((p) => ({ kind: p.kind, days: p.days, label: p.label.trim() || undefined })) });
    const rounds = x.parts.filter((p) => p.kind !== 'other').length;
    onDone?.(`${plural(days)} passed${rounds ? `. ${rounds === 1 ? 'Each player has a Downtime popup' : `${rounds} Downtime rounds: the first is open, the next opens when you close it`}` : ''}.`);
    onClose();
  });
  return (
    <Modal title={`What were these ${plural(days)}?`} onClose={onClose}>
      <div className="stack" data-testid="day-plan">
        <p className="small muted" style={{ margin: 0 }}>In order. Only downtime and travel days go to downtime (and count as study days); the rest go in the clock's log.</p>
        {parts.map((p, i) => (
          <div key={i} className="row" style={{ gap: 6, flexWrap: 'nowrap', alignItems: 'center' }} data-testid="day-plan-part">
            <span className="dt-step">
              <button type="button" className="btn small" aria-label="One day less" onClick={() => set(i, { days: Math.max(1, p.days - 1) })}>−</button>
              <input className="input" style={{ width: '3.2em' }} type="number" min={1} max={365} value={p.days} aria-label="Days" onChange={(e) => set(i, { days: Math.max(1, Math.min(365, Number(e.target.value) || 1)) })} />
              <button type="button" className="btn small" aria-label="One day more" onClick={() => set(i, { days: Math.min(365, p.days + 1) })}>＋</button>
            </span>
            <select className="input" style={{ width: 'auto', flex: '0 0 auto' }} value={p.kind} aria-label="Kind of days" onChange={(e) => set(i, { kind: e.target.value as Kind })}>
              {KINDS.filter(([k]) => k !== 'travel' || travelH > 0).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
            <input className="input" style={{ width: 'auto', flex: '1 1 140px', minWidth: 0 }} value={p.label} maxLength={80} onChange={(e) => set(i, { label: e.target.value })}
              placeholder={p.kind === 'other' ? 'What, e.g. Shopping' : p.kind === 'travel' ? 'Where to (optional)' : 'Where (optional)'} aria-label="What happened" />
            {parts.length > 1 && <button type="button" className="btn small ghost" aria-label="Remove" onClick={() => setParts(parts.filter((_, j) => j !== i))}>✕</button>}
          </div>
        ))}
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          {KINDS.filter(([k]) => k !== 'other' && (k !== 'travel' || travelH > 0)).map(([k, l, icon]) => <button key={k} type="button" className="btn small" disabled={left < 1} onClick={() => add(k)}><i className={`fa-solid ${icon}`} aria-hidden="true" /> {l}</button>)}
          {QUICK.map((q) => <button key={q} type="button" className="btn small ghost" disabled={left < 1} onClick={() => add('other', q)}>＋ {q}</button>)}
        </div>
        <p className={`small${left < 0 ? '' : ' muted'}`} style={{ margin: 0, color: left < 0 ? 'var(--danger)' : undefined }} data-testid="day-plan-left">
          {left < 0 ? `That is ${plural(-left)} too many.` : left > 0 ? `${plural(left)} left over: they just pass.` : `All ${plural(days)} are planned.`}
          {travelH > 0 && parts.some((p) => p.kind === 'travel') ? ` Travel days give ${travelH}h of downtime each.` : ''}
        </p>
        <ErrorBox error={act.error} />
        <div className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
          <button type="button" className="btn ghost" disabled={act.busy} onClick={() => void go([])} title="No downtime: the days only go in the clock's log">Just pass the days</button>
          <button type="button" className="btn primary" disabled={act.busy || !ok} onClick={() => void go(parts)} data-testid="day-plan-go">Pass {plural(days)}</button>
        </div>
      </div>
    </Modal>
  );
}

/**
 * "Pass days" for the world clock. With DownTime on, the GM says what the days were first; with it off, the clock
 * just moves.
 */
export function PassDays({ onDone, reason }: { onDone?: (msg: string) => void; reason?: string }) {
  const { w, info } = useWorld();
  const act = useAction();
  const [days, setDays] = useState(2);
  const [plan, setPlan] = useState(false);
  const on = (info.settings as any).downtimeOn === true;
  const pass = () => on ? setPlan(true) : act.run(async () => { await w.call('POST', '/clock/advance', { minutes: days * 1440, reason: reason || `${plural(days)} pass` }); onDone?.(`${plural(days)} passed`); });
  return (
    <span className="row" style={{ gap: 6, alignItems: 'center' }} data-testid="pass-days">
      <style>{CSS}</style>
      <span className="dt-step">
        <input className="input" type="number" min={1} max={365} value={days} aria-label="Days to pass" style={{ width: 64 }} onChange={(e) => setDays(Math.max(1, Math.min(365, Number(e.target.value) || 1)))} />
      </span>
      <button type="button" className="btn small" disabled={act.busy} onClick={() => void pass()} data-testid="pass-days-go">Pass days{on ? '…' : ''}</button>
      <ErrorBox error={act.error} />
      {plan && <DayPlan days={days} onClose={() => setPlan(false)} onDone={onDone} />}
    </span>
  );
}
