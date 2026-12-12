// Opening hours on the world clock, as one form field: "Open all day and night" or "from … to …" (past midnight is
// fine). The same shape as the server's core/hours.ts: { always, from, to } in minutes after midnight. Used by casinos;
// shops and other places can use it as well.
import { Field } from './index.tsx';

export interface Hours { always: boolean; from: number; to: number }

const hhmm = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const mins = (s: string) => { const [h, m] = s.split(':').map(Number); return (h || 0) * 60 + (m || 0); };

/** value null = "Random" (only when allowRandom). */
export function HoursField({ value, onChange, allowRandom, label = 'Opening hours', testid = 'hours' }: { value: Hours | null; onChange: (h: Hours | null) => void; allowRandom?: boolean; label?: string; testid?: string }) {
  const mode = value === null ? 'random' : value.always ? 'always' : 'set';
  return (
    <Field label={label} help="On the world clock. Outside these hours players see a closed sign and cannot join.">
      <div className="row" style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
        <select className="input" style={{ width: 'auto', flex: '1 1 10em' }} value={mode} data-testid={`${testid}-mode`} onChange={(e) => onChange(e.target.value === 'random' ? null : e.target.value === 'always' ? { always: true, from: 0, to: 0 } : { always: false, from: value && !value.always ? value.from : 18 * 60, to: value && !value.always ? value.to : 4 * 60 })}>
          {allowRandom && <option value="random">Random</option>}
          <option value="always">Open all day and night</option>
          <option value="set">Opens and closes</option>
        </select>
        {value && !value.always && <span className="row" style={{ flexWrap: 'nowrap', gap: '0.5rem', alignItems: 'center' }}>
          <input className="input" style={{ width: '9em', flex: '0 0 auto' }} type="time" aria-label="Opens at" value={hhmm(value.from)} onChange={(e) => onChange({ ...value, from: mins(e.target.value) })} data-testid={`${testid}-from`} />
          <span className="small muted">to</span>
          <input className="input" style={{ width: '9em', flex: '0 0 auto' }} type="time" aria-label="Closes at" value={hhmm(value.to)} onChange={(e) => onChange({ ...value, to: mins(e.target.value) })} data-testid={`${testid}-to`} />
        </span>}
      </div>
    </Field>
  );
}
