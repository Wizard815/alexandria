// The banned list (GM only): words and phrases the players' transcript never shows. A line that says one, or a run of
// words that sounds like it, is GM-only whichever mic heard it, past sessions included. Minerva's suggestions (from a
// revoked line) wait here, and next to that line in the transcript, until the GM keeps or drops them.
import { useState } from 'react';
import { ErrorBox, useAction, useToast } from '../../ui/index.tsx';
import { useLoad, useWorld } from '../../lib/world.tsx';

export interface Banned { id: string; text: string; status: 'on' | 'suggested'; sourceLine: string | null; note: string; createdAt: string }

export function useBanned() {
  const { w } = useWorld();
  return useLoad(() => w.call<{ banned: Banned[] }>('GET', '/audio/banned').then((r) => r.banned), [w], ['transcript-banned']);
}

/** Keep (or edit and keep) a suggestion, or drop it. Shared by the list and the transcript line. */
export function useBanActions(after?: (r: any) => void) {
  const { w } = useWorld();
  const a = useAction();
  return {
    ...a,
    keep: (b: Banned, text?: string) => a.run(async () => after?.(await w.call('PATCH', `/audio/banned/${b.id}`, { status: 'on', ...(text && text !== b.text ? { text } : {}) }))),
    drop: (b: Banned) => a.run(async () => after?.(await w.call('DELETE', `/audio/banned/${b.id}`))),
    add: (text: string) => a.run(async () => after?.(await w.call('POST', '/audio/banned', { text }))),
  };
}

export function SuggestionRow({ b, onDone }: { b: Banned; onDone?: (r: any) => void }) {
  const [text, setText] = useState(b.text);
  const act = useBanActions(onDone);
  return (
    <li className="au-ban sug" data-testid="au-ban-suggestion">
      <input value={text} maxLength={200} onChange={(e) => setText(e.target.value)} aria-label="Word or phrase to ban" />
      <button type="button" className="btn small primary" disabled={act.busy || !text.trim()} onClick={() => void act.keep(b, text.trim())}>Ban it</button>
      <button type="button" className="btn small" disabled={act.busy} onClick={() => void act.drop(b)}>No</button>
      {b.note && <span className="tiny faint au-ban-note">{b.note}</span>}
      {act.error && <span className="tiny err">{act.error}</span>}
    </li>
  );
}

export function BannedList() {
  const list = useBanned();
  const [text, setText] = useState('');
  const { toast, toastNode } = useToast();
  const act = useBanActions((r) => { void list.reload(); if (r?.hidden) toast(`${r.hidden} line${r.hidden === 1 ? '' : 's'} hidden from the players`); });
  const on = (list.data ?? []).filter((b) => b.status === 'on');
  const sug = (list.data ?? []).filter((b) => b.status === 'suggested');
  return (
    <section className="card" data-testid="au-banned">
      <h2>Banned from the players' transcript</h2>
      <p className="small muted">A line that says one of these (or something that sounds like it) is GM-only, whichever mic heard it, in past sessions too. Revoke a line in the transcript and pick "Ban words" to have Minerva pick the secret out of it.</p>
      <ErrorBox error={list.error ?? act.error} />
      {sug.length > 0 && (
        <>
          <h3 className="small">Waiting for you</h3>
          <ul className="au-bans">{sug.map((b) => <SuggestionRow key={b.id} b={b} onDone={(r) => { void list.reload(); if (r?.hidden) toast(`${r.hidden} line${r.hidden === 1 ? '' : 's'} hidden from the players`); }} />)}</ul>
        </>
      )}
      <form className="row" style={{ gap: 8 }} onSubmit={(e) => { e.preventDefault(); if (text.trim()) void act.add(text.trim()).then(() => setText('')); }}>
        <input value={text} maxLength={200} onChange={(e) => setText(e.target.value)} placeholder="A name, word or phrase" aria-label="Ban a word or phrase" style={{ flex: 1, minWidth: 0 }} />
        <button type="submit" className="btn" disabled={act.busy || !text.trim()}>Ban</button>
      </form>
      {on.length > 0 ? (
        <ul className="au-bans">
          {on.map((b) => (
            <li key={b.id} className="au-ban">
              <span className="au-ban-text">{b.text}</span>
              <button type="button" className="btn small" disabled={act.busy} onClick={() => void act.drop(b)} aria-label={`Remove ${b.text} from the banned list`}>Remove</button>
            </li>
          ))}
        </ul>
      ) : <p className="tiny faint">Nothing banned yet.</p>}
      <p className="tiny faint">Removing an entry does not bring hidden lines back: use Undo on a line for that.</p>
      {toastNode}
    </section>
  );
}
