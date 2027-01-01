// The session wrap-up page (GM → Run → Session wrap-up), and the quick note form the ending card uses too.
// One place for the session that just ended: the recap the model drafted (edit or approve it), the table chat and the
// recording, the day-by-day log, and notes for the next sessions. A note goes into the session cache, so Minerva or the
// players' Squires read it from the next session on.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useWorld, useLoad } from '../../lib/world.tsx';
import { PageHead, ErrorBox, Empty, Loading, Markdown, useAction, useToast } from '../../ui/index.tsx';
import { when } from '../../lib/format.ts';
import type { Closing } from './closing.tsx';

export interface WrapNote {
  key: string; title: string; text: string; keep: boolean; for: string; forName: string; updatedAt: string;
  uses: number; usedAt: string | null; idle: number; check: { verdict: 'settled' | 'changed' | 'ok'; reason: string; at: string } | null;
}
interface Line { minutes: number; kind: string; text: string; label?: string; whoName?: string }
interface WrapUp {
  closing: Closing;
  chat: { id: string; title: string; startedAt: string; endedAt: string | null; messages: number } | null;
  recording: { id: string; name: string; startedAt: string; stoppedAt: string | null; lines: number } | null;
  recap: { id: string; title: string; markdown: string; version: number; approvedAt: string | null; entryId: string | null; usedModel: boolean; timeline: Line[] } | null;
  worldDate: string;
  players: { id: string; name: string }[];
  notes: WrapNote[];
}
const WRAP_KEYS = ['session-closing', 'chat-session', 'recording', 'sessionlog', 'wrapup'];
export const useWrapUp = () => { const { w } = useWorld(); return useLoad<WrapUp>(() => w.call('GET', '/sessionlog/wrapup'), [w], WRAP_KEYS); };

const time = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit', month: 'short', day: 'numeric' }) : '');
const length = (a: string, b: string | null) => { if (!b) return ''; const m = Math.round((Date.parse(b) - Date.parse(a)) / 60000); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`; };

/**
 * Right after a recap is approved: offer to share it with the players (publish it). Sharing runs the same leak check as
 * Publish on Recaps; when it finds GM-only text nothing is shared and the GM is sent to Recaps to look at it.
 */
export function ShareAsk({ draftId, onShared, onLater, publish }: { draftId: string; onShared?: () => void; onLater?: () => void; /** Recaps shares with its own Publish, which lists what the leak check found. */ publish?: () => Promise<unknown> }) {
  const { w, info } = useWorld();
  const act = useAction();
  const share = () => act.run(async () => { if (publish) { await publish(); return; } await w.call('POST', `/sessionlog/drafts/${draftId}/publish`, {}); onShared?.(); });
  return (
    <div className="card stack tight" role="status" data-testid="share-recap" style={{ borderColor: 'var(--gold, #c9a227)' }}>
      <strong>Recap approved. Share it with your players?</strong>
      <span className="small">They and their Squires can read it only once you share it.</span>
      <ErrorBox error={act.error} />
      <div className="row" style={{ gap: 6 }}>
        <button type="button" className="btn primary small" disabled={act.busy} onClick={() => void share()} data-testid="share-recap-yes">{act.busy ? 'Checking and sharing…' : 'Share with players'}</button>
        {act.error && <Link className="btn small" to={`/w/${info.slug}/gm/sessionlog?draft=${draftId}`}>Look at it in Recaps</Link>}
        {onLater && <button type="button" className="btn ghost small" disabled={act.busy} onClick={onLater} data-testid="share-recap-later">Not now</button>}
      </div>
    </div>
  );
}

/** One note for the next sessions: a line of text, who it is for, and whether it always stays (a world note). */
export function NoteForm({ players, onSaved, compact = false }: { players: { id: string; name: string }[]; onSaved?: (notes: WrapNote[]) => void; compact?: boolean }) {
  const { w } = useWorld();
  const act = useAction();
  const [text, setText] = useState('');
  const [who, setWho] = useState('gm');
  const [keep, setKeep] = useState(false);
  const save = () => act.run(async () => {
    const r = await w.call<{ notes: WrapNote[] }>('POST', '/sessionlog/wrapup/notes', { text, for: who, keep });
    setText(''); setKeep(false);
    onSaved?.(r.notes);
  });
  return (
    <div className="stack tight" data-testid="next-note-form">
      <textarea rows={compact ? 2 : 3} value={text} onChange={(e) => setText(e.target.value)} maxLength={1200} aria-label="Note for next session" style={{ width: "100%", fontFamily: "inherit" }}
        placeholder="e.g. The party owes Vex 50 gold; he wants it by the new moon" />
      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        <select value={who} onChange={(e) => setWho(e.target.value)} aria-label="Who the note is for">
          <option value="gm">For Minerva (you)</option>
          <option value="players">For every player</option>
          {players.map((p) => <option key={p.id} value={p.id}>For {p.name}</option>)}
        </select>
        <label className="row small" style={{ gap: 4 }}><input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} /> Always (world note)</label>
        <button type="button" className="btn primary small" disabled={act.busy || !text.trim()} onClick={() => void save()} data-testid="save-next-note">Save note</button>
      </div>
      <ErrorBox error={act.error} />
    </div>
  );
}

/** One note on the wrap-up page: when the assistant last used it, what Check notes said, edit and delete. */
function NoteRow({ n, onChange }: { n: WrapNote; onChange: () => void }) {
  const { w } = useWorld();
  const act = useAction();
  const [edit, setEdit] = useState<string | null>(null);
  const [keep, setKeep] = useState(n.keep);
  const path = `/sessionlog/wrapup/notes?key=${encodeURIComponent(n.key)}`;
  const save = () => act.run(async () => { await w.call('PUT', path, { text: edit, keep }); setEdit(null); onChange(); });
  const drop = () => act.run(async () => { await w.call('DELETE', path); onChange(); });
  const flag = n.check && n.check.verdict !== 'ok' ? n.check : null;
  return (
    <div className="stack tight" data-testid="next-note" data-check={n.check?.verdict ?? ''} style={flag ? { borderLeft: '3px solid var(--gold, #c9a227)', paddingLeft: 8 } : undefined}>
      <div className="row between">
        <span className="stack tight grow">
          <strong className="small">{n.title}</strong>
          {edit === null ? <span className="small">{n.text}</span> : (
            <>
              <textarea rows={3} value={edit} onChange={(e) => setEdit(e.target.value)} maxLength={1200} aria-label={`Edit note ${n.title}`} style={{ width: '100%', fontFamily: 'inherit' }} />
              <div className="row" style={{ gap: 6 }}>
                <label className="row small" style={{ gap: 4 }}><input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} /> Always (world note)</label>
                <button type="button" className="btn primary small" disabled={act.busy || !edit.trim()} onClick={() => void save()}>Save</button>
                <button type="button" className="btn ghost small" onClick={() => { setEdit(null); setKeep(n.keep); }}>Cancel</button>
              </div>
            </>
          )}
          <span className="tiny muted">
            {n.forName}{n.keep ? ' · world note' : ''} · {n.usedAt ? `last used ${when(n.usedAt)} (${n.uses}×)` : 'not used yet'}{n.idle > 0 ? ` · unused ${n.idle} session${n.idle === 1 ? '' : 's'}` : ''}
          </span>
          {flag && <span className="small" role="note"><i className="fa-solid fa-triangle-exclamation" aria-hidden="true" /> {flag.verdict === 'settled' ? 'Looks settled' : 'Looks changed'}: {flag.reason}</span>}
        </span>
        {edit === null && (
          <span className="row" style={{ gap: 4 }}>
            <button type="button" className="btn ghost small" aria-label={`Edit note ${n.title}`} disabled={act.busy} onClick={() => setEdit(n.text)}><i className="fa-solid fa-pen" aria-hidden="true" /></button>
            <button type="button" className="btn ghost small" aria-label={`Delete note ${n.title}`} disabled={act.busy} onClick={() => void drop()}><i className="fa-solid fa-trash" aria-hidden="true" /></button>
          </span>
        )}
      </div>
      <ErrorBox error={act.error} />
    </div>
  );
}

export function WrapUpPage() {
  const { w, info } = useWorld();
  const st = useWrapUp();
  const act = useAction();
  const { toast, toastNode } = useToast();
  const base = `/w/${info.slug}/gm`;
  const v = st.data;
  if (!v) return <div className="page"><PageHead title="Session wrap-up" /><ErrorBox error={st.error} />{!st.error && <Loading />}</div>;
  const c = v.closing;
  const asIs = () => act.run(async () => { await w.call('POST', '/sessionlog/closing/close'); toast('Recap approved, and the session is finished'); await st.reload(); });
  const approve = () => act.run(async () => { await w.call('POST', `/sessionlog/drafts/${v.recap!.id}/approve`); toast('Recap approved'); await st.reload(); });
  const check = () => act.run(async () => {
    const r = await w.call<{ checked: number; flagged: number }>('POST', '/sessionlog/wrapup/notes/check');
    toast(r.flagged ? `${r.flagged} of ${r.checked} notes look settled or changed: look at the marked ones` : `All ${r.checked} notes still look right`);
    await st.reload();
  });
  return (
    <div className="page wide" data-testid="wrapup-page">
      <PageHead title="Session wrap-up" lead={c.ending ? 'The session is ending. It finishes when you approve the recap.' : c.live ? 'A session is running.' : 'The last session, and your notes for the next ones.'} />
      <ErrorBox error={act.error ?? st.error} />
      <div className="cols">
        <section className="col-2 stack">
          {!c.ending && v.recap?.approvedAt && !v.recap.entryId && <ShareAsk draftId={v.recap.id} onShared={() => { toast('Shared with your players'); void st.reload(); }} />}
          <div className="card stack">
            <div className="row between">
              <h3 style={{ margin: 0 }}>Recap{v.recap ? `: ${v.recap.title}` : ''}</h3>
              {v.recap?.approvedAt ? <span className="chip">Approved {time(v.recap.approvedAt)}</span> : c.drafting ? <span className="chip">The model is drafting it…</span> : null}
            </div>
            {v.recap ? <Markdown text={v.recap.markdown} /> : <Empty>No recap yet.{c.drafting ? ' The model is drafting it.' : ''}</Empty>}
            <div className="row" style={{ gap: 6 }}>
              {v.recap && <Link className="btn small" to={`${base}/sessionlog?draft=${v.recap.id}`}>Edit in Recaps</Link>}
              {c.ending && <button type="button" className="btn primary small" disabled={act.busy || c.drafting} onClick={() => void asIs()} data-testid="wrapup-approve-as-is">Approve the recap as is</button>}
              {!c.ending && v.recap && !v.recap.approvedAt && <button type="button" className="btn small" disabled={act.busy} onClick={() => void approve()}>Approve</button>}
            </div>
            <p className="tiny muted">{v.recap?.usedModel ? 'Written by the model from the players’ transcript, the chat and what was recorded.' : 'Built from the recorded data.'} Approving it finishes an ending session: the assistants save their session cache and the after-session batch runs. {v.recap?.entryId ? 'It is published: your players can read it.' : 'Your players (and their Squires) can read it only once you share it.'}</p>
          </div>
          {v.recap && v.recap.timeline.length > 0 && (
            <div className="card stack">
              <h3 style={{ margin: 0 }}>Day by day</h3>
              {v.recap.timeline.map((l, i) => <div key={i} className="small"><span className="muted">{l.label ?? ''}</span> {l.text}{l.whoName ? <span className="muted"> · {l.whoName}</span> : null}</div>)}
            </div>
          )}
          <div className="card stack">
            <div className="row between">
              <h3 style={{ margin: 0 }}>Notes for the next sessions</h3>
              {v.notes.length > 0 && v.recap && <button type="button" className="btn small" disabled={act.busy} onClick={() => void check()} data-testid="check-notes">{act.busy ? 'Checking…' : 'Check notes'}</button>}
            </div>
            <p className="small muted">Saved in the session cache: Minerva (or the players’ Squires) read them from the next session on. A note leaves after two sessions nobody used it; a world note always stays. <strong>Check notes</strong> has the model read the latest recap and mark the notes it settled or changed; nothing is removed until you do it.</p>
            <NoteForm players={v.players} onSaved={() => { toast('Note saved'); void st.reload(); }} />
            {v.notes.length ? v.notes.map((n) => <NoteRow key={n.key} n={n} onChange={() => void st.reload()} />) : <p className="small muted">No notes yet.</p>}
          </div>
        </section>
        <aside className="col-1 stack" style={{ maxWidth: 380 }}>
          <div className="card stack tight">
            <h3 style={{ margin: 0 }}>The session</h3>
            {c.since && <span className="small">Ended {time(c.since)}</span>}
            {v.worldDate && <span className="small">In the world: {v.worldDate}</span>}
            {v.chat ? <span className="small">Table chat “{v.chat.title}”: {time(v.chat.startedAt)}{v.chat.endedAt ? `, ${length(v.chat.startedAt, v.chat.endedAt)}` : ''}, {v.chat.messages} messages</span> : <span className="small muted">No table chat.</span>}
            {v.recording ? <span className="small">Recording “{v.recording.name}”: {length(v.recording.startedAt, v.recording.stoppedAt) || 'still on'}, {v.recording.lines} transcript lines</span> : <span className="small muted">No recording.</span>}
          </div>
          <div className="card stack tight">
            <h3 style={{ margin: 0 }}>Links</h3>
            <Link className="tb-link" to={`${base}/sessionlog`}><i className="fa-solid fa-clock-rotate-left" aria-hidden="true" /> Recaps</Link>
            <Link className="tb-link" to={`${base}/chat`}><i className="fa-solid fa-comments" aria-hidden="true" /> Table chat</Link>
            <Link className="tb-link" to={`${base}/recordings`}><i className="fa-solid fa-record-vinyl" aria-hidden="true" /> Recordings and transcript</Link>
            <Link className="tb-link" to={`${base}/calendar`}><i className="fa-solid fa-calendar-days" aria-hidden="true" /> Calendar</Link>
            <Link className="tb-link" to={`${base}/session-cache`}><i className="fa-solid fa-box-archive" aria-hidden="true" /> Session cache</Link>
          </div>
        </aside>
      </div>
      {toastNode}
    </div>
  );
}
