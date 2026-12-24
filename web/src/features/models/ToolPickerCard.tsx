// Admin > Models > Tool picker: an optional decision model (the 'pick' job) that reads every tool and names the few a
// message needs, before the assistant answers. Which chats ask it, how its picks are used, and a box to try an ask.
import { useState } from 'react';
import { useAuth } from '../../lib/auth.tsx';
import { useLoad } from '../../lib/world.tsx';
import { ErrorBox, Switch } from '../../ui/index.tsx';

type Harness = 'gm' | 'player' | 'helper' | 'task';
interface Settings { on: boolean; mode: 'narrow' | 'add'; gm: boolean; player: boolean; helper: boolean; task: boolean; max: number; timeoutMs: number }
interface Status { settings: Settings; model: boolean; sinceStart: { picks: number; cached: number; failed: number; avgMs: number | null } }
interface Tried { names: string[]; ms: number; note?: string; toolbox: number }

const WHO: Record<Harness, string> = { gm: 'Minerva (GM)', player: 'Player chats', helper: 'Squire', task: 'Macros and spoken commands' };
const Toggle = ({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) => (
  <span className="row small" style={{ gap: 8 }}><Switch checked={checked} onChange={onChange} label={label} /><span>{label}</span></span>
);

export default function ToolPickerCard() {
  const { client } = useAuth();
  const st = useLoad(() => client.request<Status>('GET', '/api/admin/toolpick'), []);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('How far is Kelpford from here, and can we make it before the festival?');
  const [harness, setHarness] = useState<Harness>('gm');
  const [tried, setTried] = useState<Tried | null>(null);
  const [busy, setBusy] = useState(false);
  const s = st.data;
  const save = async (patch: Partial<Settings>) => {
    setError(null);
    try { await client.request('PUT', '/api/admin/toolpick', patch); await st.reload(); } catch (e: any) { setError(String(e?.message ?? e)); }
  };
  const tryIt = async () => {
    setError(null); setTried(null); setBusy(true);
    try { setTried(await client.request<Tried>('POST', '/api/admin/toolpick/test', { text, harness })); } catch (e: any) { setError(String(e?.message ?? e)); }
    setBusy(false);
  };
  if (!s) return <section className="card" data-testid="tool-picker"><strong>Tool picker</strong><ErrorBox error={st.error} /></section>;
  const live = s.settings.on && s.model;
  return (
    <section className="card stack" aria-label="Tool picker" data-testid="tool-picker">
      <div className="card-head">
        <strong>Tool picker</strong>
        <span className={`chip ${live ? 'green' : ''}`}>{live ? 'on' : s.settings.on ? 'no model set yet' : 'off'}</span>
      </div>
      <p className="muted small" style={{ margin: 0 }}>
        Optional. Before an assistant answers, a model of its own reads every tool Alexandria has and names the few the message needs. It helps small chat models that pick the wrong tool. Set its model in the Tool picker row above; it adds one short call per new message (picks are kept for an hour).
      </p>
      <Toggle checked={s.settings.on} onChange={(v) => void save({ on: v })} label="Tool picker on" />
      <label className="field">How its picks are used
        <select value={s.settings.mode} onChange={(e) => void save({ mode: e.target.value as Settings['mode'] })} aria-label="How its picks are used">
          <option value="narrow">Narrow: only the picks and a few core tools (best for small models)</option>
          <option value="add">Add: the usual tools, plus the picks if they were missing</option>
        </select>
      </label>
      <div className="row" style={{ flexWrap: 'wrap', gap: 16 }}>
        {(Object.keys(WHO) as Harness[]).map((h) => <Toggle key={h} checked={s.settings[h]} onChange={(v) => void save({ [h]: v })} label={WHO[h]} />)}
      </div>
      <span className="tiny muted" data-testid="pick-counts">Since start: {s.sinceStart.picks} picks{s.sinceStart.avgMs != null ? ` (${s.sinceStart.avgMs} ms each)` : ''}, {s.sinceStart.cached} from the hour’s memory, {s.sinceStart.failed} missed (the usual tools were used).</span>
      <div className="stack tight">
        <strong className="small">Try an ask</strong>
        <textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} aria-label="Ask to try" />
        <div className="row" style={{ gap: 8 }}>
          <select value={harness} onChange={(e) => setHarness(e.target.value as Harness)} aria-label="Asked in">
            {(Object.keys(WHO) as Harness[]).map((h) => <option key={h} value={h}>{WHO[h]}</option>)}
          </select>
          <button type="button" className="btn small" disabled={!s.model || !text.trim() || busy} onClick={() => void tryIt()}>{busy ? 'Picking…' : 'Try it'}</button>
        </div>
        {tried && (
          <span className="small" data-testid="pick-tried">
            Out of {tried.toolbox} tools it picks <strong>{tried.names.length ? tried.names.join(', ') : 'none'}</strong> in {tried.ms} ms.{tried.note ? ` ${tried.note}` : ''}
          </span>
        )}
      </div>
      <ErrorBox error={error} />
    </section>
  );
}
