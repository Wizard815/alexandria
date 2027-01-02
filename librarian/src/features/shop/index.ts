// The Shop: an item database per world (seeded from the SRD, imported from
// JSON, CSV or game modules, and the GM's own items), shops that stock it,
// a shop generator, and buying and selling for players. See docs/SHOPS.md.
//
// Players only ever get playerShop()/playerLine() (shops.ts): shops that are
// not hidden, open shops' visible lines, and the keeper's public card. The
// item database, GM notes, the haggle note, hidden lines and the keeper's
// secret are GM-only. Guests get nothing (403).
//
// Buying follows the broker's rules: the player picks their own coin or the
// party pouch, the server checks spendable() (coin promised to debits waiting
// for the GM is not available) and takes coin, stock and the item in one
// transaction. A party-pouch payment reads "Shop purchase (paid by X from the
// party pouch)" in the log the whole party sees. With the world setting
// shopApproval on, a purchase waits for the GM (the coin is held by a pending
// debit and the stock is reserved).
import { Router, type Response } from 'express';
import type { Feature } from '../types.ts';
import type { Deps } from '../../app.ts';
import { type DB, all, one, run, tx } from '../../core/db.ts';
import { requireGM, requirePlayerOrGM } from '../../core/auth.ts';
import { gmAnd } from '../../core/events.ts';
import { featureSetting } from '../../core/policy.ts';
import { hasJob } from '../../core/ai.ts';
import { HttpError, id as newId, int, now, oneOf, parseJson, str } from '../../core/util.ts';
import { balance, money, spendable } from '../../core/coin.ts';
import { setPriceBook } from '../money/api.ts';
import { correctPrices, costs, rebase } from './reprice.ts';
import { ctx, isGM, me, names, settings } from '../../routes/_shared.ts';
import { available, enabledIds } from '../modules/store.ts';
import { selfCall } from '../sculpt/outputs.ts';
import { firstLeak, makeCtx } from '../sculpt/ctx.ts';
import { priceText } from '../generators/tavern.ts';
import { getClock } from '../clock/api.ts';
import * as I from './items.ts';
import './compendium.ts';
import './feed.ts';
import { cleanHours } from '../../core/hours.ts';
import { liveTownPct, priceWord, unitPrice, worldUsual } from './pricing.ts';
import { SCHEMA as SHOP_SCHEMA, afterHours, GROUP_LABEL, SHOP_GROUPS, KIND_LABEL, RESTOCK_RULES, SHOP_KINDS, STATUSES, gmShop, keeperOf, playerShop, playerVisible, restock, settleRestock, stockRows, townPctOf, type Keeper, type ShopRow, type StockRow } from './shops.ts';
import { SIZES, SIZE_KINDS, generateKeeper, generateShop, type ShopDraft } from './gen.ts';
import * as M from './market.ts';
import * as H from './here.ts';
import * as E from './entry.ts';
import { blocksFromText, guideOf, specFromBlocks } from '../templates/shopblocks.ts';
import { getTemplate, listTemplates, createTemplate } from '../templates/store.ts';
import { cleanTemplate } from '../templates/spec.ts';
import { generateShopWithTemplate, shopKindFor } from './templated.ts';
import { setShopMaker } from '../templates/shopmaker.ts';
import { addArrival } from '../../core/arrivals.ts';
import { setItemFacts } from '../../core/itemfacts.ts';
import { heldItemFacts, itemHints } from './assist.ts';
import { arriveAt } from './here.ts';

export { generateShop } from './gen.ts';
/** For other features (NPC encounters): put a shop on players' screens. See market.ts presentShop. */
export { presentShop, type PresentOpts } from './market.ts';
/** For other features (the travel log, the session log): the party arrives in a town and its shops open. See here.ts. */
export { arriveAt, findTown, partyTown, setPartyTown, hereForPlayer, type Moved } from './here.ts';

/** The audit log (features write it directly: importing app.ts from a feature would be an import cycle). */
const audit = (db: DB, worldId: string, accountId: string | null, action: string, detail = '') =>
  run(db, 'INSERT INTO audit (world_id, account_id, action, detail, at) VALUES (?, ?, ?, ?, ?)', worldId, accountId, action, detail.slice(0, 500), now());

const S = (description: string, extra: Record<string, unknown> = {}) => ({ type: 'string', description, ...extra });
const N = (description: string) => ({ type: 'integer', description });
const B = (description: string) => ({ type: 'boolean', description });
const enc = encodeURIComponent;
const qs = (o: Record<string, unknown>) => {
  const p = Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${k}=${enc(String(v))}`);
  return p.length ? `?${p.join('&')}` : '';
};
const guard = async <T,>(fn: () => Promise<T> | T): Promise<T> => {
  try { return await fn(); } catch (e) { if (e instanceof RangeError) throw new HttpError(400, e.message); throw e; }
};

/** The world settings this feature reads. */
const cfg = (res: Response) => {
  const s = settings(res);
  return {
    approval: featureSetting<boolean>(s, 'shopApproval') === true,
    sellBack: featureSetting<boolean>(s, 'shopSellBack') === true,
    sellPct: Number(featureSetting<number>(s, 'shopSellBackPct') ?? 50),
    partyPay: !!s.partyPurse && featureSetting<boolean>(s, 'shopPartyPay') !== false,
    partyPurse: !!s.partyPurse, coins: String(s.coins ?? 'gsc'),
    haggle: featureSetting<boolean>(s, 'shopHaggle') !== false,
    repEffect: Number(featureSetting<number>(s, 'shopRepEffect') ?? 10),
    haggleRoll: featureSetting<boolean>(s, 'shopHaggleRoll') !== false,
    haggleDcAdd: Number(featureSetting<number>(s, 'shopHaggleDcAdd') ?? 0),
    worldPricePct: Number(featureSetting<number>(s, 'shopWorldPricePct') ?? 0),
  };
};

function routes(d: Deps) {
  const r = Router({ mergeParams: true });
  const { db } = d;
  const W = (res: Response) => ctx(res).world.id;
  correctPrices(db);
  // Guests get nothing here: shops are for the people who buy.
  r.use(requirePlayerOrGM);

  const seed = (res: Response) => I.ensureSeeded(db, W(res), enabledIds(db, W(res)));
  const getNow = (w: string) => getClock(db, w).minutes;

  // ---- live events ----
  /** A shop changed. Players hear about shops they can see (or could see until now); the GM about all. */
  const shopEvent = (w: string, s: Pick<ShopRow, 'id' | 'status'>, wasVisible = false) =>
    d.hub.emit(w, 'shop', { id: s.id }, (v) => v.role === 'gm' || (v.role === 'player' && (playerVisible(s) || wasVisible)));
  const coinChanged = (w: string, owner: string, by: string, note?: string) => {
    const nm = names(db, w);
    d.hub.emit(w, 'coin', { owner, balance: balance(db, w, owner), ...(owner === 'party' && note ? { note, by: nm[by] ?? null } : {}) }, owner === 'party' ? (v) => v.role === 'gm' || v.role === 'player' : gmAnd(owner));
  };
  const itemChanged = (w: string, owner: string, it: { id: string; name: string; qty: number }) =>
    d.hub.emit(w, 'item', { id: it.id, owner, name: it.name, qty: it.qty, status: 'approved' }, owner === 'party' ? (v) => v.role === 'gm' || v.role === 'player' : gmAnd(owner));
  const orderEvent = (w: string, o: { id: string; status: string; account_id: string }) => d.hub.emit(w, 'shop-order', { id: o.id, status: o.status }, gmAnd(o.account_id));

  // ---- loading, fail closed ----
  function shopFor(res: Response, sid: string): ShopRow {
    const s = one<ShopRow>(db, 'SELECT * FROM shops WHERE id = ? AND world_id = ?', sid, W(res));
    // A player asking for a hidden shop gets the same answer as for one that does not exist.
    if (!s || (!isGM(res) && !playerVisible(s))) throw new HttpError(404, 'Shop not found');
    if (settleRestock(db, s)) shopEvent(s.world_id, s);
    return one<ShopRow>(db, 'SELECT * FROM shops WHERE id = ?', s.id)!;
  }
  const itemFor = (res: Response, iid: string) => {
    const it = one<I.ItemRow>(db, 'SELECT * FROM shop_items WHERE id = ? AND world_id = ?', iid, W(res));
    if (!it) throw new HttpError(404, 'Item not found');
    return it;
  };
  const viewOf = (res: Response, s: ShopRow) => (isGM(res) ? gmShop(d, db, s, ctx(res).viewer) : M.personalize(db, s, playerShop(d, db, s, ctx(res).viewer), me(res), cfg(res).repEffect));
  /** What a shop offers this player for what they sell, in percent of the item's price: the shop's (or world's) rate plus their good reputation. */
  const sellPctFor = (res: Response, s: ShopRow) => {
    const c = cfg(res);
    const base = s.sell_pct ?? c.sellPct;
    const rep = M.repOf(db, s.id, me(res))?.rep ?? 0;
    return Math.max(0, Math.min(100, base + Math.max(0, M.repDiscount(rep, c.repEffect))));
  };

  // ---- settings players need to see ----
  r.get('/config', (_req, res) => {
    const c = cfg(res);
    res.json({ approval: c.approval, sellBack: c.sellBack, sellPct: c.sellPct, partyPay: c.partyPay, coins: c.coins, haggle: c.haggle, repEffect: c.repEffect, worldPricePct: c.worldPricePct, haggleRoll: c.haggleRoll, haggleDcAdd: c.haggleDcAdd, kinds: SHOP_KINDS.map((k) => ({ id: k, label: KIND_LABEL[k] })), groups: SHOP_GROUPS.map((g) => ({ id: g, label: GROUP_LABEL[g] })), sizes: SIZES, hereStatuses: H.HERE_STATUSES, ...(isGM(res) ? { model: hasJob(d, 'chat'), types: I.ITEM_TYPES, rarities: I.ITEM_RARITIES, starters: SIZE_KINDS } : {}) });
  });

  // ================= the item database (GM only) =================

  r.get('/items', requireGM, (req, res) => {
    seed(res);
    const q = String(req.query.q ?? '').trim().toLowerCase().slice(0, 100);
    const type = String(req.query.type ?? '').trim();
    const rarity = String(req.query.rarity ?? '').trim();
    const source = String(req.query.source ?? '').trim();
    const tag = String(req.query.tag ?? '').trim().toLowerCase();
    const limit = Math.max(1, Math.min(500, Math.floor(Number(req.query.limit ?? 100)) || 100));
    const offset = Math.max(0, Math.floor(Number(req.query.offset ?? 0)) || 0);
    const rows = all<I.ItemRow>(db, 'SELECT * FROM shop_items WHERE world_id = ? ORDER BY name COLLATE NOCASE, id', W(res));
    const hit = rows.filter((x) => (!type || x.type === type) && (!rarity || x.rarity === rarity) && (!source || x.source === source)
      && (!tag || parseJson<string[]>(x.tags, []).includes(tag))
      && (!q || `${x.name} ${x.category} ${x.type} ${x.rarity} ${x.tags} ${x.properties}`.toLowerCase().includes(q) || I.nameKey(x.name).includes(I.nameKey(q))));
    // The best match first: the name itself, then names that start with the words, then names that hold them, then the rest.
    if (q) {
      const k = I.nameKey(q);
      const near = (x: I.ItemRow) => (x.name_key === k ? 0 : x.name_key.startsWith(k) ? 1 : x.name_key.includes(k) ? 2 : 3);
      const at = new Map(hit.map((x) => [x.id, near(x)]));
      hit.sort((a, b) => at.get(a.id)! - at.get(b.id)!);
    }
    const sources = new Map<string, { id: string; label: string; n: number }>();
    for (const x of rows) { const s = sources.get(x.source) ?? { id: x.source, label: x.source_label, n: 0 }; s.n++; sources.set(x.source, s); }
    res.json({ total: hit.length, all: rows.length, items: hit.slice(offset, offset + limit).map((x) => ({ ...I.itemOut(x), worldCp: x.cost_cp === null ? null : worldUsual(db, W(res), x.cost_cp) })), sources: [...sources.values()], tags: [...new Set(rows.flatMap((x) => parseJson<string[]>(x.tags, [])))].sort() });
  });

  r.get('/items/export', requireGM, (req, res) => {
    const rows = all<I.ItemRow>(db, 'SELECT * FROM shop_items WHERE world_id = ? ORDER BY name COLLATE NOCASE, id', W(res));
    const fmt = String(req.query.format ?? 'json');
    res.setHeader('Content-Disposition', `attachment; filename="items.${fmt === 'csv' ? 'csv' : 'json'}"`);
    if (fmt === 'csv') { res.setHeader('Content-Type', 'text/csv; charset=utf-8'); return res.send(I.toCsv(rows)); }
    res.json({ format: 'alexandria-items', version: 1, items: rows.map((x) => { const o: any = I.itemOut(x); delete o.id; delete o.updatedAt; return o; }) });
  });

  r.get('/items/:iid', requireGM, (req, res) => res.json(I.itemOut(itemFor(res, String(req.params.iid)))));

  r.post('/items', requireGM, (req, res) => {
    const it = I.cleanItem({ ...req.body, source: req.body?.source ?? 'custom' });
    if (one(db, 'SELECT 1 FROM shop_items WHERE world_id = ? AND name_key = ?', W(res), I.nameKey(it.name)) && req.body?.allowDuplicate !== true) throw new HttpError(409, `An item called ${it.name} is already in the item database (duplicate it or give it another name)`);
    const iid = I.insertItem(db, W(res), it, me(res));
    audit(db, W(res), me(res), 'shop.item.add', it.name);
    d.hub.emit(W(res), 'shop-items', {}, (v) => v.role === 'gm');
    res.status(201).json(I.itemOut(itemFor(res, iid)));
  });

  r.patch('/items/:iid', requireGM, (req, res) => {
    const cur = itemFor(res, String(req.params.iid));
    const merged = { ...I.itemOut(cur), ...req.body, sourceLabel: req.body?.sourceLabel ?? cur.source_label };
    // A new price as text ("15 gp") replaces the stored copper.
    if (req.body?.costCp === undefined && (req.body?.cost !== undefined || req.body?.price !== undefined)) delete (merged as any).costCp;
    const it = I.cleanItem(merged);
    if (I.nameKey(it.name) !== cur.name_key && one(db, 'SELECT 1 FROM shop_items WHERE world_id = ? AND name_key = ? AND id <> ?', W(res), I.nameKey(it.name), cur.id)) throw new HttpError(409, `An item called ${it.name} is already in the item database`);
    I.updateItem(db, cur.id, it, me(res));
    audit(db, W(res), me(res), 'shop.item.edit', it.name);
    d.hub.emit(W(res), 'shop-items', {}, (v) => v.role === 'gm');
    // Shops that stock it show the new name and price at once.
    for (const s of all<ShopRow>(db, 'SELECT DISTINCT s.* FROM shops s JOIN shop_stock t ON t.shop_id = s.id WHERE t.item_id = ?', cur.id)) shopEvent(s.world_id, s);
    res.json(I.itemOut(itemFor(res, cur.id)));
  });

  r.post('/items/:iid/duplicate', requireGM, (req, res) => {
    const cur = itemFor(res, String(req.params.iid));
    let name = str(req.body?.name, 'name', { max: 120, optional: true }) || `${cur.name} (copy)`;
    for (let n = 2; one(db, 'SELECT 1 FROM shop_items WHERE world_id = ? AND name_key = ?', W(res), I.nameKey(name)); n++) name = `${cur.name} (copy ${n})`;
    const it = I.cleanItem({ ...I.itemOut(cur), name, source: 'custom', sourceLabel: 'Custom', sourceRef: null, attribution: cur.attribution });
    const iid = I.insertItem(db, W(res), it, me(res));
    audit(db, W(res), me(res), 'shop.item.duplicate', `${cur.name} -> ${name}`);
    d.hub.emit(W(res), 'shop-items', {}, (v) => v.role === 'gm');
    res.status(201).json(I.itemOut(itemFor(res, iid)));
  });

  r.delete('/items/:iid', requireGM, (req, res) => {
    const cur = itemFor(res, String(req.params.iid));
    const shops = all<ShopRow>(db, 'SELECT DISTINCT s.* FROM shops s JOIN shop_stock t ON t.shop_id = s.id WHERE t.item_id = ?', cur.id);
    run(db, 'DELETE FROM shop_items WHERE id = ?', cur.id);
    audit(db, W(res), me(res), 'shop.item.delete', cur.name);
    d.hub.emit(W(res), 'shop-items', {}, (v) => v.role === 'gm');
    for (const s of shops) shopEvent(s.world_id, s);
    res.json({ ok: true });
  });

  // Where items can be imported from: the game modules this world has (built-in SRD and imported), with their item counts.
  r.get('/sources', requireGM, (_req, res) => {
    const out = available(db, W(res)).map((m) => {
      let items = 0;
      try { items = I.moduleItems(db, W(res), m.id).length; } catch { /* gone */ }
      return { id: m.id, name: m.name, builtin: m.builtin, license: m.license, attribution: m.attribution, items };
    }).filter((m) => m.items > 0);
    res.json({ modules: out, seeded: !!one(db, 'SELECT 1 FROM shop_meta WHERE world_id = ? AND seeded_at IS NOT NULL', W(res)) });
  });

  /**
   * Import: { type: 'module', module } | { type: 'json', json } | { type: 'csv', csv }, with onDuplicate 'skip' (default)
   * or 'update', and preview: true to count without saving. Optional source/sourceLabel/attribution apply to file records.
   */
  r.post('/items/import', requireGM, (req, res) => {
    const b = req.body ?? {};
    const type = oneOf(b.type, 'type', ['module', 'json', 'csv'] as const);
    const onDuplicate = b.onDuplicate === 'update' ? 'update' : 'skip';
    const defaults = { source: str(b.source, 'source', { max: 60, optional: true }).toLowerCase().replace(/[^a-z0-9:._-]+/g, '-') || (type === 'module' ? '' : `import-${type}`), sourceLabel: str(b.sourceLabel, 'sourceLabel', { max: 80, optional: true }) || (type === 'csv' ? 'CSV import' : 'JSON import'), attribution: str(b.attribution, 'attribution', { max: 1000, optional: true }) };
    let records: I.NewItem[] = [];
    let errors: string[] = [];
    if (type === 'module') records = I.moduleItems(db, W(res), str(b.module, 'module', { max: 80 }));
    else if (type === 'json') {
      let j = b.json;
      if (typeof j === 'string') { if (j.length > 24_000_000) throw new HttpError(413, 'That file is too big'); try { j = JSON.parse(j); } catch { throw new HttpError(400, 'That is not valid JSON'); } }
      const list = Array.isArray(j) ? j : Array.isArray(j?.items) ? j.items : null;
      if (!list) throw new HttpError(400, 'JSON must be a list of items, or { "items": [...] }');
      ({ records, errors } = I.recordsFrom(list, defaults));
    } else {
      const text = str(b.csv, 'csv', { max: 24_000_000 });
      ({ records, errors } = I.recordsFrom(I.parseCsv(text), defaults));
    }
    const out = I.importItems(db, W(res), records, { onDuplicate, preview: b.preview === true, by: me(res), errors });
    if (b.preview !== true) {
      audit(db, W(res), me(res), 'shop.items.import', `${type}${type === 'module' ? ` ${b.module}` : ''}: +${out.added} ~${out.updated} =${out.skipped}`);
      d.hub.emit(W(res), 'shop-items', {}, (v) => v.role === 'gm');
      I.markSeeded(db, W(res));
    }
    res.json({ ...out, preview: b.preview === true });
  });

  // ================= shops =================

  r.get('/shops', (_req, res) => {
    const rows = all<ShopRow>(db, 'SELECT * FROM shops WHERE world_id = ? ORDER BY name COLLATE NOCASE', W(res));
    for (const s of rows) settleRestock(db, s);
    const here = H.partyTown(db, W(res));
    if (isGM(res)) return res.json({ shops: rows.map((s) => { const v = gmShop(d, db, s, ctx(res).viewer); return { ...v, stockCount: v.stock.length, stock: undefined, here: !!here && s.town_id === here.id }; }), config: cfg(res), here: here ? { townId: here.id, name: here.name, via: here.via, at: here.at } : null });
    res.json({ shops: rows.filter(playerVisible).map((s) => { const v = playerShop(d, db, s, ctx(res).viewer, false)!; return { ...v, stockCount: v.status === 'open' && (!v.door || v.door.inside) ? (one<any>(db, 'SELECT count(*) AS n FROM shop_stock WHERE shop_id = ? AND hidden = 0', s.id)!.n as number) : 0, stock: undefined, here: !!here && s.town_id === here.id }; }), config: cfg(res), here: H.hereForPlayer(db, W(res)), groups: SHOP_GROUPS.map((g) => ({ id: g, label: GROUP_LABEL[g] })) });
  });

  r.get('/shops/:sid', (req, res) => {
    const s = shopFor(res, String(req.params.sid));
    const v: any = viewOf(res, s);
    const c = cfg(res);
    if (!isGM(res)) { v.sellPct = c.sellBack ? sellPctFor(res, s) : null; v.haggles = v.haggles && c.haggle; }
    res.json(v);
  });

  const cleanKeeper = (k: any, cur: Keeper = {}): Keeper => {
    if (k === undefined) return cur;
    if (k === null) return {};
    const f = (key: keyof Keeper, max: number) => (k[key] === undefined ? cur[key] : str(k[key], `keeper.${String(key)}`, { max, optional: true })) as string | undefined;
    return { name: f('name', 120), race: f('race', 60), role: f('role', 80), look: f('look', 1000), voice: f('voice', 600), personality: f('personality', 600), secret: f('secret', 2000), pageId: k.pageId === undefined ? cur.pageId ?? null : k.pageId ? str(k.pageId, 'keeper.pageId', { max: 120 }) : null, seed: cur.seed ?? k.seed };
  };
  const checkPage = (res: Response, pid: unknown): string | null => {
    if (pid === undefined || pid === null || pid === '') return null;
    try { return String((d.library.get(W(res), str(pid, 'pageId', { max: 300 }), ctx(res).viewer) as any).id); } catch { throw new HttpError(400, 'Pick a library page of this world'); }
  };

  const checkTown = (res: Response, tid: unknown): string | null => {
    if (tid === undefined || tid === null || tid === '') return null;
    const t = one<M.TownRow>(db, 'SELECT * FROM shop_towns WHERE id = ? AND world_id = ?', str(tid, 'townId', { max: 80 }), W(res));
    if (!t) throw new HttpError(400, 'Pick a town of this world');
    return t.id;
  };

  function writeShop(res: Response, b: any, cur?: ShopRow): string {
    const k = cleanKeeper(b.keeper, cur ? keeperOf(cur) : {});
    if (k.pageId) k.pageId = checkPage(res, k.pageId);
    const v = {
      name: b.name === undefined && cur ? cur.name : str(b.name, 'name', { max: 120 }),
      kind: b.kind === undefined && cur ? cur.kind : oneOf(b.kind ?? 'general', 'kind', SHOP_KINDS),
      description: b.description === undefined && cur ? cur.description : str(b.description, 'description', { max: 2000, optional: true }),
      location: b.locationPageId === undefined && cur ? cur.location_page_id : checkPage(res, b.locationPageId),
      markup: b.markupPct === undefined && cur ? cur.markup_pct : int(b.markupPct ?? 0, 'markupPct', { min: -90, max: 1000 })!,
      haggle: b.haggle === undefined && cur ? cur.haggle : str(b.haggle, 'haggle', { max: 1000, optional: true }),
      gmNotes: b.gmNotes === undefined && cur ? cur.gm_notes : str(b.gmNotes, 'gmNotes', { max: 4000, optional: true }),
      status: b.status === undefined && cur ? cur.status : oneOf(b.status ?? 'hidden', 'status', STATUSES),
      rule: b.restock?.rule === undefined && cur ? cur.restock_rule : oneOf(b.restock?.rule ?? 'manual', 'restock.rule', RESTOCK_RULES),
      days: b.restock?.days === undefined && cur ? cur.restock_days : int(b.restock?.days ?? 7, 'restock.days', { min: 1, max: 3650 })!,
      sellPct: b.sellPct === undefined ? cur?.sell_pct ?? null : b.sellPct === null || b.sellPct === '' ? null : int(b.sellPct, 'sellPct', { min: 0, max: 100 }),
      town: b.townId === undefined ? cur?.town_id ?? null : checkTown(res, b.townId),
      gold: b.goldCp === undefined ? cur?.gold_cp ?? null : b.goldCp === null || b.goldCp === '' ? null : int(b.goldCp, 'goldCp', { min: 0, max: 10_000_000_000 }),
      barter: b.barterPct === undefined ? cur?.barter_pct ?? 10 : int(b.barterPct, 'barterPct', { min: 0, max: 90 })!,
      entry: b.entry === undefined ? cur?.entry ?? '{}' : JSON.stringify(E.cleanEntry(b.entry)),
      hours: b.hours === undefined ? cur?.hours ?? '{}' : JSON.stringify(cleanHours(b.hours)),
      here: b.hereStatus === undefined ? cur?.here_status ?? 'open' : oneOf(b.hereStatus, 'hereStatus', H.HERE_STATUSES),
    };
    const t = now();
    if (cur) {
      run(db, 'UPDATE shops SET name = ?, kind = ?, description = ?, keeper = ?, location_page_id = ?, markup_pct = ?, haggle = ?, gm_notes = ?, status = ?, restock_rule = ?, restock_days = ?, sell_pct = ?, town_id = ?, gold_cp = ?, barter_pct = ?, here_status = ?, entry = ?, hours = ?, updated_at = ? WHERE id = ?',
        v.name, v.kind, v.description, JSON.stringify(k), v.location, v.markup, v.haggle, v.gmNotes, v.status, v.rule, v.days, v.sellPct, v.town, v.gold, v.barter, v.here, v.entry, v.hours, t, cur.id);
      return cur.id;
    }
    const sid = newId('shp_');
    run(db, 'INSERT INTO shops (id, world_id, name, kind, description, keeper, location_page_id, markup_pct, haggle, gm_notes, status, restock_rule, restock_days, sell_pct, town_id, gold_cp, barter_pct, here_status, entry, hours, gen, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      sid, W(res), v.name, v.kind, v.description, JSON.stringify(k), v.location, v.markup, v.haggle, v.gmNotes, v.status, v.rule, v.days, v.sellPct, v.town, v.gold, v.barter, v.here, v.entry, v.hours, JSON.stringify(b.gen && typeof b.gen === 'object' ? b.gen : {}), t, t);
    return sid;
  }

  const addStock = (sid: string, worldId: string, lines: any[]) => {
    const maxSort = one<any>(db, 'SELECT COALESCE(MAX(sort), 0) AS n FROM shop_stock WHERE shop_id = ?', sid)!.n as number;
    let n = maxSort;
    const added: string[] = [];
    for (const [i, l] of lines.entries()) {
      const iid = str(l?.itemId, `stock[${i}].itemId`, { max: 80 });
      if (!one(db, 'SELECT 1 FROM shop_items WHERE id = ? AND world_id = ?', iid, worldId)) throw new HttpError(400, `stock[${i}]: no such item in the item database`);
      const qty = l.qty === null || l.qty === undefined || l.qty === '' || l.unlimited === true ? null : int(l.qty, `stock[${i}].qty`, { min: 0, max: 1_000_000 });
      const price = l.priceCp === null || l.priceCp === undefined || l.priceCp === '' ? null : int(l.priceCp, `stock[${i}].priceCp`, { min: 0, max: 10_000_000_000 });
      const ex = one<StockRow>(db, 'SELECT * FROM shop_stock WHERE shop_id = ? AND item_id = ?', sid, iid);
      if (ex) {
        // Stocking an item the shop already has adds to the line.
        run(db, 'UPDATE shop_stock SET qty = CASE WHEN qty IS NULL OR ? IS NULL THEN NULL ELSE qty + ? END, base_qty = CASE WHEN base_qty IS NULL OR ? IS NULL THEN NULL ELSE base_qty + ? END, price_cp = COALESCE(?, price_cp) WHERE id = ?', qty, qty, qty, qty, price, ex.id);
        added.push(ex.id);
        continue;
      }
      const stid = newId('stk_');
      run(db, 'INSERT INTO shop_stock (id, shop_id, world_id, item_id, price_cp, qty, base_qty, hidden, gm_note, sort) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        stid, sid, worldId, iid, price, qty, qty, l.hidden === true ? 1 : 0, str(l.gmNote, `stock[${i}].gmNote`, { max: 1000, optional: true }), ++n);
      added.push(stid);
    }
    return added;
  };

  r.post('/shops', requireGM, (req, res) => {
    const b = req.body ?? {};
    let sid = '';
    tx(db, () => {
      sid = writeShop(res, b);
      if (Array.isArray(b.stock)) addStock(sid, W(res), b.stock.slice(0, 500));
    });
    const s = one<ShopRow>(db, 'SELECT * FROM shops WHERE id = ?', sid)!;
    audit(db, W(res), me(res), 'shop.create', `${s.name} (${s.status})`);
    shopEvent(W(res), s);
    res.status(201).json(gmShop(d, db, s, ctx(res).viewer));
  });

  r.patch('/shops/:sid', requireGM, (req, res) => {
    const cur = shopFor(res, String(req.params.sid));
    tx(db, () => writeShop(res, req.body ?? {}, cur));
    const s = one<ShopRow>(db, 'SELECT * FROM shops WHERE id = ?', cur.id)!;
    audit(db, W(res), me(res), 'shop.edit', s.name);
    shopEvent(W(res), s, playerVisible(cur));
    res.json(gmShop(d, db, s, ctx(res).viewer));
  });

  // Open, close or hide, live.
  r.post('/shops/:sid/status', requireGM, (req, res) => {
    const cur = shopFor(res, String(req.params.sid));
    const status = oneOf(req.body?.status, 'status', STATUSES);
    run(db, 'UPDATE shops SET status = ?, updated_at = ? WHERE id = ?', status, now(), cur.id);
    audit(db, W(res), me(res), 'shop.status', `${cur.name}: ${status}`);
    const s = one<ShopRow>(db, 'SELECT * FROM shops WHERE id = ?', cur.id)!;
    shopEvent(W(res), s, playerVisible(cur));
    res.json(gmShop(d, db, s, ctx(res).viewer));
  });

  r.delete('/shops/:sid', requireGM, (req, res) => {
    const cur = shopFor(res, String(req.params.sid));
    if (one(db, `SELECT 1 FROM shop_orders WHERE shop_id = ? AND status = 'pending'`, cur.id)) throw new HttpError(409, 'This shop has purchases waiting for you: decide them first');
    run(db, 'DELETE FROM shops WHERE id = ?', cur.id);
    audit(db, W(res), me(res), 'shop.delete', cur.name);
    shopEvent(W(res), { id: cur.id, status: 'hidden' }, playerVisible(cur));
    res.json({ ok: true });
  });

  r.post('/shops/:sid/stock', requireGM, (req, res) => {
    const s = shopFor(res, String(req.params.sid));
    const lines = Array.isArray(req.body?.items) ? req.body.items : [req.body];
    if (lines.length > 500) throw new HttpError(400, 'At most 500 lines at once');
    const added = tx(db, () => addStock(s.id, W(res), lines));
    run(db, 'UPDATE shops SET updated_at = ? WHERE id = ?', now(), s.id);
    audit(db, W(res), me(res), 'shop.stock', `${s.name}: ${added.length} line(s)`);
    shopEvent(W(res), s);
    res.status(201).json(gmShop(d, db, one<ShopRow>(db, 'SELECT * FROM shops WHERE id = ?', s.id)!, ctx(res).viewer));
  });

  r.patch('/shops/:sid/stock/:stid', requireGM, (req, res) => {
    const s = shopFor(res, String(req.params.sid));
    const st = one<StockRow>(db, 'SELECT * FROM shop_stock WHERE id = ? AND shop_id = ?', String(req.params.stid), s.id);
    if (!st) throw new HttpError(404, 'Stock line not found');
    const b = req.body ?? {};
    const qty = b.qty === undefined ? st.qty : b.qty === null || b.qty === '' ? null : int(b.qty, 'qty', { min: 0, max: 1_000_000 });
    const base = b.baseQty === undefined ? (b.qty === undefined ? st.base_qty : qty) : b.baseQty === null || b.baseQty === '' ? null : int(b.baseQty, 'baseQty', { min: 0, max: 1_000_000 });
    const price = b.priceCp === undefined ? st.price_cp : b.priceCp === null || b.priceCp === '' ? null : int(b.priceCp, 'priceCp', { min: 0, max: 10_000_000_000 });
    const hidden = b.hidden === undefined ? st.hidden : b.hidden === true ? 1 : 0;
    const note = b.gmNote === undefined ? st.gm_note : str(b.gmNote, 'gmNote', { max: 1000, optional: true });
    run(db, 'UPDATE shop_stock SET qty = ?, base_qty = ?, price_cp = ?, hidden = ?, gm_note = ? WHERE id = ?', qty, base, price, hidden, note, st.id);
    run(db, 'UPDATE shops SET updated_at = ? WHERE id = ?', now(), s.id);
    audit(db, W(res), me(res), 'shop.stock.edit', `${s.name}: ${st.id}`);
    shopEvent(W(res), s);
    res.json(gmShop(d, db, one<ShopRow>(db, 'SELECT * FROM shops WHERE id = ?', s.id)!, ctx(res).viewer));
  });

  r.delete('/shops/:sid/stock/:stid', requireGM, (req, res) => {
    const s = shopFor(res, String(req.params.sid));
    if (!run(db, 'DELETE FROM shop_stock WHERE id = ? AND shop_id = ?', String(req.params.stid), s.id)) throw new HttpError(404, 'Stock line not found');
    audit(db, W(res), me(res), 'shop.stock.remove', s.name);
    shopEvent(W(res), s);
    res.json(gmShop(d, db, one<ShopRow>(db, 'SELECT * FROM shops WHERE id = ?', s.id)!, ctx(res).viewer));
  });

  r.post('/shops/:sid/restock', requireGM, (req, res) => {
    const s = shopFor(res, String(req.params.sid));
    restock(db, s.id);
    audit(db, W(res), me(res), 'shop.restock', s.name);
    shopEvent(W(res), s);
    res.json(gmShop(d, db, one<ShopRow>(db, 'SELECT * FROM shops WHERE id = ?', s.id)!, ctx(res).viewer));
  });

  // ---- the generator ----
  const draftStock = (dr: ShopDraft) => dr.stock.map((l) => ({ itemId: l.itemId, qty: l.qty, hidden: l.hidden }));
  /** { kind, size, level, theme, seed, count, name, enrich, guide, save, status } -> a draft, or with save the new shop. */
  r.post('/generate', requireGM, async (req, res) => {
    const b = req.body ?? {};
    // A shop template (Shops → Templates) gives its kind, its guide and the items it always stocks; the GM's guide adds to it.
    const tpl = b.templateId ? getTemplate(db, W(res), str(b.templateId, 'templateId', { max: 80 })) : null;
    if (b.templateId && (!tpl || tpl.kind !== 'shop')) throw new HttpError(400, 'Pick a shop template of this world');
    const tsp: any = tpl?.spec ?? {};
    const guide = [tpl ? guideOf(tsp) : '', typeof b.guide === 'string' ? b.guide.slice(0, 8000) : ''].filter(Boolean).join('\n') || undefined;
    const kind = b.kind ?? (tpl ? shopKindFor(String(tsp.shopType ?? '')) : undefined);
    const stock = Array.isArray(b.stock) ? b.stock.slice(0, 30).map(String) : Array.isArray(tsp.stock) ? tsp.stock : undefined;
    const townId = checkTown(res, b.townId);
    const town = townId ? one<M.TownRow>(db, 'SELECT * FROM shop_towns WHERE id = ?', townId)! : null;
    const draft = await guard(() => generateShop(d, W(res), { kind, stock, size: b.size ?? town?.size, level: b.level, theme: b.theme, seed: b.seed, count: b.count, name: b.name, enrich: b.enrich === true, flavour: b.flavour, townPct: liveTownPct(db, W(res), town) }, guide));
    if (tpl) (draft as any).template = { id: tpl.id, name: tpl.name };
    if (b.save !== true) return res.json({ draft });
    let sid = '';
    tx(db, () => {
      sid = writeShop(res, { name: draft.name, kind: draft.kind, description: draft.description, keeper: draft.keeper, markupPct: draft.markupPct, haggle: draft.haggle, gmNotes: draft.gmNotes, status: b.status ?? 'hidden', locationPageId: b.locationPageId ?? town?.location_page_id ?? undefined, townId, goldCp: draft.goldCp, barterPct: draft.barterPct, gen: { seed: draft.seed, size: draft.size, level: draft.level, theme: draft.theme, ...(tpl ? { templateId: tpl.id } : {}) }, hereStatus: b.hereStatus });
      addStock(sid, W(res), draftStock(draft));
    });
    const s = one<ShopRow>(db, 'SELECT * FROM shops WHERE id = ?', sid)!;
    audit(db, W(res), me(res), 'shop.generate', `${s.name} (${draft.kind}, ${draft.size}, level ${draft.level})`);
    shopEvent(W(res), s);
    res.status(201).json({ draft, shop: gmShop(d, db, s, ctx(res).viewer) });
  });

  /**
   * Set up a whole location in one go: { townId } or { name, size?, pricePct?, description? }, kinds: ['general', ...], level?, here? }.
   * One stocked shop with a keeper per kind, all in that location. They open when the party arrives; with `here` the
   * party is there now, so they open at once.
   */
  r.post('/setup', requireGM, async (req, res) => {
    const b = req.body ?? {};
    if (!Array.isArray(b.kinds) || !b.kinds.length) throw new HttpError(400, 'Pick at least one kind of shop');
    if (b.kinds.length > 24) throw new HttpError(400, 'At most 24 shops at a time');
    const kinds = b.kinds.map((k: unknown, i: number) => oneOf(k, `kinds[${i}]`, SHOP_KINDS));
    const cur = b.townId ? townFor(res, str(b.townId, 'townId', { max: 80 })) : null;
    if (!cur && H.findTown(db, W(res), { name: str(b.name, 'name', { max: 120 }) })) throw new HttpError(409, 'There is already a location with that name: pick it from the list');
    const size = cur?.size ?? oneOf(b.size ?? 'town', 'size', SIZES);
    const townPct = cur ? liveTownPct(db, W(res), cur) : int(b.pricePct ?? 0, 'pricePct', { min: -90, max: 500 })!;
    const used = new Set(all<{ name: string }>(db, 'SELECT name FROM shops WHERE world_id = ?', W(res)).map((x) => x.name.toLowerCase()));
    const drafts: ShopDraft[] = [];
    for (const kind of kinds) {
      let dr = await guard(() => generateShop(d, W(res), { kind, size, level: b.level, townPct }));
      for (let i = 0; i < 8 && used.has(dr.name.toLowerCase()); i++) dr = await guard(() => generateShop(d, W(res), { kind, size, level: b.level, townPct }));
      used.add(dr.name.toLowerCase());
      drafts.push(dr);
    }
    let townId = cur?.id ?? '';
    const made: string[] = [];
    tx(db, () => {
      if (!cur) townId = writeTown(res, { ...b, size });
      const page = townFor(res, townId).location_page_id ?? undefined;
      const open = b.here !== true && H.partyTown(db, W(res))?.id === townId;
      for (const dr of drafts) {
        const sid = writeShop(res, { name: dr.name, kind: dr.kind, description: dr.description, keeper: dr.keeper, markupPct: dr.markupPct, haggle: dr.haggle, gmNotes: dr.gmNotes, status: open ? 'open' : 'hidden', locationPageId: page, townId, goldCp: dr.goldCp, barterPct: dr.barterPct, gen: { seed: dr.seed, size: dr.size, level: dr.level, theme: dr.theme } });
        addStock(sid, W(res), draftStock(dr));
        made.push(sid);
      }
    });
    if (b.here === true) H.setPartyTown(d, W(res), townId, { by: me(res), via: 'gm' });
    const t = townFor(res, townId);
    audit(db, W(res), me(res), 'shop.setup', `${t.name}: ${made.length} shops`);
    townShopsChanged(W(res), townId);
    d.hub.emit(W(res), 'shop-towns', {}, (v) => v.role === 'gm');
    res.status(201).json({ town: townOut(t), here: H.partyTown(db, W(res))?.id === townId, shops: made.map((sid) => { const s = one<ShopRow>(db, 'SELECT * FROM shops WHERE id = ?', sid)!; return { id: s.id, name: s.name, kind: s.kind, status: s.status }; }) });
  });

  // A new shopkeeper for a shop (the NPC generator), or a free-standing one with no shop: { kind, seed, race, gender, save: page? }.
  r.post('/keeper', requireGM, async (req, res) => {
    const b = req.body ?? {};
    const k = await generateKeeper(d, W(res), { kind: b.kind, seed: b.seed, race: b.race, gender: b.gender });
    if (b.shopId) {
      const s = shopFor(res, str(b.shopId, 'shopId', { max: 80 }));
      const old = keeperOf(s);
      const next = { ...k, pageId: old.pageId ?? null };
      run(db, 'UPDATE shops SET keeper = ?, updated_at = ? WHERE id = ?', JSON.stringify(next), now(), s.id);
      audit(db, W(res), me(res), 'shop.keeper', `${s.name}: ${k.name}`);
      shopEvent(W(res), s);
      const page = b.savePage === true ? keeperPage(res, s.id) : null;
      return res.status(201).json({ keeper: page ? { ...next, pageId: page.id } : next, page, shop: gmShop(d, db, one<ShopRow>(db, 'SELECT * FROM shops WHERE id = ?', s.id)!, ctx(res).viewer) });
    }
    res.status(201).json({ keeper: k });
  });

  /** The shopkeeper as a GM-level library page (look and voice in the open, the secret in a secret callout); links it. */
  function keeperPage(res: Response, sid: string) {
    const s = one<ShopRow>(db, 'SELECT * FROM shops WHERE id = ?', sid)!;
    const k = keeperOf(s);
    if (!k.name) throw new HttpError(400, 'This shop has no shopkeeper yet');
    const md = [`# ${k.name}`, '', `*${[k.role, k.race].filter(Boolean).join(', ')} at ${s.name}*`, '', '## Look', '', k.look ?? '', '', '## Voice and manner', '', k.voice ?? '', '', '## Personality', '', k.personality ?? '', '',
      ...(k.secret ? ['> [!secret] Secret', ...k.secret.split('\n').map((l) => `> ${l}`), ''] : [])].join('\n');
    const clean = (x: string) => x.replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) || 'Shopkeeper';
    let p = `Generated/NPCs/${clean(k.name)}.md`;
    if (k.pageId) { try { p = String((d.library.get(W(res), k.pageId, ctx(res).viewer) as any).path); } catch { /* gone: a new page */ } }
    const page: any = d.library.save(W(res), { path: p, title: k.name, body: md, frontmatter: { title: k.name, kind: 'npc', tags: ['generated', 'gen-npc', 'shopkeeper'], visibility: 'gm' }, visibility: 'gm' }, me(res));
    run(db, 'UPDATE shops SET keeper = ?, updated_at = ? WHERE id = ?', JSON.stringify({ ...k, pageId: page.id }), now(), s.id);
    audit(db, W(res), me(res), 'shop.keeper.page', `${s.name}: ${page.path}`);
    return { id: String(page.id), path: String(page.path), title: String(page.title) };
  }
  r.post('/shops/:sid/keeper-page', requireGM, (req, res) => {
    const s = shopFor(res, String(req.params.sid));
    const page = keeperPage(res, s.id);
    res.status(201).json({ page, shop: gmShop(d, db, one<ShopRow>(db, 'SELECT * FROM shops WHERE id = ?', s.id)!, ctx(res).viewer) });
  });

  // The shop's stock as a stage card (what players would see of it), staged or shown on the players' TV.
  r.post('/shops/:sid/stage', requireGM, async (req, res) => {
    const s = shopFor(res, String(req.params.sid));
    const v = playerShop(d, db, { ...s, status: 'open' }, { accountId: '', role: 'player' })!;
    const c = cfg(res);
    const lines = (v.stock as any[]).map((l) => `- **${l.name}**${l.rarity !== 'mundane' ? ` (${l.rarity})` : ''}: ${l.priceCp === null ? 'ask' : priceText(l.priceCp, c.coins)}${l.unlimited ? '' : l.qty === 0 ? ', sold out' : `, ${l.qty} left`}`);
    const text = [v.keeper ? `${v.keeper.name}, ${v.keeper.role || 'shopkeeper'}. ${v.keeper.look}` : '', v.description, '', ...lines].filter((x, i) => x || i === 2).join('\n').trim();
    const hit = firstLeak(makeCtx(d, W(res), false, {}), text);
    if (hit) throw new HttpError(409, 'Not sent: the text repeats words from GM-only notes.');
    const card = await selfCall(req, W(res), 'POST', '/stage/cards', { kind: 'text', title: `${s.name} (${KIND_LABEL[s.kind as keyof typeof KIND_LABEL] ?? s.kind})`, text: text || 'Nothing on the shelves.', show: req.body?.show === true });
    audit(db, W(res), me(res), 'shop.stage', s.name);
    res.status(201).json({ ok: true, cardId: card.id, shown: req.body?.show === true });
  });

  // ================= buying and selling =================

  r.get('/pay-options', (_req, res) => {
    const c = cfg(res);
    const w = W(res);
    res.json({
      self: { cp: balance(db, w, me(res)), available: spendable(db, w, me(res)) },
      party: { cp: c.partyPurse ? balance(db, w, 'party') : null, available: c.partyPurse ? spendable(db, w, 'party') : null, allowed: c.partyPay, reason: !c.partyPurse ? 'The party pouch is off in this world.' : !c.partyPay ? 'Your GM has turned off paying shops from the party pouch.' : null },
      default: 'self',
    });
  });

  /** Put bought things in an inventory: onto a line of the same name, else a new line. Never copies any GM note. */
  function deliver(w: string, owner: string, it: I.ItemRow, qty: number, by: string): { id: string; name: string; qty: number } {
    const ex = one<any>(db, `SELECT id, qty FROM items WHERE world_id = ? AND owner = ? AND name = ? AND status = 'approved' AND gm_note = '' AND image IS NULL LIMIT 1`, w, owner, it.name);
    if (ex) {
      run(db, 'UPDATE items SET qty = qty + ?, updated_at = ?, updated_by = ? WHERE id = ?', qty, now(), by, ex.id);
      return { id: ex.id, name: it.name, qty: ex.qty + qty };
    }
    const iid = newId('itm_');
    const note = [it.rarity !== 'mundane' ? it.rarity : '', it.type !== 'other' ? it.type : '', it.attunement ? 'requires attunement' : ''].filter(Boolean).join(', ');
    run(db, `INSERT INTO items (id, world_id, owner, name, qty, weight, note, gm_note, link, image, updated_at, updated_by, status) VALUES (?, ?, ?, ?, ?, ?, ?, '', NULL, NULL, ?, ?, 'approved')`, iid, w, owner, it.name, qty, it.weight, note.slice(0, 500), now(), by);
    return { id: iid, name: it.name, qty };
  }

  /** A purchase went through: the keeper's purse grows and they remember the buyer more kindly. */
  function paid(shopId: string, buyer: string, total: number) {
    const s = one<ShopRow>(db, 'SELECT * FROM shops WHERE id = ?', shopId);
    if (!s) return;
    if (s.gold_cp !== null && s.gold_cp !== undefined) run(db, 'UPDATE shops SET gold_cp = gold_cp + ? WHERE id = ?', total, s.id);
    M.rememberPurchase(db, s, buyer, total);
  }

  r.post('/shops/:sid/buy', (req, res) => {
    const w = W(res);
    const s = shopFor(res, String(req.params.sid));
    if (!isGM(res) && !E.isIn(db, s, me(res))) throw new HttpError(403, 'You are not inside this shop yet');
    if (s.status !== 'open') throw new HttpError(409, 'This shop is closed');
    if (!isGM(res) && afterHours(db, s)) throw new HttpError(409, afterHours(db, s)!);
    const b = req.body ?? {};
    const qty = int(b.qty ?? 1, 'qty', { min: 1, max: 1000 })!;
    const to = b.to === 'party' ? 'party' : 'me';
    const c = cfg(res);
    const buyer = me(res);
    let from: 'self' | 'party';
    if (b.from === 'party') {
      if (!c.partyPurse) throw new HttpError(400, 'The party pouch is off in this world, so it cannot pay');
      if (!c.partyPay) throw new HttpError(403, 'Your GM has turned off paying shops from the party pouch. Pay from your own coin.');
      from = 'party';
    } else if (b.from === undefined || b.from === null || b.from === '' || b.from === 'self' || b.from === 'me') from = 'self';
    else throw new HttpError(400, 'from must be "self" (your own coin) or "party" (the party pouch)');
    const payer = from === 'party' ? 'party' : buyer;
    const owner = to === 'party' ? 'party' : buyer;
    const stid = str(b.stockId, 'stockId', { max: 80 });
    let out: { order: any; delivered: { id: string; name: string; qty: number } | null; total: number; ledgerId: string | null; note: string };
    // One transaction: the line, the price, the purse and the item are read and written together, so two buyers can never both get the last one.
    out = tx(db, () => {
      const st = one<StockRow>(db, 'SELECT * FROM shop_stock WHERE id = ? AND shop_id = ?', stid, s.id);
      if (!st || (st.hidden && !isGM(res))) throw new HttpError(404, 'That is not for sale here');
      const it = one<I.ItemRow>(db, 'SELECT * FROM shop_items WHERE id = ?', st.item_id)!;
      const list = unitPrice(s, st, it, townPctOf(db, s));
      if (list === null) throw new HttpError(409, `${it.name} has no price: ask the shopkeeper (the GM)`);
      if (st.qty !== null && st.qty < qty) throw new HttpError(409, st.qty === 0 ? `${it.name} is sold out` : `Only ${st.qty} ${it.name} left`);
      // This buyer's price: their reputation with the keeper, and their best deal on this line (used up by this purchase).
      M.settleDeals(db, w);
      const deal = isGM(res) ? null : M.bestDeal(db, s.id, buyer, st.id);
      const repPct = isGM(res) ? 0 : M.repDiscount(M.repOf(db, s.id, buyer)?.rep ?? 0, c.repEffect);
      const unit = M.personalPrice(list, repPct, deal?.pct ?? 0);
      const total = unit * qty;
      // The price the buyer's screen showed (optional): never charge more than they agreed to.
      const seen = b.expectCp === undefined || b.expectCp === null ? null : int(b.expectCp, 'expectCp', { min: 0, max: 1_000_000_000_000 })!;
      if (seen !== null && total > seen) throw new HttpError(409, `The price just changed: this costs ${money(total)} now. Check it and buy again.`);
      if (total > 0) {
        const have = spendable(db, w, payer);
        if (have < total) throw new HttpError(402, `Not enough coin: this costs ${money(total)} and ${payer === 'party' ? 'the party pouch has' : 'you have'} ${money(Math.max(0, have))}${payer === 'party' ? '. Someone may have spent from it; pick again.' : ''}`);
      }
      const who = names(db, w)[buyer] ?? 'Someone';
      // The party log never names what was bought.
      const note = (from === 'party' ? `Shop purchase (paid by ${who} from the party pouch)` : `Shop: ${it.name}${qty > 1 ? ` x${qty}` : ''} at ${s.name}`).slice(0, 200);
      let ledgerId: string | null = null;
      if (total > 0) {
        ledgerId = newId('led_');
        run(db, 'INSERT INTO ledger (id, world_id, owner, amount_cp, note, by_id, at, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', ledgerId, w, payer, -total, note, buyer, now(), c.approval ? 'pending' : 'approved');
      }
      if (st.qty !== null && run(db, 'UPDATE shop_stock SET qty = qty - ? WHERE id = ? AND qty >= ?', qty, st.id, qty) !== 1) throw new HttpError(409, `${it.name} just sold out`);
      const oid = newId('sho_');
      const status = c.approval ? 'pending' : 'approved';
      run(db, `INSERT INTO shop_orders (id, world_id, shop_id, stock_id, item_id, kind, account_id, payer, dest, qty, unit_cp, total_cp, ledger_id, item_name, status, created_at, decided_at, deal_id, list_cp) VALUES (?, ?, ?, ?, ?, 'buy', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        oid, w, s.id, st.id, it.id, buyer, payer, owner, qty, unit, total, ledgerId, it.name, status, now(), c.approval ? null : now(), deal?.id ?? null, list);
      if (deal) run(db, `UPDATE shop_deals SET status = 'used', order_id = ? WHERE id = ?`, oid, deal.id);
      if (!c.approval) paid(s.id, isGM(res) ? '' : buyer, total);
      const delivered = c.approval ? null : deliver(w, owner, it, qty, buyer);
      if (delivered) run(db, 'UPDATE shop_orders SET inv_item_id = ? WHERE id = ?', delivered.id, oid);
      return { order: one<any>(db, 'SELECT * FROM shop_orders WHERE id = ?', oid), delivered, total, ledgerId, note };
    });
    audit(db, w, buyer, c.approval ? 'shop.buy.request' : 'shop.buy', `${s.name}: ${out.order.item_name} x${qty} for ${out.total} from ${payer === 'party' ? 'party' : 'self'}`);
    if (out.ledgerId) coinChanged(w, payer, buyer, out.note);
    if (out.delivered) itemChanged(w, owner, out.delivered);
    shopEvent(w, s);
    orderEvent(w, out.order);
    if (c.approval) d.hub.emit(w, 'approval', { id: out.order.id, kind: 'shop', status: 'pending' }, gmAnd(buyer));
    res.status(c.approval ? 202 : 201).json({ order: orderOut(res, out.order), pending: c.approval, item: out.delivered });
  });

  // Sell back: a request at the shop's (or the world's) percentage of the item's price; the GM approves.
  r.post('/shops/:sid/sell', (req, res) => {
    const w = W(res);
    const c = cfg(res);
    if (!c.sellBack) throw new HttpError(403, 'Selling to shops is off in this world');
    const s = shopFor(res, String(req.params.sid));
    if (!isGM(res) && !E.isIn(db, s, me(res))) throw new HttpError(403, 'You are not inside this shop yet');
    if (s.status !== 'open') throw new HttpError(409, 'This shop is closed');
    if (!isGM(res) && afterHours(db, s)) throw new HttpError(409, afterHours(db, s)!);
    const b = req.body ?? {};
    const qty = int(b.qty ?? 1, 'qty', { min: 1, max: 1_000_000 })!;
    const inv = one<any>(db, `SELECT * FROM items WHERE id = ? AND world_id = ? AND status = 'approved'`, str(b.itemId, 'itemId', { max: 80 }), w);
    if (!inv || (inv.owner !== me(res) && inv.owner !== 'party')) throw new HttpError(404, 'Item not found');
    if (inv.qty < qty) throw new HttpError(409, `You have only ${inv.qty}`);
    if (one(db, `SELECT 1 FROM shop_orders WHERE inv_item_id = ? AND kind = 'sell' AND status = 'pending'`, inv.id)) throw new HttpError(409, 'That item is already offered for sale');
    const known = one<I.ItemRow>(db, 'SELECT * FROM shop_items WHERE world_id = ? AND name_key = ?', w, I.nameKey(inv.name));
    const pct = sellPctFor(res, s);
    // What it would cost here: this shop's own line when it stocks the item, else the item at the shop's prices.
    const line = known ? one<StockRow>(db, 'SELECT * FROM shop_stock WHERE shop_id = ? AND item_id = ? AND hidden = 0', s.id, known.id) : null;
    const usual = known?.cost_cp !== null && known?.cost_cp !== undefined ? worldUsual(db, w, known.cost_cp) : null;
    const unit = usual !== null ? M.sellUnit(usual, unitPrice(s, { price_cp: line?.price_cp ?? null }, known!, townPctOf(db, s)) ?? usual, pct) : 0;
    // { quote: true }: what the keeper would offer, before the player decides. Nothing is saved. A player hears a
    // figure only for what is on this shop's shelves: for anything else the keeper names a price after they agree, so
    // a quote can't be used to read the item database or, by asking over and over, the keeper's purse.
    if (b.quote === true && !isGM(res) && !line) return res.json({ quote: true, known: false, pct, unitCp: 0, totalCp: 0, afford: true });
    if (b.quote === true) {
      const broke = s.gold_cp !== null && s.gold_cp !== undefined && s.gold_cp < unit * qty;
      return res.json({ quote: true, known: usual !== null, pct, unitCp: unit, totalCp: unit * qty, afford: !broke });
    }
    if (s.gold_cp !== null && s.gold_cp !== undefined && s.gold_cp < unit * qty) throw new HttpError(409, `${keeperOf(s).name || 'The keeper'} cannot afford that right now`);
    const oid = newId('sho_');
    run(db, `INSERT INTO shop_orders (id, world_id, shop_id, item_id, kind, account_id, payer, dest, qty, unit_cp, total_cp, inv_item_id, item_name, status, note, created_at) VALUES (?, ?, ?, ?, 'sell', ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      oid, w, s.id, known?.id ?? null, me(res), inv.owner, inv.owner, qty, unit, unit * qty, inv.id, inv.name, str(b.note, 'note', { max: 300, optional: true }), now());
    const o = one<any>(db, 'SELECT * FROM shop_orders WHERE id = ?', oid)!;
    audit(db, w, me(res), 'shop.sell.request', `${s.name}: ${inv.name} x${qty}`);
    orderEvent(w, o);
    d.hub.emit(w, 'approval', { id: oid, kind: 'shop', status: 'pending' }, gmAnd(me(res)));
    res.status(202).json({ order: orderOut(res, o), pending: true });
  });

  const orderOut = (res: Response, o: any) => {
    const nm = names(db, o.world_id);
    const shop = one<any>(db, 'SELECT name, status FROM shops WHERE id = ?', o.shop_id);
    return {
      id: o.id, kind: o.kind, shopId: o.shop_id, shopName: shop && (isGM(res) || playerVisible(shop)) ? shop.name : 'A shop', itemName: o.item_name, qty: o.qty, unitCp: o.unit_cp, totalCp: o.total_cp,
      from: o.kind === 'buy' ? (o.payer === 'party' ? 'party' : 'self') : null, to: o.dest === 'party' ? 'party' : 'me', status: o.status, by: o.account_id, byName: nm[o.account_id] ?? 'Someone', at: o.created_at, decidedAt: o.decided_at,
    };
  };

  r.get('/orders', (req, res) => {
    const w = W(res);
    const status = String(req.query.status ?? '');
    const rows = isGM(res)
      ? all<any>(db, `SELECT * FROM shop_orders WHERE world_id = ? ${status ? 'AND status = ?' : ''} ORDER BY created_at DESC LIMIT 200`, ...(status ? [w, status] : [w]))
      : all<any>(db, `SELECT * FROM shop_orders WHERE world_id = ? AND account_id = ? ORDER BY created_at DESC LIMIT 100`, w, me(res));
    res.json({ orders: rows.map((o) => orderOut(res, o)), pending: isGM(res) ? one<any>(db, `SELECT count(*) AS n FROM shop_orders WHERE world_id = ? AND status = 'pending'`, w)!.n : rows.filter((o) => o.status === 'pending').length });
  });

  /** Undo a pending purchase: the held coin is released and the stock comes back. */
  function release(o: any, status: 'rejected' | 'cancelled', by: string) {
    tx(db, () => {
      if (o.ledger_id) run(db, `UPDATE ledger SET status = 'rejected', decided_by = ?, decided_at = ? WHERE id = ? AND status = 'pending'`, by, now(), o.ledger_id);
      if (o.kind === 'buy' && o.stock_id) run(db, 'UPDATE shop_stock SET qty = qty + ? WHERE id = ? AND qty IS NOT NULL', o.qty, o.stock_id);
      // A deal used on a purchase that did not happen can be used again (until it expires).
      if (o.deal_id) run(db, `UPDATE shop_deals SET status = 'active', order_id = NULL WHERE id = ? AND status = 'used'`, o.deal_id);
      run(db, 'UPDATE shop_orders SET status = ?, decided_at = ?, decided_by = ? WHERE id = ?', status, now(), by, o.id);
    });
  }

  // The GM decides a pending purchase or sale: { action: approve | reject, priceCp? (a sale's total) }.
  r.post('/orders/:oid', requireGM, (req, res) => {
    const w = W(res);
    const o = one<any>(db, `SELECT * FROM shop_orders WHERE id = ? AND world_id = ?`, String(req.params.oid), w);
    if (!o) throw new HttpError(404, 'Order not found');
    if (o.status !== 'pending') throw new HttpError(409, 'This is not waiting for you');
    const action = oneOf(req.body?.action, 'action', ['approve', 'reject'] as const);
    const shop = one<ShopRow>(db, 'SELECT * FROM shops WHERE id = ?', o.shop_id);
    if (action === 'reject') release(o, 'rejected', me(res));
    else if (o.kind === 'buy') {
      const it = o.item_id ? one<I.ItemRow>(db, 'SELECT * FROM shop_items WHERE id = ?', o.item_id) : null;
      tx(db, () => {
        if (o.ledger_id) run(db, `UPDATE ledger SET status = 'approved', decided_by = ?, decided_at = ? WHERE id = ?`, me(res), now(), o.ledger_id);
        const got = deliver(w, o.dest, it ?? ({ name: o.item_name, rarity: 'mundane', type: 'other', attunement: 0, weight: null } as any), o.qty, o.account_id);
        run(db, `UPDATE shop_orders SET status = 'approved', inv_item_id = ?, decided_at = ?, decided_by = ? WHERE id = ?`, got.id, now(), me(res), o.id);
        paid(o.shop_id, o.account_id, o.total_cp);
        o.delivered = got;
      });
      itemChanged(w, o.dest, o.delivered);
    } else {
      const total = req.body?.priceCp !== undefined ? int(req.body.priceCp, 'priceCp', { min: 0, max: 10_000_000_000 })! : o.total_cp;
      tx(db, () => {
        const inv = one<any>(db, `SELECT * FROM items WHERE id = ? AND world_id = ? AND status = 'approved'`, o.inv_item_id, w);
        // Given to someone else since: it is not the seller's to sell any more.
        if (!inv || inv.owner !== o.payer || inv.qty < o.qty) throw new HttpError(409, 'The seller no longer has that item');
        // The keeper pays from their purse (when it is counted).
        const purse = shop ? one<ShopRow>(db, 'SELECT * FROM shops WHERE id = ?', shop.id) : null;
        if (purse && purse.gold_cp !== null && purse.gold_cp !== undefined) {
          if (purse.gold_cp < total) throw new HttpError(409, `${keeperOf(purse).name || 'The keeper'} has only ${money(purse.gold_cp)}: lower the price or top up the purse`);
          run(db, 'UPDATE shops SET gold_cp = gold_cp - ? WHERE id = ?', total, purse.id);
        }
        if (shop) M.remember(db, shop, o.account_id, { sold: total });
        if (inv.qty === o.qty) run(db, 'DELETE FROM items WHERE id = ?', inv.id);
        else run(db, 'UPDATE items SET qty = qty - ?, updated_at = ?, updated_by = ? WHERE id = ?', o.qty, now(), me(res), inv.id);
        if (total > 0) run(db, `INSERT INTO ledger (id, world_id, owner, amount_cp, note, by_id, at, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'approved')`, newId('led_'), w, o.payer, total, (o.payer === 'party' ? 'Shop sale (to the party pouch)' : `Sold ${o.item_name}${o.qty > 1 ? ` x${o.qty}` : ''}`).slice(0, 200), o.account_id, now());
        // What the shop bought goes on its shelves, when the item database knows it.
        if (o.item_id && shop) {
          const st = one<StockRow>(db, 'SELECT * FROM shop_stock WHERE shop_id = ? AND item_id = ?', shop.id, o.item_id);
          if (st) run(db, 'UPDATE shop_stock SET qty = CASE WHEN qty IS NULL THEN NULL ELSE qty + ? END WHERE id = ?', o.qty, st.id);
          else run(db, 'INSERT INTO shop_stock (id, shop_id, world_id, item_id, price_cp, qty, base_qty, hidden, gm_note, sort) VALUES (?, ?, ?, ?, NULL, ?, 0, 0, ?, 9999)', newId('stk_'), shop.id, w, o.item_id, o.qty, 'Bought from the party');
        }
        run(db, `UPDATE shop_orders SET status = 'approved', total_cp = ?, decided_at = ?, decided_by = ? WHERE id = ?`, total, now(), me(res), o.id);
        o.total_cp = total;
      });
      if (total > 0) coinChanged(w, o.payer, o.account_id);
      d.hub.emit(w, 'item-removed', { id: o.inv_item_id }, o.payer === 'party' ? (v) => v.role === 'gm' || v.role === 'player' : gmAnd(o.payer));
    }
    if (o.kind === 'buy' && o.ledger_id) coinChanged(w, o.payer, o.account_id);
    audit(db, w, me(res), `shop.order.${action}`, `${o.kind} ${o.item_name} x${o.qty}`);
    if (shop) shopEvent(w, shop);
    const after = one<any>(db, 'SELECT * FROM shop_orders WHERE id = ?', o.id)!;
    orderEvent(w, after);
    d.hub.emit(w, 'approval', { id: o.id, kind: 'shop', status: after.status }, gmAnd(o.account_id));
    res.json(orderOut(res, after));
  });

  // A player takes back their own pending request.
  r.post('/orders/:oid/cancel', (req, res) => {
    const w = W(res);
    const o = one<any>(db, `SELECT * FROM shop_orders WHERE id = ? AND world_id = ?`, String(req.params.oid), w);
    if (!o || (!isGM(res) && o.account_id !== me(res))) throw new HttpError(404, 'Order not found');
    if (o.status !== 'pending') throw new HttpError(409, 'This is no longer waiting');
    release(o, 'cancelled', me(res));
    if (o.ledger_id) coinChanged(w, o.payer, o.account_id);
    const shop = one<ShopRow>(db, 'SELECT * FROM shops WHERE id = ?', o.shop_id);
    if (shop) shopEvent(w, shop);
    const after = one<any>(db, 'SELECT * FROM shop_orders WHERE id = ?', o.id)!;
    orderEvent(w, after);
    res.json(orderOut(res, after));
  });

  // ================= towns: a price level for every shop in them =================

  // ================= where the party is (a town turns its shops on) =================

  /** Players: the town's public name, description and prices in words. GM: the town id, how it was set and when. */
  r.get('/here', (_req, res) => {
    if (!isGM(res)) return res.json({ here: H.hereForPlayer(db, W(res)) });
    const t = H.partyTown(db, W(res));
    res.json({ here: t ? { townId: t.id, name: t.name, via: t.via, at: t.at } : null });
  });
  /** { townId | pageId | name } moves the party there (its shops open); { townId: null } leaves town. */
  r.post('/here', requireGM, (req, res) => {
    const b = req.body ?? {};
    const leaving = b.townId === null || b.leave === true;
    const t = leaving ? null : H.findTown(db, W(res), { townId: b.townId ? str(b.townId, 'townId', { max: 80 }) : null, pageId: b.pageId ? str(b.pageId, 'pageId', { max: 300 }) : null, name: b.name ? str(b.name, 'name', { max: 120 }) : null });
    if (!leaving && !t) throw new HttpError(404, 'No town matches: pick one of the Locations on the Shops page');
    const out = H.setPartyTown(d, W(res), t?.id ?? null, { by: me(res), via: b.via === 'travel' || b.via === 'session-log' ? b.via : 'gm' });
    res.json({ here: t ? { townId: t.id, name: t.name } : null, left: out.left ? out.left.name : null, opened: out.opened, closed: out.closed, hidden: out.hidden });
  });

  // ================= shop templates (Shops → Templates; stored with the world's other templates) =================

  r.get('/templates', requireGM, (_req, res) => {
    res.json({ templates: listTemplates(db, W(res), 'shop').map((t) => { const sp: any = t.spec; return { id: t.id, name: t.name, description: t.description, enabled: t.enabled, version: t.version, shopType: sp.shopType ?? '', kind: shopKindFor(String(sp.shopType ?? '')) ?? null, stock: sp.stock ?? [], guide: sp.guide ?? '', priceNotes: sp.priceNotes ?? '', blocks: sp.blocks ?? null, updatedAt: t.updatedAt }; }) });
  });
  /** "Describe the shop": a GM's plain sentence -> template blocks to check and edit (no model). { text } */
  r.post('/templates/describe', requireGM, (req, res) => {
    const text = str(req.body?.text, 'text', { max: 2000 });
    seed(res);
    const names = all<{ name: string }>(db, 'SELECT name FROM shop_items WHERE world_id = ?', W(res)).map((x) => x.name);
    res.json({ blocks: blocksFromText(text, names) });
  });
  /** A shop becomes a template: its kind, the items on its shelves, its markup and its feel. { name? } */
  r.post('/shops/:sid/template', requireGM, (req, res) => {
    const s = shopFor(res, String(req.params.sid));
    const lines = stockRows(db, s.id);
    const rank = ['mundane', 'common', 'uncommon', 'rare', 'very rare', 'legendary'];
    const top = lines.reduce((n, l) => Math.max(n, rank.indexOf(l.item.rarity)), 0);
    const blocks = [
      { kind: 'kind', text: s.kind },
      ...lines.slice(0, 30).map((l) => ({ kind: 'item', text: l.item.name })),
      { kind: 'count', text: '', n: Math.max(1, Math.min(60, lines.length)) },
      ...(s.markup_pct ? [{ kind: 'markup', text: '', n: s.markup_pct }] : []),
      top <= 0 ? { kind: 'nomagic', text: '' } : { kind: 'rarity', text: rank[top] },
      ...(s.description ? [{ kind: 'theme', text: s.description.slice(0, 600) }] : []),
      ...(keeperOf(s).personality ? [{ kind: 'keeper', text: String(keeperOf(s).personality).slice(0, 600) }] : []),
    ];
    const name = (typeof req.body?.name === 'string' && req.body.name.trim() ? req.body.name.trim() : `${s.name} (template)`).slice(0, 80);
    const spec = specFromBlocks(blocks);
    const t = createTemplate(db, W(res), cleanTemplate({ kind: 'shop', name, description: `Made from the shop ${s.name}.`, triggers: [], enabled: true, spec }), me(res));
    audit(db, W(res), me(res), 'shop.template', `${s.name} -> ${t.name}`);
    res.status(201).json({ template: { id: t.id, name: t.name } });
  });

  const townOut = (t: M.TownRow) => ({
    id: t.id, name: t.name, size: t.size, pricePct: t.price_pct, livePct: liveTownPct(db, t.world_id, t), prices: priceWord(liveTownPct(db, t.world_id, t)), description: t.description, gmNotes: t.gm_notes, locationPageId: t.location_page_id,
    shops: all<{ id: string; name: string; status: string; hereStatus: string }>(db, 'SELECT id, name, status, here_status AS hereStatus FROM shops WHERE town_id = ? ORDER BY name COLLATE NOCASE', t.id),
    createdAt: t.created_at, updatedAt: t.updated_at,
  });
  const townFor = (res: Response, tid: string) => {
    const t = one<M.TownRow>(db, 'SELECT * FROM shop_towns WHERE id = ? AND world_id = ?', tid, W(res));
    if (!t) throw new HttpError(404, 'Town not found');
    return t;
  };
  /** Every shop in a town changes price at once. */
  const townShopsChanged = (w: string, tid: string) => { for (const s of all<ShopRow>(db, 'SELECT * FROM shops WHERE town_id = ?', tid)) shopEvent(w, s); };

  r.get('/towns', requireGM, (_req, res) => {
    const here = H.partyTown(db, W(res));
    res.json({ towns: all<M.TownRow>(db, 'SELECT * FROM shop_towns WHERE world_id = ? ORDER BY name COLLATE NOCASE', W(res)).map((t) => ({ ...townOut(t), here: here?.id === t.id })), sizes: SIZES, here: here ? { townId: here.id, name: here.name, via: here.via, at: here.at } : null });
  });
  function writeTown(res: Response, b: any, cur?: M.TownRow) {
    const v = {
      name: b.name === undefined && cur ? cur.name : str(b.name, 'name', { max: 120 }),
      size: b.size === undefined && cur ? cur.size : oneOf(b.size ?? 'town', 'size', SIZES),
      pct: b.pricePct === undefined && cur ? cur.price_pct : int(b.pricePct ?? 0, 'pricePct', { min: -90, max: 500 })!,
      description: b.description === undefined && cur ? cur.description : str(b.description, 'description', { max: 2000, optional: true }),
      gmNotes: b.gmNotes === undefined && cur ? cur.gm_notes : str(b.gmNotes, 'gmNotes', { max: 4000, optional: true }),
      page: b.locationPageId === undefined && cur ? cur.location_page_id : checkPage(res, b.locationPageId),
    };
    if (cur) {
      run(db, 'UPDATE shop_towns SET name = ?, size = ?, price_pct = ?, description = ?, gm_notes = ?, location_page_id = ?, updated_at = ? WHERE id = ?', v.name, v.size, v.pct, v.description, v.gmNotes, v.page, now(), cur.id);
      return cur.id;
    }
    const tid = newId('twn_');
    run(db, 'INSERT INTO shop_towns (id, world_id, name, size, price_pct, description, gm_notes, location_page_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', tid, W(res), v.name, v.size, v.pct, v.description, v.gmNotes, v.page, now(), now());
    return tid;
  }
  r.post('/towns', requireGM, (req, res) => {
    const tid = writeTown(res, req.body ?? {});
    // Shops named here move into the new town.
    if (Array.isArray(req.body?.shopIds)) for (const sid of req.body.shopIds.slice(0, 200)) run(db, 'UPDATE shops SET town_id = ? WHERE id = ? AND world_id = ?', tid, String(sid), W(res));
    const t = townFor(res, tid);
    audit(db, W(res), me(res), 'shop.town.create', `${t.name} (${t.price_pct}%)`);
    townShopsChanged(W(res), tid);
    d.hub.emit(W(res), 'shop-towns', {}, (v) => v.role === 'gm');
    res.status(201).json(townOut(t));
  });
  r.patch('/towns/:tid', requireGM, (req, res) => {
    const cur = townFor(res, String(req.params.tid));
    writeTown(res, req.body ?? {}, cur);
    const t = townFor(res, cur.id);
    audit(db, W(res), me(res), 'shop.town.edit', `${t.name} (${t.price_pct}%)`);
    townShopsChanged(W(res), t.id);
    d.hub.emit(W(res), 'shop-towns', {}, (v) => v.role === 'gm');
    res.json(townOut(t));
  });
  r.delete('/towns/:tid', requireGM, (req, res) => {
    const cur = townFor(res, String(req.params.tid));
    const shops = all<ShopRow>(db, 'SELECT * FROM shops WHERE town_id = ?', cur.id);
    tx(db, () => {
      run(db, 'UPDATE shops SET town_id = NULL WHERE town_id = ?', cur.id);
      run(db, 'UPDATE shop_here SET town_id = NULL WHERE town_id = ?', cur.id);
      run(db, 'DELETE FROM shop_towns WHERE id = ?', cur.id);
    });
    audit(db, W(res), me(res), 'shop.town.delete', cur.name);
    for (const s of shops) shopEvent(W(res), s);
    d.hub.emit(W(res), 'shop-towns', {}, (v) => v.role === 'gm');
    res.json({ ok: true });
  });

  // ================= what a keeper remembers: reputation and deals =================

  /** The GM's view of a keeper's memory: every player they know, with reputation, money spent and sold, haggles, and deals. */
  r.get('/shops/:sid/memory', requireGM, (req, res) => {
    const s = shopFor(res, String(req.params.sid));
    const w = W(res);
    M.settleDeals(db, w);
    const nm = names(db, w);
    const c = cfg(res);
    const reps = new Map(all<M.RepRow>(db, 'SELECT * FROM shop_rep WHERE shop_id = ?', s.id).map((r) => [r.account_id, r]));
    const players = all<{ account_id: string }>(db, `SELECT account_id FROM members WHERE world_id = ? AND role = 'player'`, w).map((x) => x.account_id);
    const lines = new Map(stockRows(db, s.id).map((l) => [l.id, l.item.name]));
    const deals = all<M.DealRow>(db, 'SELECT * FROM shop_deals WHERE shop_id = ? ORDER BY created_at DESC LIMIT 200', s.id);
    res.json({
      goldCp: s.gold_cp ?? null, barterPct: s.barter_pct ?? 0, repEffect: c.repEffect,
      players: [...new Set([...players, ...reps.keys()])].map((a) => {
        const r = reps.get(a);
        const rep = r?.rep ?? 0;
        return { accountId: a, name: nm[a] ?? 'Someone', rep, standing: M.standing(rep), repPct: M.repDiscount(rep, c.repEffect), spentCp: r?.spent_cp ?? 0, soldCp: r?.sold_cp ?? 0, purchases: r?.purchases ?? 0, hagglesWon: r?.haggles_won ?? 0, hagglesLost: r?.haggles_lost ?? 0, note: r?.note ?? '', lastAt: r?.last_at ?? null };
      }),
      deals: deals.map((x) => ({ ...M.dealOut(x, x.stock_id ? lines.get(x.stock_id) ?? '(gone)' : undefined), accountId: x.account_id, name: nm[x.account_id] ?? 'Someone', askedPct: x.asked_pct, note: x.note })),
    });
  });

  // The GM sets how a keeper sees a player: { rep (-100..100), note }.
  r.put('/shops/:sid/memory/:aid', requireGM, (req, res) => {
    const s = shopFor(res, String(req.params.sid));
    const aid = String(req.params.aid);
    if (!one(db, `SELECT 1 FROM members WHERE world_id = ? AND account_id = ? AND role = 'player'`, W(res), aid)) throw new HttpError(404, 'No such player in this world');
    const b = req.body ?? {};
    M.remember(db, s, aid, { setRep: b.rep === undefined ? undefined : int(b.rep, 'rep', { min: M.REP_MIN, max: M.REP_MAX })!, note: b.note === undefined ? undefined : str(b.note, 'note', { max: 1000, optional: true }) });
    audit(db, W(res), me(res), 'shop.rep', `${s.name}: ${aid} ${b.rep ?? ''}`);
    d.hub.emit(W(res), 'shop', { id: s.id }, gmAnd(aid));
    const r = M.repOf(db, s.id, aid)!;
    res.json({ accountId: aid, rep: r.rep, standing: M.standing(r.rep), note: r.note });
  });

  // The GM gives a player a deal: { accountId, stockId (blank: the whole shop), pct, days (blank: until used), note }.
  r.post('/shops/:sid/deals', requireGM, (req, res) => {
    const s = shopFor(res, String(req.params.sid));
    const b = req.body ?? {};
    const aid = str(b.accountId, 'accountId', { max: 80 });
    if (!one(db, `SELECT 1 FROM members WHERE world_id = ? AND account_id = ? AND role = 'player'`, W(res), aid)) throw new HttpError(404, 'No such player in this world');
    const stockId = b.stockId ? str(b.stockId, 'stockId', { max: 80 }) : null;
    if (stockId && !one(db, 'SELECT 1 FROM shop_stock WHERE id = ? AND shop_id = ?', stockId, s.id)) throw new HttpError(404, 'Stock line not found');
    const pct = int(b.pct, 'pct', { min: 1, max: 90 })!;
    const days = b.days === undefined || b.days === null || b.days === '' ? null : int(b.days, 'days', { min: 1, max: 3650 })!;
    const deal = M.addDeal(db, s, { accountId: aid, stockId, pct, source: 'gm', minutes: days === null ? null : days * 1440, note: str(b.note, 'note', { max: 300, optional: true }) });
    audit(db, W(res), me(res), 'shop.deal', `${s.name}: ${pct}% for ${aid}`);
    d.hub.emit(W(res), 'shop', { id: s.id }, gmAnd(aid));
    res.status(201).json(M.dealOut(deal));
  });
  r.delete('/shops/:sid/deals/:did', requireGM, (req, res) => {
    const s = shopFor(res, String(req.params.sid));
    const x = one<M.DealRow>(db, `SELECT * FROM shop_deals WHERE id = ? AND shop_id = ?`, String(req.params.did), s.id);
    if (!x) throw new HttpError(404, 'Deal not found');
    run(db, `UPDATE shop_deals SET status = 'cancelled' WHERE id = ? AND status = 'active'`, x.id);
    audit(db, W(res), me(res), 'shop.deal.cancel', `${s.name}: ${x.id}`);
    d.hub.emit(W(res), 'shop', { id: s.id }, gmAnd(x.account_id));
    res.json({ ok: true });
  });

  /**
   * A player haggles over one line: { stockId, pct } asks for pct% off. The keeper's barter percent and the player's
   * reputation decide it (market.ts haggleOutcome). A win is a deal on that line for one game day; a refusal may come
   * with a smaller counter-offer (also a deal), costs a little reputation, and the keeper will not haggle over that
   * line with that player again until the next game day.
   */
  r.post('/shops/:sid/haggle', (req, res) => {
    const w = W(res);
    const c = cfg(res);
    if (!c.haggle) throw new HttpError(403, 'Haggling is off in this world');
    if (isGM(res)) throw new HttpError(400, 'Players haggle; set a deal for a player instead');
    const s = shopFor(res, String(req.params.sid));
    if (!isGM(res) && !E.isIn(db, s, me(res))) throw new HttpError(403, 'You are not inside this shop yet');
    if (s.status !== 'open') throw new HttpError(409, 'This shop is closed');
    if (!isGM(res) && afterHours(db, s)) throw new HttpError(409, afterHours(db, s)!);
    const b = req.body ?? {};
    const st = one<StockRow>(db, 'SELECT * FROM shop_stock WHERE id = ? AND shop_id = ?', str(b.stockId, 'stockId', { max: 80 }), s.id);
    if (!st || st.hidden) throw new HttpError(404, 'That is not for sale here');
    const askPct = int(b.pct, 'pct', { min: 1, max: 90 })!;
    const keeper = keeperOf(s).name || 'The keeper';
    const it = one<I.ItemRow>(db, 'SELECT * FROM shop_items WHERE id = ?', st.item_id)!;
    const buyer = me(res);
    // Rolled haggling: an ask between "easy yes" and "too greedy" needs a Persuasion check. The first call says so;
    // the player rolls in the standard roll prompt and sends { total, crit? } with the same ask. The DC stays hidden.
    const dc = c.haggleRoll ? M.haggleDc(askPct, s.barter_pct ?? 0, M.repOf(db, s.id, buyer)?.rep ?? 0, c.haggleDcAdd) : null;
    // { total, crit? } from dice rolled at the table or tapped in; { modifier } = "roll here", the server rolls the d20.
    const nat = b.total == null && b.modifier != null && dc !== null ? 1 + Math.floor(Math.random() * 20) : null;
    const total = nat !== null ? nat + int(b.modifier, 'modifier', { min: -20, max: 30 })! : b.total === undefined || b.total === null || b.total === '' ? null : int(b.total, 'total', { min: -20, max: 99 })!;
    const crit = nat === 20 ? 'high' : nat === 1 ? 'low' : b.crit === 'high' || b.crit === 'low' ? b.crit as 'high' | 'low' : undefined;
    if (dc !== null && total === null) {
      if (M.haggledToday(db, s.id, buyer, st.id, getNow(w))) throw new HttpError(429, `${keeper} will not haggle over ${it.name} with you again today`);
      return res.json({ needRoll: true, check: 'Persuasion', askedPct: askPct, message: `${keeper} weighs your offer of ${askPct}% off ${it.name}. Make a Persuasion check.` });
    }
    const out = tx(db, () => {
      M.settleDeals(db, w);
      const nowMin = getNow(w);
      if (one(db, `SELECT 1 FROM shop_deals WHERE shop_id = ? AND account_id = ? AND stock_id = ? AND status = 'active' AND source IN ('haggle', 'counter')`, s.id, buyer, st.id)) throw new HttpError(409, `You already have a deal on ${it.name}`);
      if (M.haggledToday(db, s.id, buyer, st.id, nowMin)) throw new HttpError(429, `${keeper} will not haggle over ${it.name} with you again today`);
      const rep = M.repOf(db, s.id, buyer)?.rep ?? 0;
      const h = M.haggleOutcome({ askPct, barterPct: s.barter_pct ?? 0, rep, roll: Math.random(), ...(dc !== null && total !== null ? { check: { total, dc, crit } } : {}) });
      if (h.mood === 'never') return { h, deal: null };
      let deal: M.DealRow | null = null;
      if (h.accepted) deal = M.addDeal(db, s, { accountId: buyer, stockId: st.id, pct: h.pct, source: 'haggle', minutes: M.DEAL_MINUTES, askedPct: askPct });
      else if (h.counterPct > 0) deal = M.addDeal(db, s, { accountId: buyer, stockId: st.id, pct: h.counterPct, source: 'counter', minutes: M.DEAL_MINUTES, askedPct: askPct });
      else M.addDeal(db, s, { accountId: buyer, stockId: st.id, pct: 0, source: 'refused', minutes: 0, askedPct: askPct, status: 'refused' });
      M.remember(db, s, buyer, { rep: h.repDelta, won: h.accepted, lost: !h.accepted });
      return { h, deal };
    });
    const { h, deal } = out;
    const said = h.mood === 'never' ? `${keeper} does not haggle. The price is the price.`
      : h.mood === 'agreed' ? `${keeper} nods: ${askPct}% off ${it.name}.`
      : h.mood === 'grudging' ? `${keeper} sighs, and agrees: ${askPct}% off ${it.name}.`
      : h.mood === 'insulted' ? `${keeper} is insulted by the offer and will not deal on ${it.name} today.`
      : `${keeper} shakes their head${h.counterPct ? `, but offers ${h.counterPct}% off ${it.name}` : ''}.`;
    audit(db, w, buyer, 'shop.haggle', `${s.name}: ${it.name} asked ${askPct}%${dc !== null && total !== null ? ` (Persuasion ${total}${crit ? ` nat ${crit === 'high' ? 20 : 1}` : ''} vs DC ${dc})` : ''} -> ${h.mood}${deal ? ` ${deal.pct}%` : ''}`);
    if (h.mood !== 'never') { d.hub.emit(w, 'shop', { id: s.id }, gmAnd(buyer)); d.hub.emit(w, 'shop-haggle', { shopId: s.id }, (v) => v.role === 'gm'); }
    const rolled = total !== null && dc !== null ? `Persuasion ${total}${nat !== null ? ` (d20 ${nat})` : ''}. ` : '';
    res.json({ accepted: h.accepted, mood: h.mood, askedPct: askPct, pct: deal?.pct ?? 0, counter: !h.accepted && !!deal, message: rolled + said, ...(total !== null && dc !== null ? { total, ...(nat !== null ? { d20: nat } : {}) } : {}), deal: deal ? M.dealOut(deal, it.name) : null });
  });

  // ================= getting in: entry fee, code word, secret way =================

  /** A player at the door: { password? }. A fee is paid from their own coin into the keeper's purse. */
  r.post('/shops/:sid/enter', (req, res) => {
    const w = W(res);
    const s = shopFor(res, String(req.params.sid));
    const who = me(res);
    const e = E.entryOf(s);
    if (isGM(res) || E.isIn(db, s, who)) return res.json({ inside: true });
    if (e.kind === 'secret') throw new HttpError(403, 'There is no obvious way in. Find it in the game, and your GM lets you in.');
    if (e.kind === 'password') {
      const said = E.key(str(req.body?.password, 'password', { max: 120 }));
      if (said !== E.key(e.password ?? '')) {
        audit(db, w, who, 'shop.enter.wrong', s.name);
        throw new HttpError(403, 'Wrong word. The door stays shut.');
      }
      E.letIn(db, w, s.id, who, 'password');
    } else if (e.kind === 'fee') {
      const fee = e.feeCp ?? 0;
      const note = `Entry fee: ${s.name}`.slice(0, 200);
      tx(db, () => {
        if (spendable(db, w, who) < fee) throw new HttpError(402, `Not enough coin: getting in costs ${money(fee)}`);
        run(db, 'INSERT INTO ledger (id, world_id, owner, amount_cp, note, by_id, at, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', newId('led_'), w, who, -fee, note, who, now(), 'approved');
        if (s.gold_cp !== null && s.gold_cp !== undefined) run(db, 'UPDATE shops SET gold_cp = gold_cp + ? WHERE id = ?', fee, s.id);
        E.letIn(db, w, s.id, who, 'fee');
      });
      coinChanged(w, who, who, note);
    }
    audit(db, w, who, 'shop.enter', `${s.name} (${e.kind})`);
    d.hub.emit(w, 'shop', { id: s.id }, gmAnd(who));
    res.json({ inside: true });
  });
  /** GM: let a player in (the secret way, or waive the fee) or turn them out. { accountId, inside } */
  r.post('/shops/:sid/entries', requireGM, (req, res) => {
    const w = W(res);
    const s = shopFor(res, String(req.params.sid));
    const aid = str(req.body?.accountId, 'accountId', { max: 80 });
    if (!one(db, `SELECT 1 FROM members WHERE world_id = ? AND account_id = ? AND role = 'player'`, w, aid)) throw new HttpError(400, 'Pick a player of this world');
    if (req.body?.inside === false) E.turnOut(db, s.id, aid); else E.letIn(db, w, s.id, aid, 'gm');
    audit(db, w, me(res), req.body?.inside === false ? 'shop.entry.out' : 'shop.entry.in', `${s.name}: ${names(db, w)[aid] ?? aid}`);
    d.hub.emit(w, 'shop', { id: s.id }, gmAnd(aid));
    res.json(gmShop(d, db, one<ShopRow>(db, 'SELECT * FROM shops WHERE id = ?', s.id)!, ctx(res).viewer));
  });

  // ================= sending a shop to players (an NPC offers their wares) =================

  /** { to: [accountId] | 'all', open?: true (opens a hidden or closed shop), message? }: the shop pops up on those players' screens. */
  r.post('/shops/:sid/present', requireGM, (req, res) => {
    const s = shopFor(res, String(req.params.sid));
    const b = req.body ?? {};
    const to = b.to === 'all' || b.to === undefined ? 'all' as const : Array.isArray(b.to) ? b.to.slice(0, 50).map((x: unknown, i: number) => str(x, `to[${i}]`, { max: 80 })) : [str(b.to, 'to', { max: 80 })];
    const was = playerVisible(s);
    const out = M.presentShop(d, W(res), s.id, { to, open: b.open === true, message: str(b.message, 'message', { max: 300, optional: true }), by: me(res) });
    // A secret shop sent to players: the keeper found them, so they are in.
    if (E.entryOf(s).kind === 'secret') for (const aid of out.sentTo) E.letIn(db, W(res), s.id, aid, 'sent');
    audit(db, W(res), me(res), 'shop.present', `${s.name} -> ${out.sentTo.length} player(s)${out.opened ? ' (opened)' : ''}`);
    if (out.opened) shopEvent(W(res), out.shop, was);
    res.json({ ok: true, sentTo: out.sentTo, opened: out.opened, shop: gmShop(d, db, out.shop, ctx(res).viewer) });
  });

  return r;
}

// Seams the base and held addons call without importing the shop: templates make shops, travel says where the party
// is, and the assistants learn what the world's items are.
setShopMaker('shop', (d, worldId, t, opts) => generateShopWithTemplate(d, worldId, t, opts as any));
addArrival({ part: 'shop', arrive: (d, worldId, where, o) => arriveAt(d, worldId, where, o) });
setItemFacts({ part: 'shop', hints: itemHints, held: heldItemFacts });
setPriceBook({ part: 'shop', costs, rebase });

const feature: Feature = {
  id: 'shop',
  schema: I.SCHEMA + SHOP_SCHEMA + M.SCHEMA + H.SCHEMA + E.SCHEMA,
  migrate: (db) => { I.migrate(db); M.migrate(db); H.migrate(db); E.migrate(db); },
  settings: {
    shopHaggle: { type: 'boolean', default: true },
    shopRepEffect: { type: 'int', default: 10, min: 0, max: 50 },
    shopHaggleRoll: { type: 'boolean', default: true },
    shopHaggleDcAdd: { type: 'int', default: 0, min: -10, max: 10 },
    shopApproval: { type: 'boolean', default: false },
    shopPartyPay: { type: 'boolean', default: true },
    shopSellBack: { type: 'boolean', default: false },
    shopSellBackPct: { type: 'int', default: 50, min: 0, max: 100 },
  },
  worldMount: 'shop',
  worldRoutes: routes,
  mcpTools: [
    {
      name: 'search_items', gmOnly: true,
      description: "Search the world's item database (what shops can stock: the SRD's generic items plus the GM's own and imported ones) by words, type (weapon, armor, shield, ammunition, gear, tool, potion, scroll, ring, rod, staff, wand, wondrous item, mount, food, other) and rarity (mundane, common, uncommon, rare, very rare, legendary, artifact, varies). Each item has an id, GM notes, costCp (the book price in copper) and worldCp (what it costs in this world now: name that one).",
      props: { q: S('Words in the name, category or properties'), type: S('Item type'), rarity: S('Rarity'), limit: N('How many (default 20)') },
      call: (a) => ({ method: 'GET', path: `/shop/items${qs({ q: a.q, type: a.type, rarity: a.rarity, limit: a.limit ?? 20 })}` }),
    },
    {
      name: 'list_shops',
      description: "List the world's shops. The GM sees every shop with its status (hidden, closed, open), keeper and markup; a player sees the shops that are not hidden.",
      props: {},
      call: () => ({ method: 'GET', path: '/shop/shops' }),
    },
    {
      name: 'read_shop',
      description: "One shop: its keeper card and its stock with prices in copper and quantities (a player sees an open shop's visible stock only).",
      props: { shop: S('Shop id (from list_shops)') }, required: ['shop'],
      call: (a) => ({ method: 'GET', path: `/shop/shops/${enc(String(a.shop ?? ''))}` }),
    },
    {
      name: 'create_item', write: true,
      description: "Add a custom item to the world's item database. cost is a price like \"15 gp\" or \"2 sp\". gm_notes stay GM-only.",
      props: { name: S('Item name'), type: S('weapon, armor, shield, ammunition, gear, tool, potion, scroll, ring, rod, staff, wand, wondrous item, mount, food or other'), rarity: S('mundane, common, uncommon, rare, very rare, legendary or artifact'), cost: S('Price, e.g. "250 gp"'), weight: { type: 'number', description: 'Weight in pounds' }, description: S('What it is and does'), properties: S('Short stats, e.g. "Damage: 1d8 slashing; Versatile"'), attunement: B('Requires attunement'), tags: { type: 'array', items: { type: 'string' } }, gm_notes: S('GM-only notes') },
      required: ['name'],
      call: (a) => ({ method: 'POST', path: '/shop/items', body: { name: a.name, type: a.type, rarity: a.rarity, cost: a.cost, weight: a.weight, description: a.description, properties: a.properties, attunement: a.attunement, tags: a.tags, gmNotes: a.gm_notes } }),
    },
    {
      name: 'edit_item', write: true,
      description: 'Change an item in the item database (only the fields given). Find its id with search_items. Shops that stock it update at once.',
      props: { item: S('Item id'), name: S('New name'), type: S('Type'), rarity: S('Rarity'), cost: S('Price, e.g. "250 gp"'), weight: { type: 'number' }, description: S('Description'), properties: S('Properties'), attunement: B('Requires attunement'), tags: { type: 'array', items: { type: 'string' } }, gm_notes: S('GM-only notes') },
      required: ['item'],
      call: (a) => ({ method: 'PATCH', path: `/shop/items/${enc(String(a.item ?? ''))}`, body: Object.fromEntries(Object.entries({ name: a.name, type: a.type, rarity: a.rarity, cost: a.cost, weight: a.weight, description: a.description, properties: a.properties, attunement: a.attunement, tags: a.tags, gmNotes: a.gm_notes }).filter(([, v]) => v !== undefined)) }),
    },
    {
      name: 'generate_shop', write: true,
      description: 'Generate a shop (no model needed) and save it, hidden from players until opened: kind general, blacksmith, weaponsmith, armorer, alchemist (potions), enchanter, magic, scribe (spell scrolls), craftsman (a master of a craft), curio (trinkets), tavern or fence; template (a shop template id or name from list_shop_templates) gives the kind, the items it always stocks and its guide; town (an id from list_towns) puts it in that town and takes its size; settlement size hamlet, village, town, city or metropolis; party level 1-20 (default: the party). Stock is drawn from the item database (rarity limited by size and level), the shopkeeper comes from the NPC generator. A theme or guide steers it ("12 items", "markup 20%", "no magic", "max rarity rare", or words like "elven", "fire").',
      props: { kind: S('Shop kind', { enum: [...SHOP_KINDS] }), template: S('Optional shop template id'), size: S('Settlement size', { enum: [...SIZES] }), town: S('Optional town id'), level: N('Party level 1-20'), theme: S('Optional theme words'), guide: S('Optional instructions that steer the shop'), name: S('Optional shop name'), seed: S('Optional seed'), open: B('Open it to players at once') },
      call: (a) => ({ method: 'POST', path: '/shop/generate', body: { kind: a.kind ?? (a.template ? undefined : 'general'), templateId: a.template, size: a.size ?? (a.town ? undefined : 'town'), townId: a.town, level: a.level, theme: a.theme, guide: a.guide, name: a.name, seed: a.seed, save: true, status: a.open === true ? 'open' : 'hidden' } }),
    },
    {
      name: 'create_shopkeeper', write: true,
      description: "Make a shopkeeper with the NPC generator (name, race, look, voice, personality, and a GM-only secret). With a shop id it becomes that shop's keeper; with save_page it is also saved as a GM-only NPC page in the library.",
      props: { shop: S('Optional shop id to give the keeper to'), kind: S('Shop kind, for the keeper\'s trade'), race: S('Optional race'), gender: S('male, female or any'), seed: S('Optional seed'), save_page: B('Also save a GM-only NPC page (needs a shop)') },
      call: (a) => ({ method: 'POST', path: '/shop/keeper', body: { shopId: a.shop, kind: a.kind, race: a.race, gender: a.gender, seed: a.seed, savePage: a.save_page === true } }),
    },
    {
      name: 'stock_shop', write: true,
      description: 'Add items from the item database to a shop (an item it already has adds to that line), or restock it (every line back to its usual quantity). qty empty means unlimited; price_cp overrides the price for this shop.',
      props: { shop: S('Shop id'), items: { type: 'array', items: { type: 'object', properties: { item_id: { type: 'string' }, qty: { type: 'integer' }, price_cp: { type: 'integer' }, hidden: { type: 'boolean' } } }, description: 'Items to add' }, restock: B('Restock instead of adding') },
      required: ['shop'],
      call: (a) => (a.restock === true || !Array.isArray(a.items) || !a.items.length
        ? { method: 'POST', path: `/shop/shops/${enc(String(a.shop ?? ''))}/restock`, body: {} }
        : { method: 'POST', path: `/shop/shops/${enc(String(a.shop ?? ''))}/stock`, body: { items: a.items.map((x: any) => ({ itemId: x.item_id ?? x.itemId, qty: x.qty, priceCp: x.price_cp ?? x.priceCp, hidden: x.hidden })) } }),
    },
    {
      name: 'list_towns', gmOnly: true,
      description: "List the world's towns for shops: each with its price level in percent (positive: everything costs more there, negative: less), its size and its shops.",
      props: {},
      call: () => ({ method: 'GET', path: '/shop/towns' }),
    },
    {
      name: 'set_town', write: true,
      description: "Create a town (no id) or change one (with its id from list_towns): name, size (hamlet, village, town, city, metropolis) and price_pct, the town's price level in percent (e.g. 25 for a siege-inflated town, -10 for a cheap market town). Every shop in the town follows it at once.",
      props: { town: S('Town id to change; leave out to create one'), name: S('Town name'), size: S('Settlement size', { enum: [...SIZES] }), price_pct: N('Price level in percent, -90 to 500'), description: S('What players read about its market'), gm_notes: S('GM-only notes') },
      call: (a) => {
        const body = Object.fromEntries(Object.entries({ name: a.name, size: a.size, pricePct: a.price_pct, description: a.description, gmNotes: a.gm_notes }).filter(([, v]) => v !== undefined));
        return a.town ? { method: 'PATCH', path: `/shop/towns/${enc(String(a.town))}`, body } : { method: 'POST', path: '/shop/towns', body: { name: 'New town', ...body } };
      },
    },
    {
      name: 'list_shop_templates', gmOnly: true,
      description: "The GM's shop templates (Shops → Templates): id, name, shop type, the items each always stocks and its guide. Pass an id to generate_shop as template.",
      props: {},
      call: () => ({ method: 'GET', path: '/shop/templates' }),
    },
    {
      name: 'set_party_location', write: true,
      description: "Say which town the party is in now, for shops: every shop bound to that town opens (or shows closed, per the shop's setting) and the shops of the town they left are hidden again. Give town (an id from list_towns) or its name; leave: true when they leave town for the road. Shops in no town are never touched.",
      props: { town: S('Town id or name'), leave: B('The party left town (no town now)') },
      call: (a) => ({ method: 'POST', path: '/shop/here', body: a.leave === true ? { townId: null } : /^twn_/.test(String(a.town ?? '')) ? { townId: a.town } : { name: a.town } }),
    },
    {
      name: 'shop_memory', gmOnly: true,
      description: "What a shopkeeper remembers: each player's reputation (-100 to 100) and standing, coin spent and sold there, haggles won and lost, and the deals given; plus the keeper's purse and how far they haggle.",
      props: { shop: S('Shop id (from list_shops)') }, required: ['shop'],
      call: (a) => ({ method: 'GET', path: `/shop/shops/${enc(String(a.shop ?? ''))}/memory` }),
    },
    {
      name: 'give_shop_deal', write: true,
      description: 'Give a player a deal at a shop: pct percent off one stock line (stock_id) or everything (no stock_id), for some game days or until used.',
      props: { shop: S('Shop id'), player: S('Player account id'), pct: N('Percent off, 1-90'), stock_id: S('Optional stock line id'), days: N('Optional game days it lasts'), note: S('Why (GM only)') },
      required: ['shop', 'player', 'pct'],
      call: (a) => ({ method: 'POST', path: `/shop/shops/${enc(String(a.shop ?? ''))}/deals`, body: { accountId: a.player, pct: a.pct, stockId: a.stock_id, days: a.days, note: a.note } }),
    },
    {
      name: 'present_shop', write: true,
      description: "Send a shop to players' screens, as if its keeper walked up offering their wares: players (account ids) or all of them, with an optional line from the keeper. open: true opens a hidden or closed shop first.",
      props: { shop: S('Shop id'), players: { type: 'array', items: { type: 'string' }, description: 'Player account ids; leave out for every player' }, message: S("Optional line from the keeper"), open: B('Open the shop first if it is hidden or closed') },
      required: ['shop'],
      call: (a) => ({ method: 'POST', path: `/shop/shops/${enc(String(a.shop ?? ''))}/present`, body: { to: Array.isArray(a.players) && a.players.length ? a.players : 'all', message: a.message, open: a.open === true } }),
    },
    {
      name: 'set_shop_status', write: true,
      description: 'Open a shop to players, close it (players see it closed, no stock) or hide it from players entirely.',
      props: { shop: S('Shop id'), status: S('open, closed or hidden', { enum: ['open', 'closed', 'hidden'] }) },
      required: ['shop', 'status'],
      call: (a) => ({ method: 'POST', path: `/shop/shops/${enc(String(a.shop ?? ''))}/status`, body: { status: a.status } }),
    },
  ],
};
export default feature;
