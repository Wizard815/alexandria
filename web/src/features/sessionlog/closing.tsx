// The ending session: once the table chat ends and the recording stops, the session waits for the GM to approve a
// recap before it finishes. The model drafts the recap as soon as the session is ending; the GM edits and approves it on
// Recaps, or approves the model's version as is. The after-session work (the session cache, the embed and story bible
// batch) runs on that approval. The wait can be switched off in World settings.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useWorld, useLoad } from '../../lib/world.tsx';
import { ErrorBox, useAction, useToast } from '../../ui/index.tsx';
import { NoteForm, ShareAsk, useWrapUp } from './wrapup.tsx';

export interface Closing { ending: boolean; since: string | null; live: boolean; waitsForRecap: boolean; draftId: string | null; drafting: boolean; modelFailed?: boolean }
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
  const [noting, setNoting] = useState(false);
  const [saved, setSaved] = useState('');
  // The recap just approved here: offer to share it, then say so.
  const [ask, setAsk] = useState<string | null>(null);
  const [shared, setShared] = useState(false);
  const s = st.data;
  if (isGM && s && !s.ending && !s.live && ask) return <ShareAsk draftId={ask} onShared={() => { setAsk(null); setShared(true); }} onLater={() => setAsk(null)} />;
  if (isGM && s && !s.ending && !s.live && shared) return <p className="small" role="status">The recap is shared with your players.</p>;
  if (!isGM || !s?.ending || s.live) return null;
  const asIs = () => act.run(async () => { const r = await w.call<{ draftId: string | null }>('POST', '/sessionlog/closing/close'); setShared(false); setAsk(r.draftId); await st.reload(); });
  const stop = () => act.run(async () => { await w.call('POST', `/sessionlog/drafts/${s.draftId}/stop`); await st.reload(); });
  const edit = `/w/${info.slug}/gm/sessionlog${s.draftId ? `?draft=${s.draftId}` : ''}`;
  return (
    <div className="card stack tight" role="status" data-testid="session-ending" style={{ borderColor: 'var(--gold, #c9a227)' }}>
      <strong><i className="fa-solid fa-hourglass-half" aria-hidden="true" /> The session is ending</strong>
      <span className="small">
        {s.drafting ? 'The model is drafting the recap. You can already open and edit what was recorded, or stop the model. ' : s.modelFailed ? "The model didn't write the recap: the draft is only what was recorded, mostly quotes. Open it to ask again or write it yourself. " : s.draftId ? 'The recap is drafted. ' : ''}
        It finishes when you approve it: edit it first, or approve the model's version as is. Then the assistants save their session cache and the
        after-session batch (search and story bible) runs. Then you can share it with your players.{s.since ? <span className="muted"> Ended {new Date(s.since).toLocaleString()}.</span> : null}
      </span>
      <ErrorBox error={act.error} />
      <div className="row" style={{ gap: 6 }}>
        {inRecaps && onOpen && s.draftId
          ? <button type="button" className="btn primary small" onClick={() => onOpen(s.draftId!)}>Edit the recap</button>
          : !inRecaps && <Link className="btn primary small" to={edit}>{s.draftId ? 'Edit the recap' : 'Open Recaps'}</Link>}
        <button type="button" className="btn small" disabled={act.busy || s.drafting} onClick={() => void asIs()} data-testid="approve-as-is">{act.busy ? 'Approving…' : 'Approve the recap as is'}</button>
        {s.drafting && s.draftId && <button type="button" className="btn small" disabled={act.busy} onClick={() => void stop()} data-testid="stop-drafting">Stop the model</button>}
        <button type="button" className="btn ghost small" onClick={() => { setNoting(!noting); setSaved(''); }} aria-expanded={noting} data-testid="add-next-note"><i className="fa-solid fa-note-sticky" aria-hidden="true" /> Add a note</button>
        <Link className="btn ghost small" to={`/w/${info.slug}/gm/wrapup`} data-testid="open-wrapup"><i className="fa-solid fa-up-right-from-square" aria-hidden="true" /> Open</Link>
      </div>
      {noting && <QuickNote onSaved={(t) => { setSaved(t); setNoting(false); }} />}
      {saved && <span className="tiny" role="status">Saved for next session: {saved}</span>}
    </div>
  );
}

/** The ending card's quick note: one line for the next session, then approve as is. */
function QuickNote({ onSaved }: { onSaved: (title: string) => void }) {
  const wu = useWrapUp();
  return <NoteForm compact players={wu.data?.players ?? []} onSaved={(notes) => onSaved(notes[0]?.title ?? 'note')} />;
}

/** The top bar, beside Start session: while a session is ending, one button to its recap (the wrap-up page). */
export function RecapButton() {
  const { info, isGM } = useWorld();
  const st = useClosing();
  const s = st.data;
  if (!isGM || !s?.ending || s.live) return null;
  return (
    <Link className="btn small primary dmx-recap" to={`/w/${info.slug}/gm/wrapup`} data-testid="recap-btn" title="The session is ending: read, edit or approve its recap">
      <i className={`fa-solid ${s.drafting ? 'fa-spinner fa-spin' : 'fa-scroll'}`} aria-hidden="true" /> <span>Recap</span>
    </Link>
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
