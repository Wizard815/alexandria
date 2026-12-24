// Party & inventory: each player's pack and coin, the party's shared
// pack and purse, and who is at the table. GM notes on items stay GM-only.
// Players' proposed changes show inline to approve; the GM's own changes to
// someone else's things need a reason and alert the owner, unless the GM
// ticks "Don't tell" (a secret for the story; off by default). Players' free
// gives (coin and items between them and the party) show in a log here.
// Items can carry a picture.
import { useState, type FormEvent } from 'react';
import { PageHead, ErrorBox, Empty, Loading, Field, Tabs, useAction } from '../../ui/index.tsx';
import { PlayersCards } from './Players.tsx';
import { useWorld, useLoad } from '../../lib/world.tsx';
import { coins, parseCoins, when } from '../../lib/format.ts';
import { usePlayers } from './shared.tsx';
import { extra } from '../broker/shared.tsx';
import { ItemHover } from '../../features/itemcards/index.tsx';
import { PagePicker } from '../../features/itemcards/PagePicker.tsx';
import { type Item, GiveCoinModal, ImageField, ImageViewer, ItemImage, MoveItemModal, QuietToggle, TransfersList } from '../inventory/giving.tsx';

/** "Why" for a GM change, when Settings ask for one. */
function useReason() {
  const { info } = useWorld();
  const need = extra(info.settings).gmChangeReason;
  const ask = (what: string): string | null => {
    if (!need) return '';
    const r = window.prompt(`Why? The owner sees this. (${what})`);
    if (r === null) return null;
    if (!r.trim()) { window.alert('A reason is needed. Change Settings to turn this off.'); return null; }
    return r.trim();
  };
  return { need, ask };
}

/** The Players page: a card per player and then the party; the detailed editor and logs sit in tabs beside it. */
export default function GMParty() {
  const { info } = useWorld();
  const [tab, setTab] = useState<'cards' | 'details' | 'log'>('cards');
  return (
    <div className="page wide">
      <PageHead title="Party" lead={info.settings.gmEditsInventory ? 'Each player’s gold and pack, then the party’s. Your changes are logged and players see them.' : 'Each player’s gold and pack, then the party’s. GM edits to packs are off in Settings.'} />
      <Tabs label="Players page" value={tab} onChange={setTab} items={[['cards', 'Players and party'], ['details', 'Details and approvals'], ['log', 'Gives and moves']]} />
      {tab === 'cards' && <PlayersCards />}
      {tab === 'details' && <PartyDetails />}
      {tab === 'log' && <TransfersList limit={60} title="Players' gives and moves" />}
    </div>
  );
}

function PartyDetails() {
  const { w, info, nameOf } = useWorld();
  const players = usePlayers();
  const [owner, setOwner] = useState<string>('party');
  const live = useLoad<any>(() => w.live(), [w], ['presence', 'coin']);
  const queue = useLoad<any>(() => w.call('GET', '/approvals'), [w], ['approval', 'item', 'coin', 'transfer']);
  const waiting = (o: string) => [...(queue.data?.items ?? []), ...(queue.data?.coin ?? [])].filter((x: any) => x.owner === o).length;
  const here = new Map<string, any>((live.data?.here ?? []).map((h: any) => [h.account_id, h]));
  const ownerName = owner === 'party' ? 'The party' : nameOf(owner);

  return (
    <div className="stack">
      <div className="cols">
        <aside className="col-1 card flush" style={{ maxWidth: 320 }}>
          <div className="list" role="tablist" aria-label="Whose inventory">
            <button type="button" role="tab" aria-selected={owner === 'party'} className={`list-item${owner === 'party' ? ' active' : ''}`} aria-current={(owner === 'party') || undefined} onClick={() => setOwner('party')}>
              <span className="grow"><strong>The party</strong><br /><span className="tiny muted">Shared pack{info.settings.partyPurse ? ' and purse' : ''}</span></span>
              {waiting('party') > 0 && <span className="chip teal" title="Waiting for your approval">{waiting('party')} ⏳</span>}
            </button>
            {players.map((p) => (
              <button key={p.id} type="button" role="tab" aria-selected={owner === p.id} className={`list-item${owner === p.id ? ' active' : ''}`} aria-current={(owner === p.id) || undefined} onClick={() => setOwner(p.id)}>
                <span className="grow"><strong>{p.character_name || p.display_name}</strong><br /><span className="tiny muted">{p.display_name}</span></span>
                {waiting(p.id) > 0 && <span className="chip teal" title="Waiting for your approval">{waiting(p.id)} ⏳</span>}
                {here.has(p.id) ? <span className="chip green" title={here.get(p.id).location}>here</span> : <span className="chip">away</span>}
              </button>
            ))}
            {!players.length && <Empty>No players yet. Invite some in Settings.</Empty>}
          </div>
        </aside>
        <section className="col-3 stack">
          <h2>{ownerName}</h2>
          <div className="cols">
            <div className="col-2"><Items owner={owner} onDecided={queue.reload} /></div>
            <div className="col-1">{owner === 'party' && !info.settings.partyPurse ? <div className="card"><Empty>The party pouch is off in Settings.</Empty></div> : <Coin key={owner} owner={owner} />}</div>
          </div>
          <TransfersList limit={30} title="Players' gives and moves" />
        </section>
      </div>
    </div>
  );
}

function Items({ owner, onDecided }: { owner: string; onDecided: () => Promise<void> }) {
  const { w, info, nameOf } = useWorld();
  const players = usePlayers();
  const inv = useLoad<any>(() => w.inventory(owner), [w, owner], ['item', 'item-moved', 'item-removed', 'approval', 'transfer']);
  const [moving, setMoving] = useState<Item | null>(null);
  const [viewing, setViewing] = useState<Item | null>(null);
  const [image, setImage] = useState<string | null>(null);
  const [pageId, setPageId] = useState<string | null>(null);
  const reason = useReason();
  const [why, setWhy] = useState('');
  const [quiet, setQuiet] = useState(false);
  const [only, setOnly] = useState('');
  const act = useAction();
  const [name, setName] = useState('');
  const [qty, setQty] = useState('1');
  const [weight, setWeight] = useState('');
  const [note, setNote] = useState('');
  const [gmNote, setGmNote] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const weightOn = info.settings.trackWeight;
  const readOnly = act.offline || (owner !== 'party' && !info.settings.gmEditsInventory);

  const add = (e: FormEvent) => act.run(async () => {
    e.preventDefault();
    await w.addItem({ owner, name: name.trim(), qty: parseInt(qty, 10) || 1, ...(weightOn && weight ? { weight: Number(weight) } : {}), note, gmNote, reason: why.trim(), image, ...(pageId ? { pageId } : {}), ...(quiet ? { quiet: true } : only && owner === 'party' ? { tellOnly: only } : {}) });
    setPageId(null); setName(''); setQty('1'); setWeight(''); setNote(''); setGmNote(''); setWhy(''); setImage(null);
    void inv.reload();
  });

  if (inv.error) return <ErrorBox error={inv.error} />;
  if (!inv.data) return <Loading what="inventory" />;
  const items: any[] = inv.data.items;
  const decide = (id: string, action: 'approve' | 'reject') => act.run(async () => { await w.call('POST', `/approvals/${id}`, { action }); await Promise.all([inv.reload(), onDecided()]); });

  return (
    <div className="card">
      <div className="card-head"><h3>Pack</h3>{weightOn && <span className="chip">{inv.data.totalWeight ?? 0} lb carried</span>}</div>
      {items.length ? (
        <div className="scroll-x">
          <table className="table pack-table">
            <thead><tr><th scope="col">Item</th><th scope="col">Qty</th>{weightOn && <th scope="col">Wt</th>}<th scope="col">Notes</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {items.map((it) => editing === it.id
                ? <EditRow key={it.id} it={it} weightOn={weightOn} players={players} ask={reason.ask} onDone={() => { setEditing(null); void inv.reload(); }} />
                : (
                  <tr key={it.id} style={it.status === 'pending' ? { opacity: 0.8 } : undefined}>
                    <td><span className="row" style={{ gap: 8, flexWrap: 'nowrap', alignItems: 'flex-start' }}><ItemImage image={it.image} name={it.name} size={36} onClick={it.image ? () => setViewing(it) : undefined} /><span><strong className="read" style={{ fontSize: 16 }}><ItemHover itemId={it.id}>{it.name}</ItemHover></strong>{it.link && <><br /><a className="tiny" href={it.link} target="_blank" rel="noreferrer">link</a></>}</span></span>
                      {it.pendingChange && (
                        <div className="stack tight" style={{ marginTop: 4 }}>
                          <span className="chip teal">⏳ {nameOf(it.pendingChange.by)} {it.pendingChange.kind === 'add' ? 'wants to add this' : it.pendingChange.kind === 'remove' ? 'wants to remove this' : 'wants to change this'}</span>
                          {it.pendingChange.kind === 'edit' && it.pendingChange.to && <span className="tiny faint">→ {Object.entries(it.pendingChange.to).filter(([k, v]) => it[k] !== v).map(([k, v]) => `${k}: ${k === 'owner' ? (v === 'party' ? 'party' : nameOf(String(v))) : v}`).join(', ')}</span>}
                          <span className="row" style={{ gap: 4 }}>
                            <button type="button" className="btn small primary" disabled={act.busy} onClick={() => void decide(it.pendingChange.id, 'approve')}>Approve</button>
                            <button type="button" className="btn small ghost" disabled={act.busy} onClick={() => void decide(it.pendingChange.id, 'reject')}>Reject</button>
                          </span>
                        </div>
                      )}
                    </td>
                    <td data-label="Qty">{it.qty}</td>
                    {weightOn && <td data-label="Wt">{it.weight ?? '—'}</td>}
                    <td className="small"><span>{it.note}</span>{it.gm_note && <><br /><span style={{ color: 'var(--danger-text)' }}>GM: {it.gm_note}</span></>}<br /><span className="tiny faint">{nameOf(it.updated_by)} · {when(it.updated_at)}</span></td>
                    <td><span className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>{!readOnly && <button type="button" className="btn small" onClick={() => setEditing(it.id)}>Edit</button>}{!readOnly && it.status !== 'pending' && !it.pendingChange && <button type="button" className="btn small ghost" onClick={() => setMoving(it)}>Move…</button>}</span></td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      ) : <Empty>Nothing carried.</Empty>}
      {moving && <MoveItemModal key={moving.id} item={moving} onClose={() => setMoving(null)} onDone={() => { setMoving(null); void inv.reload(); }} />}
      {viewing && <ImageViewer item={viewing} onClose={() => setViewing(null)} />}
      {!readOnly && (
        <form className="stack" onSubmit={(e) => void add(e)} style={{ borderTop: '1px solid var(--line)', paddingTop: 10 }}>
          <div className="row top">
            <Field label="Item"><input required value={name} onChange={(e) => setName(e.target.value)} placeholder="Potion of healing" /></Field>
            <Field label="Qty"><input inputMode="numeric" style={{ width: 70 }} value={qty} onChange={(e) => setQty(e.target.value.replace(/[^\d]/g, ''))} /></Field>
            {weightOn && <Field label="Weight (lb)"><input inputMode="decimal" style={{ width: 90 }} value={weight} onChange={(e) => setWeight(e.target.value.replace(/[^\d.]/g, ''))} /></Field>}
          </div>
          <div className="grid">
            <Field label="Note" help={owner === 'party' ? 'The party sees this' : 'The player sees this'}><input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
            <Field label="GM note" help="Only you see this (e.g. it's cursed)"><input value={gmNote} onChange={(e) => setGmNote(e.target.value)} /></Field>
          </div>
          <PagePicker value={pageId} onChange={setPageId} />
          <ImageField value={image} name={name} onChange={setImage} />
          <QuietToggle on={quiet} set={setQuiet} party={owner === 'party'} only={only} setOnly={setOnly} />
          {reason.need && !quiet && <Field label="Why" help={owner === 'party' ? 'The party sees this with the change' : 'The player sees this and can confirm or dispute'}><input required value={why} maxLength={300} onChange={(e) => setWhy(e.target.value)} placeholder="Loot from the crypt" /></Field>}
          <ErrorBox error={act.error} />
          <div className="row end"><button type="submit" className="btn primary small" disabled={act.busy || !name.trim() || (reason.need && !quiet && !why.trim())}>Add item</button></div>
        </form>
      )}
    </div>
  );
}

function EditRow({ it, weightOn, players, ask, onDone }: { it: any; weightOn: boolean; players: any[]; ask: (what: string) => string | null; onDone: () => void }) {
  const { w } = useWorld();
  const act = useAction();
  const [name, setName] = useState(it.name);
  const [qty, setQty] = useState(String(it.qty));
  const [weight, setWeight] = useState(it.weight ?? '');
  const [note, setNote] = useState(it.note);
  const [gmNote, setGmNote] = useState(it.gm_note ?? '');
  const [owner, setOwner] = useState(it.owner);
  const [why, setWhy] = useState('');
  const [quiet, setQuiet] = useState(false);
  const [only, setOnly] = useState('');
  const [image, setImage] = useState<string | null>(it.image ?? null);
  const [pageId, setPageId] = useState<string | null>(it.pageId ?? null);
  const save = () => act.run(async () => {
    await w.updateItem(it.id, { name, qty: parseInt(qty, 10) || 0, note, gmNote, owner, image, pageId, reason: why.trim(), ...(quiet ? { quiet: true } : only && (owner === 'party' || it.owner === 'party') ? { tellOnly: only } : {}), ...(weightOn ? { weight: weight === '' ? null : Number(weight) } : {}) });
    onDone();
  });
  return (
    <tr>
      <td colSpan={weightOn ? 5 : 4}>
        <div className="stack">
          <div className="row top">
            <Field label="Item"><input value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <Field label="Qty"><input inputMode="numeric" style={{ width: 70 }} value={qty} onChange={(e) => setQty(e.target.value.replace(/[^\d]/g, ''))} /></Field>
            {weightOn && <Field label="Weight"><input inputMode="decimal" style={{ width: 80 }} value={weight} onChange={(e) => setWeight(e.target.value.replace(/[^\d.]/g, ''))} /></Field>}
            <Field label="Belongs to">
              <select value={owner} onChange={(e) => setOwner(e.target.value)}>
                <option value="party">The party</option>
                {players.map((p) => <option key={p.id} value={p.id}>{p.character_name || p.display_name}</option>)}
              </select>
            </Field>
          </div>
          <div className="grid">
            <Field label="Note"><input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
            <Field label="GM note"><input value={gmNote} onChange={(e) => setGmNote(e.target.value)} /></Field>
          </div>
          <PagePicker value={pageId} onChange={setPageId} />
          <ImageField value={image} name={name} onChange={setImage} />
          <QuietToggle on={quiet} set={setQuiet} party={it.owner === 'party'} only={only} setOnly={setOnly} />
          {!quiet && <Field label="Why" help="The owner sees this and can confirm or dispute"><input value={why} maxLength={300} onChange={(e) => setWhy(e.target.value)} placeholder="Used it on the door" /></Field>}
          <ErrorBox error={act.error} />
          <div className="row end">
            <button type="button" className="btn small danger" disabled={act.busy} onClick={() => { const r = quiet ? '' : why.trim() || ask(`remove ${it.name}`); if (r !== null && confirm(`Remove ${it.name}?`)) void act.run(async () => { await w.call('DELETE', `/inventory/${it.id}`, { reason: r, ...(quiet ? { quiet: true } : only && it.owner === 'party' ? { tellOnly: only } : {}) }); onDone(); }); }}>Remove</button>
            <button type="button" className="btn small" onClick={onDone}>Cancel</button>
            <button type="button" className="btn small primary" disabled={act.busy} onClick={() => void save()}>Save</button>
          </div>
        </div>
      </td>
    </tr>
  );
}

function Coin({ owner }: { owner: string }) {
  const { w, info, nameOf } = useWorld();
  const ledger = useLoad<any>(() => w.coin(owner), [w, owner], ['coin']);
  const act = useAction();
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [session, setSession] = useState('');
  const mode = info.settings.coins;
  const parsed = parseCoins(amount);
  const [moving, setMoving] = useState(false);

  const add = (sign: 1 | -1) => act.run(async () => {
    if (!parsed) throw new Error('Enter an amount like “12 gp 5 sp” or “40”');
    await w.addCoin(owner, sign * Math.abs(parsed), note.trim() || undefined, session.trim() || undefined);
    setAmount(''); setNote('');
    void ledger.reload();
  });

  return (
    <div className="card gold">
      <h3>{owner === 'party' ? 'Party pouch' : 'Coin'}</h3>
      <ErrorBox error={ledger.error} />
      {ledger.data && <b style={{ fontSize: 24, color: 'var(--accent-strong)' }}>{coins(ledger.data.cp, mode)}</b>}
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void add(1); }}>
        <Field label="Amount" help={parsed ? `= ${coins(Math.abs(parsed), mode)}` : 'e.g. 12 gp 5 sp, or 40 for 40 gp'}><input value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
        <Field label="What for"><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Smuggler's purse" /></Field>
        <Field label="Session label" help="Optional, e.g. S14, to group a night's gains"><input value={session} onChange={(e) => setSession(e.target.value)} /></Field>
        <ErrorBox error={act.error} />
        <div className="row">
          <button type="submit" className="btn primary small" disabled={act.busy}>＋ Add</button>
          <button type="button" className="btn small danger" disabled={act.busy} onClick={() => void add(-1)}>− Spend</button>
          <button type="button" className="btn small ghost" disabled={act.offline} onClick={() => setMoving(true)}>Move to…</button>
        </div>
      </form>
      {moving && <GiveCoinModal from={owner} onClose={() => setMoving(false)} onDone={() => { setMoving(false); void ledger.reload(); }} />}
      <div className="stack tight small" style={{ maxHeight: 260, overflowY: 'auto' }}>
        {(ledger.data?.entries ?? []).map((e: any) => (
          <div key={e.id} className="row between" style={e.status === 'pending' ? { opacity: 0.75 } : undefined}>
            <span className="grow"><span>{e.note || 'Coin'}</span>{e.status === 'pending' && <span className="chip teal" style={{ marginLeft: 6 }}>Waiting for you</span>}<br /><span className="tiny faint">{e.note && String(e.note).includes(nameOf(e.by_id)) ? '' : `${nameOf(e.by_id)} · `}{when(e.at)}{e.session_label ? ` · ${e.session_label}` : ''}</span></span>
            <span style={{ color: e.amount_cp < 0 ? 'var(--danger-text)' : 'var(--ok-text)' }}>{e.amount_cp > 0 ? '+' : ''}{coins(e.amount_cp, mode)}</span>
          </div>
        ))}
        {ledger.data && !ledger.data.entries.length && <span className="faint">No coin moved yet.</span>}
      </div>
    </div>
  );
}
