// The Compendium: one searchable list of every spell, weapon, item, monster and
// rule in this world, from the core rules, each add-on book, the world's mods
// and its own homebrew, with a source tag on every entry. The Game Master turns
// books on and off here and makes spells and items; each still lives in its
// own home (the world spell list, the item database), so the Codex, the shop,
// the spell tree and the assistants all read the same thing.
import { ShareButton, offerShare } from '../sessionchat/shared.tsx';
import { Slot } from '../../ui/Slot.tsx';
import { hasFeature } from '../registry.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Empty, ErrorBox, Loading, Markdown, MoreMenu, PageHead, Switch, useAction, useToast } from '../../ui/index.tsx';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { ImportModal, SpellEditor } from '../spells/GMCodex.tsx';
import { ItemModal } from '../shop/ItemsGM.tsx';

export interface Entry { id: string; name: string; kind: string; type: string; summary: string; aliases: string[]; source: string; sourceName: string; sourceType: SourceType; public?: boolean; editable?: 'spell' | 'item'; alternatives?: { id: string; sourceName: string; inUse: boolean; main: boolean }[]; inUse?: boolean }
export type SourceType = 'core' | 'book' | 'import' | 'mod' | 'homebrew';
interface Source { id: string; name: string; type: SourceType; on: boolean; count: number; counts: Record<string, number>; edition?: string; attribution?: string; module?: boolean }

const KINDS: [string, string][] = [['', 'All'], ['spell', 'Spells'], ['weapon', 'Weapons'], ['armor', 'Armor'], ['item', 'Items'], ['monster', 'Monsters'], ['rule', 'Rules'], ['condition', 'Conditions'], ['class', 'Classes'], ['other', 'Other']];
export const SOURCE_LABEL: Record<SourceType, string> = { core: 'Core rules', book: 'Add-on book', import: 'Import', mod: 'Mod', homebrew: 'Homebrew' };

export const CSS = `
.cp-tag { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; padding: 1px 7px; border-radius: 999px; border: 1px solid var(--line-strong); color: var(--muted); white-space: nowrap; }
.cp-tag.core { border-color: color-mix(in srgb, var(--teal, #86CFC4) 60%, transparent); color: var(--teal, #86CFC4); }
.cp-tag.book { border-color: color-mix(in srgb, #9FB4F0 60%, transparent); color: #9FB4F0; }
.cp-tag.import { border-color: color-mix(in srgb, #C9B6E8 60%, transparent); color: #C9B6E8; }
.cp-tag.mod { border-color: color-mix(in srgb, #E8B86A 60%, transparent); color: #E8B86A; }
.cp-tag.homebrew { border-color: color-mix(in srgb, #E89A86 60%, transparent); color: #E89A86; }
.cp-filters { display: flex; flex-wrap: wrap; gap: 6px; }
.cp-filters .btn[aria-checked="true"] { font-weight: 700; border-color: var(--accent, #D9B26A); }
.cp-src { display: grid; grid-template-columns: 1fr auto; gap: 4px 10px; align-items: center; padding: 6px 0; border-top: 1px solid var(--line); }
.cp-src:first-child { border-top: 0; }
.cp-meta { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.cp-count { font-size: 12px; opacity: 0.7; margin-left: 4px; }
@media (max-width: 760px) {
  .cp-cols.has-sel .cp-list { display: none; }
  .cp-cols:not(.has-sel) .cp-read { display: none; }
}
@media (min-width: 761px) { .cp-back { display: none; } }
`;

export function SourceTag({ type, name }: { type: SourceType; name?: string }) {
  return <span className={`cp-tag ${type}`} title={SOURCE_LABEL[type]}>{name ?? SOURCE_LABEL[type]}</span>;
}

export default function CompendiumPage() {
  const { w, isGM, info } = useWorld();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(() => params.get('q') ?? '');
  const [kind, setKind] = useState(() => params.get('kind') ?? '');
  const [source, setSource] = useState(() => params.get('source') ?? '');
  const [sel, setSel] = useState<string | null>(() => params.get('entry') ?? params.get('term'));
  const [showSources, setShowSources] = useState(false);
  const [making, setMaking] = useState<'' | 'spell' | 'import' | 'item'>('');
  const { toast, toastNode } = useToast();
  // A link from a transcript, chat or the global search: ?entry=<id> (or the Rules page's ?term=<id>).
  // Only a new link moves the search box (a link's ?q= stays in the address while the reader types something else).
  const lastQ = useRef(params.get('q'));
  useEffect(() => {
    const e = params.get('entry') ?? params.get('term');
    const pq = params.get('q');
    if (pq !== null && pq !== lastQ.current) setQ(pq);
    lastQ.current = pq;
    if (e) setSel(e);
  }, [params]);
  const pick = (id: string | null) => { setSel(id); const p = new URLSearchParams(params); if (id) p.set('entry', id); else p.delete('entry'); p.delete('term'); setParams(p, { replace: true }); };

  const events = ['modules', 'spells', 'shop-items', 'mods'];
  const src = useLoad<{ sources: Source[] }>(() => w.call('GET', '/compendium/sources'), [w], events);
  const homebrew = source === '@homebrew';
  const query = `/compendium?limit=100&q=${encodeURIComponent(q)}${kind ? `&kind=${kind}` : ''}${homebrew ? '&sourceType=homebrew' : source ? `&source=${encodeURIComponent(source)}` : ''}&text=1`;
  const list = useLoad<{ total: number; entries: Entry[]; counts: Record<string, number> }>(() => w.call('GET', query), [w, query], events);
  const entry = useLoad<any>(() => (sel ? w.call('GET', `/compendium/entry/${encodeURIComponent(sel)}`) : Promise.resolve(null)), [w, sel], events);
  const sources = src.data?.sources ?? [];
  const used = sources.filter((s) => s.on);

  return (
    <div className="page wide">
      <style>{CSS}</style>
      <PageHead title="Compendium" lead={isGM
        ? `Every spell, weapon, item, monster and rule in ${info.name}: the core rules, the add-on books you turn on, your mods and your homebrew. Each entry shows where it is from.`
        : `Every spell, weapon, item, monster and rule your Game Master uses in ${info.name}, with where each one is from.`}>
        {isGM && (
          <MoreMenu label="the Compendium" items={[
            { label: 'New spell', icon: 'fa-wand-sparkles', outside: true, tone: 'primary', testid: 'cp-new-spell', run: () => setMaking('spell') },
            { label: 'Books and sources', icon: 'fa-book', outside: true, testid: 'cp-sources-btn', run: () => setShowSources((v) => !v) },
            { label: 'Import spells', icon: 'fa-file-import', run: () => setMaking('import') },
            { label: 'New item', icon: 'fa-hammer', run: () => setMaking('item') },
          ]} />
        )}
      </PageHead>
      <ErrorBox error={list.error ?? src.error} />
      {isGM && showSources && <SourcesPanel sources={sources} onDone={(m) => toast(m)} />}
      <div className={`cols cp-cols${sel ? ' has-sel' : ''}`}>
        <aside className="col-1 card stack cp-list" style={{ maxWidth: 460 }}>
          <label className="field"><span className="sr-only">Search the Compendium</span><input type="search" placeholder="Find a spell, weapon, monster, rule…" value={q} onChange={(e) => setQ(e.target.value)} data-testid="cp-search" /></label>
          <div className="cp-filters" role="radiogroup" aria-label="Kind">
            {KINDS.map(([k, label]) => {
              const n = k ? list.data?.counts?.[k] : undefined;
              if (k && list.data && !n) return null;
              return <button key={k} type="button" className="btn small" role="radio" aria-checked={kind === k} onClick={() => setKind(k)}>{label}{n !== undefined && <span className="cp-count">{n}</span>}</button>;
            })}
          </div>
          <label className="field"><span className="sr-only">Source</span>
            <select value={source} onChange={(e) => setSource(e.target.value)} aria-label="Source" data-testid="cp-source">
              <option value="">Every source</option>
              <option value="@homebrew">Homebrew only</option>
              {used.map((s) => <option key={s.id} value={s.id}>{s.name} ({SOURCE_LABEL[s.type]})</option>)}
            </select>
          </label>
          <div className="list" style={{ margin: '0 -18px' }}>
            {list.loading && !list.data ? <div style={{ padding: 14 }}><Loading /></div> : (list.data?.entries ?? []).length ? list.data!.entries.map((e) => (
              <button key={e.id} type="button" className={`list-item${sel === e.id ? ' active' : ''}`} aria-current={sel === e.id || undefined} onClick={() => pick(e.id)} data-testid="cp-row">
                <span className="stack tight grow">
                  <strong>{e.name}</strong>
                  <span className="tiny muted">{e.type ? `${e.type[0].toUpperCase()}${e.type.slice(1)}. ` : ''}{e.summary}</span>
                </span>
                <span className="stack tight" style={{ alignItems: 'flex-end' }}>
                  <span className="chip">{e.kind}</span>
                  <SourceTag type={e.sourceType} name={e.sourceType === 'homebrew' ? 'Homebrew' : shortName(e.sourceName)} />
                </span>
              </button>
            )) : <Empty>{q ? 'Nothing matches.' : 'Nothing here yet.'}</Empty>}
          </div>
          {list.data && list.data.total > list.data.entries.length && <p className="tiny muted">Showing {list.data.entries.length} of {list.data.total}. Type or filter to narrow it down.</p>}
        </aside>
        <section className="col-2 card cp-read">
          <button type="button" className="btn small ghost cp-back" onClick={() => pick(null)}><i className="fa-solid fa-arrow-left" aria-hidden="true" /> Back to the list</button>
          {entry.error ? <Empty>That entry is not in this world’s Compendium.</Empty>
            : entry.data ? <EntryView e={entry.data} onChanged={(m) => toast(m)} onOpen={pick} />
              : <Empty>Pick an entry to read it.</Empty>}
        </section>
      </div>
      {making === 'spell' && <SpellEditor spell={null} onClose={() => setMaking('')} onSaved={(s) => { setMaking(''); toast(`${s.name} is in the world spell list`); pick(`spell:${s.id}`); }} />}
      {making === 'import' && <ImportModal onClose={() => setMaking('')} />}
      {making === 'item' && <NewItem onClose={() => setMaking('')} onDone={(m) => { setMaking(''); toast(m); }} />}
      {toastNode}
    </div>
  );
}

const shortName = (n: string) => (n.length > 22 ? `${n.slice(0, 21)}…` : n);

function EntryView({ e, onChanged, onOpen }: { e: Entry & { text: string; data: any; attribution: string }; onChanged: (m: string) => void; onOpen: (id: string) => void }) {
  const { w, isGM } = useWorld();
  const act = useAction();
  const [editing, setEditing] = useState(false);
  const spellId = e.editable === 'spell' ? e.data?.spellId : null;
  const nav = useNavigate();
  const { toast, toastNode } = useToast();
  const pin = (board: 'gm' | 'party') => void act.run(async () => {
    await w.call('POST', '/clueboard/cards', { board, kind: 'clue', title: e.name.slice(0, 120), text: '', link: { kind: 'compendium', id: e.id }, x: 40 + Math.round(Math.random() * 600), y: 40 + Math.round(Math.random() * 300) });
    toast(board === 'party' ? 'Pinned to the party board' : 'Pinned to your clue board');
  });
  return (
    <article className="stack" data-testid="cp-entry">
      <div className="row between" style={{ alignItems: 'flex-start' }}>
        <h2 style={{ margin: 0 }}>{e.name}</h2>
        <span className="chip">{e.kind}</span>
      </div>
      <div className="cp-meta">
        <SourceTag type={e.sourceType} />
        {e.sourceName !== SOURCE_LABEL[e.sourceType] && <span className="tiny muted">{e.sourceName}</span>}
        {e.type && <span className="tiny muted">· {e.type}</span>}
        {isGM && e.public === false && <span className="tiny muted">· Game Master only</span>}
      </div>
      {e.inUse === false && <div className="note">An alternative version, not in use in this world. The Game Master may allow it.</div>}
      {e.aliases?.length > 0 && <p className="tiny muted">Also: {e.aliases.join(', ')}</p>}
      <Markdown text={e.text} />
      {isGM && e.data?.gmNotes && <p className="tiny muted"><strong>Your notes:</strong> {e.data.gmNotes}</p>}
      {e.attribution && <p className="tiny faint">{e.attribution}</p>}
      {!!e.alternatives?.length && <Alternatives e={e} onOpen={onOpen} onChanged={onChanged} />}
      {!isGM && <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}><ShareButton type="compendium" id={e.id} title={e.name} /><Slot name="pinButton" link={{ kind: 'compendium', id: e.id }} title={e.name} /></div>}
      {isGM && (
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          <ErrorBox error={act.error} />
          <MoreMenu label={e.name} items={[
            { label: 'Edit spell', icon: 'fa-pen', outside: true, hidden: !spellId, run: () => setEditing(true) },
            { label: 'Share to chat', short: 'Share', icon: 'fa-share', outside: true, testid: 'share-btn', hidden: !(e.public !== false && e.editable !== 'item'), run: () => offerShare({ type: 'compendium', id: e.id, title: e.name }) },
            { label: e.public ? 'Hide from players' : 'Show to players', icon: e.public ? 'fa-eye-slash' : 'fa-eye', hidden: !spellId, disabled: act.busy, run: () => void act.run(async () => { await w.call('PUT', `/spells/s/${encodeURIComponent(spellId)}/meta`, { public: !e.public }); onChanged(e.public ? 'Hidden from players' : 'Players can read it now'); }) },
            { label: 'Pin to my clue board', icon: 'fa-thumbtack', testid: 'pin-mine', hidden: !hasFeature('clueboard'), run: () => pin('gm') },
            { label: 'Pin to the party board', icon: 'fa-thumbtack', testid: 'pin-party', hidden: !hasFeature('clueboard'), run: () => pin('party') },
            { label: 'Open the Codex', icon: 'fa-book-journal-whills', hidden: e.kind !== 'spell', run: () => nav('../codex') },
            { label: 'Open the item database', icon: 'fa-box-open', hidden: e.editable !== 'item', run: () => nav('../items') },
          ]} />
          {toastNode}
        </div>
      )}
      {editing && spellId && <EditSpell id={spellId} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); onChanged('Saved'); }} />}
    </article>
  );
}

/** Other versions of an entry (2014 and 2024, another book, homebrew): the one in use, the rest behind this button. */
function Alternatives({ e, onOpen, onChanged }: { e: Entry; onOpen: (id: string) => void; onChanged: (m: string) => void }) {
  const { w, isGM } = useWorld();
  const act = useAction();
  const [open, setOpen] = useState(false);
  const alts = e.alternatives ?? [];
  const role = (id: string, r: 'main' | 'allowed' | null, m: string) => void act.run(async () => { await w.call('PUT', `/compendium/entry/${encodeURIComponent(id)}/version`, { role: r }); onChanged(m); });
  const label = (a: { inUse: boolean; main: boolean }) => (a.main ? 'In use' : a.inUse ? 'Allowed by the Game Master' : 'Not in use (the Game Master may allow it)');
  return (
    <div className="stack tight">
      <button type="button" className="btn small ghost" aria-expanded={open} onClick={() => setOpen(!open)}>Alternatives ({alts.length})</button>
      {open && (
        <ul className="stack tight" style={{ listStyle: 'none', padding: 0, margin: 0 }} aria-label={`Other versions of ${e.name}`}>
          <ErrorBox error={act.error} />
          {alts.map((a) => (
            <li key={a.id} className="row between" style={{ gap: 6, flexWrap: 'wrap' }}>
              <span><b>{a.sourceName}</b> <span className={`chip${a.inUse ? ' green' : ''}`}>{label(a)}</span></span>
              <span className="row" style={{ gap: 4 }}>
                <button type="button" className="btn small" onClick={() => onOpen(a.id)}>Read</button>
                {isGM && !a.main && <button type="button" className="btn small" disabled={act.busy} onClick={() => role(a.id, 'main', 'That version is in use now')}>Use this one</button>}
                {isGM && !a.main && !a.inUse && <button type="button" className="btn small" disabled={act.busy} onClick={() => role(a.id, 'allowed', 'Allowed')}>Allow too</button>}
                {isGM && !a.main && a.inUse && <button type="button" className="btn small ghost" disabled={act.busy} onClick={() => role(a.id, null, 'No longer allowed')}>Stop allowing</button>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The spell editor needs the whole spell, so it opens once the spell has loaded. */
function EditSpell({ id, onClose, onSaved }: { id: string; onClose: () => void; onSaved: () => void }) {
  const { w } = useWorld();
  const s = useLoad<any>(() => w.call('GET', `/spells/s/${encodeURIComponent(id)}`), [w, id]);
  return s.data ? <SpellEditor spell={s.data} onClose={onClose} onSaved={onSaved} /> : null;
}

function NewItem({ onClose, onDone }: { onClose: () => void; onDone: (m: string) => void }) {
  const { w } = useWorld();
  const cfg = useLoad<any>(() => w.call('GET', '/shop/config'), [w]);
  return cfg.data ? <ItemModal item={null} cfg={cfg.data} onClose={onClose} onDone={onDone} /> : null;
}

function SourcesPanel({ sources, onDone }: { sources: Source[]; onDone: (m: string) => void }) {
  const { w } = useWorld();
  const act = useAction();
  const modules = sources.filter((s) => !!s.module);
  const others = sources.filter((s) => !s.module);
  const enabled = useMemo(() => modules.filter((s) => s.on).map((s) => s.id), [modules]);
  const toggle = (s: Source, on: boolean) => act.run(async () => {
    const ids = on ? [...enabled, s.id] : enabled.filter((x) => x !== s.id);
    if (!ids.length) throw new Error('Keep at least one book on: the core rules are what everything else builds on.');
    await w.call('PUT', '/modules/enabled', { ids });
    onDone(`${s.name} is ${on ? 'on' : 'off'} in this world`);
  });
  const sizes = (c: Record<string, number>) => Object.entries(c).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, n]) => `${n} ${k}${n === 1 ? '' : 's'}`).join(', ');
  return (
    <section className="card stack" aria-labelledby="cp-sources" data-testid="cp-sources">
      <div className="row between"><h2 id="cp-sources" style={{ margin: 0 }}>Books and sources</h2><Link className="btn small ghost" to="../settings">Add a book or change the order</Link></div>
      <p className="tiny muted">The core rules and every add-on book are separate: turn each one on or off for this world. When two books have an entry with the same name, the one higher in the order wins.</p>
      <ErrorBox error={act.error} />
      <div>
        {modules.map((s) => (
          <div key={s.id} className="cp-src">
            <span className="stack tight">
              <span className="cp-meta"><strong>{s.name}</strong><SourceTag type={s.type} />{s.edition && <span className="tiny muted">{s.edition}</span>}</span>
              <span className="tiny muted">{s.count} {s.count === 1 ? 'entry' : 'entries'}{Object.keys(s.counts).length ? `: ${sizes(s.counts)}` : ''}</span>
            </span>
            <Switch checked={s.on} label={`${s.name} on in this world`} onChange={(v) => void toggle(s, v)} />
          </div>
        ))}
        {others.map((s) => (
          <div key={s.id} className="cp-src">
            <span className="stack tight">
              <span className="cp-meta"><strong>{s.name}</strong><SourceTag type={s.type} /></span>
              <span className="tiny muted">{s.count} {s.count === 1 ? 'entry' : 'entries'}{Object.keys(s.counts).length ? `: ${sizes(s.counts)}` : ''}. {s.type === 'mod' ? 'On while that house rule is on.' : 'Made in this world.'}</span>
            </span>
            <span />
          </div>
        ))}
      </div>
    </section>
  );
}
