// Play-by-post (librarian/src/features/playbypost): the Play-by-post page for players and the GM, phone first.
// A list of scenes (your turn and unread marked), one scene's posts with a composer, and for the GM a new-scene form,
// turn order, Discord channel and Close with a summary. Shown while the house rule play-by-post is on.
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { WebFeature } from '../registry.ts';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { when } from '../../lib/format.ts';
import { Empty, ErrorBox, Field, Loading, PageHead, useAction } from '../../ui/index.tsx';

interface Thread {
  id: string; title: string; status: 'open' | 'closed'; private: boolean; cast: string[]; turnOrder: string[]; turnIndex: number;
  turn: string | null; myTurn: boolean; turnSince: string | null; summary: string; updatedAt: string; unread: number; canPost: boolean;
  discordLinked: boolean; nudgeHours?: number | null; discordChannel?: string | null;
}
interface Post { id: string; authorId: string; voice: 'ic' | 'ooc' | 'note'; body: string; roll: { expr: string; total: number; note: string; terms: { term: string; dice: number[] }[] } | null; via: string; at: string; deleted: boolean }

const CSS = `
.pbp-list { display: grid; gap: 8px; }
.pbp-row { display: flex; gap: 8px; align-items: center; justify-content: space-between; text-align: left; width: 100%; }
.pbp-posts { display: grid; gap: 8px; max-width: 760px; }
.pbp-post { padding: 8px 10px; border-radius: 8px; background: var(--panel, rgba(127,127,127,.08)); }
.pbp-post.ooc { opacity: .85; font-style: italic; }
.pbp-post.note { border: 1px dashed var(--warn, #b8860b); }
.pbp-compose textarea { width: 100%; min-height: 84px; }
@media (max-width: 600px) { .pbp-compose .row { flex-wrap: wrap; } }
`;

function PbpPage() {
  const { w, isGM, members, nameOf } = useWorld();
  const [sp, setSp] = useSearchParams();
  const open = sp.get('scene');
  const list = useLoad<{ on: boolean; nudgeHours: number; threads: Thread[] }>(() => w.call('GET', '/pbp'), [w], ['pbp', 'mods']);
  const setOpen = (id: string | null) => { const n = new URLSearchParams(sp); if (id) n.set('scene', id); else n.delete('scene'); setSp(n); };
  const players = members.filter((m) => m.role === 'player');

  if (!list.data) return <div className="page"><PageHead title="Play-by-post" /><ErrorBox error={list.error} />{list.loading && <Loading />}</div>;
  if (!list.data.on) return <div className="page"><PageHead title="Play-by-post" /><Empty>{isGM ? 'Turn on Play-by-post under Mods to run scenes between sessions.' : 'The GM has not turned on play-by-post.'}</Empty></div>;
  return (
    <div className="page">
      <style>{CSS}</style>
      <PageHead title="Play-by-post" lead="Scenes that go on between sessions. Write in or out of character, and roll with /roll d20+5." />
      {open ? <Scene id={open} back={() => setOpen(null)} players={players} nameOf={nameOf} /> : (
        <div className="stack" style={{ gap: 12 }}>
          {isGM && <NewScene players={players} onMade={(id) => { void list.reload(); setOpen(id); }} />}
          <div className="pbp-list">
            {list.data.threads.length === 0 && <Empty>No scenes yet.</Empty>}
            {list.data.threads.map((t) => (
              <button key={t.id} className="card pbp-row" data-testid="pbp-scene" onClick={() => setOpen(t.id)}>
                <span className="stack" style={{ gap: 2 }}>
                  <strong>{t.title}{t.private && <i className="fa-solid fa-lock muted" title="Private: only its cast and the GM" style={{ marginLeft: 6 }} />}</strong>
                  <span className="muted small">{t.status === 'closed' ? 'Closed' : t.turn ? `${t.myTurn ? 'Your turn' : `${nameOf(t.turn)}'s turn`}` : 'Open'} · {when(t.updatedAt)}{t.discordLinked ? ' · Discord' : ''}</span>
                </span>
                <span className="row" style={{ gap: 6 }}>
                  {t.myTurn && t.status === 'open' && <span className="badge">Your turn</span>}
                  {t.unread > 0 && <span className="badge">{t.unread} new</span>}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function PlayerPicks({ players, value, onChange, label }: { players: { id: string; character_name: string | null; display_name: string }[]; value: string[]; onChange: (v: string[]) => void; label: string }) {
  return (
    <fieldset className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
      <legend className="small">{label}</legend>
      {players.map((p) => (
        <label key={p.id} className="small row" style={{ gap: 4 }}>
          <input type="checkbox" checked={value.includes(p.id)} onChange={(e) => onChange(e.target.checked ? [...value, p.id] : value.filter((x) => x !== p.id))} />
          {p.character_name || p.display_name}{value.includes(p.id) && label.startsWith('Turn') ? ` (${value.indexOf(p.id) + 1})` : ''}
        </label>
      ))}
    </fieldset>
  );
}

function NewScene({ players, onMade }: { players: any[]; onMade: (id: string) => void }) {
  const { w } = useWorld();
  const act = useAction();
  const [shown, setShown] = useState(false);
  const [title, setTitle] = useState('');
  const [cast, setCast] = useState<string[]>([]);
  const [order, setOrder] = useState<string[]>([]);
  const [priv, setPriv] = useState(false);
  const [channel, setChannel] = useState('');
  if (!shown) return <div><button className="btn primary" onClick={() => setShown(true)}><i className="fa-solid fa-plus" /> New scene</button></div>;
  const make = () => act.run(async () => {
    const t = await w.call<Thread>('POST', '/pbp', { title, cast, private: priv, turnOrder: order, discordChannel: channel.trim() || null });
    setShown(false); setTitle(''); setCast([]); setOrder([]); setPriv(false); setChannel('');
    onMade(t.id);
  });
  return (
    <div className="card stack" style={{ gap: 8 }} data-testid="pbp-new">
      <Field label="Title"><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="The night market" /></Field>
      <PlayerPicks players={players} value={cast} onChange={setCast} label="Who is in it (none = the whole party)" />
      <PlayerPicks players={cast.length ? players.filter((p) => cast.includes(p.id)) : players} value={order} onChange={setOrder} label="Turn order (tick in order; none = post any time)" />
      <label className="small row" style={{ gap: 4 }}><input type="checkbox" checked={priv} onChange={(e) => setPriv(e.target.checked)} /> Private: only the people in it can read it</label>
      <Field label="Discord channel id (optional)" help="Posts go there too, and players can use /post and /roll in it. Use a channel only these players can see."><input className="input" value={channel} onChange={(e) => setChannel(e.target.value)} inputMode="numeric" /></Field>
      <div className="row" style={{ gap: 8 }}>
        <button className="btn primary" disabled={act.busy || !title.trim()} onClick={make}>Open the scene</button>
        <button className="btn ghost" onClick={() => setShown(false)}>Cancel</button>
      </div>
      <ErrorBox error={act.error} />
    </div>
  );
}

function Scene({ id, back, players, nameOf }: { id: string; back: () => void; players: any[]; nameOf: (a: string | null | undefined) => string }) {
  const { w, isGM, me } = useWorld();
  const act = useAction();
  const s = useLoad<{ thread: Thread; posts: Post[] }>(() => w.call('GET', `/pbp/${id}`), [w, id], ['pbp']);
  const [body, setBody] = useState('');
  const [voice, setVoice] = useState<'ic' | 'ooc' | 'note'>('ic');
  const [summary, setSummary] = useState('');
  const [closing, setClosing] = useState(false);
  if (!s.data) return <div><button className="btn ghost small" onClick={back}>← Scenes</button><ErrorBox error={s.error} />{s.loading && <Loading />}</div>;
  const t = s.data.thread;
  const send = () => act.run(async () => { await w.call('POST', `/pbp/${id}/posts`, { body, voice }); setBody(''); await s.reload(); });
  const pass = () => act.run(async () => { await w.call('POST', `/pbp/${id}/pass`); await s.reload(); });
  const close = () => act.run(async () => { await w.call('POST', `/pbp/${id}/close`, { summary }); setClosing(false); await s.reload(); });
  const reopen = () => act.run(async () => { await w.call('PATCH', `/pbp/${id}`, { status: 'open' }); await s.reload(); });
  const take = (pid: string) => act.run(async () => { await w.call('DELETE', `/pbp/${id}/posts/${pid}`); await s.reload(); });
  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="row" style={{ gap: 8, justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <button className="btn ghost small" onClick={back}>← Scenes</button>
        <strong>{t.title}</strong>
        <span className="muted small">{t.status === 'closed' ? 'Closed' : t.turn ? (t.myTurn ? 'Your turn' : `${nameOf(t.turn)}'s turn`) : 'Post any time'}</span>
      </div>
      {t.turnOrder.length > 0 && <p className="small muted">Order: {t.turnOrder.map((a, i) => <span key={a} style={{ fontWeight: i === t.turnIndex ? 700 : 400 }}>{i ? ' → ' : ''}{nameOf(a)}</span>)}</p>}
      {t.summary && <div className="card small"><strong>Summary.</strong> {t.summary}</div>}
      <div className="pbp-posts" data-testid="pbp-posts">
        {s.data.posts.length === 0 && <Empty>No posts yet.</Empty>}
        {s.data.posts.map((p) => (
          <div key={p.id} className={`pbp-post ${p.voice}`}>
            <div className="row small" style={{ gap: 6, justifyContent: 'space-between' }}>
              <span><strong>{nameOf(p.authorId)}</strong>{p.voice === 'ooc' ? ' (out of character)' : p.voice === 'note' ? ' (GM note)' : ''}{p.via === 'discord' ? ' · Discord' : ''}</span>
              <span className="muted">{when(p.at)}{!p.deleted && (isGM || p.authorId === me) && <button className="btn tiny ghost" aria-label="Take down" onClick={() => take(p.id)}><i className="fa-solid fa-xmark" /></button>}</span>
            </div>
            {p.deleted ? <span className="muted small">Taken down</span> : p.roll
              ? <span>🎲 {p.roll.expr}{p.roll.note ? ` ${p.roll.note}` : ''}: <b>{p.roll.total}</b> <span className="muted small">({p.roll.terms.filter((x) => x.dice.length).map((x) => x.dice.join(', ')).join(' · ')})</span></span>
              : <div style={{ whiteSpace: 'pre-wrap' }}>{p.body}</div>}
          </div>
        ))}
      </div>
      {t.canPost && (
        <div className="pbp-compose stack" style={{ gap: 6 }}>
          <textarea className="input" value={body} onChange={(e) => setBody(e.target.value)} placeholder={voice === 'ic' ? 'What your character says and does…' : voice === 'note' ? 'Only you see GM notes' : 'Out of character, or /roll d20+5'} maxLength={4000} />
          <div className="row" style={{ gap: 8 }}>
            <select className="input" value={voice} onChange={(e) => setVoice(e.target.value as any)} aria-label="Voice">
              <option value="ic">In character</option>
              <option value="ooc">Out of character</option>
              {isGM && <option value="note">GM note</option>}
            </select>
            <button className="btn primary" disabled={act.busy || !body.trim()} onClick={send}>Post</button>
            {t.turn && (t.myTurn || isGM) && <button className="btn" disabled={act.busy} onClick={pass}>{t.myTurn ? 'Pass my turn' : 'Next turn'}</button>}
          </div>
        </div>
      )}
      {isGM && t.status === 'open' && (closing ? (
        <div className="card stack" style={{ gap: 6 }}>
          <Field label="Summary (players see it)"><textarea className="input" value={summary} onChange={(e) => setSummary(e.target.value)} /></Field>
          <div className="row" style={{ gap: 8 }}><button className="btn primary" disabled={act.busy} onClick={close}>Close the scene</button><button className="btn ghost" onClick={() => setClosing(false)}>Cancel</button></div>
          <span className="muted tiny">Minerva can write it: ask her to sum up this scene.</span>
        </div>
      ) : <div><button className="btn small" onClick={() => setClosing(true)}>Close with a summary…</button></div>)}
      {isGM && t.status === 'closed' && <div><button className="btn small" onClick={reopen}>Reopen</button></div>}
      {isGM && <p className="muted tiny">In it: {t.cast.length ? t.cast.map((a) => nameOf(a)).join(', ') : `the whole party (${players.length})`}{t.private ? ', private' : ''}{t.discordChannel ? ` · Discord channel ${t.discordChannel}` : ''}</p>}
      <ErrorBox error={act.error} />
    </div>
  );
}

const feature: WebFeature = {
  id: 'playbypost',
  gmRoutes: [{ path: 'pbp', element: <PbpPage /> }],
  playerRoutes: [{ path: 'pbp', element: <PbpPage /> }],
  gmNav: [{ to: 'pbp', group: 'run', label: 'Play-by-post', icon: 'fa-envelope-open-text', desc: 'Scenes between sessions, with turns, rolls and Discord' }],
  playerNav: [{ to: 'pbp', label: 'Play-by-post', icon: 'fa-envelope-open-text' }],
};
export default feature;
