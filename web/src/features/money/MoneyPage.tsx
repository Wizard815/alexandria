// The world's money (GM): which coins it uses, how dear things are, whose prices are the standard, and what that makes
// everyday goods, magic, crafting and services cost. The examples follow the slider before anything is saved.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { coinList, coins, price } from '../../lib/format.ts';
import { gmLabel } from '../../lib/gmnames.ts';
import { ErrorBox, Field, Loading, PageHead, Switch, useAction, useToast } from '../../ui/index.tsx';
import './money.css';

interface Row { name: string; cp: number; note?: string; from: string }
interface Money { coins: string; pricePct: number; lootFollows: boolean; basis: string; modules: { id: string; name: string; prices: number }[]; shop: boolean; groups: { id: string; title: string; rows: Row[] }[]; repriced?: number }

const COINS: [string, string, string][] = [['pp', 'Platinum', '10 gp'], ['gp', 'Gold', '10 sp'], ['ep', 'Electrum', '5 sp'], ['sp', 'Silver', '10 cp'], ['cp', 'Copper', 'the smallest']];
const PRESETS: [number, string, string][] = [
  [-90, 'Silver standard', 'Book gold prices become silver'], [-20, 'Coin is scarce', 'A poor or war-torn world'], [0, 'Book prices', 'As the rules list them'],
  [10, 'A little dear', 'Slow inflation'], [25, 'Dear', 'Shortages, or plenty of coin'], [50, 'Boom', 'Adventurers flood the market'], [100, 'Gold rush', 'Everything doubles'],
];
const MIN = -90;
const MAX = 500;
const signed = (n: number) => `${n > 0 ? '+' : ''}${n}%`;

/** The same rule as the server's atLevel (core/money.ts): whole gold from 100 gp, whole silver from 10 gp, never free. */
function atLevel(cp: number, pct: number): number {
  if (!pct || cp <= 0) return cp;
  const v = (cp * (100 + pct)) / 100;
  const step = v >= 10_000 ? 100 : v >= 1000 ? 10 : 1;
  return Math.max(1, Math.round(v / step) * step);
}

export default function MoneyPage() {
  const { w, info, reloadInfo } = useWorld();
  const data = useLoad<Money>(() => w.call('GET', '/money'), [w], ['settings', 'shop-items']);
  const act = useAction();
  const { toast, toastNode } = useToast();
  const [pct, setPct] = useState<number | null>(null);
  const [typed, setTyped] = useState('');
  const m = data.data;
  const level = pct ?? m?.pricePct ?? 0;
  useEffect(() => { setTyped(String(level)); }, [level]);
  const save = (body: Record<string, unknown>, msg: (r: Money) => string) => act.run(async () => {
    const r = await w.call<Money>('PUT', '/money', body);
    await Promise.all([reloadInfo(), data.reload()]);
    if (body.pricePct !== undefined) setPct(null);
    toast(msg(r));
  });
  if (data.error) return <div className="page"><ErrorBox error={data.error} /></div>;
  if (!m) return <div className="page"><Loading what="prices" /></div>;
  const using = coinList(m.coins);
  const changed = level !== m.pricePct;
  const type = (v: string) => { setTyped(v); const n = Math.round(Number(v)); if (v.trim() !== '' && Number.isFinite(n) && n >= MIN && n <= MAX) setPct(n); };
  const toggle = (k: string) => { const next = using.includes(k) ? using.filter((x) => x !== k) : [...using, k]; void save({ coins: next }, () => 'Coins saved'); };
  const basis = m.modules.find((x) => x.id === m.basis);

  return (
    <div className="page money">
      <PageHead title={gmLabel('money')} lead="Which coins your world uses, and how dear things are." />
      <ErrorBox error={act.error} />
      <div className="cols">
        <section className="card stack col-2" aria-labelledby="money-level">
          <div className="row between">
            <h2 id="money-level">Price level</h2>
            <strong className="money-level" data-testid="money-level">{level === 0 ? 'Book prices' : `${signed(level)} · ×${((100 + level) / 100).toFixed(2)}`}</strong>
          </div>
          <div className="money-presets" role="group" aria-label="Price level presets">
            {PRESETS.map(([n, name, why]) => <button key={n} type="button" className={`btn small${level === n ? ' on' : ''}`} aria-pressed={level === n} title={why} onClick={() => setPct(n)}>{name} <span className="faint">{n ? signed(n) : ''}</span></button>)}
          </div>
          <div className="money-slide">
            <input type="range" min={-50} max={100} step={1} value={Math.max(-50, Math.min(100, level))} aria-label="Price level" aria-valuetext={level === 0 ? 'Book prices' : signed(level)} data-testid="money-slider" onChange={(e) => setPct(Number(e.target.value))} />
            <label className="row small muted"><input type="number" min={MIN} max={MAX} value={typed} aria-label="Price level in percent" data-testid="money-pct" onChange={(e) => type(e.target.value)} onBlur={() => setTyped(String(level))} /> %</label>
          </div>
          <span className="small muted">Percent over or under book prices, from {MIN} to +{MAX}. A town's own price level and a shop's markup go on top.</span>
          <div className="row">
            <button type="button" className="btn primary" disabled={!changed || act.busy} data-testid="money-save" onClick={() => void save({ pricePct: level }, () => 'Prices changed')}>Use these prices</button>
            {changed && <button type="button" className="btn" onClick={() => setPct(null)}>Back to {m.pricePct ? signed(m.pricePct) : 'book prices'}</button>}
            {changed && <span className="small muted">The examples below are a preview.</span>}
          </div>
        </section>

        <section className="card stack col-1" aria-labelledby="money-coins">
          <h2 id="money-coins">Coins in use</h2>
          <div className="money-coins">
            {COINS.map(([k, name, worth]) => {
              const on = using.includes(k);
              return (
                <label key={k} className="money-coin">
                  <input type="checkbox" checked={on} disabled={act.busy || (on && using.length === 1)} onChange={() => toggle(k)} />
                  <span className={`money-disc ${k}`} aria-hidden="true">{k}</span>
                  <span>{name}</span><span className="tiny faint">{worth}</span>
                </label>
              );
            })}
          </div>
          <span className="small muted">Purses and treasure use these; prices are named in gold, silver and copper. No one loses money when you change them: 12,345 copper shows as {coins(12345, m.coins)}.</span>
        </section>
      </div>

      <div className="money-groups" data-testid="money-examples">
        {m.groups.map((g) => (
          <section key={g.id} className="card stack tight" aria-label={g.title}>
            <h2>{g.title}</h2>
            <table className="money-table">
              <thead><tr><th scope="col">{g.id === 'crafting' ? 'Work and time' : 'Example'}</th><th scope="col">Book</th><th scope="col">Your world</th></tr></thead>
              <tbody>
                {g.rows.map((x) => (
                  <tr key={x.name}>
                    <td>{x.name}{x.note && <span className="tiny faint"> {x.note}</span>}{x.from === 'Your item list' && <span className="tiny money-own" title="The price in your item list, where it differs from the module"> your price</span>}</td>
                    <td className="faint">{price(x.cp, m.coins)}</td>
                    <td className="money-now">{price(atLevel(x.cp, level), m.coins)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        ))}
      </div>

      <section className="card stack" aria-labelledby="money-more">
        <h2 id="money-more">Where prices come from</h2>
        {m.modules.length > 1 ? (
          <Field label="Standard prices" help="Items still at a book price take the new module's price. Prices you set yourself stay.">
            <select value={m.basis} disabled={act.busy} data-testid="money-basis" onChange={(e) => void save({ basis: e.target.value }, (r) => (r.repriced ? `${r.repriced} item price${r.repriced === 1 ? '' : 's'} changed` : 'Standard prices saved'))}>
              {m.modules.map((x) => <option key={x.id} value={x.id}>{x.name} ({x.prices} prices)</option>)}
            </select>
          </Field>
        ) : <span className="small">Standard prices: <strong>{basis?.name ?? 'SRD 5.2'}</strong>. <span className="muted">Turn on another game module with item prices to choose between them.</span></span>}
        <div className="row between"><span><strong>Treasure follows the price level</strong><br /><span className="small muted">Rolled coins and hoards grow and shrink with prices. Off: they stay as the rules roll them, so a dear world leaves the party poorer.</span></span><Switch checked={m.lootFollows} label="Treasure follows the price level" onChange={(v) => void save({ lootFollows: v }, () => 'Saved')} /></div>
        <span className="small muted">Shops, tavern menus, rolled items, gems and art follow the price level by themselves. Crafting and services are a guide for you and Minerva: their book prices are from the 5e rules (SRD 5.2). Coin people already hold, and prices you typed on a shop shelf or in the Broker, stay as they are.{m.shop && <> Change one item's price under <Link to={`/w/${info.slug}/gm/items`}>Items</Link>.</>}</span>
      </section>
      {toastNode}
    </div>
  );
}
