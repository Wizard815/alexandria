// The Crew: everyone in the party at a glance. A card per player, then the pets, companions, mounts and NPCs travelling
// with them, then the party's pouch and the links to every other page about the party. It is the first page of the GM's
// Players area (the area opens on it) and a page every player has. Only the GM adds, edits or removes crew members.
// See librarian/src/features/crew.
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import type { WebFeature } from '../registry.ts';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { coins } from '../../lib/format.ts';
import { Empty, ErrorBox, Field, Loading, PageHead, useAction } from '../../ui/index.tsx';
import { menuEntries } from '../../layouts/GMMenu.tsx';
import { availableLinks } from '../../lib/playerNav.ts';
import { HpBar, type PartyRow, CSS as SHEET_CSS } from '../sheet/shared.tsx';

type Kind = 'pet' | 'companion' | 'mount' | 'npc';
interface Mate { id: string; kind: Kind; name: string; owner: string; note: string; hp: number | null; maxHp: number | null; ac: number | null }
interface MnPlayer { accountId: string; goals: { rel: string; title: string; heat: string }[]; notes: string }
interface Minerva { enabled: boolean; arc?: { title: string } | null; threads?: { rel: string; title: string; heat: string; kind: 'hook' | 'goal' }[]; players?: MnPlayer[] }
interface Overview { coins: 'gsc' | 'all' | 'gold'; players: { id: string; cp: number | null; items: unknown[]; waiting: number }[]; party: { items: unknown[]; waiting: number } }

const KIND: Record<Kind, { label: string; icon: string }> = {
  pet: { label: 'Pet', icon: 'fa-paw' },
  companion: { label: 'Companion', icon: 'fa-user-shield' },
  mount: { label: 'Mount', icon: 'fa-horse' },
  npc: { label: 'NPC', icon: 'fa-user' },
};

/** The party's other pages, for the links under the cards. */
const PLAYER_LINKS = ['journal', 'inventory', 'sheet', 'messages', 'calendar', 'downtime', 'whiteboard', 'people'];

function CrewPage() {
  const { w, isGM, members, nameOf, info } = useWorld();
  const base = `/w/${info.slug}${isGM ? '/gm' : ''}`;
  const crew = useLoad<{ crew: Mate[] }>(() => w.call('GET', '/crew'), [w], ['crew', 'member']);
  const live = useLoad<any>(() => w.live(), [w], ['presence', 'coin']);
  const vitals = useLoad<{ players: PartyRow[] }>(() => (isGM ? w.call('GET', '/sheet/party') : Promise.resolve({ players: [] })), [w, isGM], ['sheet', 'combat', 'member']);
  const packs = useLoad<Overview | null>(() => (isGM ? w.call('GET', '/inventory/overview') : Promise.resolve(null)), [w, isGM], ['item', 'item-moved', 'item-removed', 'coin', 'approval']);
  // The campaign memory: each player's goals (their quests) and the GM's notes on them, the arc and the open threads. GM only.
  const mn = useLoad<Minerva | null>(() => (isGM ? w.call<Minerva>('GET', '/minerva').catch(() => null) : Promise.resolve(null)), [w, isGM], ['minerva', 'member']);
  const story = mn.data?.enabled ? mn.data : null;
  const [editing, setEditing] = useState<Mate | 'new' | null>(null);

  const players = members.filter((m) => m.role === 'player');
  const here = new Set<string>((live.data?.here ?? []).map((h: any) => h.account_id));
  const mates = crew.data?.crew ?? [];
  const ownerName = (o: string) => (o === 'party' ? 'the party' : nameOf(o));
  const fmt = (cp: number) => coins(cp, packs.data?.coins ?? 'gsc');

  const links = isGM
    ? menuEntries().filter((e) => e.group === 'players' && e.to !== 'crew').map((e) => ({ to: e.to, label: e.label, icon: e.icon, desc: e.desc }))
    : availableLinks(info.settings).filter((l) => PLAYER_LINKS.includes(l.to)).map((l) => ({ ...l, desc: '' }));

  return (
    <div className="page wide crew">
      <style>{SHEET_CSS}{CREW_CSS}</style>
      <PageHead title="Crew" lead={isGM ? 'Everyone in the party at a glance: the players, then their pets, companions and mounts. The party’s pouch and every other party page are underneath.' : 'Everyone travelling together: the players, their pets, companions and mounts, then the party’s pouch.'} />

      <h2 className="crew-h">Players</h2>
      {!players.length ? <Empty>No players yet.{isGM ? ' Invite some under Sharing & keys.' : ''}</Empty> : (
        <div className="crew-grid" data-testid="crew-players">
          {players.map((p) => {
            const v = vitals.data?.players.find((r) => r.accountId === p.id);
            const pack = packs.data?.players.find((r) => r.id === p.id);
            const theirs = mates.filter((m) => m.owner === p.id);
            const mp = story?.players?.find((r) => r.accountId === p.id);
            const firstNote = (mp?.notes ?? '').split('\n').filter((l) => !l.trim().startsWith('#')).map((l) => l.replace(/^[>*\-\s]+/, '').trim()).find(Boolean) ?? '';
            return (
              <article key={p.id} className="card crew-card" data-testid={`crew-player-${p.id}`}>
                <header>
                  <i className="fa-solid fa-user crew-icon" aria-hidden="true" />
                  <div>
                    <strong>{p.character_name || p.display_name}</strong>
                    <div className="muted small">{p.character_name ? p.display_name : 'Player'}{here.has(p.id) ? ' · here now' : ''}</div>
                  </div>
                  {here.has(p.id) && <span className="crew-here" title="Here now" aria-label="Here now" />}
                </header>
                {v && <>
                  {v.maxHp !== null && <HpBar hp={v.hp} maxHp={v.maxHp} tempHp={v.tempHp} small />}
                  <div className="small muted">{v.hp === null ? 'HP not set' : `HP ${v.hp}${v.maxHp !== null ? ` / ${v.maxHp}` : ''}`}{v.conditions.length ? ` · ${v.conditions.join(', ')}` : ''}</div>
                </>}
                {pack && <div className="small">{pack.cp === null ? '' : `${fmt(pack.cp)} · `}{pack.items.length} {pack.items.length === 1 ? 'item' : 'items'}{pack.waiting ? ` · ${pack.waiting} waiting` : ''}</div>}
                {theirs.length > 0 && <div className="crew-with small">With: {theirs.map((m) => <span key={m.id}><i className={`fa-solid ${KIND[m.kind].icon}`} aria-hidden="true" /> {m.name}</span>)}</div>}
                {mp && <div className="crew-goals small" data-testid="crew-goals"><span className="muted">Goals:</span> {mp.goals.length ? mp.goals.slice(0, 3).map((g) => g.title).join(' · ') : 'none yet'}</div>}
                {firstNote && <div className="crew-note small muted" title={mp?.notes}><span>Your notes:</span> {firstNote.length > 110 ? `${firstNote.slice(0, 110)}…` : firstNote}</div>}
                {isGM && <div className="crew-links small"><Link to={`${base}/sheets?player=${p.id}`}>Sheet</Link><Link to={`${base}/party`}>Pack</Link>{story && <Link to={`${base}/minerva?tab=players`}>Notes and goals</Link>}</div>}
              </article>
            );
          })}
        </div>
      )}

      <h2 className="crew-h">Pets, companions and mounts</h2>
      {crew.error && !crew.data ? <ErrorBox error={crew.error} /> : !crew.data ? <Loading what="the crew" /> : (
        <div className="crew-grid" data-testid="crew-mates">
          {mates.map((m) => (
            <article key={m.id} className="card crew-card" data-testid={`crew-mate-${m.id}`}>
              <header>
                <i className={`fa-solid ${KIND[m.kind].icon} crew-icon`} aria-hidden="true" />
                <div>
                  <strong>{m.name}</strong>
                  <div className="muted small">{KIND[m.kind].label} · with {ownerName(m.owner)}</div>
                </div>
              </header>
              {m.maxHp !== null && <HpBar hp={m.hp} maxHp={m.maxHp} tempHp={0} small />}
              {(m.hp !== null || m.ac !== null) && <div className="small muted">{m.hp !== null ? `HP ${m.hp}${m.maxHp !== null ? ` / ${m.maxHp}` : ''}` : ''}{m.hp !== null && m.ac !== null ? ' · ' : ''}{m.ac !== null ? `AC ${m.ac}` : ''}</div>}
              {m.note && <p className="small crew-note">{m.note}</p>}
              {isGM && <div className="crew-links small"><button type="button" className="link" onClick={() => setEditing(m)} data-testid="crew-edit">Edit</button></div>}
            </article>
          ))}
          {isGM && (
            <button type="button" className="card crew-card crew-add" onClick={() => setEditing('new')} data-testid="crew-add">
              <i className="fa-solid fa-plus" aria-hidden="true" /> Add a pet, companion or mount
            </button>
          )}
          {!isGM && !mates.length && <Empty>Nobody else travels with the party yet.</Empty>}
        </div>
      )}
      {isGM && editing && <MateForm key={editing === 'new' ? 'new' : editing.id} mate={editing === 'new' ? null : editing} onDone={() => { setEditing(null); void crew.reload(); }} />}

      <h2 className="crew-h">The party</h2>
      <div className="crew-grid">
        <article className="card crew-card" data-testid="crew-party">
          <header><i className="fa-solid fa-sack-dollar crew-icon" aria-hidden="true" /><div><strong>Party stash</strong><div className="muted small">The coin and gear everyone shares</div></div></header>
          <div className="small">
            {live.data?.purse ? fmt(live.data.purse.cp) : 'The shared pouch is off'}
            {packs.data ? ` · ${packs.data.party.items.length} ${packs.data.party.items.length === 1 ? 'item' : 'items'}${packs.data.party.waiting ? ` · ${packs.data.party.waiting} waiting` : ''}` : ''}
          </div>
          <div className="crew-links small"><Link to={`${base}/${isGM ? 'party' : 'inventory'}`}>Open</Link></div>
        </article>
        {story && (
          <article className="card crew-card" data-testid="crew-story">
            <header><i className="fa-solid fa-scroll crew-icon" aria-hidden="true" /><div><strong>Quests and threads</strong><div className="muted small">{story.arc ? `Arc: ${story.arc.title}` : 'No arc open'}</div></div></header>
            {(story.threads ?? []).length ? (
              <ul className="crew-threads small">{(story.threads ?? []).slice(0, 6).map((t) => <li key={t.rel}>{t.title} <span className="muted">· {t.kind === 'hook' ? 'hook' : 'player goal'}, {t.heat}</span></li>)}</ul>
            ) : <div className="small muted">No open threads yet.</div>}
            <div className="crew-links small"><Link to={`${base}/clueboard`}>Clue board</Link><Link to={`${base}/minerva`}>Open in Minerva</Link></div>
          </article>
        )}
      </div>
      <nav className="crew-tiles" aria-label="Party pages" data-testid="crew-tiles">
        {links.map((l) => (
          <Link key={l.to} to={`${base}/${l.to}`} className="card crew-tile">
            <i className={`fa-solid ${l.icon}`} aria-hidden="true" />
            <span><strong>{l.label}</strong>{l.desc && <span className="muted small">{l.desc}</span>}</span>
          </Link>
        ))}
      </nav>
    </div>
  );
}

function MateForm({ mate, onDone }: { mate: Mate | null; onDone: () => void }) {
  const { w, members } = useWorld();
  const act = useAction();
  const [kind, setKind] = useState<Kind>(mate?.kind ?? 'pet');
  const [name, setName] = useState(mate?.name ?? '');
  const [owner, setOwner] = useState(mate?.owner ?? 'party');
  const [hp, setHp] = useState(mate?.hp?.toString() ?? '');
  const [maxHp, setMaxHp] = useState(mate?.maxHp?.toString() ?? '');
  const [ac, setAc] = useState(mate?.ac?.toString() ?? '');
  const [note, setNote] = useState(mate?.note ?? '');
  const num = (s: string) => (s.trim() === '' ? null : Number(s));
  const save = (e: FormEvent) => { e.preventDefault(); void act.run(async () => {
    const body = { kind, name: name.trim(), owner, maxHp: num(maxHp), ac: num(ac), note, ...(mate ? { hp: num(hp) } : {}) };
    if (mate) await w.call('PATCH', `/crew/${mate.id}`, body); else await w.call('POST', '/crew', body);
    onDone();
  }); };
  const remove = () => { if (mate && window.confirm(`Remove ${mate.name} from the crew?`)) void act.run(async () => { await w.call('DELETE', `/crew/${mate.id}`); onDone(); }); };
  return (
    <form className="card stack crew-form" onSubmit={save} data-testid="crew-form">
      <h3>{mate ? `Edit ${mate.name}` : 'Add to the crew'}</h3>
      <div className="crew-form-row">
        <Field label="Kind"><select value={kind} onChange={(e) => setKind(e.target.value as Kind)}>{(Object.keys(KIND) as Kind[]).map((k) => <option key={k} value={k}>{KIND[k].label}</option>)}</select></Field>
        <Field label="Name"><input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required /></Field>
        <Field label="With"><select value={owner} onChange={(e) => setOwner(e.target.value)}><option value="party">The whole party</option>{members.filter((m) => m.role === 'player').map((m) => <option key={m.id} value={m.id}>{m.character_name || m.display_name}</option>)}</select></Field>
      </div>
      <div className="crew-form-row">
        {mate && <Field label="HP"><input type="number" min={0} value={hp} onChange={(e) => setHp(e.target.value)} /></Field>}
        <Field label="Max HP"><input type="number" min={0} value={maxHp} onChange={(e) => setMaxHp(e.target.value)} /></Field>
        <Field label="AC"><input type="number" min={0} max={100} value={ac} onChange={(e) => setAc(e.target.value)} /></Field>
      </div>
      <Field label="Note"><input value={note} onChange={(e) => setNote(e.target.value)} maxLength={400} placeholder="What players should know" /></Field>
      <ErrorBox error={act.error} />
      <div className="row">
        <button type="submit" className="primary" disabled={act.busy || !name.trim()}>{mate ? 'Save' : 'Add'}</button>
        <button type="button" onClick={onDone}>Cancel</button>
        {mate && <button type="button" className="danger" onClick={remove} disabled={act.busy}>Remove</button>}
      </div>
    </form>
  );
}

const CREW_CSS = `
.crew .crew-h { margin: 18px 0 8px; font-size: 1.05rem; }
.crew-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 12px; align-items: start; }
.crew-card { display: flex; flex-direction: column; gap: 6px; margin: 0; }
.crew-card header { display: flex; align-items: center; gap: 10px; }
.crew-card header > div { flex: 1; min-width: 0; }
.crew-icon { width: 32px; height: 32px; border-radius: 50%; display: grid; place-items: center; background: var(--accent-soft, rgba(127,127,127,.15)); }
.crew-here { width: 10px; height: 10px; border-radius: 50%; background: var(--ok, #3a3); }
.crew-with { display: flex; flex-wrap: wrap; gap: 4px 10px; }
.crew-links { display: flex; flex-wrap: wrap; gap: 0 12px; }
@media (max-width: 760px) { .crew-links a, .crew-links .link { display: inline-flex; align-items: center; min-height: 40px; min-width: 40px; } }
.crew-note { margin: 0; white-space: pre-wrap; }
.crew-threads { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 2px; }
.crew-add { align-items: center; justify-content: center; min-height: 90px; flex-direction: row; cursor: pointer; border-style: dashed; font: inherit; color: inherit; }
.crew-form { margin-top: 12px; max-width: 720px; }
.crew-form-row { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 10px; }
.crew-tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 10px; margin-top: 12px; }
.crew-tile { display: flex; gap: 10px; align-items: flex-start; margin: 0; text-decoration: none; color: inherit; }
.crew-tile > i { margin-top: 3px; width: 18px; text-align: center; }
.crew-tile > span { display: flex; flex-direction: column; gap: 2px; }
@media (max-width: 600px) { .crew-grid, .crew-tiles { grid-template-columns: minmax(0, 1fr); } }
`;

const feature: WebFeature = {
  id: 'crew',
  gmRoutes: [{ path: 'crew', element: <CrewPage /> }],
  playerRoutes: [{ path: 'crew', element: <CrewPage /> }],
  gmNav: [{ to: 'crew' }],
  playerNav: [{ to: 'crew', label: 'Crew', icon: 'fa-people-group' }],
};
export default feature;
