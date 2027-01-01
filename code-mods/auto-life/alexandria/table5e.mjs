// The 5e table tools' routes (plugin "srd5e"), at /api/worlds/:world/codemods/auto-life/5e/... All GM-only: they read
// the living world through the sidecar's table view (server/life_table_view.gd) and turn it into 5e with srd5e.mjs.
//
//   GET  5e/settings                    the world's 5e settings (party levels, pace, miles a sim day, the kit's curves)
//   POST 5e/settings { ... }            change them (a field set to null goes back to the default)
//   GET  5e/links                       which SRD stat block each sim side, kind, class, role or person is
//   POST 5e/links { key, monster }      link one (key side:<id> | species:<id> | class:<id> | role:<id> | person:<id> |
//                                       band:<kind of band on the road, like patrol>;
//                                       monster a Compendium id like monster-goblin, or null to unlink)
//   GET  5e/npc ?agent | ?place         a person's 5e stat block, or everyone's at a place (default: where the party is)
//   GET  5e/encounters ?region | ?place&days &roll=1   an encounter table from who is out there (region "*": the whole
//                                       world; a place: within days of it, default the party and 2); roll=1 rolls d100
//   GET  5e/travel ?from&to&pace        the road at a 5e pace, leg by leg, with who is on it
//   GET  5e/shop ?place&category        the SRD's priced gear at that town's prices
//   POST 5e/buy { place, good, qty }    the party bought (or sold, qty < 0) a good there: the sim's stock moves
//   GET  5e/downtime ?activity&place&days&item&lifestyle&helpers   a downtime activity at that town's prices
//   GET  5e/standing                    every side's standing with the party (-3..+3) from what its people think
//   GET  5e/dungeon ?id                 a dungeon stocked by CR from its floors; no id: every dungeon with its band
//   POST 5e/fight { what, xp | monster + heads, won }   record a fight the party won (for the recap's XP)
//   GET  5e/recap                       since the last session: the big news, the party's fights and records, XP
//   POST 5e/recap/close                 the session ended: the next recap starts here
//   GET  5e/rumours ?place&die&roll=1   a tavern rumour table (d6..d20) from the public news that reached a town;
//                                       old or far news comes garbled, and each row's truth_note (GM only) says what
//                                       really happened
//   GET  5e/services ?place&kind        SRD 5.1 services (hirelings, inn, rations, stabling) at that town's prices
//   GET  5e/hire ?place&skilled&count&days   what hirelings cost there
//   GET  5e/credits                     the SRD's attribution
// 5e/travel also gives the road's SRD hazards (falling, climbing, swimming, food and water, temperature...) from its
// terrain, the season and today's weather (hazards5e.mjs).
import { randomInt } from 'node:crypto';
import * as T from './srd5e.mjs';
import * as R from './rumours5e.mjs';
import * as S from './services5e.mjs';
import * as H from './hazards5e.mjs';

export const TABLE5E_SCHEMA = `
  CREATE TABLE IF NOT EXISTS auto_life_5e (
    world_id TEXT PRIMARY KEY,
    settings TEXT NOT NULL DEFAULT '{}',
    session_day INTEGER NOT NULL DEFAULT 0,
    session_at TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS auto_life_5e_links (
    world_id TEXT NOT NULL,
    key TEXT NOT NULL,
    monster TEXT NOT NULL,
    PRIMARY KEY (world_id, key)
  );
  CREATE TABLE IF NOT EXISTS auto_life_5e_fights (
    world_id TEXT NOT NULL,
    day INTEGER NOT NULL,
    what TEXT NOT NULL,
    xp INTEGER NOT NULL,
    at TEXT NOT NULL
  );`;

const SETTING_KEYS = ['party', 'pace', 'miles_per_day', 'encounter_scale', 'power_cr', 'families', 'goods', 'rank_cr'];
const KEY_RE = /^(side|species|class|role|person|band):[A-Za-z0-9_:-]{1,80}$/;

/** h: the mod's helpers (index.mjs): one, run, all, handler, fail, needGM, needLink, needPlugin, sidecar, q, placeOf,
 *  partyPlaceNow, marketAt, personId, worldOf. */
export function table5eRoutes(d, r, h) {
  const { one, run, all, handler, fail, needGM, needLink, needPlugin, pluginOn, sidecar, q, placeOf, partyPlaceNow, marketAt, personId, worldOf } = h;
  const raw = (w) => { try { return JSON.parse(one(d, 'SELECT settings FROM auto_life_5e WHERE world_id = ?', w)?.settings ?? '{}'); } catch { return {}; } };
  const settings = (w) => T.settingsOf(raw(w));
  const links = (w) => Object.fromEntries(all(d, 'SELECT key, monster FROM auto_life_5e_links WHERE world_id = ?', w).map((x) => [x.key, x.monster]));
  const gate = (res) => { needGM(res); needPlugin(d, res, 'srd5e', true); return needLink(d, res); };
  const place = async (w, given) => (given ? placeOf(d, w, given) : (await partyPlaceNow(d, w)) ?? '');
  const today = async (row) => Number((await sidecar(d, 'GET', `/w/${row.life_id}/status`)).day ?? 0);

  const rand = () => randomInt(0, 2 ** 31) / 2 ** 31;
  r.get('/5e/credits', handler(async () => ({ credits: T.CREDIT, note: 'Names, CR and prices from the SRD; the full cards are in the Compendium under the same ids.' })));

  r.get('/5e/settings', handler(async (_req, res) => { gate(res); return { settings: settings(worldOf(res)), set: raw(worldOf(res)) }; }));
  r.post('/5e/settings', handler(async (req, res) => {
    gate(res);
    const w = worldOf(res);
    const cur = raw(w);
    for (const [k, v] of Object.entries(req.body ?? {})) {
      if (!SETTING_KEYS.includes(k)) throw fail(400, `unknown setting '${k}' (settings: ${SETTING_KEYS.join(', ')})`);
      if (v === null) { delete cur[k]; continue; }
      if (k === 'party' && !(Array.isArray(v) && v.length <= 12 && v.every((x) => Number.isInteger(x) && x >= 1 && x <= 20))) throw fail(400, 'party is a list of character levels (1-20)');
      if (k === 'pace' && !['fast', 'normal', 'slow'].includes(v)) throw fail(400, 'pace is fast, normal or slow');
      if ((k === 'miles_per_day' || k === 'encounter_scale') && !(Number(v) > 0 && Number(v) < 1000)) throw fail(400, `${k} is a number above 0`);
      if (k === 'power_cr' && !(Array.isArray(v) && v.length >= 2 && v.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)))) throw fail(400, 'power_cr is a list of [power, CR] points');
      cur[k] = v;
    }
    run(d, 'INSERT INTO auto_life_5e (world_id, settings) VALUES (?, ?) ON CONFLICT(world_id) DO UPDATE SET settings = excluded.settings', w, JSON.stringify(cur));
    return { settings: T.settingsOf(cur), set: cur };
  }));

  r.get('/5e/links', handler(async (_req, res) => {
    gate(res);
    return { links: Object.entries(links(worldOf(res))).map(([key, id]) => ({ key, compendium: id, stat_block: T.monster(id)?.name ?? '(not in the SRD index)' })) };
  }));
  r.post('/5e/links', handler(async (req, res) => {
    gate(res);
    const w = worldOf(res);
    const key = String(req.body?.key ?? '');
    if (!KEY_RE.test(key)) throw fail(400, 'key is side:<id>, species:<id>, class:<id>, role:<id>, person:<id> or band:<kind>');
    const m = req.body?.monster;
    if (m === null || m === '') { run(d, 'DELETE FROM auto_life_5e_links WHERE world_id = ? AND key = ?', w, key); return { key, compendium: null }; }
    const mon = T.monster(String(m)) ?? T.INDEX.monsters.find((x) => x.name.toLowerCase() === String(m).toLowerCase());
    if (!mon) throw fail(400, `no SRD monster '${m}' (a Compendium id like monster-goblin, or its name)`);
    run(d, 'INSERT INTO auto_life_5e_links (world_id, key, monster) VALUES (?, ?, ?) ON CONFLICT(world_id, key) DO UPDATE SET monster = excluded.monster', w, key, mon.id);
    return { key, compendium: mon.id, stat_block: mon.name };
  }));

  r.get('/5e/npc', handler(async (req, res) => {
    const row = gate(res);
    const w = worldOf(res);
    const s = settings(w);
    const ln = links(w);
    if (req.query?.agent) {
      const id = await personId(d, row, req.query.agent);
      const ppl = (await sidecar(d, 'GET', `/w/${row.life_id}/table/people`)).people ?? [];
      const p = ppl.find((x) => x.id === id);
      if (!p) throw fail(404, 'that person is dead or gone');
      return { npc: T.npcBlock(p, s, ln) };
    }
    const at = await place(w, req.query?.place);
    if (!at) throw fail(400, 'say ?agent or ?place (the party is not in a town the living world knows)');
    const ppl = (await sidecar(d, 'GET', `/w/${row.life_id}/table/people?place=${q(at)}`)).people ?? [];
    return { place: at, npcs: ppl.map((p) => T.npcBlock(p, s, ln)).filter(Boolean) };
  }));

  r.get('/5e/encounters', handler(async (req, res) => {
    const row = gate(res);
    const w = worldOf(res);
    // region "*": the whole world; a region: only it; else around a place (default: the party) within ?days (2).
    const region = String(req.query?.region ?? '');
    const at = region ? '' : await place(w, req.query?.place);
    const days = Math.max(0.1, Math.min(30, Number(req.query?.days) || 2));
    const threats = await sidecar(d, 'GET', `/w/${row.life_id}/table/threats?region=${q(region === '*' ? '' : region)}&place=${q(at)}&days=${q(days)}`);
    const table = T.regionTable(threats, settings(w), links(w));
    if (req.query?.roll && table.rows.length) {
      const roll = randomInt(1, 101);
      return { ...table, roll, result: T.pick(table, roll) };
    }
    if (table.rows.length) return table;
    return { ...table, note: at ? `Nobody within ${days} days of ${at} right now (and no lair's range covers it). Ask with more days, a region, or region "*" for the whole world.`
      : 'Nothing is out there right now: no lairs, and no bands on the move.' };
  }));

  r.get('/5e/travel', handler(async (req, res) => {
    const row = gate(res);
    const w = worldOf(res);
    const s = settings(w);
    const from = await place(w, req.query?.from);
    const to = await placeOf(d, w, req.query?.to);
    if (!from || !to) throw fail(400, 'say ?to (and ?from, if the party is not in a town the living world knows)');
    const route = await sidecar(d, 'GET', `/w/${row.life_id}/table/route?from=${q(from)}&to=${q(to)}`);
    let trip;
    try { trip = T.travel(route, s, String(req.query?.pace ?? s.pace)); } catch (e) { throw fail(400, e.message); }
    let weather = null;
    try { weather = await sidecar(d, 'GET', `/w/${row.life_id}/weather`); } catch { /* a world with no weather */ }
    const hz = H.routeHazards(route, { season: route.season, weather });
    trip.legs.forEach((l, i) => { l.hazards = (hz.legs[i]?.hazards ?? []).map((x) => ({ id: x.id, name: x.name, srd: x.srd, why: x.why })); l.unruled = hz.legs[i]?.unruled ?? []; });
    return { ...trip, season: route.season ?? '', hazards: hz.hazards, hazards_not_in_srd: hz.gaps, hazards_note: 'which hazard fits which land, season or weather is the kit\'s guess; the rules are the SRD\'s (the Compendium has the full text)' };
  }));

  r.get('/5e/rumours', handler(async (req, res) => {
    const row = gate(res);
    const w = worldOf(res);
    const at = await place(w, req.query?.place);
    const die = Number(req.query?.die) || 8;
    if (!R.DICE.includes(die)) throw fail(400, `die is one of ${R.DICE.join(', ')}`);
    const party = d.env.ALX_AUTO_LIFE_PARTY || 'main';
    // What reached that town (the sidecar's own news travel), public only; with "News you approve" on, only shown news.
    const out = await sidecar(d, 'GET', `/w/${row.life_id}/events?who=${q(party)}&limit=200&place=${q(at || '*')}`);
    const review = pluginOn(d, w, 'review');
    const marks = new Map(all(d, 'SELECT event_id, state FROM auto_life_news_marks WHERE world_id = ?', w).map((m) => [m.event_id, m.state]));
    const news = (out.events ?? []).map((e) => ({ ...e, heard: true, ...(review ? { state: marks.get(e.id) ?? 'waiting' } : {}), ...(marks.get(e.id) === 'hidden' ? { hidden: true } : {}) }));
    const table = R.rumourTable(news, { die, place: at, today: await today(row), settings: { review }, rand });
    if (req.query?.roll) return { ...table, result: R.rollRumour(table, rand) };
    return { ...table, note: 'Players hear the text; the truth_note is for the Game Master only.' };
  }));

  r.get('/5e/services', handler(async (req, res) => {
    gate(res);
    const w = worldOf(res);
    const at = await place(w, req.query?.place);
    if (!at) throw fail(400, 'say ?place (the party is not in a town the living world knows)');
    const m = await marketAt(d, w, at);
    if (!m) throw fail(404, `no market at '${at}'`);
    return S.servicesList(m, raw(w), { kind: String(req.query?.kind ?? '') });
  }));
  r.get('/5e/hire', handler(async (req, res) => {
    gate(res);
    const w = worldOf(res);
    const at = await place(w, req.query?.place);
    if (!at) throw fail(400, 'say ?place (the party is not in a town the living world knows)');
    const m = await marketAt(d, w, at);
    if (!m) throw fail(404, `no market at '${at}'`);
    const count = Math.max(1, Math.min(100, Number(req.query?.count) || 1));
    const days = Math.max(1, Math.min(365, Number(req.query?.days) || 1));
    return S.hireQuote({ skilled: ['1', 'true', 'yes'].includes(String(req.query?.skilled ?? '')), count, days, market: m, settings: raw(w) });
  }));

  r.get('/5e/shop', handler(async (req, res) => {
    gate(res);
    const w = worldOf(res);
    const at = await place(w, req.query?.place);
    if (!at) throw fail(400, 'say ?place (the party is not in a town the living world knows)');
    const m = await marketAt(d, w, at);
    if (!m) throw fail(404, `no market at '${at}'`);
    return T.shopList(m, settings(w), { category: String(req.query?.category ?? '') });
  }));
  r.post('/5e/buy', handler(async (req, res) => {
    const row = gate(res);
    const w = worldOf(res);
    const at = await place(w, req.body?.place);
    const qty = Number(req.body?.qty);
    if (!at || !req.body?.good || !Number.isFinite(qty) || qty === 0) throw fail(400, 'place, good (a sim good) and qty (not 0) are needed');
    return sidecar(d, 'POST', `/w/${row.life_id}/table/take`, { place: at, good: String(req.body.good), qty });
  }));

  r.get('/5e/downtime', handler(async (req, res) => {
    gate(res);
    const w = worldOf(res);
    const at = await place(w, req.query?.place);
    const m = at ? await marketAt(d, w, at) : null;
    let out;
    try {
      out = T.downtimeQuote(String(req.query?.activity ?? ''), { days: Math.max(1, Math.min(3650, Number(req.query?.days) || 1)), item: req.query?.item ?? null,
        market: m, lifestyle: String(req.query?.lifestyle ?? 'modest'), helpers: Math.max(1, Math.min(12, Number(req.query?.helpers) || 1)), settings: settings(w) });
    } catch (e) { throw fail(400, e.message); }
    if (out.error) throw fail(400, out.error);
    return { place: at || null, prices: m ? 'this town\'s' : 'the SRD\'s (no living-world market here)', ...out };
  }));

  r.get('/5e/standing', handler(async (req, res) => {
    const row = gate(res);
    const about = String(req.query?.about ?? 'party:' + (d.env.ALX_AUTO_LIFE_PARTY || 'main'));
    const s = await sidecar(d, 'GET', `/w/${row.life_id}/table/standing?about=${q(about)}`);
    return { about, sides: T.standings(s.sides ?? []), from: 'the sim\'s own opinions of the party (sway, deeds, the Director), on the -3..+3 faction scale' };
  }));

  r.get('/5e/dungeon', handler(async (req, res) => {
    const row = gate(res);
    const w = worldOf(res);
    const s = settings(w);
    if (req.query?.id) {
      const dg = await sidecar(d, 'GET', `/w/${row.life_id}/table/dungeon?id=${q(req.query.id)}`);
      return T.stockDungeon(dg, s, links(w));
    }
    const list = (await sidecar(d, 'GET', `/w/${row.life_id}/dungeons?who=gm`)).dungeons ?? [];
    const out = [];
    for (const x of list) {
      const dg = await sidecar(d, 'GET', `/w/${row.life_id}/table/dungeon?id=${q(x.id)}`);
      const b = T.rankBand(dg, s);
      out.push({ id: x.id, place: x.place_name, rank: x.rank, floors: x.floors, floors_cleared: x.floors_cleared, boss_alive: x.boss_alive, cr_band: `${T.crText(b.lo)}-${T.crText(b.hi)}` });
    }
    return { dungeons: out };
  }));

  r.post('/5e/fight', handler(async (req, res) => {
    const row = gate(res);
    const w = worldOf(res);
    const b = req.body ?? {};
    let xp = Number(b.xp);
    if (!Number.isFinite(xp)) {
      const mon = T.monster(String(b.monster ?? '')) ?? T.INDEX.monsters.find((x) => x.name.toLowerCase() === String(b.monster ?? '').toLowerCase());
      if (!mon) throw fail(400, 'give xp, or monster (Compendium id or SRD name) and heads');
      xp = mon.xp * Math.max(1, Math.min(500, Number(b.heads) || 1));
    }
    if (b.won === false) return { recorded: false, note: 'only fights the party won give XP' };
    const what = String(b.what ?? b.monster ?? 'a fight').slice(0, 200);
    run(d, 'INSERT INTO auto_life_5e_fights (world_id, day, what, xp, at) VALUES (?, ?, ?, ?, ?)', w, await today(row), what, Math.round(xp), new Date().toISOString());
    return { recorded: true, what, xp: Math.round(xp) };
  }));

  r.get('/5e/recap', handler(async (_req, res) => {
    const row = gate(res);
    const w = worldOf(res);
    const mark = one(d, 'SELECT session_day, session_at FROM auto_life_5e WHERE world_id = ?', w);
    const since = Number(mark?.session_day ?? 0);
    const now = await today(row);
    const news = (await sidecar(d, 'GET', `/w/${row.life_id}/events?who=gm&limit=60&since_day=${q(since)}&min_salience=0.4`)).events ?? [];
    let log = [];
    try { log = ((await sidecar(d, 'GET', `/w/${row.life_id}/director`)).log ?? []).filter((x) => Number(x.day ?? 0) >= since).map((x) => `day ${x.day}: ${x.text ?? x.note ?? x.kind ?? ''}`); } catch { /* no director */ }
    // Fights since the session was closed (by the time, so a fight on the closing day is not counted twice).
    const fights = all(d, 'SELECT day, what, xp FROM auto_life_5e_fights WHERE world_id = ? AND at > ? ORDER BY at', w, mark?.session_at ?? '');
    return { ...T.recap({ since, today: now, news, log, fights, levels: settings(w).party }),
      note: 'Facts from the living world and your own records; tell it in your words, add nothing it does not say.' };
  }));
  r.post('/5e/recap/close', handler(async (_req, res) => {
    const row = gate(res);
    const w = worldOf(res);
    const now = await today(row);
    const at = new Date().toISOString();
    run(d, 'INSERT INTO auto_life_5e (world_id, session_day, session_at) VALUES (?, ?, ?) ON CONFLICT(world_id) DO UPDATE SET session_day = excluded.session_day, session_at = excluded.session_at', w, now, at);
    return { session_day: now, closed_at: at };
  }));
}

/** Minerva's tools for the 5e table (GM only). p: the mod's path helper; q: its query encoder. */
export const table5eTools = (p, q) => [
  { name: 'auto_life_5e_npc', description: "A living-world person as a 5e stat block: the SRD 5.1 block (Compendium id) that fits their power, role and class, with CR, AC, HP and why. agent: a person's id or name; or place: everyone named there (default: where the party is). Voice them with auto_life_mind; fight them with this.", gmOnly: true,
    props: { agent: { type: 'string' }, place: { type: 'string' } }, call: (a) => ({ method: 'GET', path: p(`5e/npc?agent=${q(a.agent ?? '')}&place=${q(a.place ?? '')}`) }) },
  { name: 'auto_life_5e_encounters', description: "A random encounter table from who is really out there in the living world (lairs, raiders, prowlers, caravans, armies), on d100, each with its SRD stat block, how many, its XP and how hard it is for the party. region (\"*\" for the whole world), or place and days (default: within 2 days of the party). roll: true rolls d100 on it. A row with no stat block needs the GM to link one (auto_life_5e_link); never make one up.", gmOnly: true,
    props: { region: { type: 'string' }, place: { type: 'string' }, days: { type: 'number' }, roll: { type: 'boolean' } }, call: (a) => ({ method: 'GET', path: p(`5e/encounters?region=${q(a.region ?? '')}&place=${q(a.place ?? '')}&days=${q(a.days ?? '')}${a.roll ? '&roll=1' : ''}`) }) },
  { name: 'auto_life_5e_travel', description: "A trip over the living world's roads at a 5e travel pace (fast, normal, slow): miles, days and hours per leg, roads closed, who is on each road now, the chance a day of a hostile meeting (with the living world's danger on each road), and the SRD hazards of each road's land, season and weather. from (default: where the party is), to.", gmOnly: true,
    props: { from: { type: 'string' }, to: { type: 'string' }, pace: { type: 'string', enum: ['fast', 'normal', 'slow'] } }, required: ['to'], call: (a) => ({ method: 'GET', path: p(`5e/travel?from=${q(a.from ?? '')}&to=${q(a.to)}&pace=${q(a.pace ?? '')}`) }) },
  { name: 'auto_life_5e_shop', description: "The SRD's priced gear at a living-world town's prices (scarce or cheap there, from its market). place (default: where the party is), category (Weapon, Armor, Adventuring Gear, Tools, Mounts and Vehicles).", gmOnly: true,
    props: { place: { type: 'string' }, category: { type: 'string' } }, call: (a) => ({ method: 'GET', path: p(`5e/shop?place=${q(a.place ?? '')}&category=${q(a.category ?? '')}`) }) },
  { name: 'auto_life_5e_downtime', description: "What a 5e downtime activity (SRD 5.1: crafting, profession, recuperating, researching, training) costs and takes in a living-world town at its prices. For crafting give item (SRD gear) and helpers. Research there turns up what the living world says (news, leads, minds): the GM picks.", gmOnly: true,
    props: { activity: { type: 'string', enum: ['crafting', 'profession', 'recuperating', 'researching', 'training'] }, place: { type: 'string' }, days: { type: 'integer' }, item: { type: 'string' }, lifestyle: { type: 'string' }, helpers: { type: 'integer' } }, required: ['activity'],
    call: (a) => ({ method: 'GET', path: p(`5e/downtime?activity=${q(a.activity)}&place=${q(a.place ?? '')}&days=${q(a.days ?? 1)}&item=${q(a.item ?? '')}&lifestyle=${q(a.lifestyle ?? 'modest')}&helpers=${q(a.helpers ?? 1)}`) }) },
  { name: 'auto_life_5e_standing', description: "Each living-world side's standing with the party on the -3..+3 faction scale (hostile to allied), from what its named people and its lord really think of the party.", gmOnly: true,
    props: {}, call: () => ({ method: 'GET', path: p('5e/standing') }) },
  { name: 'auto_life_5e_dungeon', description: "A living-world dungeon stocked for 5e: its rank's CR band, each floor's monsters (the sim's own kinds and numbers) as SRD stat blocks with XP and difficulty for the party, and SRD suggestions for kinds the GM has not linked. No id: every dungeon with its CR band.", gmOnly: true,
    props: { id: { type: 'string' } }, call: (a) => ({ method: 'GET', path: p(`5e/dungeon?id=${q(a.id ?? '')}`) }) },
  { name: 'auto_life_5e_link', description: "Link a living-world side, kind, class, role or person to an SRD stat block, so encounters, dungeons and NPCs use it. key: side:<id> | species:<id> | class:<id> | role:<id> | person:<id> | band:<patrol, caravan...>; monster: a Compendium id (monster-goblin) or SRD name, or empty to unlink. Only what the GM chose.", write: true, gmOnly: true,
    props: { key: { type: 'string' }, monster: { type: 'string' } }, required: ['key'], call: (a) => ({ method: 'POST', path: p('5e/links'), body: { key: a.key, monster: a.monster ?? null } }) },
  { name: 'auto_life_5e_fight', description: 'Record a fight the party won, for the session recap\'s XP: what, and xp or monster + heads. Only a fight that really happened at the table.', write: true, gmOnly: true,
    props: { what: { type: 'string' }, xp: { type: 'integer' }, monster: { type: 'string' }, heads: { type: 'integer' } }, call: (a) => ({ method: 'POST', path: p('5e/fight'), body: a }) },
  { name: 'auto_life_5e_rumours', description: "A tavern rumour table (d6, d8, d10, d12 or d20) from the public news that has really reached a living-world town; old or far news comes garbled. Read players only each row's text; truth_note is for the GM. place (default: where the party is), die, roll: true rolls it.", gmOnly: true,
    props: { place: { type: 'string' }, die: { type: 'integer', enum: [6, 8, 10, 12, 20] }, roll: { type: 'boolean' } }, call: (a) => ({ method: 'GET', path: p(`5e/rumours?place=${q(a.place ?? '')}&die=${q(a.die ?? 8)}${a.roll ? '&roll=1' : ''}`) }) },
  { name: 'auto_life_5e_services', description: "SRD 5.1 services at a living-world town's prices: hirelings (skilled, untrained), a night at an inn, rations, animal feed, stabling. With hire: true, what count hirelings for days cost there. place (default: where the party is).", gmOnly: true,
    props: { place: { type: 'string' }, hire: { type: 'boolean' }, skilled: { type: 'boolean' }, count: { type: 'integer' }, days: { type: 'integer' } },
    call: (a) => (a.hire ? { method: 'GET', path: p(`5e/hire?place=${q(a.place ?? '')}&skilled=${a.skilled ? 1 : 0}&count=${q(a.count ?? 1)}&days=${q(a.days ?? 1)}`) } : { method: 'GET', path: p(`5e/services?place=${q(a.place ?? '')}`) }) },
  { name: 'auto_life_5e_recap', description: 'The session recap for the GM: the living world\'s big news since the last session, the GM\'s records (Director log), the fights the party won and the XP each. Facts only: retell, never add. op close ends the session (the next recap starts there).', gmOnly: true, write: true,
    props: { op: { type: 'string', enum: ['view', 'close'] } }, call: (a) => (a.op === 'close' ? { method: 'POST', path: p('5e/recap/close'), body: {} } : { method: 'GET', path: p('5e/recap') }) },
];
