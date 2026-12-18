// My pack and the party's shared stash, plus coin. Weight only shows when
// the world tracks it (a GM setting). Adding, editing or removing items and
// coin waits for the GM when the world asks for approval; the GM's changes
// to my things show as alerts, and so do trades: offers waiting for me with
// Accept / Decline, my own open offers, and how recent ones ended. One Give or trade dialog (the button at the top, or
// an item's row with that item picked): a gift moves at once (the GM sees a log), a trade waits for the other player. Items can have a
// picture.
import { useEffect, useState } from 'react';
import { useWorld, useLoad } from '../../lib/world.tsx';
import { coins, parseCoins, when } from '../../lib/format.ts';
import { PageHead, Loading, ErrorBox, Empty, Tabs, Field, Modal, useAction, useToast } from '../../ui/index.tsx';
import { TradeButton, TradeOffers } from '../../features/sessionchat/TradeDialog.tsx';
import { AlertsCard, useMine } from '../broker/shared.tsx';
import { ItemHover } from '../../features/itemcards/index.tsx';
import { PagePicker } from '../../features/itemcards/PagePicker.tsx';
import { type Item, CoinRequestsCard, GiveCoinModal, ImageField, ImageViewer, ItemImage, MoveItemModal, TransfersList, givingOn, AskCoinModal } from '../inventory/giving.tsx';
const sent = (r: any) => !!(r && r.pending);
interface Inv { owner: string; items: Item[]; trackWeight: boolean; coins: string; totalWeight?: number }

export default function PlayerInventory() {
  const { w, info, nameOf, me } = useWorld();
  const [tab, setTab] = useState<'me' | 'party'>('me');
  const inv = useLoad(() => w.inventory(tab) as Promise<Inv>, [w, tab], ['item', 'item-moved', 'item-removed', 'settings', 'approval', 'transfer']);
  const mine = useMine();
  const sum = useLoad<any>(() => w.call('GET', '/inventory/summary'), [w], ['coin', 'item', 'item-moved', 'item-removed', 'transfer', 'approval']);
  const coin = useLoad(() => w.coin(tab === 'party' && info.settings.partyPurse ? 'party' : 'me') as Promise<{ cp: number; entries: any[] }>, [w, tab], ['coin']);
  const [edit, setEdit] = useState<Partial<Item> | null>(null);
  const [moving, setMoving] = useState<Item | null>(null);
  const [viewing, setViewing] = useState<Item | null>(null);
  const giving = givingOn(info.settings);
  const act = useAction();
  const { toast, toastNode } = useToast();
  const weight = !!inv.data?.trackWeight;
  // The item in Give / split, as the list has it now. If someone else (the GM, another player) moves it away while the form is
  // open, the form closes instead of sending a move the server would refuse.
  const movingNow = moving && inv.data ? inv.data.items.find((i) => i.id === moving.id && i.owner === moving.owner) ?? null : moving;
  useEffect(() => { if (moving && !movingNow) { setMoving(null); toast(`${moving.name} was just moved by someone else`); } }, [moving, movingNow]); // eslint-disable-line react-hooks/exhaustive-deps

  // Quick move to/from the party stash. Free when giving is on; otherwise a request to the GM.
  const quickMove = (it: Item) => act.run(async () => {
    if (giving && it.status !== 'pending' && !it.pendingChange) {
      await w.call('POST', `/inventory/${it.id}/move`, { to: it.owner === 'party' ? 'me' : 'party' });
      await inv.reload();
      toast(it.owner === 'party' ? `Took ${it.name}` : `Put ${it.name} in the party stash`);
      return;
    }
    const r = await w.updateItem(it.id, { owner: it.owner === 'party' ? 'me' : 'party' });
    await Promise.all([inv.reload(), mine.reload()]);
    toast(sent(r) ? 'Sent to the GM to approve' : it.owner === 'party' ? `Took ${it.name}` : `Put ${it.name} in the party stash`);
  });
  const remove = (it: Item) => act.run(async () => {
    if (!window.confirm(`Remove ${it.name}?`)) return;
    const r = await w.removeItem(it.id);
    await Promise.all([inv.reload(), mine.reload()]);
    if (sent(r)) toast('Sent to the GM to approve');
  });

  return (
    <div className="page">
      <PageHead title="Inventory and coin" lead="Mine is your own pack and gold; Party is the shared stash and pouch. The GM can see both." />
      <div className="row between">
        <span />
        <span className="row"><TradeButton /><button type="button" className="btn primary small" onClick={() => setEdit({ name: '', qty: 1, note: '' })}>＋ Add item</button></span>
      </div>
      <div className="inv-sum" role="group" aria-label="Mine and the party">
        <button type="button" className={`inv-sum-card${tab === 'me' ? ' on' : ''}`} aria-pressed={tab === 'me'} onClick={() => setTab('me')}>
          <span className="inv-sum-t">Mine</span>
          <b>{sum.data ? coins(sum.data.mine.cp, info.settings.coins) : '…'}</b>
          <span className="small muted">{sum.data ? `${sum.data.mine.qty} item${sum.data.mine.qty === 1 ? '' : 's'} in my pack` : ''}</span>
        </button>
        <button type="button" className={`inv-sum-card party${tab === 'party' ? ' on' : ''}`} aria-pressed={tab === 'party'} onClick={() => setTab('party')}>
          <span className="inv-sum-t">Party</span>
          <b>{sum.data ? (sum.data.party.purse && sum.data.party.cp !== null ? coins(sum.data.party.cp, info.settings.coins) : 'No pouch') : '…'}</b>
          <span className="small muted">{sum.data ? `${sum.data.party.qty} item${sum.data.party.qty === 1 ? '' : 's'} in the party stash` : ''}</span>
        </button>
      </div>
      <style>{`.inv-sum { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; } .inv-sum-card { display: flex; flex-direction: column; gap: 2px; align-items: flex-start; text-align: left; padding: 12px 14px; border: 2px solid var(--line); border-radius: 10px; background: var(--panel); color: inherit; font: inherit; cursor: pointer; min-height: 44px; } .inv-sum-card b { font-size: 22px; color: var(--accent-strong); font-variant-numeric: tabular-nums; } .inv-sum-card.on { border-color: var(--accent); background: var(--accent-bg); } .inv-sum-t { font-size: 12px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); } @media (max-width: 480px) { .inv-sum { gap: 8px; } .inv-sum-card { padding: 10px; } .inv-sum-card b { font-size: 18px; } }`}</style>
      <ErrorBox error={inv.error ?? act.error} />
      <TradeOffers heading recent />
      <AlertsCard mine={mine.data} reload={async () => { await Promise.all([mine.reload(), inv.reload()]); }} />
      <div className="cols">
        <section className="col-3 card flush" aria-label="Items">
          {inv.loading && !inv.data ? <div className="empty"><Loading /></div> : inv.data?.items.length ? (
            <ul className="inv-list" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {inv.data.items.map((it) => {
                const locked = it.status === 'pending' || !!it.pendingChange;
                return (
                  <li key={it.id} className="list-item" style={{ display: 'flex', gap: 12, alignItems: 'flex-start', padding: '10px 14px', opacity: it.status === 'pending' ? 0.75 : 1 }}>
                    <ItemImage image={it.image} name={it.name} size={48} onClick={it.image ? () => setViewing(it) : undefined} />
                    <div className="stack tight grow" style={{ minWidth: 0 }}>
                      <div className="row between" style={{ gap: 8, alignItems: 'baseline' }}>
                        <span className="read" style={{ fontSize: 16, overflowWrap: 'anywhere' }}><ItemHover itemId={it.id}>{it.link ? <a href={it.link} target="_blank" rel="noreferrer">{it.name}</a> : it.name}</ItemHover></span>
                        <span style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>× {it.qty}{weight && it.weight != null ? <span className="tiny faint"> · {it.weight} each</span> : null}</span>
                      </div>
                      {it.note && <span className="small muted">{it.note}</span>}
                      {locked && <div><span className="chip teal" title="Your GM has not approved this yet">⏳ Waiting for the GM{it.pendingChange?.kind === 'remove' ? ': remove' : it.pendingChange?.kind === 'edit' ? ': change' : ''}</span></div>}
                      {it.pendingChange?.kind === 'edit' && it.pendingChange.to && <div className="tiny faint">→ {Object.entries(it.pendingChange.to).filter(([k, v]) => (it as any)[k] !== v && k !== 'owner' && k !== 'image').map(([k, v]) => `${k} ${v}`).join(', ')}{it.pendingChange.to.owner && it.pendingChange.to.owner !== it.owner ? (it.pendingChange.to.owner === 'party' ? ' to party stash' : ' to my pack') : ''}</div>}
                      {it.updated_by && it.updated_by !== me && <div className="tiny faint">changed by {nameOf(it.updated_by)} · {when(it.updated_at)}</div>}
                      <div className="row" style={{ gap: 4, flexWrap: 'wrap', marginTop: 2 }}>
                        <button type="button" className="btn small ghost" onClick={() => setEdit(it)}>Edit</button>
                        <button type="button" className="btn small ghost" disabled={act.busy} onClick={() => void quickMove(it)}>{it.owner === 'party' ? 'Take' : 'To party'}</button>
                        {giving && !locked && (it.owner === 'party'
                          ? <button type="button" className="btn small ghost" disabled={act.offline || act.busy} onClick={() => setMoving(it)}>Give / split…</button>
                          : <TradeButton item={it.id} className="btn small ghost" />)}
                        <button type="button" className="btn small ghost" aria-label={`Remove ${it.name}`} disabled={act.busy} onClick={() => void remove(it)}>✕</button>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : <Empty>{tab === 'me' ? 'Your pack is empty.' : 'The party stash is empty.'}</Empty>}
          {weight && inv.data && <div className="small muted" style={{ padding: '8px 14px' }}>Total weight: {inv.data.totalWeight ?? 0}</div>}
        </section>
        <aside className="col-1 stack loose">
          <CoinCard owner={tab === 'party' && info.settings.partyPurse ? 'party' : 'me'} data={coin.data} giving={giving} reload={async () => { await Promise.all([coin.reload(), mine.reload()]); }} error={coin.error} />
          {giving && <CoinRequestsCard onChanged={() => void coin.reload()} />}
          {giving && <TransfersList limit={10} />}
        </aside>
      </div>
      {!weight && <p className="tiny faint">Weight tracking is off for this world. Your GM can turn it on in World settings.</p>}
      {movingNow && <MoveItemModal key={movingNow.id} item={movingNow} onClose={() => setMoving(null)} onDone={(m) => { setMoving(null); toast(m); void inv.reload(); }} />}
      {viewing && <ImageViewer item={viewing} onClose={() => setViewing(null)} />}
      {edit && <ItemModal item={edit} owner={tab} weight={weight} onClose={() => setEdit(null)} onSaved={async (pending) => { setEdit(null); await Promise.all([inv.reload(), mine.reload()]); toast(pending ? 'Sent to the GM to approve' : 'Saved'); }} />}
      {toastNode}
    </div>
  );
}

function CoinCard({ owner, data, giving, reload, error }: { owner: 'me' | 'party'; data: { cp: number; entries: any[]; pending?: number } | null; giving: boolean; reload: () => Promise<void>; error: string | null }) {
  const { w, info, nameOf } = useWorld();
  const [notice, setNotice] = useState<string | null>(null);
  const [give, setGive] = useState(false);
  const [ask, setAsk] = useState(false);
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const act = useAction();
  const cp = parseCoins(amount);
  const apply = (sign: 1 | -1) => act.run(async () => {
    if (!cp) return;
    const r: any = await w.addCoin(owner, sign * Math.abs(cp), note.trim() || undefined);
    setAmount(''); setNote('');
    setNotice(r?.pending ? 'Sent to the GM. It counts once they approve.' : null);
    await reload();
  });
  return (
    <section className="card gold" aria-labelledby="coin-h">
      <h2 id="coin-h">{owner === 'party' ? 'Party pouch' : 'My coin'}</h2>
      <span style={{ fontSize: 22, fontWeight: 700, color: 'var(--accent-strong)' }}>{data ? coins(data.cp, info.settings.coins) : '…'}</span>
      {!!data?.pending && <span className="small" style={{ color: 'var(--teal)' }}>⏳ {data.pending > 0 ? '+' : ''}{coins(data.pending, info.settings.coins)} waiting for the GM</span>}
      {notice && <span className="small muted" role="status">{notice}</span>}
      <ErrorBox error={error ?? act.error} />
      {giving && (info.settings as { playerChangesNeedApproval?: boolean }).playerChangesNeedApproval !== false && <span className="tiny faint">Adding or spending below needs the GM's OK; giving to another player doesn't.</span>}
      <Field label="Amount" help="e.g. 12 gp 5 sp, or 3 for 3 gp"><input value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="12 gp" /></Field>
      <Field label="What for"><input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder="Room at the inn" /></Field>
      <div className="row">
        <button type="button" className="btn small" disabled={!cp || act.busy} onClick={() => void apply(1)}>＋ Add</button>
        <button type="button" className="btn small" disabled={!cp || act.busy} onClick={() => void apply(-1)}>− Spend</button>
      </div>
      {giving && (
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          {owner === 'party' && <button type="button" className="btn small primary" disabled={act.offline} onClick={() => setGive(true)}>Take or give…</button>}
          {owner === 'me' && <button type="button" className="btn small ghost" disabled={act.offline} onClick={() => setAsk(true)}>Ask for coin…</button>}
        </div>
      )}
      {give && <GiveCoinModal from={owner === 'party' ? 'party' : 'me'} to={owner === 'party' ? 'me' : undefined} onClose={() => setGive(false)} onDone={(m) => { setGive(false); setNotice(m); void reload(); }} />}
      {ask && <AskCoinModal onClose={() => setAsk(false)} onDone={(m) => { setAsk(false); setNotice(m); }} />}
      {data && data.entries.length > 0 && (
        <ul className="stack tight small" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {data.entries.slice(0, 8).map((e: any) => (
            <li key={e.id} className="row between" style={{ gap: 6, opacity: e.status === 'pending' ? 0.7 : 1 }}>
              <span className="grow">{e.note || (e.amount_cp > 0 ? 'Added' : 'Spent')} <span className="tiny faint">{e.note && String(e.note).includes(nameOf(e.by_id)) ? '' : `· ${nameOf(e.by_id)}`}{e.status === 'pending' ? ' · waiting for the GM' : ''}</span></span>
              <span style={{ color: e.amount_cp >= 0 ? 'var(--ok-text)' : 'var(--danger-text)' }}>{e.amount_cp >= 0 ? '+' : ''}{coins(e.amount_cp, info.settings.coins)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ItemModal({ item, owner, weight, onClose, onSaved }: { item: Partial<Item>; owner: 'me' | 'party'; weight: boolean; onClose: () => void; onSaved: (pending: boolean) => void }) {
  const { w } = useWorld();
  const [it, setIt] = useState(item);
  const act = useAction();
  const save = () => act.run(async () => {
    const body: Record<string, unknown> = { name: (it.name ?? '').trim(), qty: Number(it.qty) || 0, note: it.note ?? '', link: it.link || '', image: it.image ?? null };
    if (it.pageId !== undefined) body.pageId = it.pageId;
    if (weight && it.weight !== undefined) body.weight = it.weight === null ? null : Number(it.weight);
    const r = it.id ? await w.updateItem(it.id, body) : await w.addItem({ ...body, owner });
    onSaved(sent(r));
  });
  return (
    <Modal title={it.id ? 'Edit item' : owner === 'party' ? 'Add to party stash' : 'Add to my pack'} onClose={onClose}>
      <Field label="Item"><input value={it.name ?? ''} maxLength={120} onChange={(e) => setIt({ ...it, name: e.target.value })} /></Field>
      <div className="row">
        <Field label="Quantity"><input type="number" min={0} value={it.qty ?? 1} onChange={(e) => setIt({ ...it, qty: Number(e.target.value) })} /></Field>
        {weight && <Field label="Weight (each)"><input type="number" min={0} step="0.1" value={it.weight ?? ''} onChange={(e) => setIt({ ...it, weight: e.target.value === '' ? null : Number(e.target.value) })} /></Field>}
      </div>
      <Field label="Note"><input value={it.note ?? ''} maxLength={500} onChange={(e) => setIt({ ...it, note: e.target.value })} /></Field>
      <Field label="Link (optional)" help="A library or Kanka page about it"><input value={it.link ?? ''} maxLength={300} onChange={(e) => setIt({ ...it, link: e.target.value })} /></Field>
      <PagePicker value={it.pageId} onChange={(pageId) => setIt({ ...it, pageId })} />
      <ImageField value={it.image} name={it.name ?? ''} onChange={(v) => setIt({ ...it, image: v })} />
      <ErrorBox error={act.error} />
      <div className="row end">
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="button" className="btn primary" disabled={act.busy || !(it.name ?? '').trim()} onClick={() => void save()}>Save</button>
      </div>
    </Modal>
  );
}
