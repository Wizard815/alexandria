// Money and prices: the GM's page for the world's coins, its price level (inflation) and whose prices are the
// standard, with example prices so the GM sees what a setting does. The helpers others use are in core/money.ts.
import { Router } from 'express';
import type { Feature } from '../types.ts';
import { all, run } from '../../core/db.ts';
import { HttpError, now } from '../../core/util.ts';
import { PRICE_MAX, PRICE_MIN, atLevel, cleanCoins, coinList, coinsText, lootLevelOf, priceBook, priceLevelOf, priceMode } from '../../core/money.ts';
import { mergeSettings, settingsFor } from '../../core/policy.ts';
import { requireGM } from '../../core/auth.ts';
import { ctx, me, settings } from '../../routes/_shared.ts';
import { basisOf, examples, priceModules } from './examples.ts';

const feature: Feature = {
  id: 'money',
  settings: {
    shopWorldPricePct: { type: 'int', default: 0, min: PRICE_MIN, max: PRICE_MAX },
    moneyLoot: { type: 'boolean', default: false },
    moneyPriceModule: { type: 'string', default: '', max: 120 },
  },
  worldMount: 'money',
  worldRoutes: (d) => {
    const r = Router({ mergeParams: true });
    r.use(requireGM);

    const view = (w: string, s: object) => {
      const pct = priceLevelOf(s);
      const coins = String((s as any).coins ?? 'gsc');
      const basis = basisOf(d.db, w, String((s as any).moneyPriceModule ?? ''));
      return {
        coins, coinList: coinList(coins), pricePct: pct, lootFollows: lootLevelOf(s) !== 0 || (s as any).moneyLoot === true, basis, modules: priceModules(d.db, w),
        shop: !!priceBook(d.db, w),
        groups: examples(d.db, w, basis).map((g) => ({ ...g, rows: g.rows.map((x) => ({ ...x, now: coinsText(atLevel(x.cp, pct), priceMode(coins)) })) })),
      };
    };

    r.get('/', (_req, res) => { res.json(view(ctx(res).world.id, settings(res))); });

    // { coins?, pricePct?, lootFollows?, basis? }: any of them. A new basis also moves the item database's book prices.
    r.put('/', (req, res) => {
      const w = ctx(res).world.id;
      const b = req.body ?? {};
      const cur = settings(res);
      const patch: Record<string, unknown> = {};
      if (b.coins !== undefined) { try { patch.coins = cleanCoins(Array.isArray(b.coins) ? b.coins.join(',') : b.coins); } catch (e: any) { throw new HttpError(400, e.message); } }
      if (b.pricePct !== undefined) patch.shopWorldPricePct = b.pricePct;
      if (b.lootFollows !== undefined) patch.moneyLoot = b.lootFollows;
      if (b.basis !== undefined) {
        if (!priceModules(d.db, w).some((m) => m.id === b.basis)) throw new HttpError(400, 'basis must be a game module that is on in this world and lists prices');
        patch.moneyPriceModule = b.basis;
      }
      if (!Object.keys(patch).length) throw new HttpError(400, 'Nothing to change: send coins, pricePct, lootFollows or basis');
      let next;
      try { next = mergeSettings(cur, patch); } catch (e: any) { throw new HttpError(400, e.message); }
      const before = basisOf(d.db, w, String((cur as any).moneyPriceModule ?? ''));
      run(d.db, 'UPDATE worlds SET settings = ? WHERE id = ?', JSON.stringify(next), w);
      run(d.db, 'INSERT INTO audit (world_id, account_id, action, detail, at) VALUES (?, ?, ?, ?, ?)', w, me(res), 'money.update', Object.entries(patch).map(([k, v]) => `${k}=${v}`).join(', ').slice(0, 500), now());
      const repriced = b.basis !== undefined && b.basis !== before ? priceBook(d.db, w)?.rebase(d, w, String(b.basis), before) ?? 0 : 0;
      d.hub.emitPer(w, 'settings', (v) => settingsFor(next, v.role));
      // Players' open shop pages load their prices again.
      if (patch.shopWorldPricePct !== undefined || repriced) for (const s of shopIds(w)) d.hub.emit(w, 'shop', { id: s.id }, (v) => v.role === 'gm' || (v.role === 'player' && s.status !== 'hidden'));
      res.json({ ...view(w, next), repriced });
    });
    const shopIds = (w: string): { id: string; status: string }[] => (priceBook(d.db, w) ? all(d.db, 'SELECT id, status FROM shops WHERE world_id = ?', w) : []);
    return r;
  },
  mcpTools: [
    {
      name: 'money_scale', gmOnly: true,
      description: "The world's money: which coins it uses, its price level in percent over book prices (inflation), and what everyday goods, magic items, crafting and services cost here right now (`now`). Read it before naming a price for something no shop sells.",
      props: {},
      call: () => ({ method: 'GET', path: '/money' }),
    },
    {
      name: 'set_money_scale', write: true, gmOnly: true,
      description: 'GM: change the world\'s price level or coins. price_pct is percent over book prices (0 = book, 20 = a fifth dearer, -20 = cheaper, -90 = a silver standard; -90 to 500) and changes every shop at once. coins lists the coins in use.',
      props: {
        price_pct: { type: 'integer', description: 'Percent over book prices, -90 to 500' },
        coins: { type: 'array', items: { type: 'string', enum: ['pp', 'gp', 'ep', 'sp', 'cp'] }, description: 'Coins in use, e.g. ["pp","gp","sp","cp"]' },
      },
      call: (a) => ({ method: 'PUT', path: '/money', body: { ...(a.price_pct !== undefined ? { pricePct: a.price_pct } : {}), ...(a.coins !== undefined ? { coins: a.coins } : {}) } }),
    },
  ],
};
export default feature;
