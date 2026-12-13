// The mod editor: change any house rule without writing JSON, as every builder in Alexandria does it (Blocks, Tree,
// dropdowns, and the assistant beside them). Blocks: the basics, the switches it flips in Alexandria, its hooks as
// When / If / Do cards, and its rule text. Tree: the same hooks as a node graph (click one to edit it). File: the raw
// JSON for anyone who wants it. A rule that comes with Alexandria is never changed: saving makes this world's own copy
// and puts it in the original's place (PUT /mods/:id/file).
import { useEffect, useMemo, useState } from 'react';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { ErrorBox, Loading, Modal, Tabs, useAction } from '../../ui/index.tsx';
import { Block, Palette, StepCard } from '../../ui/blocks.tsx';
import { NodeGraph, type GraphNode } from '../../ui/nodegraph.tsx';
import '../../ui/blocks.css';

type On = 'roll' | 'damage' | 'foesHalfDown';
type Do = { bonus?: number | string; critDamage?: string; chat?: string; gmnote?: string; tag?: { name: string; rounds?: number }; counter?: { resource: string; add: number | string } };
interface Hook { id: string; on: On; label?: string; if: Record<string, any>; do: Do[] }
interface SwitchDef { id: string; label: string; values: { value: string; label: string }[]; setting: string; field?: string; bool?: boolean; now: string | null }
type File = Record<string, any> & { id: string; name: string; hooks?: Hook[]; presets?: Record<string, any>; rules?: { term: string; text: string }[] };

const ON_SAYS: Record<On, string> = { roll: 'a roll in chat', damage: 'damage in combat', foesHalfDown: 'half the foes are down' };
const KINDS = ['attack', 'damage', 'check', 'save', 'initiative', 'death', 'other'];
const CRIT = { double: 'roll the dice twice', maxPlusRoll: 'max + a roll', max: 'every die at max' } as Record<string, string>;
const AUDIENCE = { table: 'The whole table', gm: 'The GM only', player: 'Each player who turns it on' } as Record<string, string>;

export const doSays = (d: Do) => d.bonus !== undefined ? `Add ${d.bonus} to the total` : d.critDamage ? `Crit damage: ${CRIT[d.critDamage] ?? d.critDamage}`
  : d.chat !== undefined ? `Say: ${d.chat}` : d.gmnote !== undefined ? `Tell the GM: ${d.gmnote}` : d.tag ? `Tag: ${d.tag.name}${d.tag.rounds ? ` (${d.tag.rounds} rounds)` : ''}`
  : d.counter ? `${d.counter.resource} ${d.counter.add}` : '?';
export const ifSays = (h: Hook) => {
  const c = h.if ?? {};
  const out: string[] = [];
  if (c.who && c.who !== 'any') out.push(c.who === 'pc' ? 'a player character' : 'a monster');
  if (c.kind?.length) out.push(c.kind.join(' or '));
  if (c.natural?.length) out.push(`natural ${c.natural.join(' or ')}`);
  if (c.totalAtLeast !== undefined) out.push(`total ${c.totalAtLeast}+`);
  if (c.word) out.push(`"${c.word}"`);
  if (c.margin) out.push(`DC ${c.margin.atLeast !== undefined ? `${c.margin.atLeast >= 0 ? '+' : ''}${c.margin.atLeast}` : ''}…${c.margin.below !== undefined ? `${c.margin.below >= 0 ? '+' : ''}${c.margin.below}` : ''}`);
  if (c.amountAtLeast !== undefined) out.push(c.amountAtLeast === 'half' ? 'half max HP in one hit' : `${c.amountAtLeast}+ damage`);
  if (c.crossedHalf) out.push('drops to half HP');
  if (c.dropped) out.push('drops to 0 HP');
  if (c.crit) out.push('a critical hit');
  return out.join(', ') || 'always';
};

/** The switches a file's presets amount to, as { switchId: value }. */
export function switchesIn(presets: Record<string, any> | undefined, defs: SwitchDef[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const sw of defs) {
    if (!presets || !(sw.setting in presets)) continue;
    const raw = sw.field ? presets[sw.setting]?.[sw.field] : presets[sw.setting];
    if (raw === undefined || raw === null) continue;
    out[sw.id] = sw.bool ? (raw ? 'on' : 'off') : String(raw);
  }
  return out;
}
export function setSwitch(presets: Record<string, any> | undefined, sw: SwitchDef, value: string | null): Record<string, any> {
  const p = { ...(presets ?? {}) };
  const raw = value === null ? undefined : sw.bool ? value === 'on' : value;
  if (sw.field) {
    const obj = { ...(p[sw.setting] ?? {}) };
    if (raw === undefined) delete obj[sw.field]; else obj[sw.field] = raw;
    if (Object.keys(obj).length) p[sw.setting] = obj; else delete p[sw.setting];
  } else if (raw === undefined) delete p[sw.setting];
  else p[sw.setting] = raw;
  return p;
}

export default function ModEditor({ id, onClose, onSaved }: { id: string; onClose: () => void; onSaved: (text: string) => void }) {
  const { w } = useWorld();
  const loaded = useLoad(() => w.call<{ id: string; source: string; file: File; note: string }>('GET', `/mods/${encodeURIComponent(id)}/file`), [w, id]);
  const sws = useLoad(() => w.call<{ switches: SwitchDef[] }>('GET', '/mods/switches'), [w]);
  const [file, setFile] = useState<File | null>(null);
  const [view, setView] = useState<'blocks' | 'tree' | 'file'>('blocks');
  const [focus, setFocus] = useState<string | null>(null);
  const [ask, setAsk] = useState('');
  const [notes, setNotes] = useState<string[]>([]);
  const act = useAction();
  useEffect(() => { if (loaded.data && !file) setFile(loaded.data.file); }, [loaded.data, file]);
  useEffect(() => { if (focus && view === 'blocks') document.getElementById(`hook-${focus}`)?.scrollIntoView({ block: 'center' }); }, [focus, view]);
  const shipped = loaded.data?.source === 'shipped';

  const askIt = () => act.run(async () => {
    const r = await w.call<{ file: File; errors: string[] }>('POST', `/mods/${encodeURIComponent(id)}/ask`, { request: ask, file });
    setFile(r.file);
    setNotes(r.errors.length ? r.errors : ['The assistant changed the blocks below. Look them over, then save.']);
    setAsk('');
  });
  const save = () => act.run(async () => {
    const r = await w.call<{ name: string; copiedFrom: string | null }>('PUT', `/mods/${encodeURIComponent(id)}/file`, { mod: file });
    onSaved(r.copiedFrom ? `Saved as ${r.name}, this world's own copy (the original stays as it came)` : `${r.name}: saved`);
    onClose();
  });

  return (
    <Modal title={file ? `Edit: ${file.name}` : 'Edit'} onClose={onClose}>
      {!file || !sws.data ? <Loading /> : (
        <div className="stack" data-testid="mod-editor">
          {shipped && <p className="tiny muted">This rule comes with Alexandria. Saving keeps the original and makes this world's own copy, which takes its place.</p>}
          <div className="row" style={{ gap: 6 }}>
            <input className="input" style={{ flex: 1 }} value={ask} onChange={(e) => setAsk(e.target.value)} placeholder="Ask the assistant: make flanking +1 and only for melee" aria-label="Ask the assistant to change this rule" onKeyDown={(e) => { if (e.key === 'Enter' && ask.trim() && !act.busy) void askIt(); }} />
            <button type="button" className="btn small" disabled={act.busy || !ask.trim()} onClick={() => void askIt()}><i className="fa-solid fa-wand-magic-sparkles" aria-hidden="true" /> Ask</button>
          </div>
          {notes.length > 0 && <ul className="tiny" style={{ margin: 0, paddingLeft: 16 }}>{notes.map((n) => <li key={n}>{n}</li>)}</ul>}
          <Tabs<'blocks' | 'tree' | 'file'> label="Editor view" value={view} onChange={setView} items={[['blocks', 'Blocks'], ['tree', 'Tree'], ['file', 'File']]} />
          {view === 'blocks' && <BlocksView file={file} setFile={setFile} switches={sws.data.switches} />}
          {view === 'tree' && <TreeView file={file} onOpen={(hid) => { setFocus(hid); setView('blocks'); }} />}
          {view === 'file' && <FileView file={file} setFile={setFile} />}
          <ErrorBox error={act.error ?? loaded.error} />
          <div className="row" style={{ gap: 6 }}>
            <button type="button" className="btn primary" disabled={act.busy} onClick={() => void save()} data-testid="mod-editor-save">{shipped ? 'Save as this world\'s copy' : 'Save'}</button>
            <button type="button" className="btn" onClick={onClose}>Cancel</button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function BlocksView({ file, setFile, switches }: { file: File; setFile: (f: File) => void; switches: SwitchDef[] }) {
  const hooks = file.hooks ?? [];
  const setHooks = (h: Hook[]) => setFile({ ...file, hooks: h });
  const picked = switchesIn(file.presets, switches);
  const free = switches.filter((s) => !(s.id in picked));
  const resources: string[] = (file.resources ?? []).map((r: any) => r.id);
  const newId = () => { let n = hooks.length + 1; while (hooks.some((h) => h.id === `hook-${n}`)) n++; return `hook-${n}`; };
  return (
    <div className="stack">
      <section className="stack tight" aria-label="Basics">
        <h3 style={{ margin: 0 }}>Basics</h3>
        <label className="small">Name <input className="input" value={file.name} maxLength={60} onChange={(e) => setFile({ ...file, name: e.target.value })} /></label>
        <label className="small">What it does <input className="input" value={file.summary ?? ''} maxLength={300} onChange={(e) => setFile({ ...file, summary: e.target.value })} /></label>
        <label className="small">Who it is for{' '}
          <select value={file.audience ?? 'table'} onChange={(e) => setFile({ ...file, audience: e.target.value })}>
            {Object.entries(AUDIENCE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
      </section>

      <section className="stack tight" aria-label="Switches">
        <h3 style={{ margin: 0 }}>Changes in Alexandria</h3>
        <p className="tiny muted" style={{ margin: 0 }}>While the rule is on, Alexandria works this way. Turning it off puts them back.</p>
        {Object.entries(picked).map(([sid, v]) => {
          const sw = switches.find((s) => s.id === sid)!;
          return (
            <Block key={sid} tone="teal" icon="fa-toggle-on" edit onRemove={() => setFile({ ...file, presets: setSwitch(file.presets, sw, null) })} removeLabel={`Remove ${sw.label}`}>
              <label className="small">{sw.label}{' '}
                <select value={v} onChange={(e) => setFile({ ...file, presets: setSwitch(file.presets, sw, e.target.value) })}>
                  {sw.values.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
                </select>
              </label>
            </Block>
          );
        })}
        {free.length > 0 && (
          <select value="" aria-label="Add a switch" onChange={(e) => { const sw = switches.find((s) => s.id === e.target.value); if (sw) setFile({ ...file, presets: setSwitch(file.presets, sw, sw.values[sw.values.length - 1].value) }); }}>
            <option value="">+ Change something in Alexandria…</option>
            {free.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
        )}
      </section>

      <section className="stack tight" aria-label="Hooks">
        <h3 style={{ margin: 0 }}>When this happens</h3>
        <ol className="blk-flow">
          {hooks.map((h, i) => (
            <HookCard key={h.id} n={i + 1} h={h} resources={resources}
              set={(x) => setHooks(hooks.map((y, j) => (j === i ? x : y)))}
              del={() => setHooks(hooks.filter((_, j) => j !== i))} />
          ))}
        </ol>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          {(Object.keys(ON_SAYS) as On[]).map((on) => (
            <button key={on} type="button" className="btn small" onClick={() => setHooks([...hooks, { id: newId(), on, label: '', if: {}, do: [{ chat: on === 'roll' ? '{name} rolled {total}' : '{name} is hurt' }] }])}>+ When {ON_SAYS[on]}</button>
          ))}
        </div>
      </section>

      <section className="stack tight" aria-label="Rule text">
        <h3 style={{ margin: 0 }}>The rule in words</h3>
        {(file.rules ?? []).map((r, i) => (
          <Block key={i} tone="purple" icon="fa-book" edit onRemove={() => setFile({ ...file, rules: (file.rules ?? []).filter((_, j) => j !== i) })}>
            <input className="input" value={r.term} maxLength={80} aria-label="Term" onChange={(e) => setFile({ ...file, rules: (file.rules ?? []).map((x, j) => (j === i ? { ...x, term: e.target.value } : x)) })} />
            <textarea className="input" rows={3} value={r.text} aria-label="Rule text" onChange={(e) => setFile({ ...file, rules: (file.rules ?? []).map((x, j) => (j === i ? { ...x, text: e.target.value } : x)) })} />
          </Block>
        ))}
        <div><button type="button" className="btn small" onClick={() => setFile({ ...file, rules: [...(file.rules ?? []), { term: file.name, text: '' }] })}>+ Rule text</button></div>
      </section>
    </div>
  );
}

const nums = (s: string) => s.split(/[ ,]+/).map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 20);

function HookCard({ n, h, set, del, resources }: { n: number; h: Hook; set: (h: Hook) => void; del: () => void; resources: string[] }) {
  const c = h.if ?? {};
  const setIf = (k: string, v: unknown) => { const x = { ...c }; if (v === undefined || v === '' || (Array.isArray(v) && !v.length)) delete x[k]; else x[k] = v; set({ ...h, if: x }); };
  const setDo = (i: number, d: Do) => set({ ...h, do: h.do.map((x, j) => (j === i ? d : x)) });
  const items = [
    ...(h.on === 'roll' ? [{ key: 'bonus', label: 'Bonus', icon: 'fa-plus', make: (): Do => ({ bonus: 1 }) }, { key: 'crit', label: 'Crit damage', icon: 'fa-burst', make: (): Do => ({ critDamage: 'maxPlusRoll' }) }] : []),
    { key: 'chat', label: 'Say in chat', icon: 'fa-comment', make: (): Do => ({ chat: '' }) },
    { key: 'gm', label: 'Tell the GM', icon: 'fa-user-secret', make: (): Do => ({ gmnote: '' }) },
    ...(h.on === 'damage' ? [{ key: 'tag', label: 'Tag it', icon: 'fa-tag', make: (): Do => ({ tag: { name: 'Bloodied' } }) }] : []),
    ...(h.on !== 'foesHalfDown' && resources.length ? [{ key: 'counter', label: 'Change a counter', icon: 'fa-hashtag', make: (): Do => ({ counter: { resource: resources[0], add: 1 } }) }] : []),
  ];
  return (
    <StepCard num={n} anchor={`hook-${h.id}`} edit testid="hook-card" title={
      <span className="row" style={{ gap: 6, flex: 1, flexWrap: 'wrap' }}>
        When <select value={h.on} aria-label="When" onChange={(e) => set({ ...h, on: e.target.value as On, if: {}, do: h.do.filter((d) => d.chat !== undefined || d.gmnote !== undefined) })}>
          {(Object.keys(ON_SAYS) as On[]).map((o) => <option key={o} value={o}>{ON_SAYS[o]}</option>)}
        </select>
        <input className="input" style={{ flex: 1, minWidth: 100 }} value={h.label ?? ''} placeholder="Name (shown on the roll)" aria-label="Hook name" onChange={(e) => set({ ...h, label: e.target.value })} />
        <button type="button" className="btn ghost small" onClick={del} aria-label="Remove this hook"><i className="fa-solid fa-trash" aria-hidden="true" /></button>
      </span>
    }>
      {h.on !== 'foesHalfDown' && (
        <Block tone="teal" icon="fa-filter" edit>
          <span className="small"><strong>If</strong></span>
          <label className="small">Who{' '}
            <select value={c.who ?? 'any'} onChange={(e) => setIf('who', e.target.value === 'any' ? undefined : e.target.value)}>
              <option value="any">anyone</option><option value="pc">a player character</option><option value="monster">a monster or NPC</option>
            </select>
          </label>
          {h.on === 'roll' && <>
            <fieldset className="row tiny" style={{ gap: 6, flexWrap: 'wrap', border: 0, padding: 0, margin: 0 }}>
              <legend className="small">Kind of roll (none = any)</legend>
              {KINDS.map((k) => <label key={k}><input type="checkbox" checked={(c.kind ?? []).includes(k)} onChange={(e) => setIf('kind', e.target.checked ? [...(c.kind ?? []), k] : (c.kind ?? []).filter((x: string) => x !== k))} /> {k}</label>)}
            </fieldset>
            <label className="small">Natural d20 <input className="input" style={{ width: 90 }} placeholder="20 or 1" value={(c.natural ?? []).join(', ')} onChange={(e) => setIf('natural', nums(e.target.value))} /></label>
            <label className="small">Word in the roll <input className="input" style={{ width: 120 }} placeholder="flank" value={c.word ?? ''} onChange={(e) => setIf('word', e.target.value.trim().toLowerCase())} /></label>
            <label className="small">Total at least <input className="input" style={{ width: 80 }} value={c.totalAtLeast ?? ''} onChange={(e) => setIf('totalAtLeast', e.target.value === '' ? undefined : /^\$/.test(e.target.value) ? e.target.value : Number(e.target.value))} /></label>
            <label className="small" title="Total minus the DC in the roll's words (/roll d20+5 dc15). Only rolls with a DC match.">Beats the DC by at least <input className="input" style={{ width: 60 }} type="number" value={c.margin?.atLeast ?? ''} onChange={(e) => { const m = { ...(c.margin ?? {}), atLeast: e.target.value === '' ? undefined : Number(e.target.value) }; setIf('margin', m.atLeast === undefined && m.below === undefined ? undefined : m); }} /></label>
            <label className="small">and less than <input className="input" style={{ width: 60 }} type="number" value={c.margin?.below ?? ''} onChange={(e) => { const m = { ...(c.margin ?? {}), below: e.target.value === '' ? undefined : Number(e.target.value) }; setIf('margin', m.atLeast === undefined && m.below === undefined ? undefined : m); }} /></label>
          </>}
          {h.on === 'damage' && <>
            <label className="small">One hit of at least{' '}
              <select value={c.amountAtLeast === undefined ? '' : c.amountAtLeast === 'half' ? 'half' : 'n'} onChange={(e) => setIf('amountAtLeast', e.target.value === '' ? undefined : e.target.value === 'half' ? 'half' : 10)}>
                <option value="">any amount</option><option value="half">half its max HP</option><option value="n">a number…</option>
              </select>
              {typeof c.amountAtLeast === 'number' && <input className="input" style={{ width: 70 }} type="number" min={1} value={c.amountAtLeast} onChange={(e) => setIf('amountAtLeast', Number(e.target.value) || 1)} />}
            </label>
            {(['crossedHalf', 'dropped', 'crit'] as const).map((k) => <label key={k} className="small"><input type="checkbox" checked={!!c[k]} onChange={(e) => setIf(k, e.target.checked || undefined)} /> {{ crossedHalf: 'drops to half HP or below', dropped: 'drops to 0 HP', crit: 'a critical hit' }[k]}</label>)}
          </>}
        </Block>
      )}
      {h.do.map((d, i) => (
        <Block key={i} tone="gold" icon="fa-bolt" edit onRemove={() => set({ ...h, do: h.do.filter((_, j) => j !== i) })} removeLabel="Remove this step">
          <DoEdit d={d} set={(x) => setDo(i, x)} resources={resources} />
        </Block>
      ))}
      <Palette<Do> label="+ Then" items={items} onAdd={(d) => set({ ...h, do: [...h.do, d] })} />
    </StepCard>
  );
}

function DoEdit({ d, set, resources }: { d: Do; set: (d: Do) => void; resources: string[] }) {
  if (d.bonus !== undefined) return <label className="small">Add to the total <input className="input" style={{ width: 80 }} value={d.bonus} onChange={(e) => set({ bonus: /^\$/.test(e.target.value) ? e.target.value : Number(e.target.value) || 0 })} /></label>;
  if (d.critDamage !== undefined) return <label className="small">Critical damage{' '}<select value={d.critDamage} onChange={(e) => set({ critDamage: e.target.value })}>{Object.entries(CRIT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>;
  if (d.chat !== undefined) return <label className="small">Say in chat <input className="input" value={d.chat} maxLength={300} placeholder="{name} rolled {total}" onChange={(e) => set({ chat: e.target.value })} /></label>;
  if (d.gmnote !== undefined) return <label className="small">Tell the GM <input className="input" value={d.gmnote} maxLength={300} onChange={(e) => set({ gmnote: e.target.value })} /></label>;
  if (d.tag) return <span className="row small" style={{ gap: 6 }}>Tag <input className="input" style={{ width: 140 }} value={d.tag.name} maxLength={40} onChange={(e) => set({ tag: { ...d.tag!, name: e.target.value } })} /> for <input className="input" style={{ width: 60 }} type="number" min={0} max={100} value={d.tag.rounds ?? 0} onChange={(e) => { const r = Number(e.target.value); set({ tag: { name: d.tag!.name, ...(r > 0 ? { rounds: r } : {}) } }); }} /> rounds (0 = until removed)</span>;
  if (d.counter) return <span className="row small" style={{ gap: 6 }}>Change <select value={d.counter.resource} onChange={(e) => set({ counter: { ...d.counter!, resource: e.target.value } })}>{resources.map((r) => <option key={r} value={r}>{r}</option>)}</select> by <input className="input" style={{ width: 60 }} value={d.counter.add} onChange={(e) => set({ counter: { ...d.counter!, add: Number(e.target.value) || 0 } })} /></span>;
  return <span className="small muted">{doSays(d)}</span>;
}

/** The Tree: the rule, its switches, and each hook with its steps, as a node graph. Click a hook to edit it. */
function TreeView({ file, onOpen }: { file: File; onOpen: (hookId: string) => void }) {
  const nodes = useMemo<GraphNode[]>(() => {
    const hooks = file.hooks ?? [];
    const root: GraphNode = { id: 'rule', title: file.name, icon: 'fa-scroll', tone: 'purple', body: file.summary?.slice(0, 80), ports: hooks.map((h) => ({ key: h.id, label: `When ${ON_SAYS[h.on]}`, to: `h:${h.id}`, tone: 'teal' })) };
    return [root, ...hooks.map((h): GraphNode => ({ id: `h:${h.id}`, title: h.label || h.id, icon: 'fa-filter', tone: 'teal', body: `If ${ifSays(h)}`.slice(0, 80), ports: h.do.map((d, i) => ({ key: String(i), label: doSays(d).slice(0, 40), to: null, tone: 'gold' })) }))];
  }, [file]);
  if (!(file.hooks ?? []).length) return <p className="small muted">No hooks yet. Add one in Blocks ("+ When a roll in chat").</p>;
  return <NodeGraph nodes={nodes} start="rule" label={`${file.name} as a tree`} onOpen={(nid) => { if (nid.startsWith('h:')) onOpen(nid.slice(2)); }} testid="mod-tree" />;
}

function FileView({ file, setFile }: { file: File; setFile: (f: File) => void }) {
  const [text, setText] = useState(() => JSON.stringify(file, null, 2));
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="stack tight">
      <textarea className="input" rows={18} style={{ fontFamily: 'monospace', fontSize: 12 }} value={text} onChange={(e) => setText(e.target.value)} aria-label="Rule file (JSON)" />
      {err && <div className="tiny" role="alert">{err}</div>}
      <div><button type="button" className="btn small" onClick={() => { try { const o = JSON.parse(text); setFile(o); setErr(null); } catch (e: any) { setErr(`Not valid JSON: ${e.message}`); } }}>Use this file</button></div>
    </div>
  );
}
