// The ending session: once the table chat ends and the recording stops, the session waits for the GM to approve a
// recap (Recaps page) before it finishes. The after-session work (the session cache, the embed and story bible batch)
// runs on that approval. The GM can also close it without a recap, or switch the wait off in World settings.
import { Link } from 'react-router-dom';
import { useWorld, useLoad } from '../../lib/world.tsx';
import { ErrorBox, useAction, useToast } from '../../ui/index.tsx';

export interface Closing { ending: boolean; since: string | null; live: boolean; waitsForRecap: boolean }
export const CLOSING_KEYS = ['session-closing', 'chat-session', 'recording', 'sessionlog'];

export function useClosing() {
  const { w, isGM } = useWorld();
  return useLoad<Closing>(() => (isGM ? w.call<Closing>('GET', '/sessionlog/closing') : Promise.resolve({ ending: false, since: null, live: false, waitsForRecap: true })), [w, isGM], CLOSING_KEYS);
}

/** The notice: on the Recaps page (inRecaps) and on the GM's Table (with a link to Recaps). Nothing when no session is ending. */
export function EndingNotice({ inRecaps = false }: { inRecaps?: boolean }) {
  const { w, info, isGM } = useWorld();
  const st = useClosing();
  const act = useAction();
  const s = st.data;
  if (!isGM || !s?.ending || s.live) return null;
  const skip = () => act.run(async () => { await w.call('POST', '/sessionlog/closing/close'); await st.reload(); });
  return (
    <div className="card stack tight" role="status" data-testid="session-ending" style={{ borderColor: 'var(--gold, #c9a227)' }}>
      <strong><i className="fa-solid fa-hourglass-half" aria-hidden="true" /> The session is ending</strong>
      <span className="small">
        It finishes when you approve a recap{inRecaps ? ' (Approve or Publish on a draft below)' : ''}. Then the assistants save their session cache and the
        after-session batch (search and story bible) runs.{s.since ? <span className="muted"> Ended {new Date(s.since).toLocaleString()}.</span> : null}
      </span>
      <ErrorBox error={act.error} />
      <div className="row" style={{ gap: 6 }}>
        {!inRecaps && <Link className="btn primary small" to={`/w/${info.slug}/gm/sessionlog`}>Write the recap</Link>}
        <button type="button" className="btn small" disabled={act.busy} onClick={() => void skip()}>Close without a recap</button>
      </div>
    </div>
  );
}

/** On the GM's Table. */
export function TableEnding() { return <EndingNotice />; }

/** World settings: whether ending a session waits for the recap. */
export function ClosingSettings() {
  const { w, info, reloadInfo } = useWorld();
  const act = useAction();
  const { toast, toastNode } = useToast();
  const on = (info.settings as any)?.recapClosesSession !== false;
  const save = (v: boolean) => act.run(async () => { await w.updateSettings({ recapClosesSession: v } as any); await reloadInfo(); toast('Saved'); });
  return (
    <section className="card stack">
      <h2>Ending a session</h2>
      <ErrorBox error={act.error} />
      <label className="row small" style={{ gap: 8 }}>
        <input type="checkbox" checked={on} disabled={act.busy} onChange={(e) => void save(e.target.checked)} data-testid="recap-closes-session" />
        <span>Wait for the recap: a session that ends stays "ending" until you approve its recap, and the after-session work runs then</span>
      </label>
      <p className="tiny muted">Off: the session finishes as soon as the table chat ends and the recording stops.</p>
      {toastNode}
    </section>
  );
}
