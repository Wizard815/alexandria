// Collections and Adventure packs on the Mods page (GM only): add a collection file (or one that comes with
// Alexandria), see what it would add before anything is saved, install it, take it out again, and make a collection
// file of your own from rules, templates, pages, places and encounters of this world. See docs/COLLECTIONS.md.
import { useState } from 'react';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { Empty, ErrorBox, Loading, useAction, useToast } from '../../ui/index.tsx';

interface Line { name: string; status: 'new' | 'exists' | 'builtin'; note?: string }
interface Plan {
  collection: { id: string; name: string; version: string; author: string; summary: string; alexandria: string; needs: { mods: Record<string, string>; addons: string[] } };
  blockers: string[]; warnings: string[]; installed: string | null; canInstall: boolean;
  parts: Record<'mods' | 'templates' | 'pages' | 'people' | 'places' | 'encounters', Line[]>;
  adds: Record<string, number>;
}
interface Counts { mods: number; templates: number; pages: number; people: number; places: number; encounters: number }
interface Shipped { id: string; name: string; version: string; author: string; summary: string; counts: Counts }
interface Installed { id: string; name: string; version: string; author: string; summary: string; installedAt: string; added: { mods: string[]; enabled: string[]; templates: unknown[]; pages: unknown[]; places: unknown[]; encounters: unknown[] } }
interface Choices {
  mods: { id: string; name: string; version: string; source: string }[]; templates: { id: string; name: string; kind: string }[];
  pages: { id: string; title: string; template: string }[]; places: { id: string; name: string }[]; encounters: { id: string; name: string; kind: string }[];
}
interface Undone { name: string; removed: Record<string, string[]>; turnedOff: string[]; kept: string[] }

const PART_LABEL: Record<keyof Plan['parts'], string> = { mods: 'House rules', templates: 'Templates and guides', pages: 'Library pages', people: 'People', places: 'Travel places', encounters: 'Encounters and quick events' };
const STATUS: Record<Line['status'], string> = { new: 'will be added', exists: 'already here, kept as it is', builtin: 'comes with Alexandria' };
const countText = (c: Counts) => (Object.entries(c) as [keyof Counts, number][]).filter(([, n]) => n).map(([k, n]) => `${n} ${n === 1 ? PART_LABEL[k].toLowerCase().replace(/s$/, '') : PART_LABEL[k].toLowerCase()}`).join(', ');

function save(name: string, data: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url; a.download = `${name}.alxcollection.json`; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The Collections tab: installed, shipped, add a file, make one. */
export function CollectionsTab() {
  const { w, isGM } = useWorld();
  const list = useLoad(() => w.call<{ installed: Installed[]; shipped: Shipped[]; problems: string[] }>('GET', '/collections'), [w], ['mods']);
  const act = useAction();
  const { toast, toastNode } = useToast();
  const [plan, setPlan] = useState<{ plan: Plan; body: Record<string, unknown> } | null>(null);
  const [text, setText] = useState('');
  const [turnOn, setTurnOn] = useState(true);
  const [undone, setUndone] = useState<Undone | null>(null);
  if (!isGM) return null;

  const preview = (body: Record<string, unknown>) => act.run(async () => { setUndone(null); setPlan({ plan: await w.call<Plan>('POST', '/collections/preview', body), body }); });
  const fromText = () => { try { return { collection: JSON.parse(text) }; } catch { act.setError('That is not valid JSON.'); return null; } };
  const install = () => act.run(async () => {
    if (!plan) return;
    const out = await w.call<{ name: string }>('POST', '/collections/install', { ...plan.body, turnOn });
    setPlan(null); setText('');
    await list.reload();
    toast(`${out.name} is installed.`);
  });
  const uninstall = (c: Installed) => {
    if (!window.confirm(`Uninstall ${c.name}? What it added is removed; anything you changed since stays.`)) return;
    void act.run(async () => { setUndone({ ...(await w.call<Undone>('DELETE', `/collections/${c.id}`)), name: c.name }); setPlan(null); await list.reload(); });
  };
  const file = async (f: File | undefined) => { if (!f) return; setText(await f.text()); setPlan(null); };

  return (
    <div className="stack">
      <section className="card stack" aria-label="Collections">
        <h3>Collections and adventure packs</h3>
        <p className="tiny muted">One file that adds a set of mods, templates and guides to this world and turns the mods on. An adventure pack also brings library pages, people, travel places and encounters. You see what it adds before anything is saved; nothing you already have is replaced; and you can uninstall it again. Free to share: nothing here is locked.</p>
        <ErrorBox error={list.error ?? act.error} />
        {list.loading && !list.data ? <Loading /> : null}
        {undone && (
          <div className="small" role="status">
            <strong>{undone.name} is uninstalled.</strong>{' '}
            {Object.entries(undone.removed).filter(([, v]) => v.length).map(([k, v]) => `${v.length} ${k}`).join(', ') || 'Nothing was left to remove'}
            {undone.turnedOff.length ? `; turned off: ${undone.turnedOff.join(', ')}` : ''}.
            {undone.kept.length ? <><br />Kept, because you changed them: <ul className="tiny">{undone.kept.map((k) => <li key={k}>{k}</li>)}</ul></> : null}
          </div>
        )}
        <h4>Installed</h4>
        {list.data && !list.data.installed.length ? <Empty>No collection is installed in this world.</Empty> : null}
        {list.data?.installed.map((c) => (
          <div key={c.id} className="row" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <div><strong>{c.name}</strong> <span className="tiny muted">v{c.version}{c.author ? ` · ${c.author}` : ''}</span>
              <div className="tiny muted">{c.summary} Added {c.added.mods.length} rules, {c.added.templates.length} templates, {c.added.pages.length} pages, {c.added.places.length} places, {c.added.encounters.length} encounters; turned on {c.added.enabled.length}.</div>
            </div>
            <button type="button" className="btn small" disabled={act.busy} onClick={() => uninstall(c)}>Uninstall</button>
          </div>
        ))}
        <h4>Come with Alexandria</h4>
        {list.data?.shipped.length === 0 && <Empty>No collection comes with this server.</Empty>}
        {list.data?.shipped.map((c) => {
          const here = list.data!.installed.some((i) => i.id === c.id);
          return (
            <div key={c.id} className="row" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <div><strong>{c.name}</strong> <span className="tiny muted">v{c.version} · {countText(c.counts)}</span><div className="tiny muted">{c.summary}</div></div>
              <button type="button" className="btn small" disabled={act.busy || here} onClick={() => void preview({ shipped: c.id })}>{here ? 'Installed' : 'See what it adds'}</button>
            </div>
          );
        })}
      </section>

      <section className="card stack" aria-label="Add a collection file">
        <h3>Add a collection file</h3>
        <p className="tiny muted">Open or paste a collection (.alxcollection.json) someone shared. Nothing is saved until you press Install.</p>
        <textarea className="input" rows={5} aria-label="Collection file" value={text} onChange={(e) => { setText(e.target.value); setPlan(null); }} placeholder='{ "type": "alexandria-collection", "kit": 1, "id": "my-pack", ... }' style={{ fontFamily: 'monospace', fontSize: 12 }} />
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          <label className="btn small">Open a file<input type="file" accept=".json,application/json" hidden onChange={(e) => void file(e.target.files?.[0])} /></label>
          <button type="button" className="btn small" disabled={act.busy || !text.trim()} onClick={() => { const b = fromText(); if (b) void preview(b); }}>See what it adds</button>
        </div>
      </section>

      {plan && <PlanView plan={plan.plan} turnOn={turnOn} setTurnOn={setTurnOn} busy={act.busy} onInstall={() => void install()} onCancel={() => setPlan(null)} />}
      <MakeCollection onMade={(n) => toast(`${n} saved as a file.`)} />
      {toastNode}
    </div>
  );
}

function PlanView({ plan, turnOn, setTurnOn, busy, onInstall, onCancel }: { plan: Plan; turnOn: boolean; setTurnOn: (v: boolean) => void; busy: boolean; onInstall: () => void; onCancel: () => void }) {
  const c = plan.collection;
  const needs = [...Object.entries(c.needs.mods).map(([k, v]) => `house rule ${k}${v !== '*' ? ` ${v}` : ''}`), ...c.needs.addons.map((a) => a)];
  return (
    <section className="card stack" aria-label="What this collection adds">
      <h3>{c.name} <span className="tiny muted">v{c.version}{c.author ? ` · ${c.author}` : ''}</span></h3>
      {c.summary && <p className="small">{c.summary}</p>}
      <p className="tiny muted">Built for Alexandria {c.alexandria === '*' ? 'any version' : c.alexandria}{needs.length ? `. Needs: ${needs.join(', ')}` : ''}.</p>
      {plan.blockers.length > 0 && <ul className="small" role="alert">{plan.blockers.map((b) => <li key={b}><strong>Cannot install:</strong> {b}</li>)}</ul>}
      {plan.warnings.length > 0 && <ul className="small">{plan.warnings.map((b) => <li key={b}>{b}</li>)}</ul>}
      {(Object.keys(PART_LABEL) as (keyof Plan['parts'])[]).filter((k) => plan.parts[k].length).map((k) => (
        <div key={k}>
          <strong className="small">{PART_LABEL[k]} ({plan.adds[k]} new of {plan.parts[k].length})</strong>
          <ul className="tiny" style={{ margin: '2px 0' }}>{plan.parts[k].map((l) => <li key={l.name}>{l.name} <span className="muted">· {STATUS[l.status]}{l.note && l.status !== 'builtin' ? `; ${l.note}` : ''}</span></li>)}</ul>
        </div>
      ))}
      <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={turnOn} onChange={(e) => setTurnOn(e.target.checked)} /> Turn the mods on in this world</label>
      <div className="row" style={{ gap: 6 }}>
        <button type="button" className="btn small primary" disabled={busy || !plan.canInstall} onClick={onInstall}>Install</button>
        <button type="button" className="btn small" onClick={onCancel}>Close</button>
      </div>
    </section>
  );
}

/** Pick things of this world and download them as a collection file. */
function MakeCollection({ onMade }: { onMade: (name: string) => void }) {
  const { w } = useWorld();
  const [open, setOpen] = useState(false);
  const act = useAction();
  const ch = useLoad(() => (open ? w.call<Choices>('GET', '/collections/choices') : Promise.resolve(null)), [w, open]);
  const [info, setInfo] = useState({ name: '', version: '1.0.0', author: '', summary: '' });
  const [pick, setPick] = useState<Record<string, string[]>>({});
  const toggle = (k: string, id: string) => setPick((p) => ({ ...p, [k]: (p[k] ?? []).includes(id) ? p[k].filter((x) => x !== id) : [...(p[k] ?? []), id] }));
  const total = Object.values(pick).reduce((n, l) => n + l.length, 0);
  const make = () => act.run(async () => { const out = await w.call<{ id: string }>('POST', '/collections/export', { ...info, ...pick }); save(out.id, out); onMade(info.name); });
  const group = (k: keyof Choices, title: string, items: { id: string; label: string }[]) => items.length ? (
    <fieldset className="stack tight"><legend className="small">{title}</legend>
      {items.map((i) => <label key={i.id} className="row tiny" style={{ gap: 6 }}><input type="checkbox" checked={(pick[k] ?? []).includes(i.id)} onChange={() => toggle(k, i.id)} /> {i.label}</label>)}
    </fieldset>
  ) : null;
  return (
    <section className="card stack" aria-label="Make a collection">
      <h3>Make a collection</h3>
      <p className="tiny muted">Pick rules, templates, pages, people, places and encounters from this world and download one file to share. Pages keep their text and tags, not where they came from. Pages that use the Character template travel as people.</p>
      {!open ? <div><button type="button" className="btn small" onClick={() => setOpen(true)}>Choose what goes in</button></div> : !ch.data ? <Loading /> : (
        <div className="stack">
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <input className="input" aria-label="Collection name" placeholder="Name" maxLength={80} value={info.name} onChange={(e) => setInfo({ ...info, name: e.target.value })} />
            <input className="input" aria-label="Version" placeholder="1.0.0" style={{ width: 90 }} value={info.version} onChange={(e) => setInfo({ ...info, version: e.target.value })} />
            <input className="input" aria-label="Author" placeholder="Author" maxLength={80} value={info.author} onChange={(e) => setInfo({ ...info, author: e.target.value })} />
          </div>
          <input className="input" aria-label="Summary" placeholder="One line about it" maxLength={400} value={info.summary} onChange={(e) => setInfo({ ...info, summary: e.target.value })} />
          {group('mods', 'House rules', ch.data.mods.map((m) => ({ id: m.id, label: `${m.name} (${m.version})` })))}
          {group('templates', 'Templates and guides', ch.data.templates.map((t) => ({ id: t.id, label: `${t.name} (${t.kind})` })))}
          {group('pages', 'Library pages and people', ch.data.pages.map((p) => ({ id: p.id, label: `${p.title} (${p.template})` })))}
          {group('places', 'Travel places', ch.data.places.map((p) => ({ id: p.id, label: p.name })))}
          {group('encounters', 'Encounters and quick events', ch.data.encounters.map((e) => ({ id: e.id, label: `${e.name}${e.kind === 'event' ? ' (event)' : ''}` })))}
          <ErrorBox error={act.error} />
          <div><button type="button" className="btn small primary" disabled={act.busy || !info.name.trim() || !total} onClick={() => void make()}>Download the file ({total} picked)</button></div>
        </div>
      )}
    </section>
  );
}
