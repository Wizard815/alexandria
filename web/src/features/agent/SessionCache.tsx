// The assistant's session cache: the notes it keeps for itself and reads first on every message, one shelf for the
// GM's assistant and one per player. The live shelf grows during a session; when the session ends it is saved as that
// session's archive and its search index is made in the after-session batch. Before a session the GM presses Review:
// notes whose library page changed are brought up to date. Server: librarian/src/features/sessioncache.
import { useState } from 'react';
import { Empty, ErrorBox, Loading, PageHead, useAction } from '../../ui/index.tsx';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { when } from '../../lib/format.ts';
import { usePlayers } from '../../pages/gm/shared.tsx';

interface Note { id: string; sessionId: string; sessionName: string; title: string; text: string; source: string; keep: boolean; uses: number; idle: number; stale: boolean; by: 'agent' | 'auto' | 'gm' | 'player'; updatedAt: string; usedAt?: string | null }
interface Archive { sessionId: string; sessionName: string; notes: number; at: string }
interface Status { shelves: { account: string; notes: number; stale: number; kept: number }[]; sealed: { at: string; what: string } | null; reviewed: { at: string; what: string } | null; inSession: boolean }
interface Review { checked: number; current: number; refreshed: number; rewritten: number; stale: number; prepped: number }

const BY: Record<Note['by'], string> = { agent: 'kept by the assistant', auto: 'copied from what it read', gm: 'written by the GM', player: 'written by the player' };

export default function SessionCache() {
  const { info } = useWorld();
  const gm = info.role === 'gm';
  const players = usePlayers();
  const [shelf, setShelf] = useState('gm');
  const who = gm ? shelf : 'me';
  return (
    <div className="page wide">
      <PageHead title="Session cache" lead={gm
        ? 'What the assistants keep for themselves and read first on every message: Minerva’s shelf and one per player. It grows during a session, is saved with that session when it ends, and is ready for the next one. Review it before a session to bring notes up to date with the library.'
        : 'What your assistant keeps for itself and reads first, so it does not have to look things up twice. Saved with each session; only you and the GM can read it.'} />
      <ReviewBar gm={gm} />
      {gm && (
        <label className="field" style={{ maxWidth: 320 }}><span className="label">Shelf</span>
          <select value={shelf} onChange={(e) => setShelf(e.target.value)} data-testid="sc-shelf">
            <option value="gm">Minerva (your assistant)</option>
            {players.map((p) => <option key={p.id} value={p.id}>{p.character_name || p.display_name}</option>)}
          </select>
        </label>
      )}
      <Shelf key={who} account={who} readOnly={gm && who !== 'gm'} />
    </div>
  );
}

function ReviewBar({ gm }: { gm: boolean }) {
  const { w } = useWorld();
  const status = useLoad<Status | null>(() => (gm ? w.call('GET', '/cache/status') : Promise.resolve(null)), [w, gm]);
  const act = useAction();
  const [done, setDone] = useState<Review | null>(null);
  const s = status.data;
  const review = () => act.run(async () => { setDone(await w.call<Review>('POST', '/cache/review')); await status.reload(); });
  return (
    <div className="card stack tight" data-testid="sc-review">
      <div className="row between" style={{ alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span className="small">
          {!gm ? 'Bring your Squire’s notes up to date with the library before the session.' : <>
            {s?.sealed ? <>Last saved: {when(s.sealed.at)} ({s.sealed.what}). </> : 'Not saved with a session yet. '}
            {s?.reviewed ? <>Last reviewed {when(s.reviewed.at)}.</> : null}
          </>}
        </span>
        <button type="button" className="btn small primary" disabled={act.busy} onClick={() => void review()} data-testid="sc-review-btn">
          <i className="fa-solid fa-rotate" aria-hidden="true" /> {act.busy ? 'Reviewing…' : 'Review before the session'}
        </button>
      </div>
      <span className="tiny faint">{gm
        ? 'Review reads the library pages the notes came from: a copied note is refreshed, a note the assistant wrote is rewritten by your chat model (one call per changed note), and a page that is gone is marked. Then each player’s Squire gets its prep for the session: last session, open goals, their sheet, notebook and cache. Pre-flight runs this too.'
        : 'Review refreshes notes whose page changed and writes your Squire’s prep for the session. Your GM’s pre-flight does this for everyone too.'}</span>
      {done && <span className="small" role="status">{done.checked} checked: {done.current} up to date, {done.refreshed} refreshed, {done.rewritten} rewritten, {done.stale} marked changed; {gm ? `${done.prepped} players’ Squires prepped.` : done.prepped ? 'Squire prepped.' : ''}</span>}
      <ErrorBox error={act.error} />
    </div>
  );
}

function Shelf({ account, readOnly }: { account: string; readOnly: boolean }) {
  const { w } = useWorld();
  const q = account === 'me' ? '' : `?account=${encodeURIComponent(account)}`;
  const live = useLoad<{ notes: Note[] }>(() => w.call('GET', `/cache${q}`), [w, account]);
  const past = useLoad<{ sessions: Archive[] }>(() => w.call('GET', `/cache/sessions${q}`), [w, account]);
  const act = useAction();
  const notes = live.data?.notes ?? [];
  const toggleKeep = (n: Note) => act.run(async () => { await w.call('PUT', `/cache/${n.id}${q}`, { keep: !n.keep }); await live.reload(); });
  const drop = (n: Note) => act.run(async () => { await w.call('DELETE', `/cache/${n.id}${q}`); await live.reload(); });
  return (
    <div className="stack">
      <ErrorBox error={act.error} />
      <section className="card stack tight" data-testid="sc-live">
        <h2 style={{ margin: 0 }}>Now ({notes.length})</h2>
        {live.loading && !notes.length ? <Loading what="notes" /> : !notes.length ? <Empty>Nothing kept yet. The assistant adds notes as it digs things up.</Empty> : notes.map((n) => (
          <article key={n.id} className="stack tight" style={{ borderTop: '1px solid var(--line, #3333)', paddingTop: 8 }} data-testid="sc-note">
            <div className="row between" style={{ alignItems: 'flex-start', gap: 8 }}>
              <strong>{n.title}</strong>
              <span className="row" style={{ gap: 6 }}>
                {n.keep && <span className="badge" title="Rides along in every session">kept</span>}
                {n.stale && <span className="badge warn" title="Its library page changed since; Review brings it up to date">page changed</span>}
                {!readOnly && <button type="button" className="btn small" disabled={act.busy} onClick={() => void toggleKeep(n)}>{n.keep ? 'Unkeep' : 'Keep'}</button>}
                {!readOnly && <button type="button" className="btn small danger" disabled={act.busy} onClick={() => void drop(n)} aria-label={`Drop ${n.title}`}>Drop</button>}
              </span>
            </div>
            <p className="read small" style={{ margin: 0 }}>{n.text}</p>
            <span className="tiny faint">{BY[n.by]}{n.source ? ` · from ${n.source}` : ''} · {n.usedAt ? `last used ${when(n.usedAt)} (${n.uses}×)` : 'never used yet'}{n.idle > 0 ? ` · unused ${n.idle} session${n.idle === 1 ? '' : 's'}` : ''} · saved {when(n.updatedAt)}</span>
          </article>
        ))}
      </section>
      <section className="card stack tight" data-testid="sc-past">
        <h2 style={{ margin: 0 }}>Past sessions</h2>
        {!past.data?.sessions.length ? <span className="small muted">None yet: a session’s notes are saved here when it ends.</span> : past.data.sessions.map((s) => <PastSession key={s.sessionId} s={s} q={q} />)}
      </section>
    </div>
  );
}

function PastSession({ s, q }: { s: Archive; q: string }) {
  const { w } = useWorld();
  const [open, setOpen] = useState(false);
  const notes = useLoad<{ notes: Note[] } | null>(() => (open ? w.call('GET', `/cache/sessions/${encodeURIComponent(s.sessionId)}${q}`) : Promise.resolve(null)), [w, open, s.sessionId]);
  return (
    <details onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary className="small" style={{ cursor: 'pointer' }}>{s.sessionName || s.sessionId} · {s.notes} notes · {when(s.at)}</summary>
      {notes.data?.notes.map((n) => <p key={n.id} className="small" style={{ margin: '4px 0 0 12px' }}><strong>{n.title}:</strong> {n.text}</p>)}
    </details>
  );
}
