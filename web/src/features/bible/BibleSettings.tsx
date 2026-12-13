// World settings: when the background model work (embeddings, story bible) may run, so it does not add up calls all day.
// Outside a session what comes in waits and goes as one batch when the session ends, once a day, or on "Update now".
import { useWorld, useLoad } from '../../lib/world.tsx';
import { ErrorBox, useAction, useToast } from '../../ui/index.tsx';

const CHOICES: [string, string, string][] = [
  ['session', 'During sessions', 'Runs while a session is running. What comes in at other times waits for one batch: when the session ends, the daily batch, or Update now.'],
  ['always', 'Any time', 'Runs whenever something is waiting, all day. Costs the most calls.'],
  ['off', 'Off', 'Never runs by itself, not even in the batches. Update now and Refresh world still work; what was made stays.'],
];

interface Waiting { embeddings: number; bible: number; factVectors: number }
interface Schedule { embedRuns: string; bibleRuns: string; daily: string | null; inSession: boolean; running: boolean; waiting: Waiting; last: { at: string; reason: string; what: string } | null }

function Choice({ label, value, busy, onPick }: { label: string; value: string; busy: boolean; onPick: (v: string) => void }) {
  return (
    <div className="stack tight">
      <strong className="small">{label}</strong>
      <div className="tabs" role="radiogroup" aria-label={label}>
        {CHOICES.map(([v, text]) => <button key={v} type="button" role="radio" aria-checked={value === v} disabled={busy} className={`btn small${value === v ? ' on' : ''}`} onClick={() => onPick(v)}>{text}</button>)}
      </div>
      <p className="small muted">{CHOICES.find((c) => c[0] === value)?.[2]}</p>
    </div>
  );
}

export default function BibleSettings() {
  const { w, reloadInfo } = useWorld();
  const st = useLoad<Schedule>(() => w.call('GET', '/search/schedule'), [w], ['settings', 'chat-session', 'recording']);
  const act = useAction();
  const { toast, toastNode } = useToast();
  const s = st.data;
  const save = (patch: Record<string, unknown>) => act.run(async () => { await w.updateSettings(patch as any); await reloadInfo(); await st.reload(); toast('Saved'); });
  const now = () => act.run(async () => {
    const r = await w.call<{ started: boolean; note?: string; waiting: Waiting }>('POST', '/search/catch-up');
    toast(r.started ? 'Sending what waits, as one batch' : r.note ?? 'Nothing to send');
    await st.reload();
  });
  if (!s) return <section className="card"><ErrorBox error={st.error} /></section>;
  const n = s.waiting.embeddings + s.waiting.bible + s.waiting.factVectors;
  const reason: Record<string, string> = { 'session ended': 'after the session ended', daily: 'the daily batch', manual: 'Update now' };
  return (
    <section className="card stack" data-testid="model-schedule">
      <h2>Background model work</h2>
      <p className="small muted">Search by meaning (embeddings) and the story bible each send model calls when pages change. Your own requests always go first.</p>
      <ErrorBox error={act.error ?? st.error} />
      <Choice label="Embeddings" value={s.embedRuns} busy={act.busy} onPick={(v) => void save({ embedRuns: v })} />
      <Choice label="Story bible" value={s.bibleRuns} busy={act.busy} onPick={(v) => void save({ bibleRuns: v })} />
      <label className="row small" style={{ gap: 8 }}>
        <input type="checkbox" checked={!!s.daily} disabled={act.busy} onChange={(e) => void save({ modelsDaily: e.target.checked ? '04:00' : 'off' })} />
        <span>Daily batch at</span>
        <input className="input" type="time" style={{ width: 'auto' }} disabled={act.busy || !s.daily} value={s.daily ?? '04:00'} onChange={(e) => e.target.value && void save({ modelsDaily: e.target.value })} />
        <span className="muted">(server time; only sends something when pages changed)</span>
      </label>
      <div className="row between">
        <span className="small">
          {s.running ? 'A batch is running now.' : n ? `Waiting: ${[s.waiting.embeddings && `${s.waiting.embeddings} page copies to embed`, s.waiting.bible && `${s.waiting.bible} for the story bible`, s.waiting.factVectors && `${s.waiting.factVectors} fact vectors`].filter(Boolean).join(', ')}.` : 'Nothing is waiting.'}
          {s.last && <span className="muted"> Last batch {new Date(s.last.at).toLocaleString()} ({reason[s.last.reason] ?? s.last.reason}): {s.last.what}.</span>}
        </span>
        <button type="button" className="btn small" disabled={act.busy || s.running || !n} onClick={() => void now()}>Update now</button>
      </div>
      {toastNode}
    </section>
  );
}
