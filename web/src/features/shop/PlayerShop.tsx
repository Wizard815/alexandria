// Player page: the shops the GM has put up (open or closed; hidden ones never
// arrive), one shop's keeper and stock, buying with your own coin or the party
// pouch, your requests waiting for the GM, and selling back when the GM allows.
// Prices, stock and the shop list follow the GM live. Prices are this player's
// own: the town's price level, their reputation with the keeper and any deal
// (from haggling, or given by the GM). Haggle asks the keeper for a percentage
// off one line. The menu groups shops by what they sell (Magic, Weapons, Armor,
// Alchemy, Spells, Craftsmen ...) and puts the shops of the town the party is
// in first, under "Here in …".
import { useEffect, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { coins, price as priceOf, when } from '../../lib/format.ts';
import { Empty, ErrorBox, Field, Loading, Modal, PageHead, useAction, useToast } from '../../ui/index.tsx';
import { PayChoice, pickPayFrom, type PayFrom, type PayOptions } from '../../pages/broker/shared.tsx';
import { kindIcon, lessPct, rarityLabel, STATUS_LABEL, statusChip, type Here, type Line, type Order, type Shop, type ShopConfig } from './types.ts';
import { checkTotal, naturalOf } from '../../ui/DiceRoll.tsx';
import { showD20 } from '../../ui/DiceTray.tsx';
import { SheetDiceRoll } from '../sheet/bonuses.tsx';
import './shop.css';

export default function PlayerShop() {
  const { w, info, isGM } = useWorld();
  const [sp, setSp] = useSearchParams();
  const list = useLoad<{ shops: Shop[]; config: ShopConfig; here?: Here | null; groups?: { id: string; label: string }[] }>(() => w.call('GET', '/shop/shops'), [w], ['shop', 'settings', 'shop-here', 'clock']);
  const [group, setGroup] = useState('');
  const sid = sp.get('shop') ?? '';
  const shops = list.data?.shops ?? [];
  const pick = sid && shops.some((s) => s.id === sid) ? sid : shops.length === 1 ? shops[0].id : '';
  // Arriving with a shop that is not in the list yet (a keeper just sent it, or it opened a moment ago): look again.
  const known = !sid || shops.some((s) => s.id === sid);
  useEffect(() => { if (list.data && !known) void list.reload(); }, [sid]); // eslint-disable-line react-hooks/exhaustive-deps

  if (info.role === 'guest') return <div className="page"><PageHead title="Shops" /><Empty>Shops are for the players at the table.</Empty></div>;
  if (!list.data) return <div className="page"><PageHead title="Shops" /><ErrorBox error={list.error} />{!list.error && <Loading />}</div>;

  return (
    <div className="page shop-page">
      <PageHead title="Shops" lead={isGM ? 'What players see: open and closed shops, never hidden ones.' : undefined} />
      {!shops.length ? <Empty>No shop is open to you right now. Your GM opens shops when you reach one.</Empty> : (
        <div className={`cols shop-cols${pick ? ' picked' : ''}`}>
          <nav className="col-1 stack" aria-label="Shops">
            <ShopMenu shops={shops} groups={list.data.groups ?? []} here={list.data.here ?? null} group={group} setGroup={setGroup} pick={pick} onPick={(id) => setSp(id === pick ? {} : { shop: id })} />
          </nav>
          <div className="col-2 stack loose">
            {pick && shops.length > 1 && <button type="button" className="btn ghost small shop-back" data-testid="shop-back" onClick={() => setSp({})}><i className="fa-solid fa-arrow-left" aria-hidden="true" /> All shops</button>}
            {pick && <ShopView key={pick} id={pick} config={list.data.config} />}
            <MyOrders />
          </div>
        </div>
      )}
    </div>
  );
}

/** The shop menu: where the party is, a chip per kind of shop, then the shops (the town's first). */
function ShopMenu({ shops, groups, here, group, setGroup, pick, onPick }: { shops: Shop[]; groups: { id: string; label: string }[]; here: Here | null; group: string; setGroup: (g: string) => void; pick: string; onPick: (id: string) => void }) {
  const present = groups.filter((g) => shops.some((s) => s.group === g.id));
  const shown = shops.filter((s) => !group || s.group === group);
  const atHere = shown.filter((s) => s.here);
  const rest = shown.filter((s) => !s.here);
  const card = (s: Shop) => (
    <button key={s.id} type="button" data-testid="shop-card" className={`card shop-pick${s.id === pick ? ' on' : ''}`} onClick={() => onPick(s.id)} aria-pressed={s.id === pick}>
      <div className="row between"><strong><i className={`fa-solid ${kindIcon(s.kind)} shop-ico`} aria-hidden="true" />{s.door && !s.door.inside && <i className="fa-solid fa-lock" aria-label="Locked" style={{ marginRight: 6 }} />}{s.name}</strong><span className={statusChip(s.status)}>{STATUS_LABEL[s.status]}</span></div>
      <span className="small muted">{s.kindLabel}{s.keeper?.name ? ` · ${s.keeper.name}` : ''}{!s.here && s.town ? ` · ${s.town.name}` : ''}</span>
      {s.sign && <span className="tiny faint" data-testid="shop-sign"><i className="fa-solid fa-moon" aria-hidden="true" /> {s.sign}</span>}
      {s.status === 'open' && <span className="tiny faint">{s.stockCount ?? 0} thing{s.stockCount === 1 ? '' : 's'} for sale</span>}
    </button>
  );
  return (
    <>
      {here && <div className="shop-here" data-testid="shop-here"><i className="fa-solid fa-location-dot" aria-hidden="true" /> <span><strong>Here in {here.name}</strong>{here.prices ? <span className="small muted"> · prices {here.prices}</span> : null}{here.description ? <><br /><span className="small muted">{here.description}</span></> : null}</span></div>}
      {present.length > 1 && (
        <div className="shop-groups" role="group" aria-label="Kinds of shop">
          <button type="button" className={`chip${!group ? ' on' : ''}`} aria-pressed={!group} onClick={() => setGroup('')}>All</button>
          {present.map((g) => <button key={g.id} type="button" className={`chip${group === g.id ? ' on' : ''}`} aria-pressed={group === g.id} data-testid="shop-group" onClick={() => setGroup(group === g.id ? '' : g.id)}>{g.label}</button>)}
        </div>
      )}
      {!!atHere.length && rest.length > 0 && <span className="tiny muted shop-sec">Here</span>}
      {!!atHere.length && <div className="shop-cards">{atHere.map(card)}</div>}
      {!!atHere.length && rest.length > 0 && <span className="tiny muted shop-sec">Elsewhere</span>}
      {!!rest.length && <div className="shop-cards">{rest.map(card)}</div>}
      {!shown.length && <Empty>No shop of that kind is open to you.</Empty>}
    </>
  );
}

/** The door of a shop that asks something to get in: pay the fee, say the code word, or find the secret way. */
function Door({ shop, onIn }: { shop: Shop; onIn: () => void }) {
  const { w, info } = useWorld();
  const [word, setWord] = useState('');
  const act = useAction();
  const d = shop.door!;
  const enter = (body: object) => act.run(async () => { await w.call('POST', `/shop/shops/${encodeURIComponent(shop.id)}/enter`, body); onIn(); });
  return (
    <section className="card stack shop-door" data-testid="shop-door">
      <h2 style={{ margin: 0 }}><i className="fa-solid fa-door-closed" aria-hidden="true" /> {d.kind === 'fee' ? 'Entry fee' : d.kind === 'password' ? 'A word at the door' : 'No way in that you can see'}</h2>
      {d.hint && <p className="read" style={{ margin: 0 }}>{d.hint}</p>}
      {d.kind === 'fee' && <div className="row"><button type="button" className="btn primary" data-testid="door-pay" disabled={act.busy} onClick={() => void enter({})}>Pay {priceOf(d.feeCp ?? 0, info.settings.coins)} to go in</button></div>}
      {d.kind === 'password' && <form className="row" style={{ gap: 8, flexWrap: 'wrap' }} onSubmit={(e) => { e.preventDefault(); if (word.trim()) void enter({ password: word }); }}>
        <input value={word} maxLength={120} placeholder="Say the word…" aria-label="Code word" data-testid="door-word" onChange={(e) => setWord(e.target.value)} style={{ flex: '1 1 160px' }} />
        <button type="submit" className="btn primary" data-testid="door-say" disabled={act.busy || !word.trim()}>Say it</button>
      </form>}
      {d.kind === 'secret' && <span className="small muted">Find the way in during play; your GM lets you in.</span>}
      <ErrorBox error={act.error} />
    </section>
  );
}

function ShopView({ id, config }: { id: string; config: ShopConfig }) {
  const { w, info } = useWorld();
  const shop = useLoad<Shop>(() => w.call('GET', `/shop/shops/${encodeURIComponent(id)}`), [w, id], ['shop', 'settings', 'clock']);
  const opts = useLoad<PayOptions>(() => w.call('GET', '/shop/pay-options'), [w], ['coin', 'settings']);
  const [buyId, setBuyId] = useState('');
  const [selling, setSelling] = useState(false);
  const [haggleId, setHaggleId] = useState('');
  const { toast, toastNode } = useToast();
  if (!shop.data) return <section className="card"><ErrorBox error={shop.error} />{!shop.error && <Loading />}</section>;
  const s = shop.data;
  const money = (cp: number) => priceOf(cp, info.settings.coins);
  // The open dialog follows the line live, so its price and stock are never older than the page behind it.
  const buying = s.stock.find((l) => l.id === buyId) ?? null;
  const haggling = s.stock.find((l) => l.id === haggleId) ?? null;
  return (
    <>
      <section className="card stack" aria-labelledby="shop-h" data-testid="shop-view">
        <div className="row between" style={{ alignItems: 'flex-start' }}>
          <div className="stack tight">
            <h2 id="shop-h" style={{ margin: 0 }}><i className={`fa-solid ${kindIcon(s.kind)} shop-ico`} aria-hidden="true" />{s.name}</h2>
            <span className="small muted">{s.kindLabel}{s.town ? ` · ${s.town.name}` : ''}{s.location ? <> · <Link to={`/w/${info.slug}/library?page=${encodeURIComponent(s.location.id)}`}>{s.location.title}</Link></> : null}</span>
          </div>
          <span className={statusChip(s.status)}>{STATUS_LABEL[s.status]}</span>
        </div>
        {s.description && <p className="read" style={{ margin: 0 }}>{s.description}</p>}
        {s.keeper && (
          <details className="shop-keeper" open={window.matchMedia('(min-width: 696px)').matches}>
            <summary><strong>{s.keeper.name}</strong><span className="small muted">{[s.keeper.role, s.keeper.race].filter(Boolean).join(', ')}</span></summary>
            <div className="stack tight">
              {s.keeper.look && <span className="small">{s.keeper.look}</span>}
              {s.keeper.voice && <span className="small muted">{s.keeper.voice}</span>}
              {s.keeper.personality && <span className="small muted">{s.keeper.personality}</span>}
            </div>
          </details>
        )}
        {s.town && <span className="small muted" data-testid="shop-town">Prices in {s.town.name} are {s.town.prices}.{s.town.description ? ` ${s.town.description}` : ''}</span>}
        {s.you && s.keeper?.name && (
          <span className="small" data-testid="shop-standing">
            {s.keeper.name} sees you as: <strong>{s.you.standing}</strong>
            {s.you.repPct > 0 ? ` (${s.you.repPct}% off for you)` : s.you.repPct < 0 ? ` (${-s.you.repPct}% more for you)` : ''}
            {s.you.deals.length ? ` · Deals: ${s.you.deals.map((x) => `${x.pct}% off ${x.line ?? 'everything'}`).join(', ')}` : ''}
          </span>
        )}
        {opts.data && <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}><span className="small">My coin: <strong>{coins(opts.data.self.cp, info.settings.coins)}</strong></span>{opts.data.party.cp !== null && <span className="small">Party pouch: <strong>{coins(opts.data.party.cp, info.settings.coins)}</strong></span>}</div>}
      </section>
      {s.status !== 'open' ? <Empty>{s.sign ? <span data-testid="shop-closed-sign">The shutters are down. {s.sign}</span> : 'The shutters are down: this shop is closed for now.'}</Empty> : s.door && !s.door.inside ? <Door shop={s} onIn={() => void shop.reload()} /> : (
        <section className="card stack" aria-labelledby="stock-h">
          <div className="card-head"><h2 id="stock-h">For sale</h2>{config.approval && <span className="chip">Your GM approves purchases</span>}</div>
          {!s.stock.length ? <Empty>The shelves are bare.</Empty> : (
            <Shelves lines={s.stock}>{(l) => <StockLine key={l.id} l={l} money={money} haggles={!!s.haggles && info.role !== 'gm'} onBuy={() => setBuyId(l.id)} onHaggle={() => setHaggleId(l.id)} />}</Shelves>
          )}
          {s.sellPct !== null && s.sellPct !== undefined && <div className="row between"><span className="small muted">This shop buys things at {s.sellPct}% of their usual price.</span><button type="button" className="btn small" onClick={() => setSelling(true)}>Sell something…</button></div>}
        </section>
      )}
      {buying && <BuyModal shop={s} line={buying} opts={opts.data} config={config} onClose={() => setBuyId('')} onDone={(m) => { setBuyId(''); toast(m); void shop.reload(); void opts.reload(); }} />}
      {haggling && <HaggleModal shop={s} line={haggling} onClose={() => setHaggleId('')} onDone={(m) => { setHaggleId(''); toast(m); void shop.reload(); }} />}
      {selling && <SellModal shop={s} onClose={() => setSelling(false)} onDone={(m) => { setSelling(false); toast(m); }} />}
      {toastNode}
    </>
  );
}

type Sort = 'shelf' | 'name' | 'low' | 'high';
/** The stock list. A shop with more than a handful of things gets a search box, a type picker and a sort. */
function Shelves({ lines, children }: { lines: Line[]; children: (l: Line) => ReactNode }) {
  const [q, setQ] = useState('');
  const [type, setType] = useState('');
  const [sort, setSort] = useState<Sort>('shelf');
  const many = lines.length > 7;
  const types = [...new Set(lines.map((l) => l.type))].sort();
  const want = q.trim().toLowerCase();
  const price = (l: Line) => l.priceCp ?? Infinity;
  const shown = !many ? lines : lines.filter((l) => (!type || l.type === type) && (!want || `${l.name} ${l.type} ${l.rarity} ${l.properties}`.toLowerCase().includes(want)));
  const sorted = !many || sort === 'shelf' ? shown : [...shown].sort((a, b) => (sort === 'name' ? 0 : sort === 'low' ? price(a) - price(b) : price(b) - price(a)) || a.name.localeCompare(b.name));
  return (
    <>
      {many && (
        <div className="shop-tools" role="search">
          <input className="input" type="search" value={q} placeholder={`Search ${lines.length} things…`} aria-label="Search this shop" data-testid="shop-find" onChange={(e) => setQ(e.target.value)} />
          {types.length > 1 && <select className="input" value={type} aria-label="Type of thing" data-testid="shop-type" onChange={(e) => setType(e.target.value)}><option value="">Everything</option>{types.map((t) => <option key={t} value={t}>{t[0].toUpperCase() + t.slice(1)}</option>)}</select>}
          <select className="input" value={sort} aria-label="Sort by" data-testid="shop-sort" onChange={(e) => setSort(e.target.value as Sort)}><option value="shelf">As shelved</option><option value="name">By name</option><option value="low">Cheapest first</option><option value="high">Dearest first</option></select>
        </div>
      )}
      {sorted.length ? <ul className="shop-lines">{sorted.map(children)}</ul> : <Empty>Nothing here matches that.</Empty>}
    </>
  );
}

/** One thing for sale: tap the name to read about it; Haggle and Buy beside it. */
function StockLine({ l, money, haggles, onBuy, onHaggle }: { l: Line; money: (cp: number) => string; haggles: boolean; onBuy: () => void; onHaggle: () => void }) {
  const [open, setOpen] = useState(false);
  const cut = l.listPriceCp !== undefined && l.listPriceCp !== null && l.priceCp !== null && l.listPriceCp !== l.priceCp;
  return (
    <li className={`shop-line${l.qty === 0 ? ' out' : ''}`} data-testid="shop-line">
      <button type="button" className="shop-name" aria-expanded={open} onClick={() => setOpen(!open)}>
        <strong data-testid="shop-item">{l.name}</strong>
        <span className="tiny muted">{[rarityLabel(l.rarity), l.type, l.attunement ? 'requires attunement' : ''].filter(Boolean).join(' · ')} <i className={`fa-solid fa-chevron-${open ? 'up' : 'down'} shop-caret`} aria-hidden="true" /></span>
      </button>
      <span className="shop-cost">
        <strong data-testid="shop-price">{l.priceCp === null ? 'Ask' : money(l.priceCp)}</strong>
        {cut && <s className="tiny faint" aria-label="Usual price">{money(l.listPriceCp!)}</s>}
        <span className="tiny faint" data-testid="shop-qty">{l.unlimited ? 'plenty' : l.qty === 0 ? 'sold out' : `${l.qty} left`}</span>
      </span>
      <span className="shop-acts">
        {haggles && l.priceCp !== null && l.qty !== 0 && !l.dealPct && (l.haggled
          ? <span className="tiny faint" data-testid="haggle-done">Haggled today</span>
          : <button type="button" className="btn small ghost" data-testid="haggle-btn" onClick={onHaggle}>Haggle</button>)}
        <button type="button" className="btn small primary" data-testid="buy-btn" disabled={l.priceCp === null || l.qty === 0} onClick={onBuy}>Buy</button>
      </span>
      {open && (
        <div className="stack tight shop-desc">
          {l.properties && <span className="small">{l.properties}</span>}
          {l.weight !== null && <span className="tiny muted">{l.weight} lb.</span>}
          {l.description && <p className="small read" style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{l.description}</p>}
          {l.attribution && <span className="tiny faint">{l.source}: {l.attribution}</span>}
          {!l.properties && l.weight === null && !l.description && <span className="small muted">Nothing more to say about it.</span>}
        </div>
      )}
    </li>
  );
}

function BuyModal({ shop, line, opts, config, onClose, onDone }: { shop: Shop; line: Line; opts: PayOptions | null; config: ShopConfig; onClose: () => void; onDone: (msg: string) => void }) {
  const { w, info } = useWorld();
  const [qty, setQty] = useState(1);
  const [to, setTo] = useState<'me' | 'party'>('me');
  const total = (line.priceCp ?? 0) * qty;
  const [from, setFrom] = useState<PayFrom>(pickPayFrom(opts, total));
  const act = useAction();
  const max = line.unlimited ? 99 : Math.max(1, line.qty ?? 1);
  const buy = () => act.run(async () => {
    const r = await w.call<{ pending: boolean }>('POST', `/shop/shops/${encodeURIComponent(shop.id)}/buy`, { stockId: line.id, qty, from, to, expectCp: total });
    onDone(r.pending ? 'Asked: your GM approves the purchase. The coin is held until then.' : `Bought ${qty > 1 ? `${qty} × ` : ''}${line.name}.`);
  });
  return (
    <Modal title={`Buy ${line.name}`} onClose={onClose}>
      <div className="stack">
        <Field label="How many"><input type="number" min={1} max={max} value={qty} onChange={(e) => setQty(Math.max(1, Math.min(max, Math.floor(Number(e.target.value) || 1))))} aria-label="How many" /></Field>
        <Field label="Put it in">
          <select value={to} onChange={(e) => setTo(e.target.value as 'me' | 'party')} aria-label="Put it in"><option value="me">My pack</option><option value="party">The party stash</option></select>
        </Field>
        {total > 0 && <PayChoice cost={total} value={from} onChange={setFrom} opts={opts} />}
        <div className="row between"><span>Total</span><strong data-testid="buy-total">{priceOf(total, info.settings.coins)}</strong></div>
        {!!line.dealPct && <span className="small" data-testid="buy-deal">Your {line.dealPct}% off is used up by this purchase, however many you take.</span>}
        {config.approval && <span className="tiny faint">Your GM approves shop purchases: the coin is held until they do.</span>}
        <ErrorBox error={act.error} />
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn primary" data-testid="buy-confirm" disabled={act.busy} onClick={() => void buy()}>Pay {priceOf(total, info.settings.coins)}</button>
        </div>
      </div>
    </Modal>
  );
}

/** What a player can tell about a keeper's taste for bargaining before they ask. */
const TEMPER: Record<'none' | 'tight' | 'fair' | 'keen', (who: string) => string> = {
  none: (who) => `${who} does not look open to bargaining.`,
  tight: (who) => `${who} hardly ever moves on a price. Ask for very little.`,
  fair: (who) => `${who} will hear a fair offer.`,
  keen: (who) => `${who} enjoys a good haggle.`,
};

function HaggleModal({ shop, line, onClose, onDone }: { shop: Shop; line: Line; onClose: () => void; onDone: (msg: string) => void }) {
  const { w, info } = useWorld();
  const [pct, setPct] = useState(shop.you?.temper === 'tight' ? 3 : 5);
  const act = useAction();
  // The keeper's goodwill and the haggle come off the usual price together, as the shop charges it.
  const list = line.listPriceCp ?? line.priceCp ?? 0;
  const would = lessPct(list, (shop.you?.repPct ?? 0) + pct);
  const saves = would < (line.priceCp ?? 0);
  // The keeper may ask for a Persuasion check first: then the roll prompt shows and the total goes with the same ask.
  const [rolling, setRolling] = useState<{ message: string; check: string; pct: number } | null>(null);
  const ask = (extra: Record<string, unknown> = {}) => act.run(async () => {
    const r = await w.call<{ message: string; needRoll?: boolean; check?: string; d20?: number; total?: number }>('POST', `/shop/shops/${encodeURIComponent(shop.id)}/haggle`, { stockId: line.id, pct: rolling?.pct ?? pct, ...extra });
    if (r.needRoll) { setRolling({ message: r.message, check: r.check ?? 'Persuasion', pct }); return; }
    showD20(r.d20, (r.total ?? 0) - (r.d20 ?? 0), rolling?.check);
    onDone(r.message);
  });
  if (rolling) return (
    <Modal title={`Haggle over ${line.name}`} onClose={onClose}>
      <div className="stack" data-testid="haggle-roll">
        <span>{rolling.message}</span>
        <SheetDiceRoll check={rolling.check} die={20} label={rolling.check} editBonus bonusLabel={`${rolling.check} bonus`} busy={act.busy} testid="haggle-dice"
          onRoll={(x) => {
            const nat = naturalOf(x);
            if ('rolls' in x) void ask({ total: checkTotal(x), ...(nat ? { crit: nat } : {}) });
            else void ask({ modifier: x.bonus ?? 0 });
          }} />
        <ErrorBox error={act.error} />
        <div className="row" style={{ justifyContent: 'flex-end' }}><button type="button" className="btn" onClick={onClose}>Never mind</button></div>
      </div>
    </Modal>
  );
  return (
    <Modal title={`Haggle over ${line.name}`} onClose={onClose}>
      <div className="stack">
        <span className="small muted">Ask {shop.keeper?.name || 'the keeper'} for a better price. A modest ask is easy; a greedy one may sour them. You get one try a day on each thing.</span>
        {shop.you?.temper && <span className="small" data-testid="haggle-temper">{TEMPER[shop.you.temper](shop.keeper?.name || 'The keeper')}</span>}
        <Field label={`Ask for ${pct}% off`}><input type="range" min={1} max={50} value={pct} onChange={(e) => setPct(Number(e.target.value))} aria-label="Percent off to ask for" /></Field>
        <div className="row between"><span>You would pay</span><strong data-testid="haggle-would">{priceOf(would, info.settings.coins)}</strong></div>
        {!saves && <span className="small muted" data-testid="haggle-nothing">That is too little to save a single copper on something this cheap.</span>}
        <ErrorBox error={act.error} />
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn primary" data-testid="haggle-go" disabled={act.busy || !saves} onClick={() => void ask()}>Make the offer</button>
        </div>
      </div>
    </Modal>
  );
}

function SellModal({ shop, onClose, onDone }: { shop: Shop; onClose: () => void; onDone: (msg: string) => void }) {
  const { w, info } = useWorld();
  const mine = useLoad<{ items: any[] }>(() => w.inventory('me') as Promise<any>, [w], ['item']);
  const party = useLoad<{ items: any[] }>(() => w.inventory('party') as Promise<any>, [w], ['item']);
  const [itemId, setItemId] = useState('');
  const [qty, setQty] = useState(1);
  const act = useAction();
  const items = [...(mine.data?.items ?? []).map((i) => ({ ...i, where: 'My pack' })), ...(party.data?.items ?? []).map((i) => ({ ...i, where: 'Party stash' }))].filter((i) => i.status === 'approved');
  const cur = items.find((i) => i.id === itemId);
  // What the keeper would pay, asked again when the item or the number changes.
  const [offer, setOffer] = useState<{ known: boolean; pct: number; unitCp: number; totalCp: number; afford: boolean } | null>(null);
  const [no, setNo] = useState('');
  useEffect(() => {
    setOffer(null); setNo('');
    if (!itemId) return;
    let live = true;
    w.call<NonNullable<typeof offer>>('POST', `/shop/shops/${encodeURIComponent(shop.id)}/sell`, { itemId, qty, quote: true }).then((r) => { if (live) setOffer(r); }).catch((e) => { if (live) setNo((e as Error).message); });
    return () => { live = false; };
  }, [w, shop.id, itemId, qty]);
  const keeper = shop.keeper?.name || 'The keeper';
  const sell = () => act.run(async () => {
    await w.call('POST', `/shop/shops/${encodeURIComponent(shop.id)}/sell`, { itemId, qty });
    onDone('Offered: your GM decides, and the coin comes when they agree.');
  });
  return (
    <Modal title={`Sell to ${shop.name}`} onClose={onClose}>
      <div className="stack">
        {!mine.data ? <Loading /> : !items.length ? <Empty>You have nothing to sell.</Empty> : (
          <>
            <Field label="What"><select value={itemId} onChange={(e) => { setItemId(e.target.value); setQty(1); }} aria-label="What to sell"><option value="">Pick something…</option>{items.map((i) => <option key={i.id} value={i.id}>{i.name} ×{i.qty} ({i.where})</option>)}</select></Field>
            {cur && cur.qty > 1 && <Field label="How many"><input type="number" min={1} max={cur.qty} value={qty} onChange={(e) => setQty(Math.max(1, Math.min(cur.qty, Math.floor(Number(e.target.value) || 1))))} /></Field>}
            {offer && <span className="small" data-testid="sell-offer">{!offer.known ? `${keeper} has none of that on the shelves: you hear the price when your GM answers.` : !offer.afford ? `${keeper} cannot afford ${priceOf(offer.totalCp, info.settings.coins)} right now. Try fewer, or another shop.` : <>{keeper} offers <strong>{priceOf(offer.totalCp, info.settings.coins)}</strong>{qty > 1 ? ` (${priceOf(offer.unitCp, info.settings.coins)} each)` : ''}.</>}</span>}
            {no && <span className="small" style={{ color: 'var(--danger-text)' }}>{no}</span>}
            <span className="tiny faint">The shop pays {shop.sellPct}% of the usual price, or of its own price if that is lower. Your GM approves the sale and may change it.</span>
          </>
        )}
        <ErrorBox error={act.error} />
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn primary" disabled={!itemId || act.busy || !!no || (!!offer && !offer.afford)} onClick={() => void sell()}>Offer to sell</button>
        </div>
      </div>
    </Modal>
  );
}

function MyOrders() {
  const { w, info } = useWorld();
  const list = useLoad<{ orders: Order[] }>(() => w.call('GET', '/shop/orders'), [w], ['shop-order']);
  const act = useAction();
  const orders = list.data?.orders ?? [];
  if (!orders.length) return null;
  const pending = orders.filter((o) => o.status === 'pending');
  const recent = orders.filter((o) => o.status !== 'pending').slice(0, 8);
  return (
    <section className="card stack" aria-labelledby="orders-h">
      <h2 id="orders-h">My shopping</h2>
      <ErrorBox error={act.error} />
      {!!pending.length && <ul className="stack tight" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {pending.map((o) => (
          <li key={o.id} className="row between">
            <span className="small">{o.kind === 'buy' ? 'Buying' : 'Selling'} {o.itemName}{o.qty > 1 ? ` ×${o.qty}` : ''} · {priceOf(o.totalCp, info.settings.coins)} <span className="chip">Waiting for the GM</span></span>
            <button type="button" className="btn small ghost" disabled={act.busy} onClick={() => void act.run(async () => { await w.call('POST', `/shop/orders/${o.id}/cancel`); await list.reload(); })}>Take back</button>
          </li>
        ))}
      </ul>}
      {!!recent.length && <ul className="stack tight" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {recent.map((o) => <li key={o.id} className="tiny muted">{when(o.decidedAt ?? o.at)}: {o.kind === 'buy' ? 'bought' : 'sold'} {o.itemName}{o.qty > 1 ? ` ×${o.qty}` : ''} at {o.shopName} for {priceOf(o.totalCp, info.settings.coins)}{o.status !== 'approved' ? ` (${o.status})` : ''}</li>)}
      </ul>}
    </section>
  );
}
