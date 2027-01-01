// "Pass days" for the world clock. With DownTime on, the GM says what the days were first (the downtime addon's day
// plan, drawn through the dayPlan slot); with it off or not here, the clock just moves.
import { useState } from 'react';
import { useWorld } from '../../lib/world.tsx';
import { ErrorBox, useAction } from '../../ui/index.tsx';
import { Slot, hasSlot } from '../../ui/Slot.tsx';

const plural = (n: number) => `${n} day${n === 1 ? '' : 's'}`;

export function PassDays({ onDone, reason }: { onDone?: (msg: string) => void; reason?: string }) {
  const { w, info } = useWorld();
  const act = useAction();
  const [days, setDays] = useState(2);
  const [plan, setPlan] = useState(false);
  const on = (info.settings as any).downtimeOn === true && hasSlot('dayPlan');
  const pass = () => on ? setPlan(true) : act.run(async () => { await w.call('POST', '/clock/advance', { minutes: days * 1440, reason: reason || `${plural(days)} pass` }); onDone?.(`${plural(days)} passed`); });
  return (
    <span className="row" style={{ gap: 6, alignItems: 'center' }} data-testid="pass-days">
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
        <input className="input" type="number" min={1} max={365} value={days} aria-label="Days to pass" style={{ width: 64, textAlign: 'center' }} onChange={(e) => setDays(Math.max(1, Math.min(365, Number(e.target.value) || 1)))} />
      </span>
      <button type="button" className="btn small" disabled={act.busy} onClick={() => void pass()} data-testid="pass-days-go">Pass days{on ? '…' : ''}</button>
      <ErrorBox error={act.error} />
      {plan && <Slot name="dayPlan" days={days} onClose={() => setPlan(false)} onDone={onDone} />}
    </span>
  );
}
