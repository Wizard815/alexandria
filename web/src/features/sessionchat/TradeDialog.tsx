// Give or trade between players: offer an item and/or coin for an item and/or
// coin, or for nothing (a gift, handed over at once; the party stash too).
// TradeButton opens the one dialog (Inventory's Trades card, item rows, My
// coin, the chat panel); TradeOffers lists open trades with Accept / Decline (Inventory,
// the chat panel and the sheet's Inventory box); TradeAlert pops up anywhere
// in the app when an offer arrives or one of mine is answered.
import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useWorld, useLoad } from '../../lib/world.tsx';
import { coins, parseCoins } from '../../lib/format.ts';
import { Modal, Field, ErrorBox, useAction, useToast } from '../../ui/index.tsx';
import type { Trade } from './shared.tsx';

/** Coin typed in a box: '' is none, text that is not coin is an error (never quietly 0). */
const coinField = (s: string, what: string): number => {
  if (!s.trim()) return 0;
  const v = parseCoins(s);
  if (v === null || v < 0) throw new Error(`${what}: write coin like 5 gp, 3 sp or 12 (gold)`);
  return v;
};
const qtyField = (s: string, what: string): number => {
  const n = Number(s.trim() || '1');
  if (!Number.isInteger(n) || n < 1) throw new Error(`${what}: a whole number, 1 or more`);
  return n;
};

const describe = (side: { item: string | null; qty: number; cp: number }, mode: 'gsc' | 'all' | 'gold') =>
  [side.item && `${side.qty} × ${side.item}`, side.cp ? coins(side.cp, mode) : ''].filter(Boolean).join(' + ');

/** The one way a player hands things over: give (now) or trade (they accept). `item` opens it with that item picked. */
export function TradeButton({ item, label = 'Give or trade…', className = 'btn small' }: { item?: string; label?: string; className?: string }) {
  const { isGM, info } = useWorld();
  const [open, setOpen] = useState(false);
  if (isGM || info.role !== 'player' || info.settings.playerTransfers === false) return null;
  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)} data-testid="give-or-trade">{label}</button>
      {open && <GiveOrTradeDialog item={item} onClose={() => setOpen(false)} />}
    </>
  );
}

/**
 * Give or trade, one dialog. Leave "You want" empty and it is a gift: handed over at once, to a player or the party
 * stash/pouch. Ask for something and it is a trade offer the other player accepts or declines.
 */
export function GiveOrTradeDialog({ item, onClose, onDone }: { item?: string; onClose: () => void; onDone?: (msg: string) => void }) {
  const { w, members, me, nameOf, info } = useWorld();
  const mine = useLoad(() => w.inventory('me') as Promise<{ items: { id: string; name: string; qty: number; status?: string; pendingChange?: unknown }[] }>, [w]);
  const bal = useLoad(() => w.coin('me') as Promise<{ cp: number }>, [w], ['coin']);
  const [to, setTo] = useState('');
  const [itemId, setItemId] = useState(item ?? '');
  const [qty, setQty] = useState('1');
  const [offerCoin, setOfferCoin] = useState('');
  const [wantItem, setWantItem] = useState('');
  const [wantQty, setWantQty] = useState('1');
  const [wantCoin, setWantCoin] = useState('');
  const [note, setNote] = useState('');
  const act = useAction();
  const { toast, toastNode } = useToast();
  const others = members.filter((m) => m.role === 'player' && m.id !== me);
  const owned = (mine.data?.items ?? []).filter((i) => i.status !== 'pending' && !i.pendingChange);
  const party = to === 'party';
  // Nothing asked back (or to the party): it is a gift.
  const gift = party || (!wantItem.trim() && !wantCoin.trim());
  const picked = owned.find((i) => i.id === itemId);
  const mode = info.settings.coins;
  const send = () => void act.run(async () => {
    const offerCp = coinField(offerCoin, 'Coin you give');
    const offerQty = itemId ? qtyField(qty, 'How many you give') : 1;
    if (party) {
      // The party stash and pouch: straight moves, the same the Inventory's stash buttons make.
      if (itemId) await w.call('POST', `/inventory/${itemId}/move`, { to: 'party', qty: offerQty, note: note.trim() || undefined });
      if (offerCp) await w.call('POST', '/inventory/coin/transfer', { from: 'me', to: 'party', amountCp: offerCp, note: note.trim() || undefined });
    } else {
      const wantCp = coinField(wantCoin, 'Coin you want');
      await w.call('POST', '/sessionchat/trades', {
        to, offerItemId: itemId || undefined, offerQty, offerCp,
        wantItem: party ? undefined : wantItem.trim() || undefined, wantQty: wantItem.trim() ? qtyField(wantQty, 'How many you want') : 1, wantCp, note,
      });
    }
    const what = [picked && `${offerQty} × ${picked.name}`, offerCp ? coins(offerCp, mode) : ''].filter(Boolean).join(' + ');
    const msg = gift ? `Gave ${what} to ${party ? 'the party' : nameOf(to)}` : `Trade offer sent to ${nameOf(to)}`;
    toast(msg); onDone?.(msg); onClose();
  });
  return (
    <Modal title={gift ? 'Give' : 'Offer a trade'} onClose={onClose}>
      <ErrorBox error={act.error} />
      <Field label="To"><select value={to} onChange={(e) => setTo(e.target.value)} data-testid="give-to"><option value="">Choose…</option>{others.map((m) => <option key={m.id} value={m.id}>{nameOf(m.id)}</option>)}<option value="party">{info.settings.partyPurse ? 'Party stash and pouch' : 'Party stash'}</option></select></Field>
      <fieldset className="stack tight" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="small muted">You give</legend>
        <select className="input" aria-label="Item you give" value={itemId} onChange={(e) => { setItemId(e.target.value); setQty('1'); }}><option value="">No item</option>{owned.map((i) => <option key={i.id} value={i.id}>{i.name} (×{i.qty})</option>)}</select>
        {itemId && <input className="input" aria-label="How many" inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} placeholder={picked ? `1 to ${picked.qty}` : '1'} />}
        {!(party && !info.settings.partyPurse) && <input className="input" aria-label="Coin you give" value={offerCoin} onChange={(e) => setOfferCoin(e.target.value)} placeholder={`Coin, e.g. 5 gp (optional)${bal.data ? ` · you have ${coins(bal.data.cp, mode)}` : ''}`} />}
      </fieldset>
      {!party && (
        <fieldset className="stack tight" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="small muted">You want back <span className="faint">(leave empty to just give)</span></legend>
          <input className="input" aria-label="Item you want" value={wantItem} onChange={(e) => setWantItem(e.target.value)} placeholder="Item name (optional)" />
          {wantItem && <input className="input" aria-label="How many you want" inputMode="numeric" value={wantQty} onChange={(e) => setWantQty(e.target.value)} />}
          <input className="input" aria-label="Coin you want" value={wantCoin} onChange={(e) => setWantCoin(e.target.value)} placeholder="Coin, e.g. 2 gp (optional)" />
        </fieldset>
      )}
      <Field label="Note"><input value={note} maxLength={160} onChange={(e) => setNote(e.target.value)} /></Field>
      <p className="tiny faint">{gift ? 'It is theirs at once. The GM sees it in the log.' : 'They accept and both sides move at once, or they decline and nothing moves.'}</p>
      <div className="row end"><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn primary" disabled={!to || (!itemId && !offerCoin.trim()) || act.busy} onClick={send} data-testid="trade-send">{gift ? 'Give' : 'Send offer'}</button></div>
      {toastNode}
    </Modal>
  );
}

/** My trades (players only), live. Anyone else gets an empty list without a request. */
export function useTrades() {
  const { w, info } = useWorld();
  const player = info.role === 'player';
  return useLoad(() => (player ? w.call<Trade[]>('GET', '/sessionchat/trades') : Promise.resolve([] as Trade[])), [w, player], ['trade']);
}

/** How many offers are waiting for me to accept or decline. */
export const waitingForMe = (list: Trade[] | null | undefined, me: string) => (list ?? []).filter((t) => t.status === 'open' && t.to === me).length;

const RECENT_MS = 3 * 24 * 3600 * 1000;
const OUTCOME: Record<string, string> = { accepted: 'accepted', declined: 'declined', cancelled: 'withdrew' };

/**
 * Open trades with Accept / Decline (offers to me first) or Cancel (mine).
 * `recent` also lists trades settled in the last few days, so a player who was
 * away sees what happened to their offers. `compact` drops the Trade button
 * and renders nothing when there is nothing open (the sheet's Inventory box).
 */
export function TradeOffers({ recent = false, compact = false, heading }: { recent?: boolean; compact?: boolean; heading?: boolean }) {
  const { w, me, nameOf, info } = useWorld();
  const trades = useTrades();
  const act = useAction();
  const onInventory = useLocation().pathname === `/w/${info.slug}/inventory`;
  if (info.role !== 'player') return null;
  const list = trades.data ?? [];
  const open = list.filter((t) => t.status === 'open').sort((a, b) => Number(b.to === me) - Number(a.to === me));
  const done = recent ? list.filter((t) => t.status !== 'open' && t.decidedAt && Date.now() - new Date(t.decidedAt).getTime() < RECENT_MS).slice(0, 5) : [];
  const waiting = waitingForMe(list, me);
  if (compact && !open.length) return null;
  if (heading && !open.length && !done.length) return null;
  const mode = info.settings.coins;
  const decide = (t: Trade, verb: 'accept' | 'decline' | 'cancel') => void act.run(async () => { await w.call('POST', `/sessionchat/trades/${t.id}/${verb}`, {}); await trades.reload(); });
  const body = (
    <div className="stack tight" data-testid="trade-offers">
      <ErrorBox error={act.error} />
      {open.map((t) => (
        <div key={t.id} className={`sc-trade${t.to === me ? ' incoming' : ''}`} data-testid={t.to === me ? 'trade-incoming' : 'trade-outgoing'}>
          <div>{t.to === me ? <><strong>{nameOf(t.from)}</strong> offers</> : <>You offered <strong>{nameOf(t.to)}</strong></>} {describe(t.offer, mode) || 'nothing'} for {describe(t.want, mode) || 'nothing'}{t.note && <span className="muted"> · {t.note}</span>}</div>
          <div className="row">
            {t.to === me ? <><button type="button" className="btn small primary" disabled={act.busy} onClick={() => decide(t, 'accept')}>Accept</button><button type="button" className="btn small" disabled={act.busy} onClick={() => decide(t, 'decline')}>Decline</button></>
              : <><span className="tiny muted grow">Waiting for {nameOf(t.to)}</span><button type="button" className="btn small" disabled={act.busy} onClick={() => decide(t, 'cancel')}>Cancel offer</button></>}
          </div>
        </div>
      ))}
      {done.length > 0 && (
        <ul className="sc-trade-done" aria-label="Recent trades">
          {done.map((t) => {
            const mine = t.from === me;
            const who = mine ? nameOf(t.to) : nameOf(t.from);
            const text = t.gift
              ? (mine ? <>You gave <strong>{who}</strong></> : <><strong>{who}</strong> gave you</>)
              : t.status === 'cancelled'
                ? (mine ? <>You withdrew your offer to <strong>{who}</strong></> : <><strong>{who}</strong> withdrew their offer</>)
                : mine ? <><strong>{who}</strong> {OUTCOME[t.status]} your offer</> : <>You {OUTCOME[t.status]} <strong>{who}</strong>’s offer</>;
            return <li key={t.id} className={`tiny${t.status === 'accepted' ? '' : ' muted'}`}><i className={`fa-solid ${t.status === 'accepted' ? (t.gift ? 'fa-gift' : 'fa-handshake') : 'fa-xmark'}`} aria-hidden="true" /> {text}: {describe(t.offer, mode) || 'nothing'}{t.gift ? '' : <> for {describe(t.want, mode) || 'nothing'}</>}</li>;
          })}
        </ul>
      )}
      {/* One Give or trade button per screen: the Inventory page has its own at the top. */}
      {!compact && !heading && !onInventory && <div className="row"><TradeButton /></div>}
    </div>
  );
  if (!heading) return body;
  return (
    <section className="card stack tight sc-trades-card" aria-labelledby="trades-h" style={{ borderColor: waiting ? 'var(--accent)' : undefined }}>
      <div className="row between"><h2 id="trades-h" style={{ margin: 0 }}>Trades</h2>{waiting > 0 && <span className="chip gold">{waiting} waiting for you</span>}</div>
      {body}
    </section>
  );
}

/**
 * A pop-up when a trade needs me or one of mine was settled, wherever I am in
 * the app (the person acting never gets one: the offer goes to the other side,
 * the answer back to the one who offered). Links to Inventory.
 */
export function TradeAlert() {
  const { me, nameOf, info, on } = useWorld();
  const [alert, setAlert] = useState<{ id: string; text: string } | null>(null);
  const loc = useLocation();
  useEffect(() => {
    if (info.role !== 'player') return;
    return on(['trade'], (e) => {
      const t = e.data as Trade;
      if (!t?.id) return;
      let text = '';
      if (t.gift && t.status === 'accepted' && t.to === me) text = `${nameOf(t.from)} gave you ${describe(t.offer, info.settings.coins)}`;
      else if (t.status === 'open' && t.to === me) text = `${nameOf(t.from)} offers you a trade`;
      else if (t.status === 'cancelled' && t.to === me) text = `${nameOf(t.from)} withdrew their trade offer`;
      else if (!t.gift && (t.status === 'accepted' || t.status === 'declined') && t.from === me) text = `${nameOf(t.to)} ${t.status} your trade`;
      if (text) setAlert({ id: t.id, text });
    });
  }, [on, me, nameOf, info.role]);
  useEffect(() => {
    if (!alert) return;
    const t = setTimeout(() => setAlert(null), 8000);
    return () => clearTimeout(t);
  }, [alert]);
  if (!alert) return null;
  const inv = `/w/${info.slug}/inventory`;
  return (
    <div className="toast sc-trade-toast" role="status" data-testid="trade-alert">
      <i className="fa-solid fa-handshake" aria-hidden="true" /> <span className="grow">{alert.text}</span>
      {loc.pathname !== inv && <Link to={inv} onClick={() => setAlert(null)}>Open inventory</Link>}
      <button type="button" className="btn ghost small" aria-label="Dismiss" onClick={() => setAlert(null)}>✕</button>
    </div>
  );
}
