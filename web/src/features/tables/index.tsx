// Random tables and decks (librarian/src/features/tables). The GM makes tables (any die, d66, 2d6 or weights), edits
// rows as Blocks or sees which table calls which as a Tree, pastes a table in from anywhere, installs the starters,
// rolls (to themselves, to chat or onto the stage) and runs card decks: draw face up, deal to a player's hand, discard,
// shuffle. Players see party tables and decks, roll on them and keep their own hand.
import { useMemo, useState } from 'react';
import type { WebFeature } from '../registry.ts';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { Empty, ErrorBox, Field, Loading, Modal, PageHead, Switch, Tabs, VisChip, VisibilityPicker, useAction } from '../../ui/index.tsx';
import { Block, BlockRow, Chip } from '../../ui/blocks.tsx';
import { NodeGraph, type GraphNode } from '../../ui/nodegraph.tsx';
import { askAssistant } from '../agent/prefill.ts';

type Die = 'd4' | 'd6' | 'd8' | 'd10' | 'd12' | 'd20' | 'd100' | 'd66' | '2d6' | '3d6' | 'weights';
interface Row { min: number; max: number; text: string; weight: number }
interface TableSum { id: string; name: string; die: Die; tags: string[]; visibility: string; source: string; rowCount: number; calls: string[] }
interface Table extends TableSum { rows: Row[]; problems: string[] }
interface Card { id: string; text: string }
interface Deck {
  id: string; name: string; visibility: string; playerDraw: boolean; size: number; drawCount: number; discardCount: number;
  table: Card[]; discardTop: Card | null; myHand: Card[]; handCounts: Record<string, number>; cards?: Card[]; hands?: Record<string, Card[]>;
}
interface Result { table: string; roll: number; text: string; steps: { table: string; roll: number; text: string }[] }
interface Draft { id?: string; name: string; die: Die; rows: Row[]; tags: string; visibility: string }

const DICE: Die[] = ['d4', 'd6', 'd8', 'd10', 'd12', 'd20', 'd100', 'd66', '2d6', '3d6', 'weights'];
const DIE_LABEL: Record<Die, string> = { d4: 'd4', d6: 'd6', d8: 'd8', d10: 'd10', d12: 'd12', d20: 'd20', d100: 'd100', d66: 'd66 (tens and ones)', '2d6': '2d6 (7 most often)', '3d6': '3d6', weights: 'Weights (no die)' };
const rangeLabel = (die: Die, r: Row) => (die === 'weights' ? `×${r.weight}` : r.min === r.max ? String(r.min) : `${r.min}–${r.max}`);
const blank = (): Draft => ({ name: '', die: 'd6', rows: [{ min: 1, max: 6, text: '', weight: 1 }], tags: '', visibility: 'gm' });

function TablesPage() {
  const { w, isGM } = useWorld();
  const list = useLoad<{ tables: TableSum[]; decks: Deck[] }>(() => w.call('GET', '/tables'), [w], ['tables']);
  const [tab, setTab] = useState<'tables' | 'decks'>('tables');
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<Draft | null>(null);
  const [importing, setImporting] = useState(false);
  const act = useAction();
  const tables = (list.data?.tables ?? []).filter((t) => !q || `${t.name} ${t.tags.join(' ')}`.toLowerCase().includes(q.toLowerCase()));

  const open = async (id: string) => {
    const t = await act.run(() => w.call<Table>('GET', `/tables/t/${id}`));
    if (t) setEditing({ id: t.id, name: t.name, die: t.die, rows: t.rows, tags: t.tags.join(', '), visibility: t.visibility });
  };

  return (
    <div className="page wide tables-page">
      <style>{CSS}</style>
      <PageHead title="Tables" lead={isGM ? 'Your own random tables and card decks. Rows can roll on other tables with [[Name]], and roll dice with `1d6`. Other parts of Alexandria roll on these too.' : 'Tables and decks the GM shares with the party. Roll on them, or draw a card.'} />
      <Tabs value={tab} onChange={setTab} label="Tables or decks" items={[['tables', 'Tables'], ['decks', 'Decks']]} />
      <ErrorBox error={list.error ?? act.error} />
      {list.loading && !list.data ? <Loading what="tables" /> : tab === 'tables' ? (
        <>
          <div className="tables-bar">
            <input className="input grow" style={{ width: 'auto', flex: '1 1 220px' }} type="search" placeholder="Find a table or tag" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a table" />
            {isGM && <>
              <button type="button" className="btn" onClick={() => setEditing(blank())}>New table</button>
              <button type="button" className="btn ghost" onClick={() => setImporting(true)}>Paste a table</button>
              <button type="button" className="btn ghost" disabled={act.busy} onClick={() => act.run(() => w.call('POST', '/tables/starters', {}))}>Add starter tables</button>
              <button type="button" className="btn ghost" onClick={() => askAssistant('Make me a random table (make_table) of ')}>Ask Minerva</button>
            </>}
          </div>
          {!tables.length ? <Empty>{q ? 'No table matches.' : isGM ? 'No tables yet. Make one, paste one in, or add the starter tables.' : 'The GM has not shared any tables yet.'}</Empty> : (
            <div className="tables-grid" data-testid="tables-list">
              {tables.map((t) => <TableCardView key={t.id} t={t} onEdit={isGM ? () => open(t.id) : undefined} />)}
            </div>
          )}
        </>
      ) : <Decks decks={list.data?.decks ?? []} />}
      {editing && <Editor draft={editing} all={list.data?.tables ?? []} onClose={() => setEditing(null)} />}
      {importing && <ImportBox onClose={() => setImporting(false)} onUse={(d) => { setImporting(false); setEditing(d); }} />}
    </div>
  );
}

function TableCardView({ t, onEdit }: { t: TableSum; onEdit?: () => void }) {
  const { w, isGM } = useWorld();
  const [res, setRes] = useState<Result | null>(null);
  const [own, setOwn] = useState('');
  const act = useAction();
  const roll = (to?: 'chat', value?: number) => act.run(async () => setRes(await w.call<Result>('POST', `/tables/t/${t.id}/roll`, { to, value })));
  const stage = () => res && act.run(() => w.call('POST', '/stage/cards', { kind: 'text', title: res.table, text: res.text, show: true }));
  return (
    <div className="card tables-card" data-testid={`table-${t.name}`}>
      <div className="tables-head">
        <strong>{t.name}</strong>
        <span className="chip">{t.die === 'weights' ? 'weights' : t.die}</span>
        {isGM && <VisChip v={t.visibility} />}
      </div>
      {!!t.tags.length && <div className="tables-tags">{t.tags.map((g) => <Chip key={g}>{g}</Chip>)}</div>}
      {!!t.calls.length && <div className="muted small">Rolls on {t.calls.join(', ')}</div>}
      <div className="tables-actions">
        <button type="button" className="btn small" disabled={act.busy} onClick={() => roll()}>Roll</button>
        <button type="button" className="btn ghost small" disabled={act.busy} onClick={() => roll('chat')} title="Roll and post the result in table chat">Roll to chat</button>
        {t.die !== 'weights' && <span className="tables-own">
          <input className="input" style={{ width: 100 }} type="number" inputMode="numeric" aria-label="I rolled" placeholder="I rolled" value={own} onChange={(e) => setOwn(e.target.value)} />
          <button type="button" className="btn ghost small" disabled={act.busy || !own} onClick={() => roll(undefined, Number(own))}>Use</button>
        </span>}
        {onEdit && <button type="button" className="btn ghost small" onClick={onEdit}>Edit</button>}
      </div>
      <ErrorBox error={act.error} />
      {res && (
        <div className="tables-result" role="status" data-testid="table-result">
          <div><span className="tables-roll">{res.roll}</span> {res.text}</div>
          {res.steps.length > 1 && <details><summary className="small">How it rolled</summary><ul className="small">{res.steps.map((s, i) => <li key={i}>{s.table} ({s.roll}): {s.text}</li>)}</ul></details>}
          {isGM && <button type="button" className="btn ghost small" onClick={stage}>Show on stage</button>}
        </div>
      )}
    </div>
  );
}

function Editor({ draft, all, onClose }: { draft: Draft; all: TableSum[]; onClose: () => void }) {
  const { w } = useWorld();
  const [d, setD] = useState<Draft>(draft);
  const [view, setView] = useState<'blocks' | 'tree'>('blocks');
  const [problems, setProblems] = useState<string[]>([]);
  const act = useAction();
  const setRow = (i: number, patch: Partial<Row>) => setD({ ...d, rows: d.rows.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  const next = () => { const hi = d.rows.reduce((m, r) => Math.max(m, r.max), 0); return { min: hi + 1, max: hi + 1, text: '', weight: 1 }; };
  const save = () => act.run(async () => {
    const body = { name: d.name, die: d.die, rows: d.rows, visibility: d.visibility, tags: d.tags.split(',').map((x) => x.trim()).filter(Boolean) };
    const t = await w.call<Table>(d.id ? 'PATCH' : 'POST', d.id ? `/tables/t/${d.id}` : '/tables/t', body);
    if (t.problems.length) { setD({ ...d, id: t.id }); setProblems(t.problems); } else onClose();
  });
  const remove = () => d.id && act.run(async () => { await w.call('DELETE', `/tables/t/${d.id}`); onClose(); });

  // The Tree: this table, the tables it rolls on, and theirs (one more step).
  const nodes = useMemo<GraphNode[]>(() => {
    const byName = new Map(all.map((t) => [t.name.toLowerCase(), t]));
    const callsOf = (rows: Row[]) => [...new Set(rows.flatMap((r) => [...r.text.matchAll(/\[\[([^\]\n]{1,80})\]\]/g)].map((m) => m[1].trim())))];
    const out: GraphNode[] = [{ id: 'self', title: d.name || 'This table', body: `${d.die}, ${d.rows.length} rows`, tone: 'gold', icon: 'fa-dice', ports: callsOf(d.rows).map((c) => ({ key: c, label: c, to: `t:${c.toLowerCase()}` })) }];
    const seen = new Set<string>();
    const add = (name: string, depth: number) => {
      const key = name.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      const t = byName.get(key);
      out.push({ id: `t:${key}`, title: t ? t.name : `${name} (missing)`, body: t ? `${t.die}, ${t.rowCount} rows` : 'No table by this name yet', tone: t ? 'teal' : 'red', icon: 'fa-table-list',
        ports: depth < 2 && t ? t.calls.map((c) => ({ key: c, label: c, to: `t:${c.toLowerCase()}` })) : [] });
      if (depth < 2 && t) t.calls.forEach((c) => add(c, depth + 1));
    };
    callsOf(d.rows).forEach((c) => add(c, 1));
    return out;
  }, [d, all]);

  return (
    <Modal title={d.id ? `Edit ${draft.name}` : 'New table'} onClose={onClose}>
      <div className="tables-form">
        <div className="tables-form-row">
          <Field label="Name"><input className="input" value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} maxLength={80} /></Field>
          <Field label="Die"><select className="input" value={d.die} onChange={(e) => setD({ ...d, die: e.target.value as Die })}>{DICE.map((x) => <option key={x} value={x}>{DIE_LABEL[x]}</option>)}</select></Field>
          <Field label="Tags" help="Comma separated"><input className="input" value={d.tags} onChange={(e) => setD({ ...d, tags: e.target.value })} /></Field>
        </div>
        <Field label="Who can see it"><VisibilityPicker value={d.visibility} onChange={(v) => setD({ ...d, visibility: v })} /></Field>
        <Tabs value={view} onChange={setView} label="Editor view" items={[['blocks', 'Blocks'], ['tree', 'Tree']]} />
        {view === 'blocks' ? (
          <div className="tables-rows" data-testid="table-rows">
            {d.rows.map((r, i) => (
              <Block key={i} edit tone="gold" icon="fa-dice" onRemove={() => setD({ ...d, rows: d.rows.filter((_, j) => j !== i) })} removeLabel={`Remove row ${i + 1}`}>
                <BlockRow>
                  {d.die === 'weights'
                    ? <label className="tables-num">Weight <input className="input" style={{ width: 80 }} type="number" min={0} value={r.weight} onChange={(e) => setRow(i, { weight: Number(e.target.value) })} /></label>
                    : <><label className="tables-num">From <input className="input" style={{ width: 80 }} type="number" value={r.min} onChange={(e) => setRow(i, { min: Number(e.target.value) })} /></label>
                      <label className="tables-num">to <input className="input" style={{ width: 80 }} type="number" value={r.max} onChange={(e) => setRow(i, { max: Number(e.target.value) })} /></label></>}
                  <input className="tables-text" aria-label={`Row ${i + 1} text`} placeholder="What it says. [[Other table]] rolls on it, `1d6` rolls dice." value={r.text} onChange={(e) => setRow(i, { text: e.target.value })} />
                </BlockRow>
              </Block>
            ))}
            <button type="button" className="btn ghost small" onClick={() => setD({ ...d, rows: [...d.rows, next()] })}>+ Row</button>
          </div>
        ) : (
          <div className="tables-tree"><NodeGraph nodes={nodes} start="self" label={`What ${d.name || 'this table'} rolls on`} testid="table-tree" /></div>
        )}
        {!!problems.length && <div className="notice warn" role="status">Saved, but: {problems.join('; ')}</div>}
        <ErrorBox error={act.error} />
        <div className="tables-actions">
          <button type="button" className="btn" disabled={act.busy || !d.name.trim()} onClick={save}>Save</button>
          <button type="button" className="btn ghost" onClick={() => askAssistant(`Improve my random table "${d.name}" (make_table, or tell me what to change): `)}>Ask Minerva</button>
          {d.id && <button type="button" className="btn ghost danger" disabled={act.busy} onClick={remove}>Delete</button>}
          <button type="button" className="btn ghost" onClick={onClose}>Close</button>
        </div>
      </div>
    </Modal>
  );
}

function ImportBox({ onClose, onUse }: { onClose: () => void; onUse: (d: Draft) => void }) {
  const { w } = useWorld();
  const [text, setText] = useState('');
  const [prev, setPrev] = useState<{ table: { name: string; die: Die; rows: Row[] }; notes: string[]; taken: boolean } | null>(null);
  const act = useAction();
  const read = () => act.run(async () => setPrev(await w.call('POST', '/tables/import', { text })));
  return (
    <Modal title="Paste a table" onClose={onClose}>
      <p className="muted">Paste lines like “1-3 Goblins” or “01–05. Wolves”, a CSV, a Foundry roll table export, or a plain list (one row per line).</p>
      <textarea className="input" rows={10} value={text} onChange={(e) => { setText(e.target.value); setPrev(null); }} aria-label="Table text" />
      <ErrorBox error={act.error} />
      <div className="tables-actions"><button type="button" className="btn" disabled={act.busy || !text.trim()} onClick={read}>Read it</button></div>
      {prev && (
        <div className="tables-preview" data-testid="table-preview">
          <p><strong>{prev.table.name}</strong> · {DIE_LABEL[prev.table.die]} · {prev.table.rows.length} rows{prev.taken ? ' · a table has this name already, rename it' : ''}</p>
          {!!prev.notes.length && <ul className="small">{prev.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
          <ol className="small">{prev.table.rows.slice(0, 12).map((r, i) => <li key={i}>{rangeLabel(prev.table.die, r)}: {r.text}</li>)}</ol>
          <button type="button" className="btn" onClick={() => onUse({ name: prev.table.name, die: prev.table.die, rows: prev.table.rows, tags: '', visibility: 'gm' })}>Use this</button>
        </div>
      )}
    </Modal>
  );
}

function Decks({ decks }: { decks: Deck[] }) {
  const { w, isGM, members, nameOf } = useWorld();
  const [making, setMaking] = useState(false);
  const [name, setName] = useState('');
  const [cards, setCards] = useState('');
  const [vis, setVis] = useState('gm');
  const act = useAction();
  const players = members.filter((m) => m.role === 'player');
  const make = () => act.run(async () => { await w.call('POST', '/tables/d', { name, cards: cards.split('\n').map((c) => c.trim()).filter(Boolean), visibility: vis }); setMaking(false); setName(''); setCards(''); });
  const go = (deck: Deck, path: string, body: unknown = {}) => act.run(() => w.call('POST', `/tables/d/${deck.id}/${path}`, body));
  return (
    <div className="tables-decks">
      <ErrorBox error={act.error} />
      {isGM && (making ? (
        <div className="card tables-form">
          <Field label="Deck name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></Field>
          <Field label="Cards" help="One card per line"><textarea className="input" rows={6} value={cards} onChange={(e) => setCards(e.target.value)} /></Field>
          <Field label="Who can see it"><VisibilityPicker value={vis} onChange={setVis} /></Field>
          <div className="tables-actions"><button type="button" className="btn" disabled={act.busy || !name.trim()} onClick={make}>Make the deck</button><button type="button" className="btn ghost" onClick={() => setMaking(false)}>Cancel</button></div>
        </div>
      ) : <div className="tables-bar"><button type="button" className="btn" onClick={() => setMaking(true)}>New deck</button></div>)}
      {!decks.length ? <Empty>{isGM ? 'No decks yet. Make one, or add the starter tables (they include a Fortune deck).' : 'No decks shared with the party.'}</Empty> : decks.map((x) => (
        <div key={x.id} className="card tables-deck" data-testid={`deck-${x.name}`}>
          <div className="tables-head"><strong>{x.name}</strong><span className="chip">{x.drawCount} to draw · {x.discardCount} discarded</span>{isGM && <VisChip v={x.visibility} />}</div>
          <div className="tables-actions">
            {isGM && <>
              <button type="button" className="btn small" disabled={act.busy || !x.drawCount} onClick={() => go(x, 'draw', { to: 'table' })}>Draw face up</button>
              <select className="input" style={{ width: 'auto' }} aria-label="Deal a card to" value="" onChange={(e) => e.target.value && go(x, 'draw', { to: e.target.value })}>
                <option value="">Deal to…</option>{players.map((p) => <option key={p.id} value={p.id}>{nameOf(p.id)}</option>)}
              </select>
              <button type="button" className="btn ghost small" disabled={act.busy} onClick={() => go(x, 'shuffle')}>Shuffle discards in</button>
              <button type="button" className="btn ghost small" disabled={act.busy} onClick={() => go(x, 'shuffle', { all: true })}>Gather all and shuffle</button>
              <Switch checked={x.playerDraw} label="Players may draw" onChange={(v) => act.run(() => w.call('PATCH', `/tables/d/${x.id}`, { playerDraw: v }))} />
            </>}
            {!isGM && x.playerDraw && <button type="button" className="btn small" disabled={act.busy || !x.drawCount} onClick={() => go(x, 'draw', { to: 'me' })}>Draw a card</button>}
          </div>
          {!!x.table.length && <div><div className="muted small">Face up</div><div className="tables-cards">{x.table.map((c) => <CardFace key={c.id} c={c} onDiscard={isGM ? () => go(x, 'discard', { cardId: c.id }) : undefined} />)}</div></div>}
          {!!x.myHand.length && <div><div className="muted small">Your hand</div><div className="tables-cards">{x.myHand.map((c) => <CardFace key={c.id} c={c} onDiscard={() => go(x, 'discard', { cardId: c.id })} />)}</div></div>}
          {isGM && x.hands && Object.entries(x.hands).filter(([, h]) => h.length).map(([who, h]) => (
            <div key={who}><div className="muted small">{nameOf(who)}’s hand</div><div className="tables-cards">{h.map((c) => <CardFace key={c.id} c={c} onDiscard={() => go(x, 'discard', { cardId: c.id })} />)}</div></div>
          ))}
          {!isGM && Object.entries(x.handCounts).filter(([who, n]) => n && who !== undefined).length > 0 && (
            <div className="muted small">{Object.entries(x.handCounts).filter(([, n]) => n).map(([who, n]) => `${nameOf(who)}: ${n} card${n === 1 ? '' : 's'}`).join(' · ')}</div>
          )}
        </div>
      ))}
    </div>
  );
}

const CardFace = ({ c, onDiscard }: { c: Card; onDiscard?: () => void }) => (
  <div className="tables-cardface"><span>{c.text}</span>{onDiscard && <button type="button" className="btn ghost small" onClick={onDiscard} aria-label={`Discard ${c.text}`}>Discard</button>}</div>
);

const CSS = `
.tables-bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 12px 0; }
.tables-bar input[type=search] { flex: 1 1 220px; min-width: 0; }
.tables-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 10px; }
.tables-card, .tables-deck { display: flex; flex-direction: column; gap: 8px; margin: 0 0 10px; }
.tables-head { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.tables-tags { display: flex; flex-wrap: wrap; gap: 4px; }
.tables-actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.tables-own { display: inline-flex; gap: 4px; align-items: center; }
.tables-own input { width: 84px; }
.tables-result { border-left: 3px solid var(--accent, #c90); padding: 6px 10px; display: flex; flex-direction: column; gap: 4px; }
.tables-roll { display: inline-block; min-width: 2em; text-align: center; font-weight: 700; border-radius: 6px; background: var(--chip, rgba(127,127,127,.15)); margin-right: 6px; }
.tables-form { display: flex; flex-direction: column; gap: 10px; }
.tables-form-row { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 10px; }
.tables-rows { display: flex; flex-direction: column; gap: 6px; }
.tables-num { display: inline-flex; gap: 4px; align-items: center; }
.tables-num input { width: 70px; }
.tables-text { flex: 1 1 260px; min-width: 0; }
.tables-tree { overflow: auto; max-height: 60vh; }
.tables-preview ol { padding-left: 20px; }
.tables-cards { display: flex; flex-wrap: wrap; gap: 8px; }
.tables-cardface { display: flex; flex-direction: column; gap: 6px; justify-content: space-between; width: 150px; min-height: 90px; padding: 8px; border-radius: 8px; border: 1px solid var(--line, rgba(127,127,127,.4)); background: var(--card, transparent); }
@media (max-width: 600px) { .tables-grid { grid-template-columns: minmax(0, 1fr); } .tables-cardface { width: calc(50% - 4px); } }
`;

const feature: WebFeature = {
  id: 'tables',
  gmRoutes: [{ path: 'tables', element: <TablesPage /> }],
  playerRoutes: [{ path: 'tables', element: <TablesPage /> }],
  gmNav: [{ to: 'tables' }],
  playerNav: [{ to: 'tables', label: 'Tables', icon: 'fa-dice-d6' }],
};
export default feature;
