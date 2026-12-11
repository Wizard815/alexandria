// GM: Shops → Templates. A shop template is a short recipe the shop generator follows: the kind of shop, items it
// always stocks, how many items, a markup, a rarity cap or no magic at all, and its feel (theme, the keeper's manner,
// price notes, a free note). Built two ways on the same blocks: Blocks (a card per part, "+ Add" for more) and Tree
// (a node graph: the shop, its four parts, a node per block; tap one to edit it, "+" to add). Dropdowns for every
// choice, and "Ask Minerva" puts a request for the assistant to build one. Stored with the world's other templates
// (kind shop), so the Templates page lists them too; the server turns the blocks into the generator's fields.
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { Empty, ErrorBox, Field, Loading, Tabs, useAction, useToast } from '../../ui/index.tsx';
import { Chip, Pieces, type PieceKind, type Tone } from '../../ui/blocks.tsx';
import { NodeGraph, type GraphNode } from '../../ui/nodegraph.tsx';
import { MoreMenu } from '../../ui/MoreMenu.tsx';
import { askAssistant } from '../agent/prefill.ts';
import type { Item, ShopConfig, ShopTemplate, TplBlock } from './types.ts';

type Section = 'kind' | 'stock' | 'rules' | 'feel';
const SECTIONS: { id: Section; label: string; icon: string; tone: Tone; help: string; max: number }[] = [
  { id: 'kind', label: 'Kind of shop', icon: 'fa-store', tone: 'gold', help: 'What it is: picks what it stocks and the keeper’s trade.', max: 1 },
  { id: 'stock', label: 'Always stocks', icon: 'fa-box-open', tone: 'teal', help: 'Items from the item database it always has, whatever its kind.', max: 30 },
  { id: 'rules', label: 'Rules', icon: 'fa-scale-balanced', tone: 'purple', help: 'How many items, prices and how rare.', max: 4 },
  { id: 'feel', label: 'Feel', icon: 'fa-feather', tone: 'green', help: 'Words that steer the draw and the wording.', max: 6 },
];
const SEC_OF: Record<string, Section> = { kind: 'kind', item: 'stock', count: 'rules', markup: 'rules', rarity: 'rules', nomagic: 'rules', theme: 'feel', keeper: 'feel', price: 'feel', note: 'feel' };
const RARITIES = ['common', 'uncommon', 'rare', 'very rare', 'legendary'];

/** One line of text for a block (chips, tree nodes). */
function blockText(b: TplBlock, kinds: ShopConfig['kinds']): string {
  switch (b.kind) {
    case 'kind': return kinds.find((k) => k.id === b.text)?.label ?? (b.text || 'Pick a kind');
    case 'item': return b.text || 'An item';
    case 'count': return `${b.n ?? '?'} items`;
    case 'markup': return (b.n ?? 0) < 0 ? `${-(b.n ?? 0)}% cheaper` : `${b.n ?? 0}% dearer`;
    case 'rarity': return `Up to ${b.text || 'uncommon'}`;
    case 'nomagic': return 'No magic items';
    case 'theme': return b.text ? `Theme: ${b.text}` : 'Theme';
    case 'keeper': return b.text ? `Keeper: ${b.text}` : 'Keeper';
    case 'price': return b.text ? `Prices: ${b.text}` : 'Price notes';
    default: return b.text || 'Note';
  }
}

/** An item name with suggestions from the item database. */
function ItemName({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { w } = useWorld();
  const [hits, setHits] = useState<Item[]>([]);
  const id = useMemo(() => `tpl-items-${Math.random().toString(36).slice(2, 8)}`, []);
  useEffect(() => {
    if (value.trim().length < 2) { setHits([]); return; }
    let live = true;
    const t = setTimeout(() => { w.call<{ items: Item[] }>('GET', `/shop/items?q=${encodeURIComponent(value.trim())}&limit=8`).then((r) => { if (live) setHits(r.items); }).catch(() => {}); }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [w, value]);
  return <><input list={id} value={value} maxLength={80} placeholder="Item name, e.g. Longsword" aria-label="Item it always stocks" onChange={(e) => onChange(e.target.value)} /><datalist id={id}>{hits.map((h) => <option key={h.id} value={h.name} />)}</datalist></>;
}

function useKinds(cfg: ShopConfig): Record<Section, PieceKind<TplBlock>[]> {
  const text = (label: string, ph: string, max = 600) => (b: TplBlock, set: (b: TplBlock) => void) => <input value={b.text} maxLength={max} placeholder={ph} aria-label={label} onChange={(e) => set({ ...b, text: e.target.value })} />;
  const num = (label: string, min: number, max: number) => (b: TplBlock, set: (b: TplBlock) => void) => <input type="number" min={min} max={max} value={b.n ?? ''} aria-label={label} style={{ width: 90 }} onChange={(e) => set({ ...b, n: e.target.value === '' ? undefined : Math.max(min, Math.min(max, Math.round(Number(e.target.value)))) })} />;
  const k = (kind: string, label: string, icon: string, tone: Tone, make: () => TplBlock, edit: PieceKind<TplBlock>['edit']): PieceKind<TplBlock> =>
    ({ kind, label, icon, tone, make, edit, chip: (b) => <Chip tone={tone} icon={icon}>{blockText(b, cfg.kinds)}</Chip> });
  return {
    kind: [k('kind', 'Kind', 'fa-store', 'gold', () => ({ kind: 'kind', text: 'general' }), (b, set) => {
      const known = cfg.kinds.some((x) => x.id === b.text);
      return <span className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        <select value={known ? b.text : '_other'} aria-label="Kind of shop" onChange={(e) => set({ ...b, text: e.target.value === '_other' ? '' : e.target.value })}>{cfg.kinds.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}<option value="_other">Another trade…</option></select>
        {!known && <input value={b.text} maxLength={60} placeholder="leatherworker, jeweller…" aria-label="Trade" onChange={(e) => set({ ...b, text: e.target.value })} />}
      </span>;
    })],
    stock: [k('item', 'Item', 'fa-box-open', 'teal', () => ({ kind: 'item', text: '' }), (b, set) => <ItemName value={b.text} onChange={(v) => set({ ...b, text: v })} />)],
    rules: [
      k('count', 'How many items', 'fa-hashtag', 'purple', () => ({ kind: 'count', text: '', n: 10 }), (b, set) => <span className="row small" style={{ gap: 6 }}>{num('How many items', 1, 60)(b, set)} items</span>),
      k('markup', 'Markup or discount', 'fa-percent', 'purple', () => ({ kind: 'markup', text: '', n: 10 }), (b, set) => <span className="row small" style={{ gap: 6 }}>{num('Markup percent (negative: discount)', -90, 1000)(b, set)} % (negative: cheaper)</span>),
      k('rarity', 'Rarity cap', 'fa-gem', 'purple', () => ({ kind: 'rarity', text: 'uncommon' }), (b, set) => <select value={b.text} aria-label="Highest rarity" onChange={(e) => set({ ...b, text: e.target.value })}>{RARITIES.map((r) => <option key={r} value={r}>Up to {r}</option>)}</select>),
      k('nomagic', 'No magic', 'fa-ban', 'purple', () => ({ kind: 'nomagic', text: '' }), () => <span className="small">Nothing magical on the shelves</span>),
    ],
    feel: [
      k('theme', 'Theme', 'fa-palette', 'green', () => ({ kind: 'theme', text: '' }), text('Theme', 'elven, sailors, fire…')),
      k('keeper', 'Keeper', 'fa-user', 'green', () => ({ kind: 'keeper', text: '' }), text('The keeper', 'gruff old dwarf who loves a good story')),
      k('price', 'Price notes', 'fa-coins', 'green', () => ({ kind: 'price', text: '' }), text('Price notes', 'Book prices; fine pieces +50%', 500)),
      k('note', 'Note', 'fa-note-sticky', 'green', () => ({ kind: 'note', text: '' }), text('Note for the generator', 'one rare piece the keeper is proud of')),
    ],
  };
}

/** Blocks for a template made before the builder (or on the Templates page): its fields as blocks. */
function blocksOf(t: ShopTemplate): TplBlock[] {
  if (t.blocks?.length) return t.blocks;
  return [
    { kind: 'kind', text: t.kind ?? t.shopType ?? 'general' },
    ...t.stock.map((s) => ({ kind: 'item', text: s })),
    ...(t.guide ? [{ kind: 'note', text: t.guide.slice(0, 600) }] : []),
    ...(t.priceNotes ? [{ kind: 'price', text: t.priceNotes }] : []),
  ];
}

interface Draft { id: string | null; name: string; description: string; blocks: TplBlock[] }
const blank = (): Draft => ({ id: null, name: '', description: '', blocks: [{ kind: 'kind', text: 'general' }, { kind: 'count', text: '', n: 10 }] });

export default function ShopTemplates({ cfg, onMake }: { cfg: ShopConfig; onMake: (templateId: string) => void }) {
  const { w } = useWorld();
  const list = useLoad<{ templates: ShopTemplate[] }>(() => w.call('GET', '/shop/templates'), [w], ['templates']);
  const [draft, setDraft] = useState<Draft | null>(null);
  if (!list.data) return <><ErrorBox error={list.error} />{!list.error && <Loading />}</>;
  const open = (t: ShopTemplate) => setDraft({ id: t.id, name: t.name, description: t.description, blocks: blocksOf(t) });
  return (
    <div className="cols">
      <nav className="col-1 stack" aria-label="Shop templates">
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn" data-testid="tpl-new" onClick={() => setDraft(blank())}>New template</button>
          <button type="button" className="btn ghost" onClick={() => askAssistant('Make me a shop template (create_gm_template, kind shop, spec.blocks) for: ')}>Ask Minerva</button>
        </div>
        {!list.data.templates.length && <Empty>No shop templates yet. Start one, save a shop as a template, or add the starter shop pack on the Templates page.</Empty>}
        {list.data.templates.map((t) => (
          <button key={t.id} type="button" className={`card shop-pick${draft?.id === t.id ? ' on' : ''}`} data-testid="shop-tpl" onClick={() => open(t)}>
            <strong>{t.name}</strong>
            <span className="small muted">{cfg.kinds.find((k) => k.id === t.kind)?.label ?? (t.shopType || 'Any kind')}{t.stock.length ? ` · ${t.stock.length} set item${t.stock.length === 1 ? '' : 's'}` : ''}</span>
          </button>
        ))}
      </nav>
      <div className="col-2 stack loose">
        {draft ? <Builder key={draft.id ?? 'new'} cfg={cfg} initial={draft} onSaved={async (id) => { await list.reload(); const t = (await w.call<{ templates: ShopTemplate[] }>('GET', '/shop/templates')).templates.find((x) => x.id === id); if (t) open(t); }} onGone={() => { setDraft(null); void list.reload(); }} onMake={onMake} />
          : <Empty>Pick a template, or start a new one. A template is a recipe: the generator follows it every time you make a shop from it.</Empty>}
      </div>
    </div>
  );
}

function Builder({ cfg, initial, onSaved, onGone, onMake }: { cfg: ShopConfig; initial: Draft; onSaved: (id: string) => Promise<void>; onGone: () => void; onMake: (id: string) => void }) {
  const { w } = useWorld();
  const [d, setD] = useState<Draft>(initial);
  const [dirty, setDirty] = useState(!initial.id);
  const [view, setView] = useState<'blocks' | 'tree'>(() => { try { return localStorage.getItem('alx-shoptpl-view') === 'tree' ? 'tree' : 'blocks'; } catch { return 'blocks'; } });
  const [sel, setSel] = useState<string | null>(null);
  const kinds = useKinds(cfg);
  const act = useAction();
  const { toast, toastNode } = useToast();
  const upd = (p: Partial<Draft>) => { setD({ ...d, ...p }); setDirty(true); };
  const ofSec = (s: Section) => d.blocks.filter((b) => SEC_OF[b.kind] === s);
  /** Replace one section's blocks, keeping the sections in order. */
  const setSec = (s: Section, bs: TplBlock[]) => upd({ blocks: SECTIONS.flatMap((x) => (x.id === s ? bs : ofSec(x.id))) });
  const pickView = (v: 'blocks' | 'tree') => { setView(v); setSel(null); try { localStorage.setItem('alx-shoptpl-view', v); } catch { /* private mode */ } };

  const save = () => act.run(async () => {
    const body = { kind: 'shop', name: d.name.trim(), description: d.description, spec: { blocks: d.blocks.filter((b) => b.kind === 'nomagic' || b.kind === 'count' || b.kind === 'markup' || b.text.trim()) } };
    const t = d.id ? await w.call<{ id: string }>('PUT', `/templates/${d.id}`, body) : await w.call<{ id: string }>('POST', '/templates', { ...body, triggers: [], enabled: true });
    setDirty(false);
    toast('Saved');
    await onSaved(t.id);
  });

  return (
    <section className="card stack" aria-labelledby="tpl-h" data-testid="shop-tpl-builder">
      <div className="row between" style={{ flexWrap: 'wrap', gap: 8 }}>
        <h2 id="tpl-h" style={{ margin: 0 }}>{d.id ? d.name || 'Shop template' : 'New shop template'}</h2>
        <Tabs label="View" value={view} onChange={pickView} items={[['blocks', 'Blocks'], ['tree', 'Tree']]} />
      </div>
      <div className="shop-grid">
        <Field label="Name"><input value={d.name} maxLength={80} placeholder="Elven jeweller" data-testid="tpl-name" onChange={(e) => upd({ name: e.target.value })} /></Field>
        <Field label="Description (for you)"><input value={d.description} maxLength={300} onChange={(e) => upd({ description: e.target.value })} /></Field>
      </div>
      <Describe onBlocks={(bs) => { if (d.blocks.length <= 2 || confirm('Replace the blocks with the ones from your description?')) upd({ blocks: bs, name: d.name || 'New shop template' }); }} />
      {view === 'blocks' ? (
        <div className="stack">
          {SECTIONS.map((s) => (
            <div key={s.id} className={`blk blk-tone-${s.tone} edit`} data-testid={`tpl-sec-${s.id}`}>
              <div className="stack tight" style={{ width: '100%' }}>
                <span className="row" style={{ gap: 8 }}><i className={`fa-solid ${s.icon} blk-ico`} aria-hidden="true" /><strong>{s.label}</strong><span className="tiny muted">{s.help}</span></span>
                <Pieces pieces={ofSec(s.id)} kinds={kinds[s.id]} max={s.max} addLabel={`+ ${s.id === 'stock' ? 'Item' : s.id === 'kind' ? 'Kind' : s.id === 'rules' ? 'Rule' : 'Feel'}`} onChange={(bs) => setSec(s.id, bs)} />
              </div>
            </div>
          ))}
        </div>
      ) : <TreeView d={d} cfg={cfg} kinds={kinds} sel={sel} setSel={setSel} setSec={setSec} ofSec={ofSec} />}
      <ErrorBox error={act.error} />
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn primary" data-testid="tpl-save" disabled={act.busy || !dirty || !d.name.trim()} onClick={() => void save()}>Save</button>
        <MoreMenu label="Template actions" items={[
          { label: 'Make a shop from it', short: 'Make a shop', icon: 'fa-wand-magic-sparkles', outside: true, disabled: !d.id || dirty, run: () => d.id && onMake(d.id), testid: 'tpl-make' },
          { label: 'Ask Minerva to improve it', icon: 'fa-comments', run: () => askAssistant(`Improve my shop template "${d.name}"${d.id ? ` (id ${d.id})` : ''}: `) },
          { label: 'Delete template', icon: 'fa-trash', danger: true, hidden: !d.id, run: () => { if (d.id && confirm(`Delete the template ${d.name}? Shops made from it stay.`)) void act.run(async () => { await w.call('DELETE', `/templates/${d.id}`); onGone(); }); } },
        ]} />
        {dirty && d.id && <span className="tiny muted">Save first to make a shop from it.</span>}
      </div>
      {toastNode}
    </section>
  );
}

/** "Describe the shop": plain words in, blocks out (no model), so nobody has to learn the blocks first. */
function Describe({ onBlocks }: { onBlocks: (bs: TplBlock[]) => void }) {
  const { w } = useWorld();
  const [text, setText] = useState('');
  const act = useAction();
  return (
    <div className="stack tight" data-testid="tpl-describe">
      <Field label="Describe the shop" help="Say it in your own words; the blocks below fill in for you to check. Kind, how many things, cheap or pricey, how rare, items by name, who runs it.">
        <textarea rows={2} maxLength={2000} value={text} placeholder="A pricey elven scroll shop, about 10 things, nothing above rare, always has a Spellbook, run by a nervous gnome" onChange={(e) => setText(e.target.value)} />
      </Field>
      <div className="row" style={{ gap: 8 }}>
        <button type="button" className="btn small" data-testid="tpl-describe-go" disabled={act.busy || !text.trim()} onClick={() => void act.run(async () => { const r = await w.call<{ blocks: TplBlock[] }>('POST', '/shop/templates/describe', { text }); onBlocks(r.blocks); })}>Fill the blocks</button>
      </div>
      <ErrorBox error={act.error} />
    </div>
  );
}

/** The Tree view: the shop, its four parts, and a node per block. Tap a node to edit it; "+" adds a block to that part. */
function TreeView({ d, cfg, kinds, sel, setSel, setSec, ofSec }: {
  d: Draft; cfg: ShopConfig; kinds: Record<Section, PieceKind<TplBlock>[]>; sel: string | null; setSel: (s: string | null) => void;
  setSec: (s: Section, bs: TplBlock[]) => void; ofSec: (s: Section) => TplBlock[];
}) {
  const nodes: GraphNode[] = [
    { id: 'shop', title: d.name || 'Shop template', icon: 'fa-store', tone: 'gold', ports: SECTIONS.map((s) => ({ key: s.id, label: s.label, tone: s.tone, to: `sec-${s.id}` })) },
    ...SECTIONS.map((s): GraphNode => {
      const bs = ofSec(s.id);
      return {
        id: `sec-${s.id}`, title: s.label, icon: s.icon, tone: s.tone, body: bs.length ? `${bs.length} block${bs.length === 1 ? '' : 's'}` : 'Nothing yet',
        ports: [...bs.map((b, i) => ({ key: `b${i}`, label: blockText(b, cfg.kinds), tone: s.tone, to: `${s.id}-${i}` })), ...(bs.length < s.max ? [{ key: 'add', label: 'Add…', tone: s.tone, to: null, required: true }] : [])],
      };
    }),
    ...SECTIONS.flatMap((s) => ofSec(s.id).map((b, i): GraphNode => ({ id: `${s.id}-${i}`, title: blockText(b, cfg.kinds), icon: kinds[s.id].find((k) => k.kind === b.kind)?.icon, tone: s.tone, ports: [] }))),
  ];
  const add = (s: Section) => {
    const bs = ofSec(s);
    const nb = kinds[s][0].make();
    setSec(s, [...bs, nb]);
    setSel(`${s}-${bs.length}`);
  };
  let editor: ReactNode = <span className="small muted">Tap a node to change it, or “+” to add to that part.</span>;
  const m = sel ? /^(kind|stock|rules|feel)-(\d+)$/.exec(sel) : null;
  if (m) {
    const s = m[1] as Section, i = Number(m[2]);
    const bs = ofSec(s);
    const b = bs[i];
    const k = b && kinds[s].find((x) => x.kind === b.kind);
    if (b && k) editor = (
      <div className="blk-piece" data-testid="tpl-tree-edit">
        <i className={`fa-solid ${k.icon} blk-ico`} aria-hidden="true" />
        {s !== 'kind' && kinds[s].length > 1 && <select value={b.kind} aria-label="Kind of block" onChange={(e) => setSec(s, bs.map((x, j) => (j === i ? kinds[s].find((y) => y.kind === e.target.value)!.make() : x)))}>{kinds[s].map((y) => <option key={y.kind} value={y.kind}>{y.label}</option>)}</select>}
        {k.edit(b, (nb) => setSec(s, bs.map((x, j) => (j === i ? nb : x))))}
        <button type="button" className="btn ghost small blk-x" aria-label="Remove this block" onClick={() => { setSec(s, bs.filter((_, j) => j !== i)); setSel(null); }}>✕</button>
      </div>
    );
  } else if (sel?.startsWith('sec-')) {
    const s = sel.slice(4) as Section;
    const meta = SECTIONS.find((x) => x.id === s)!;
    editor = <Pieces pieces={ofSec(s)} kinds={kinds[s]} max={meta.max} addLabel="+ Add" onChange={(bs) => setSec(s, bs)} />;
  }
  return (
    <div className="stack">
      <div className="shop-tpl-tree"><NodeGraph nodes={nodes} start="shop" selected={sel} label="Shop template tree" testid="shop-tpl-tree" onOpen={(id) => setSel(id === 'shop' ? null : id)} onNew={(node) => { const s = node.replace(/^sec-/, '') as Section; if (SECTIONS.some((x) => x.id === s)) add(s); }} /></div>
      {editor}
    </div>
  );
}
