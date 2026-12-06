// The ending session: once the table chat ends and the recording stops, the session waits for the GM to approve a
// recap before it finishes. The model drafts the recap as soon as the session is ending; the GM edits and approves it on
// Recaps, or approves the model's version as is. The after-session work (the session cache, the embed and story bible
// batch) runs on that approval. The wait can be switched off in World settings.
import { Link } from 'react-router-dom';
import { useWorld, useLoad } from '../../lib/world.tsx';
import { ErrorBox, useAction, useToast } from '../../ui/index.tsx';

export interface Closing { ending: boolean; since: string | null; live: boolean; waitsForRecap: boolean; draftId: string | null; drafting: boolean }
export const CLOSING_KEYS = ['session-closing', 'chat-session', 'recording', 'sessionlog'];

export function useClosing() {
  const { w, isGM } = useWorld();
  return useLoad<Closing>(() => (isGM ? w.call<Closing>('GET', '/sessionlog/closing') : Promise.resolve({ ending: false, since: null, live: false, waitsForRecap: true, draftId: null, drafting: false })), [w, isGM], CLOSING_KEYS);
}

/** The notice: on the Recaps page (inRecaps) and on the GM's Table (with a link to Recaps). Nothing when no session is ending. */
export function EndingNotice({ inRecaps = false, onOpen }: { inRecaps?: boolean; onOpen?: (draftId: string) => void }) {
  const { w, info, isGM } = useWorld();
  const st = useClosing();
  const act = useAction();
  const s = st.data;
  if (!isGM || !s?.ending || s.live) return null;
  const asIs = () => act.run(async () => { await w.call('POST', '/sessionlog/closing/close'); await st.reload(); });
  const edit = `/w/${info.slug}/gm/sessionlog${s.draftId ? `?draft=${s.draftId}` : ''}`;
  return (
    <div className="card stack tight" role="status" data-testid="session-ending" style={{ borderColor: 'var(--gold, #c9a227)' }}>
      <strong><i className="fa-solid fa-hourglass-half" aria-hidden="true" /> The session is ending</strong>
      <span className="small">
        {s.drafting ? 'The model is drafting the recap. ' : s.draftId ? 'The model drafted the recap. ' : ''}
        It finishes when you approve it: edit it first, or approve the model's version as is. Then the assistants save their session cache and the
        after-session batch (search and story bible) runs.{s.since ? <span className="muted"> Ended {new Date(s.since).toLocaleString()}.</span> : null}
      </span>
      <ErrorBox error={act.error} />
      <div className="row" style={{ gap: 6 }}>
        {inRecaps && onOpen && s.draftId
          ? <button type="button" className="btn primary small" onClick={() => onOpen(s.draftId!)}>Edit the recap</button>
          : !inRecaps && <Link className="btn primary small" to={edit}>{s.draftId ? 'Edit the recap' : 'Open Recaps'}</Link>}
        <button type="button" className="btn small" disabled={act.busy || s.drafting} onClick={() => void asIs()} data-testid="approve-as-is">{act.busy ? 'Approving…' : 'Approve the recap as is'}</button>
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
