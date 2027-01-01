// Spells: the Codex (the SRD 5.2.1 spells plus the world's own, searchable by
// every field), mana instead of spell slots (optional), and spell crafting
// (optional): learning a spell by combining spells a character knows. See
// docs/SPELLS.md.
//
// Who sees what (fails closed):
//   - a player reads a spell's card only when they know it or the GM made it public;
//   - GM notes on spells and recipes, drafts, and recipes the GM hides never reach a player
//     (a hidden recipe is at most an anonymous "???");
//   - a player's sheet, mana, log and requests reach that player and the GM only.
import { Router, type Response } from 'express';
import type { Deps } from '../../app.ts';
import { type DB, all, one, run, tx } from '../../core/db.ts';
import { requireGM, requirePlayerOrGM } from '../../core/auth.ts';
import { gmAnd, everyone } from '../../core/events.ts';
import { DEFAULT_SETTINGS, featureSetting, mergeSettings, settingsFor, type WorldSettings } from '../../core/policy.ts';
import { HttpError, id, now, parseJson } from '../../core/util.ts';
import { ctx, isGM, me, memberIds, names, settings } from '../../routes/_shared.ts';
import type { Feature } from '../types.ts';
import { ABILITIES, ABILITY_NAMES, componentsText, normalizeSpell, spellLine, toCsv, type Ability } from './format.ts';
import { DEFAULT_COSTS, DEFAULT_MAX_LEVEL, DEFAULT_POOL, DEFAULT_REST, castCost, checkCosts, checkMaxLevel, checkPool, checkRest, maxCastLevel, poolMax, poolNow, restGain, type ManaRules, type RestGain } from './mana.ts';
import { STUDY_SOURCES, checkSpellRules, complexity, dailyProgress, extraRecipeSpells, finalCheckDC, gradeFinalCheck, isHybrid, learnGates, lineMastery, preview, quoteCast, quoteDual, resolveRules, scroll as scrollRule, studyCoin, studyDays, studyPoints, type LearnMissing, type StudySource } from './rules.ts';
import { STUDY_DAY_MIN, STUDY_SCHEMA, migrateStudy, openStudy, proficiency, saveStudy, studies, studyById, studyLongRest, type Study } from './study.ts';
import { randomInt } from 'node:crypto';
import { STATE_SCHEMA, castMemory, migrateState, normalizeAffinity, normalizeCasterLevels, restMemory, saveMemory } from './castState.ts';
import { bubbleNear, bubbleNeed, bubbleOf, bubbleOpen, makeBubbles, themesOf, type Bubble } from './bubbles.ts';
import { LINES_SCHEMA, MAX_LINES, PROFILE_FORMAT, PROFILE_SETTINGS, linesOfSpells, deleteLine, forgetSpell, lineById, lineByName, lines, normalizeLine, readProfile, saveLine, setLineSpells, setSpellLines } from './lines.ts';
import { eligibility, holding, normalizeRecipe, recipeById, recipes, tiers, type Eligibility, type Recipe } from './craft.ts';
import { readImport, saveImport } from './importers.ts';
import './compendium.ts';
import './feed.ts';
import { changeRoutes, studyRoom } from './changes.ts';
import { DEFAULT_PICKS, DEFAULT_STUDY_LIMIT, EDIT_MODES, GAIN_SCHEMA, checkPicks, checkStudyLimit, migrateGain } from './gain.ts';
import { costlyOf, fitsComponent, loreHint, matchComponents, weaveTags, weavesFor, weavesPerDay, weave as weaveSpells, weaveReach, weaveWay, waysIn, type Catalyst, type WeaveSpell } from './weave.ts';
import { bonusOf, type Roll } from '../sheet/bonuses.ts';
import { WEAVE_SCHEMA, deleteWeave, foundRecipe, highUsed, migrateWeave, pickOffer, savePickOffer, takeFromOffer, dayArcana, saveDayArcana, saveWeave, triedPair, weaveLongRest, weaves, weavesUsed, useWeave } from './weaveStore.ts';
import { facets, queryFrom, search } from './search.ts';
import { SCHEMA, addKnown, catalog, setVersion, character, findSpell, knownIds, knownRows, logEntry, playerIds, saveCharacter, saveCustom, setMeta, spellById, srd, type Character, type WorldSpell } from './store.ts';

// (app.ts imports the feature registry, so features write the audit row themselves.)
const audit = (db: DB, worldId: string, accountId: string, action: string, detail = '') => run(db, 'INSERT INTO audit (world_id, account_id, action, detail, at) VALUES (?, ?, ?, ?, ?)', worldId, accountId, action, detail.slice(0, 500), now());

// ---- settings --------------------------------------------------------------------------------------------

export const manaRules = (s: WorldSettings): ManaRules => ({
  on: featureSetting<boolean>(s, 'spellMana') === true,
  costs: featureSetting<number[]>(s, 'spellManaCosts') ?? DEFAULT_COSTS,
  pool: featureSetting<typeof DEFAULT_POOL>(s, 'spellManaPool') ?? DEFAULT_POOL,
  rest: featureSetting<typeof DEFAULT_REST>(s, 'spellManaRest') ?? DEFAULT_REST,
  maxLevel: featureSetting<typeof DEFAULT_MAX_LEVEL>(s, 'spellManaMaxLevel') ?? DEFAULT_MAX_LEVEL,
  overdraw: featureSetting<boolean>(s, 'spellManaOverdraw') === true,
  engine: featureSetting<boolean>(s, 'spellRulesOn') === true ? resolveRules(featureSetting(s, 'spellRules')) : null,
});
const craftOn = (s: WorldSettings) => featureSetting<boolean>(s, 'spellCrafting') === true;
const publicSrd = (s: WorldSettings) => featureSetting<boolean>(s, 'spellsPublicSrd') === true;
const settingsOf = (db: DB, worldId: string): WorldSettings => ({ ...DEFAULT_SETTINGS, ...parseJson(one<any>(db, 'SELECT settings FROM worlds WHERE id = ?', worldId)?.settings ?? '{}', {}) });

// ---- shapes ----------------------------------------------------------------------------------------------

/** A spell as a viewer gets it. Only the GM gets notes, the public flag and the source of a cost. */
function spellOut(s: WorldSpell, gm: boolean, r: ManaRules, known = false) {
  const base = {
    id: s.id, name: s.name, level: s.level, school: s.school, classes: s.classes, castingTime: s.castingTime, ritual: s.ritual, range: s.range,
    components: s.components, componentsText: componentsText(s), material: s.material, materialCost: s.materialCost, materialConsumed: s.materialConsumed,
    duration: s.duration, concentration: s.concentration, damageTypes: s.damageTypes, saves: s.saves, attack: s.attack, text: s.text,
    source: s.source, book: (s as { book?: string }).book, builtin: s.builtin, attribution: s.attribution, line: spellLine(s), manaCost: castCost(s, s.level, r), known,
    // Other versions of this spell (same name): in use or not (the GM may allow one).
    alternatives: s.alternatives ?? [], inUse: !s.hiddenBy,
  };
  return gm ? { ...base, kind: s.kind, public: s.public, manaOverride: s.manaOverride, gmNotes: s.gmNotes } : base;
}
/** Just enough to name a spell a player may not read in full. */
const spellStub = (s: WorldSpell | null, ref: string) => (s ? { id: s.id, name: s.name, level: s.level, school: s.school, line: spellLine(s) } : { id: ref, name: 'Unknown spell', level: 0, school: '', line: '' });

function charOut(db: DB, worldId: string, c: Character, r: ManaRules) {
  const max = poolMax(c, r);
  const m = r.on && r.engine ? castMemory(db, worldId, c.accountId) : null;
  const casting = m ? { dualAbility: m.dualAbility, silentAbility: m.silentAbility, turnLeveled: m.turnLeveled, surgeUsed: m.surgeUsed, dualUsed: m.dualUsed, dualPenalty: m.dualPenalty, echo: m.echo, highUsed: m.highUsed, affinity: m.affinity } : null;
  // Downtime days spent studying, all studies together (travel days never count), like DownTime's "spent".
  const studyDays = r.engine ? studies(db, worldId, c.accountId).reduce((t, x) => t + x.days, 0) : 0;
  return { ...c, studyDays, mana: r.on ? { on: true, now: poolNow(c, max), max, manual: c.manaMax !== null, maxCastLevel: maxCastLevel(c, r), ...(casting ? { casting } : {}) } : { on: false } };
}

function emitChar(d: Deps, worldId: string, accountId: string) {
  d.hub.emit(worldId, 'spells-char', { accountId }, gmAnd(accountId));
}

// ---- the routes ------------------------------------------------------------------------------------------

function routes(d: Deps) {
  const r = Router({ mergeParams: true });
  const { db } = d;
  const W = (res: Response) => ctx(res).world.id;
  const S = (res: Response) => settings(res);
  const R = (res: Response) => manaRules(S(res));

  // A rest taken on the world clock gives mana back (features/clock emits `rest` to server listeners only).
  d.hub.tap((worldId, type, data: any) => {
    if (type !== 'rest' || (data?.kind !== 'long' && data?.kind !== 'short')) return;
    const rules = manaRules(settingsOf(db, worldId));
    if (rules.on) applyRest(worldId, data.kind, rules, null);
  });

  // A DownTime task linked to a study ({kind: 'spell-study', ref: study id or spell id, or none}) earns study days as it is worked:
  // every 8 hours of downtime is one study day, however many days pass at once; the leftover minutes carry over.
  d.hub.tap((worldId, type, data: any) => {
    if (type !== 'downtime-day' || data?.link?.kind !== 'spell-study' || !data.accountId || !(data.minutes > 0)) return;
    // Study happens on downtime days only: a travel round's time never counts (time the GM adds outside a round does).
    if (data.travel === true || data.dayKind === 'travel') return;
    const rules = manaRules(settingsOf(db, worldId));
    if (!rules.engine) return;
    const ref = String(data.link.ref ?? '');
    // No ref (DownTime's ready-made "Study a spell"): the study they worked on last.
    const open_ = studies(db, worldId, data.accountId).filter((s) => s.status === 'studying');
    const x = ref ? open_.find((s) => s.id === ref || s.spellId === ref) : [...open_].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
    if (!x) return;
    const total = x.carryMin + Math.round(data.minutes);
    const n = Math.floor(total / STUDY_DAY_MIN);
    const per = dailyProgress(x.source, x.lab, rules.engine);
    const banked = Math.min(x.needed, x.banked + n * per);
    saveStudy(db, worldId, x.id, { carryMin: total % STUDY_DAY_MIN, ...(n ? { banked, days: x.days + n, status: banked >= x.needed ? 'ready' : 'studying' } : {}) });
    if (n) logEntry(db, worldId, x.accountId, 'study', null, { spellId: x.spellId, note: `${n} downtime day${n === 1 ? '' : 's'} of study (DownTime)` });
    d.hub.emit(worldId, 'spells-study', { accountId: x.accountId }, gmAnd(x.accountId));
  });

  function applyRest(worldId: string, kind: 'long' | 'short', rules: ManaRules, by: string | null, only?: string[]): { accountId: string; before: number | null; after: number | null }[] {
    const gain: RestGain = kind === 'long' ? rules.rest.long : rules.rest.short;
    const out: { accountId: string; before: number | null; after: number | null }[] = [];
    for (const aid of only ?? playerIds(db, worldId)) {
      if (rules.engine) { restMemory(db, worldId, aid, kind); if (kind === 'long') { studyLongRest(db, worldId, aid); weaveLongRest(db, worldId, aid); } }
      const c = character(db, worldId, aid);
      const max = poolMax(c, rules);
      if (max === null) continue;
      const cur = poolNow(c, max) ?? max;
      const next = restGain(gain, cur, max);
      if (next !== cur) {
        saveCharacter(db, worldId, aid, { mana: next });
        logEntry(db, worldId, aid, 'rest', by, { amount: next - cur, manaAfter: next, note: kind === 'long' ? 'Long rest' : 'Short rest' });
        emitChar(d, worldId, aid);
      }
      out.push({ accountId: aid, before: cur, after: next });
    }
    return out;
  }

  /** The account a request is about: `me`, or (for the GM) any player. Players may only name themselves. */
  function who(res: Response, raw: unknown): string {
    const v = String(raw ?? 'me');
    let aid = v === 'me' ? me(res) : v;
    // The GM's assistant names a character, not an account id: a name finds the member it belongs to.
    if (isGM(res) && aid !== me(res) && !memberIds(db, W(res), ['player', 'gm']).includes(aid)) {
      const fold = (x: string) => x.toLowerCase().replace(/\s+/g, ' ').trim();
      const all = Object.entries(names(db, W(res)));
      const hit = all.find(([, n]) => fold(n) === fold(v)) ?? all.find(([, n]) => fold(n).split(' ')[0] === fold(v).split(' ')[0]);
      const user = (db.prepare('SELECT a.id FROM accounts a JOIN members m ON m.account_id = a.id WHERE m.world_id = ? AND lower(a.username) = ?').get(W(res), fold(v)) as { id: string } | undefined)?.id;
      if (hit ?? user) aid = hit?.[0] ?? user!;
    }
    if (!isGM(res) && aid !== me(res)) throw new HttpError(404, 'Character not found');
    if (!memberIds(db, W(res), ['player', 'gm']).includes(aid)) throw new HttpError(404, 'Character not found');
    return aid;
  }

  /** What a viewer may read of the catalog: all for the GM; for anyone else, the spells they know and the public ones. */
  function visibleCatalog(res: Response): { list: WorldSpell[]; known: Set<string> } {
    const list = catalog(db, W(res), publicSrd(S(res)), { all: true });
    // Alternatives not in use stay out of lists (the Alternatives button shows them), unless already known.
    if (isGM(res)) return { list: list.filter((s) => !s.hiddenBy), known: new Set() };
    const known = knownIds(db, W(res), me(res));
    return { list: list.filter((s) => (s.public || known.has(s.id)) && (!s.hiddenBy || known.has(s.id))), known };
  }

  r.get('/', (_req, res) => {
    const s = S(res);
    const b = srd();
    const custom = all<any>(db, 'SELECT source, attribution, COUNT(*) AS n FROM spells_custom WHERE world_id = ? GROUP BY source, attribution ORDER BY source', W(res));
    const rules = R(res);
    res.json({
      srd: { name: b.name, version: b.version, license: b.license, attribution: b.attribution, count: b.spells.length },
      sources: isGM(res) ? custom.map((x) => ({ source: x.source, attribution: x.attribution, count: x.n })) : [...new Set(custom.map((x) => x.attribution).filter(Boolean))].map((a) => ({ attribution: a })),
      mana: { on: rules.on, costs: rules.costs, rest: rules.rest, maxLevel: rules.maxLevel.on, overdraw: rules.overdraw },
      crafting: { on: craftOn(s), approval: featureSetting<string>(s, 'spellCraftApproval'), hidden: featureSetting<string>(s, 'spellCraftHidden') },
      playerStats: featureSetting<boolean>(s, 'spellPlayerStats') !== false,
      publicSrd: publicSrd(s),
    });
  });

  // The spell rules engine's settings (Spell_Plan.md) and the preview tables. Nothing secret: players read it too.
  r.get('/rules', (_req, res) => {
    const s = S(res);
    const rules = resolveRules(featureSetting(s, 'spellRules'));
    res.json({ rules, preview: preview(R(res).costs, rules) });
  });

  r.get('/list', (req, res) => {
    const { list, known } = visibleCatalog(res);
    const f = queryFrom(req.query as Record<string, unknown>);
    let found = search(list, f);
    if (req.query.known === '1' && !isGM(res)) found = found.filter((s) => known.has(s.id));
    if (isGM(res) && req.query.public === '1') found = found.filter((s) => s.public);
    if (isGM(res) && req.query.public === '0') found = found.filter((s) => !s.public);
    const limit = Math.max(1, Math.min(5000, Number(req.query.limit) || 100));
    const offset = Math.max(0, Number(req.query.offset) || 0);
    const rules = R(res);
    const full = req.query.full === '1';
    res.json({
      total: found.length,
      spells: found.slice(offset, offset + limit).map((s) => {
        const o: any = spellOut(s, isGM(res), rules, known.has(s.id));
        if (!full) delete o.text;
        return o;
      }),
    });
  });

  r.get('/facets', (_req, res) => res.json(facets(visibleCatalog(res).list)));

  r.get('/s/:id', (req, res) => {
    const sid = String(req.params.id);
    const every = catalog(db, W(res), publicSrd(S(res)), { all: true });
    const s = every.find((x) => x.id === sid) ?? spellById(db, W(res), sid, publicSrd(S(res)));
    if (!s) throw new HttpError(404, 'Spell not found');
    const mine = isGM(res) ? new Set<string>() : knownIds(db, W(res), me(res));
    const known = mine.has(s.id);
    // A player reads an alternative version when they may read the copy in use (the Alternatives button).
    const main = s.hiddenBy ? every.find((x) => x.id === s.hiddenBy) : null;
    const readable = (x: WorldSpell | null | undefined) => !!x && (x.public || mine.has(x.id));
    if (!isGM(res) && !readable(s) && !readable(main)) throw new HttpError(404, 'Spell not found');
    res.json(spellOut(s, isGM(res), R(res), known));
  });

  /**
   * The GM's say on a version of a spell (another copy with the same name): 'main' shows it instead of the newest,
   * 'allowed' lets players use it beside the main one, null puts it back to an alternative not in use.
   */
  r.put('/s/:id/version', requireGM, (req, res) => {
    const s = catalog(db, W(res), publicSrd(S(res)), { all: true }).find((x) => x.id === String(req.params.id));
    if (!s) throw new HttpError(404, 'Spell not found');
    const role = req.body?.role ?? null;
    if (role !== null && role !== 'main' && role !== 'allowed') throw new HttpError(400, "role must be 'main', 'allowed' or null");
    setVersion(db, W(res), s.name, s.id, role);
    changed(res);
    const after = catalog(db, W(res), publicSrd(S(res)), { all: true }).find((x) => x.id === s.id)!;
    res.json(spellOut(after, true, R(res)));
  });

  // ---- the GM's own spells, settings per spell, import and export ----
  const changed = (res: Response) => d.hub.emit(W(res), 'spells', {}, everyone);

  r.post('/s', requireGM, (req, res) => {
    const s = normalizeSpell({ ...(req.body ?? {}), source: req.body?.source || 'Homebrew' }, 'Homebrew');
    const sid = saveCustom(db, W(res), s, 'homebrew');
    applyMeta(res, sid, req.body ?? {});
    audit(db, W(res), me(res), 'spells.create', s.name);
    changed(res);
    res.json(spellOut(spellById(db, W(res), sid, publicSrd(S(res)))!, true, R(res)));
  });

  r.put('/s/:id', requireGM, (req, res) => {
    const cur = spellById(db, W(res), String(req.params.id));
    if (!cur) throw new HttpError(404, 'Spell not found');
    if (cur.builtin) throw new HttpError(400, 'SRD spells cannot be edited; change their mana cost, notes or who may read them, or make a homebrew copy');
    const s = normalizeSpell({ ...cur, ...(req.body ?? {}), source: req.body?.source ?? cur.source }, cur.source);
    saveCustom(db, W(res), s, cur.kind === 'import' ? 'import' : 'homebrew', cur.attribution, cur.id);
    applyMeta(res, cur.id, req.body ?? {});
    audit(db, W(res), me(res), 'spells.edit', s.name);
    changed(res);
    res.json(spellOut(spellById(db, W(res), cur.id, publicSrd(S(res)))!, true, R(res)));
  });

  r.delete('/s/:id', requireGM, (req, res) => {
    const cur = spellById(db, W(res), String(req.params.id));
    if (!cur || cur.builtin) throw new HttpError(cur ? 400 : 404, cur ? 'SRD spells cannot be removed' : 'Spell not found');
    const used = recipes(db, W(res)).filter((x) => x.resultId === cur.id || x.prereqs.includes(cur.id));
    if (used.length) throw new HttpError(409, `${cur.name} is used by ${used.length} recipe${used.length === 1 ? '' : 's'}; change those first`);
    tx(db, () => {
      run(db, 'DELETE FROM spells_custom WHERE world_id = ? AND id = ?', W(res), cur.id);
      run(db, 'DELETE FROM spells_meta WHERE world_id = ? AND spell_id = ?', W(res), cur.id);
      run(db, 'DELETE FROM spells_known WHERE world_id = ? AND spell_id = ?', W(res), cur.id);
      forgetSpell(db, W(res), cur.id);
    });
    audit(db, W(res), me(res), 'spells.delete', cur.name);
    changed(res);
    res.json({ ok: true });
  });

  function applyMeta(res: Response, sid: string, b: any) {
    const patch: any = {};
    if (b.public !== undefined) patch.public = b.public === true;
    if (b.manaOverride !== undefined) {
      const n = b.manaOverride === null || b.manaOverride === '' ? null : Number(b.manaOverride);
      if (n !== null && (!Number.isInteger(n) || n < 0 || n > 999)) throw new HttpError(400, 'The mana cost must be 0 to 999, or empty for the table');
      patch.manaCost = n;
    }
    if (b.gmNotes !== undefined) patch.gmNotes = String(b.gmNotes ?? '').slice(0, 4000);
    if (Object.keys(patch).length) setMeta(db, W(res), sid, patch);
  }

  r.put('/s/:id/meta', requireGM, (req, res) => {
    const s = spellById(db, W(res), String(req.params.id));
    if (!s) throw new HttpError(404, 'Spell not found');
    applyMeta(res, s.id, req.body ?? {});
    changed(res);
    res.json(spellOut(spellById(db, W(res), s.id, publicSrd(S(res)))!, true, R(res)));
  });

  r.post('/public', requireGM, (req, res) => {
    const b = req.body ?? {};
    const ids: string[] = Array.isArray(b.ids) ? b.ids.map(String).slice(0, 5000) : [];
    const on = b.public === true;
    let n = 0;
    tx(db, () => { for (const sid of ids) if (spellById(db, W(res), sid)) { setMeta(db, W(res), sid, { public: on }); n++; } });
    changed(res);
    res.json({ changed: n });
  });

  r.get('/export', requireGM, (req, res) => {
    const own = catalog(db, W(res)).filter((s) => !s.builtin);
    if (req.query.format === 'csv') { res.type('text/csv').send(toCsv(own)); return; }
    res.json({ spells: own.map((s) => ({ ...spellOut(s, true, R(res)), id: undefined, line: undefined, componentsText: undefined })) });
  });

  r.post('/import/preview', requireGM, (req, res) => {
    const read = readImport(d, W(res), req.body ?? {});
    const dupes = read.spells.filter((s) => findDup(res, s.name, s.source)).length;
    res.json({ source: read.source, attribution: read.attribution, count: read.spells.length, duplicates: dupes, sample: read.spells.slice(0, 5).map((s) => ({ name: s.name, level: s.level, school: s.school, source: s.source, line: spellLine(s) })), warnings: read.warnings });
  });
  const findDup = (res: Response, name: string, source: string) => !!one(db, 'SELECT 1 FROM spells_custom WHERE world_id = ? AND name = ? COLLATE NOCASE AND source = ? COLLATE NOCASE', W(res), name, source) || (source === 'SRD 5.2.1' && srd().spells.some((x) => x.name.toLowerCase() === name.toLowerCase()));

  r.post('/import', requireGM, (req, res) => {
    const read = readImport(d, W(res), req.body ?? {});
    const out = tx(db, () => saveImport(d, W(res), read, req.body?.replace === true));
    if (req.body?.public === true) for (const a of [...out.added, ...out.replaced]) setMeta(db, W(res), a.id, { public: true });
    audit(db, W(res), me(res), 'spells.import', `${read.source}: ${out.added.length} added, ${out.replaced.length} replaced, ${out.skipped.length} skipped`);
    changed(res);
    res.json({ ...out, warnings: read.warnings });
  });

  // ---- characters: sheet, known spells, mana ----
  r.get('/characters', requireGM, (_req, res) => {
    const rules = R(res);
    res.json({ characters: playerIds(db, W(res)).map((aid) => ({ ...charOut(db, W(res), character(db, W(res), aid), rules), known: knownRows(db, W(res), aid).length })) });
  });

  r.get('/characters/:aid', (req, res) => {
    const aid = who(res, req.params.aid);
    const rules = R(res);
    const list = catalog(db, W(res), publicSrd(S(res)));
    const known = knownRows(db, W(res), aid);
    const kset = new Set(known.map((k) => k.spellId));
    res.json({ ...charOut(db, W(res), character(db, W(res), aid), rules), known: list.filter((s) => kset.has(s.id)).map((s) => ({ ...spellOut(s, isGM(res), rules, true), how: known.find((k) => k.spellId === s.id)?.how ?? '' })) });
  });

  r.put('/characters/:aid', requirePlayerOrGM, (req, res) => {
    const aid = who(res, req.params.aid);
    const b = req.body ?? {};
    const gm = isGM(res);
    if (!gm && featureSetting<boolean>(S(res), 'spellPlayerStats') === false) throw new HttpError(403, 'The GM keeps your ability scores in this world');
    const patch: Parameters<typeof saveCharacter>[3] = {};
    if (b.class !== undefined) patch.class = String(b.class ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (b.level !== undefined) {
      const n = b.level === null || b.level === '' ? null : Number(b.level);
      if (n !== null && (!Number.isInteger(n) || n < 1 || n > 20)) throw new HttpError(400, 'The level must be 1 to 20');
      patch.level = n;
    }
    if (b.abilities !== undefined) {
      if (!b.abilities || typeof b.abilities !== 'object') throw new HttpError(400, 'abilities must be an object like {"int": 13}');
      const ab: any = {};
      for (const [k, v] of Object.entries(b.abilities)) {
        if (!(ABILITIES as readonly string[]).includes(k)) throw new HttpError(400, `Unknown ability: ${k.slice(0, 20)}`);
        const n = v === null || v === '' ? null : Number(v);
        if (n !== null && (!Number.isInteger(n) || n < 1 || n > 30)) throw new HttpError(400, `${ABILITY_NAMES[k as Ability]} must be 1 to 30`);
        ab[k] = n;
      }
      patch.abilities = ab;
    }
    if (b.castingAbility !== undefined) {
      if (b.castingAbility && !['int', 'wis', 'cha'].includes(b.castingAbility)) throw new HttpError(400, 'The spellcasting ability must be int, wis or cha');
      patch.castingAbility = b.castingAbility || '';
    }
    if (b.manaMax !== undefined) {
      if (!gm) throw new HttpError(403, 'Only the GM sets a mana maximum by hand');
      const n = b.manaMax === null || b.manaMax === '' ? null : Number(b.manaMax);
      if (n !== null && (!Number.isInteger(n) || n < 0 || n > 9999)) throw new HttpError(400, 'The mana maximum must be 0 to 9999, or empty for the formula');
      patch.manaMax = n;
    }
    saveCharacter(db, W(res), aid, patch);
    if (!gm) audit(db, W(res), me(res), 'spells.sheet', JSON.stringify(patch).slice(0, 300));
    emitChar(d, W(res), aid);
    res.json(charOut(db, W(res), character(db, W(res), aid), R(res)));
  });

  r.post('/characters/:aid/known', requireGM, (req, res) => {
    const aid = who(res, req.params.aid);
    const s = findSpell(db, W(res), String(req.body?.spellId ?? req.body?.spell ?? ''));
    if (!s) throw new HttpError(404, 'Spell not found');
    if (addKnown(db, W(res), aid, s.id, 'gm')) logEntry(db, W(res), aid, 'learn', me(res), { spellId: s.id, note: `Given by the GM: ${s.name}` });
    emitChar(d, W(res), aid);
    res.json({ ok: true, spellId: s.id });
  });

  r.delete('/characters/:aid/known/:sid', requireGM, (req, res) => {
    const aid = who(res, req.params.aid);
    const sid = String(req.params.sid);
    if (!run(db, 'DELETE FROM spells_known WHERE world_id = ? AND account_id = ? AND spell_id = ?', W(res), aid, sid)) throw new HttpError(404, 'Not a known spell');
    logEntry(db, W(res), aid, 'forget', me(res), { spellId: sid, note: `Removed by the GM: ${spellById(db, W(res), sid)?.name ?? sid}` });
    emitChar(d, W(res), aid);
    res.json({ ok: true });
  });

  /** The GM changes anyone's mana; a player changes their own (a potion, say) with a reason, within 0 and their maximum. Every change is logged. */
  r.post('/characters/:aid/mana', requirePlayerOrGM, (req, res) => {
    const aid = who(res, req.params.aid);
    const rules = R(res);
    if (!rules.on) throw new HttpError(409, 'Mana is off in this world');
    const b = req.body ?? {};
    const dm = isGM(res);
    if (!dm) {
      if (featureSetting<boolean>(S(res), 'spellManaPlayerEdit') === false) throw new HttpError(403, 'The GM changes mana in this world');
      if (!String(b.note ?? '').trim()) throw new HttpError(400, 'Say why the mana changes (a potion, a spell, ...)');
    }
    const c = character(db, W(res), aid);
    const max = poolMax(c, rules);
    const cur = poolNow(c, max) ?? 0;
    let next: number;
    if (b.full === true) next = max ?? cur;
    else if (b.set !== undefined) next = Number(b.set);
    else next = cur + Number(b.delta);
    if (!Number.isInteger(next) || next < -9999 || next > 99999) throw new HttpError(400, 'Send delta (a whole number), set (the new amount) or full: true');
    if (!dm && max !== null) next = Math.max(Math.min(next, max), Math.min(cur, 0));
    saveCharacter(db, W(res), aid, { mana: next });
    logEntry(db, W(res), aid, 'adjust', me(res), { amount: next - cur, manaAfter: next, note: String(b.note ?? '').slice(0, 200) || 'Adjusted by the GM' });
    audit(db, W(res), me(res), dm ? 'spells.mana' : 'spells.mana.player', `${aid} ${cur} -> ${next}`);
    emitChar(d, W(res), aid);
    res.json(charOut(db, W(res), character(db, W(res), aid), rules));
  });

  // ---- the spell rules engine in play (Spell_Plan.md §3-4; world setting spellRulesOn) ----

  /** The spell a cast names, the level to cast it at, and that the caster may use it. */
  function castTarget(res: Response, aid: string, ref: unknown, level: unknown, toLearn = false) {
    // By id, or by name (the assistant often has only the name).
    const key = String(ref ?? '');
    const byName = (list: WorldSpell[]) => list.find((x) => x.id === key) ?? list.find((x) => x.name.toLowerCase() === key.trim().toLowerCase()) ?? null;
    const s = toLearn ? byName(catalog(db, W(res), publicSrd(S(res)))) : spellById(db, W(res), key) ?? findSpell(db, W(res), key);
    if (!s) throw new HttpError(404, 'Spell not found');
    if (toLearn && !isGM(res) && s.kind !== 'srd' && !s.public && !recipes(db, W(res)).some((x) => x.resultId === s.id && !x.draft && x.visibility === 'visible')) throw new HttpError(404, 'Spell not found');
    if (!toLearn && !isGM(res) && !knownIds(db, W(res), aid).has(s.id)) throw new HttpError(s.public ? 403 : 404, s.public ? 'You do not know this spell' : 'Spell not found');
    const at = level === undefined || level === null || level === '' ? s.level : Number(level);
    if (!Number.isInteger(at) || at < s.level || at > 9) throw new HttpError(400, `Cast ${s.name} at level ${s.level} to 9`);
    return { s, at };
  }

  /** What casting would cost and whether it may happen now, from the character's pool and cast memory. */
  function quote(res: Response, aid: string, s: WorldSpell, at: number) {
    const rules = R(res);
    if (!rules.on || !rules.engine) throw new HttpError(409, 'The spell rules are off in this world');
    const c = character(db, W(res), aid);
    const max = poolMax(c, rules);
    if (max === null) throw new HttpError(409, 'Set the character level, caster levels or a mana maximum first');
    const lim = maxCastLevel(c, rules);
    if (lim !== null && at > 0 && at > lim) throw new HttpError(409, `${c.name || 'This character'} casts spells of level ${lim} or lower`);
    const m = castMemory(db, W(res), aid);
    const charLevel = c.level ?? Object.values(c.casterLevels ?? {}).reduce((a, b) => a + (b ?? 0), 0);
    const q = quoteCast({ level: s.level, manaCost: s.manaOverride ?? s.manaCost ?? null }, at, {
      mana: poolNow(c, max) ?? max, max, characterLevel: charLevel, leveledThisTurn: m.turnLeveled, surgeUsed: m.surgeUsed,
      echoCount: m.echo[s.id] ?? 0, highUsed: m.highUsed.includes(s.id),
    }, rules.costs, rules.engine);
    return { q, c, max, m, charLevel };
  }

  r.post('/cast/quote', requirePlayerOrGM, (req, res) => {
    const b = req.body ?? {};
    const aid = who(res, b.accountId ?? 'me');
    const { s, at } = castTarget(res, aid, b.spellId, b.level);
    const { q } = quote(res, aid, s, at);
    res.json({ spellId: s.id, ...q });
  });

  /** Caster levels (the player too, when they keep their own sheet) and the Dual cast ability (the GM only). */
  r.put('/characters/:aid/caster', requirePlayerOrGM, (req, res) => {
    const aid = who(res, req.params.aid);
    const b = req.body ?? {};
    const dm = isGM(res);
    const patch: Parameters<typeof saveMemory>[3] = {};
    if (b.casterLevels !== undefined) {
      if (!dm && featureSetting<boolean>(S(res), 'spellPlayerStats') === false) throw new HttpError(403, 'The GM keeps your spell sheet in this world');
      try { patch.casterLevels = normalizeCasterLevels(b.casterLevels); } catch (e: any) { throw new HttpError(400, e.message); }
    }
    if (b.affinity !== undefined) {
      if (!dm) throw new HttpError(403, 'Only the Game Master sets what a character learns faster');
      try { patch.affinity = normalizeAffinity(b.affinity); } catch (e: any) { throw new HttpError(400, e.message); }
    }
    for (const k of ['dualAbility', 'silentAbility'] as const) {
      if (b[k] === undefined) continue;
      if (!dm) throw new HttpError(403, `Only the GM grants ${k === 'dualAbility' ? 'Dual cast' : 'Silent casting'}`);
      if (typeof b[k] !== 'boolean') throw new HttpError(400, `${k} must be true or false`);
      patch[k] = b[k];
    }
    saveMemory(db, W(res), aid, patch);
    audit(db, W(res), me(res), 'spells.caster', JSON.stringify(patch).slice(0, 300));
    emitChar(d, W(res), aid);
    res.json(charOut(db, W(res), character(db, W(res), aid), R(res)));
  });

  /** A new turn: the one-leveled-spell-per-turn count starts again. */
  r.post('/characters/:aid/turn', requirePlayerOrGM, (req, res) => {
    const aid = who(res, req.params.aid);
    saveMemory(db, W(res), aid, { turnLeveled: 0 });
    emitChar(d, W(res), aid);
    res.json(charOut(db, W(res), character(db, W(res), aid), R(res)));
  });

  /** Dual cast: the same spell twice (empower) or two known spells (fuse). Without `arcana` it only quotes. */
  function dual(res: Response, b: any, commit: boolean) {
    const aid = who(res, b.accountId ?? 'me');
    const rules = R(res);
    if (!rules.on || !rules.engine) throw new HttpError(409, 'The spell rules are off in this world');
    const A = castTarget(res, aid, b.spellA, undefined).s;
    const B = castTarget(res, aid, b.spellB ?? b.spellA, undefined).s;
    if (A.level === 0 || B.level === 0) throw new HttpError(400, 'Dual cast is for leveled spells');
    const c = character(db, W(res), aid);
    const max = poolMax(c, rules);
    if (max === null) throw new HttpError(409, 'Set the character level, caster levels or a mana maximum first');
    const m = castMemory(db, W(res), aid);
    const q = quoteDual({ id: A.id, level: A.level, manaCost: A.manaOverride ?? A.manaCost ?? null, concentration: A.concentration }, { id: B.id, level: B.level, manaCost: B.manaOverride ?? B.manaCost ?? null, concentration: B.concentration },
      { characterLevel: c.level ?? 0, hasAbility: m.dualAbility, usedSinceShortRest: m.dualUsed, penalty: m.dualPenalty }, rules.costs, rules.engine);
    const cur = poolNow(c, max) ?? max;
    if (rules.engine.oneLeveledPerTurn && m.turnLeveled >= 1) q.reasons.push('A leveled spell was already cast this turn');
    if (cur < q.cost) q.reasons.push(`Not enough mana (needs ${q.cost}, has ${cur})`);
    q.allowed = q.reasons.length === 0;
    const out = { kind: A.id === B.id ? 'empower' : 'fuse', ...q, mana: cur };
    if (!commit) return out;
    if (!q.allowed) throw new HttpError(409, q.reasons.join('; '));
    const roll = Number(b.arcana);
    if (!Number.isFinite(roll)) throw new HttpError(400, 'arcana must be the Arcana check total');
    const success = roll >= q.dc;
    const after = cur - q.cost;
    tx(db, () => {
      saveCharacter(db, W(res), aid, { mana: after });
      saveMemory(db, W(res), aid, { dualUsed: true, turnLeveled: m.turnLeveled + 1, dualPenalty: success ? 0 : rules.engine!.dualCast.failPenalty });
      logEntry(db, W(res), aid, 'cast', me(res), { spellId: A.id, amount: -q.cost, manaAfter: after, note: `Dual cast (${out.kind}): ${A.name}${A.id === B.id ? '' : ` + ${B.name}`}, Arcana ${roll} vs ${q.dc}: ${success ? 'success' : 'failed'}` });
    });
    emitChar(d, W(res), aid);
    return { ...out, success, mana: after };
  }
  r.post('/dual/quote', requirePlayerOrGM, (req, res) => res.json(dual(res, req.body ?? {}, false)));
  r.post('/dual', requirePlayerOrGM, (req, res) => res.json(dual(res, req.body ?? {}, true)));

  r.post('/cast', requirePlayerOrGM, (req, res) => {
    const b = req.body ?? {};
    const aid = who(res, b.accountId ?? 'me');
    const rules = R(res);
    const s = spellById(db, W(res), String(b.spellId ?? ''));
    if (!s) throw new HttpError(404, 'Spell not found');
    const known = knownIds(db, W(res), aid);
    if (!isGM(res) && !known.has(s.id)) throw new HttpError(s.public ? 403 : 404, s.public ? 'You do not know this spell' : 'Spell not found');
    const at = b.level === undefined || b.level === null || b.level === '' ? s.level : Number(b.level);
    if (!Number.isInteger(at) || at < s.level || at > 9) throw new HttpError(400, `Cast it at level ${s.level} to 9`);
    if (!rules.on) {
      logEntry(db, W(res), aid, 'cast', me(res), { spellId: s.id, note: `${s.name}${at > s.level ? ` at level ${at}` : ''}` });
      emitChar(d, W(res), aid);
      return res.json({ ok: true, cost: 0, mana: null });
    }
    if (rules.engine) {
      const out = tx(db, () => {
        const { q, max, m } = quote(res, aid, s, at);
        if (b.silent === true && !m.silentAbility) throw new HttpError(409, 'Silent casting is an ability the GM grants');
        if (!q.allowed) throw new HttpError(409, q.reasons.join('; '));
        const comp = castComponent(res, aid, s, isGM(res) && b.force === true);
        saveCharacter(db, W(res), aid, { mana: q.manaAfter });
        if (s.level > 0) {
          const e = rules.engine!;
          saveMemory(db, W(res), aid, {
            turnLeveled: m.turnLeveled + 1,
            surgeUsed: m.surgeUsed || q.surge,
            echo: { ...m.echo, [s.id]: (m.echo[s.id] ?? 0) + 1 },
            highUsed: e.highLevelLimit.on && at >= e.highLevelLimit.fromLevel && !m.highUsed.includes(s.id) ? [...m.highUsed, s.id] : m.highUsed,
          });
        }
        logEntry(db, W(res), aid, 'cast', me(res), { spellId: s.id, amount: -q.cost, manaAfter: q.manaAfter, note: `${s.name}${at > s.level ? ` at level ${at}` : ''}${q.surge ? ' (surge)' : ''}${b.silent === true ? ' (silent)' : ''}${comp?.used ? ` (used ${comp.name})` : ''}` });
        return { cost: q.cost, mana: q.manaAfter, max, breakdown: q.breakdown, saves: q.saves, surge: q.surge, lowMana: q.lowMana, silent: b.silent === true, component: comp };
      });
      emitChar(d, W(res), aid);
      return res.json({ ok: true, ...out });
    }
    const out = tx(db, () => {
      const c = character(db, W(res), aid);
      const max = poolMax(c, rules);
      if (max === null) throw new HttpError(409, 'Set the character level (or a mana maximum) first');
      const lim = maxCastLevel(c, rules);
      if (lim !== null && at > lim && at > 0) throw new HttpError(409, `At level ${c.level ?? '?'} mana casts spells of level ${lim} or lower`);
      const cur = poolNow(c, max) ?? max;
      const cost = castCost(s, at, rules);
      if (cur - cost < 0 && !rules.overdraw) throw new HttpError(409, `Not enough mana: ${s.name}${at > s.level ? ` at level ${at}` : ''} costs ${cost}, you have ${cur}`);
      saveCharacter(db, W(res), aid, { mana: cur - cost });
      logEntry(db, W(res), aid, 'cast', me(res), { spellId: s.id, amount: -cost, manaAfter: cur - cost, note: `${s.name}${at > s.level ? ` at level ${at}` : ''}` });
      return { cost, mana: cur - cost, max };
    });
    emitChar(d, W(res), aid);
    res.json({ ok: true, ...out });
  });

  r.post('/rest', requireGM, (req, res) => {
    const kind = req.body?.kind === 'short' ? 'short' : req.body?.kind === 'long' ? 'long' : null;
    if (!kind) throw new HttpError(400, 'kind must be long or short');
    const rules = R(res);
    if (!rules.on) throw new HttpError(409, 'Mana is off in this world');
    const only = Array.isArray(req.body?.accountIds) ? req.body.accountIds.map(String).filter((x: string) => playerIds(db, W(res)).includes(x)) : undefined;
    res.json({ characters: applyRest(W(res), kind, rules, me(res), only) });
  });

  r.get('/log', (req, res) => {
    const aid = isGM(res) ? (req.query.account ? who(res, req.query.account) : null) : me(res);
    const rows = all<any>(db, `SELECT * FROM spells_log WHERE world_id = ? ${aid ? 'AND account_id = ?' : ''} ORDER BY at DESC, rowid DESC LIMIT 200`, W(res), ...(aid ? [aid] : []));
    res.json({ log: rows.map((x) => ({ id: x.id, accountId: x.account_id, kind: x.kind, spellId: x.spell_id, amount: x.amount, manaAfter: x.mana_after, note: x.note, by: x.by_id, at: x.at })) });
  });

  // ---- crafting: recipes ----
  const nameOf = (res: Response) => { const m = new Map(catalog(db, W(res)).map((s) => [s.id, s.name])); return (sid: string) => m.get(sid) ?? 'Unknown spell'; };
  const recipesChanged = (res: Response) => d.hub.emit(W(res), 'spells-recipes', {}, everyone);

  function recipeOut(res: Response, rc: Recipe, tier: number, el: Eligibility | null, holdings?: (n: string) => number) {
    const pub = publicSrd(S(res));
    const result = spellById(db, W(res), rc.resultId, pub);
    const base = {
      id: rc.id, tier,
      result: spellStub(result, rc.resultId),
      prereqs: rc.prereqs.map((p) => spellStub(spellById(db, W(res), p, pub), p)),
      items: rc.items.map((it) => ({ ...it, ...(holdings ? { have: holdings(it.name) } : {}) })),
      stats: rc.stats, minLevel: rc.minLevel, manaCost: rc.manaCost,
      ...(el ? { status: el.status, missing: el.missing, met: el.met, total: el.total } : {}),
    };
    return isGM(res) ? { ...base, visibility: rc.visibility, gmNotes: rc.gmNotes, draft: rc.draft, createdBy: rc.createdBy, createdAt: rc.createdAt, updatedAt: rc.updatedAt } : base;
  }

  r.get('/recipes', (req, res) => {
    const all_ = recipes(db, W(res));
    const t = tiers(all_.filter((x) => !x.draft));
    if (isGM(res)) {
      const tAll = tiers(all_);
      return res.json({ recipes: all_.map((x) => recipeOut(res, x, tAll.get(x.id) ?? 1, null)) });
    }
    if (!craftOn(S(res))) return res.json({ enabled: false, recipes: [], mystery: 0 });
    const live = all_.filter((x) => !x.draft);
    const hidden = live.filter((x) => x.visibility === 'hidden');
    res.json({ enabled: true, recipes: live.filter((x) => x.visibility === 'visible').map((x) => recipeOut(res, x, t.get(x.id) ?? 1, null)), mystery: featureSetting<string>(S(res), 'spellCraftHidden') === 'hide' ? 0 : hidden.length });
    void req;
  });

  const resolver = (res: Response) => (ref: string) => findSpell(db, W(res), ref);

  r.post('/recipes', requireGM, (req, res) => {
    const x = normalizeRecipe(req.body ?? {}, resolver(res));
    const rid = id('rcp_');
    run(db, 'INSERT INTO spells_recipes (id, world_id, result_id, prereqs, items, stats, min_level, mana_cost, visibility, gm_notes, draft, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      rid, W(res), x.resultId, JSON.stringify(x.prereqs), JSON.stringify(x.items), JSON.stringify(x.stats), x.minLevel, x.manaCost, x.visibility, x.gmNotes, x.draft ? 1 : 0, req.body?.createdBy === 'assistant' ? 'assistant' : me(res), now(), now());
    audit(db, W(res), me(res), x.draft ? 'spells.recipe.draft' : 'spells.recipe.create', nameOf(res)(x.resultId));
    recipesChanged(res);
    const rc = recipeById(db, W(res), rid)!;
    res.json(recipeOut(res, rc, tiers(recipes(db, W(res))).get(rid) ?? 1, null));
  });

  r.put('/recipes/:rid', requireGM, (req, res) => {
    const cur = recipeById(db, W(res), String(req.params.rid));
    if (!cur) throw new HttpError(404, 'Recipe not found');
    const x = normalizeRecipe({ result: cur.resultId, prereqs: cur.prereqs, items: cur.items, stats: cur.stats, minLevel: cur.minLevel, manaCost: cur.manaCost, visibility: cur.visibility, gmNotes: cur.gmNotes, draft: cur.draft, ...(req.body ?? {}) }, resolver(res));
    run(db, 'UPDATE spells_recipes SET result_id = ?, prereqs = ?, items = ?, stats = ?, min_level = ?, mana_cost = ?, visibility = ?, gm_notes = ?, draft = ?, updated_at = ? WHERE world_id = ? AND id = ?',
      x.resultId, JSON.stringify(x.prereqs), JSON.stringify(x.items), JSON.stringify(x.stats), x.minLevel, x.manaCost, x.visibility, x.gmNotes, x.draft ? 1 : 0, now(), W(res), cur.id);
    audit(db, W(res), me(res), 'spells.recipe.edit', nameOf(res)(x.resultId));
    recipesChanged(res);
    res.json(recipeOut(res, recipeById(db, W(res), cur.id)!, tiers(recipes(db, W(res))).get(cur.id) ?? 1, null));
  });

  r.post('/recipes/:rid/approve', requireGM, (req, res) => {
    if (!run(db, 'UPDATE spells_recipes SET draft = 0, updated_at = ? WHERE world_id = ? AND id = ?', now(), W(res), String(req.params.rid))) throw new HttpError(404, 'Recipe not found');
    audit(db, W(res), me(res), 'spells.recipe.approve', String(req.params.rid));
    recipesChanged(res);
    res.json({ ok: true });
  });

  r.delete('/recipes/:rid', requireGM, (req, res) => {
    const rid = String(req.params.rid);
    if (!run(db, 'DELETE FROM spells_recipes WHERE world_id = ? AND id = ?', W(res), rid)) throw new HttpError(404, 'Recipe not found');
    run(db, "UPDATE spells_learn SET status = 'cancelled', reason = 'The recipe was removed', decided_at = ? WHERE world_id = ? AND recipe_id = ? AND status = 'pending'", now(), W(res), rid);
    audit(db, W(res), me(res), 'spells.recipe.delete', rid);
    recipesChanged(res);
    res.json({ ok: true });
  });

  /** Recipes by spell name, for moving them between worlds. */
  r.get('/recipes/export', requireGM, (_req, res) => {
    const n = nameOf(res);
    res.json({ format: 'alexandria-spell-recipes', version: 1, recipes: recipes(db, W(res)).map((x) => ({ result: n(x.resultId), prereqs: x.prereqs.map(n), items: x.items, stats: x.stats, minLevel: x.minLevel, manaCost: x.manaCost, visibility: x.visibility, gmNotes: x.gmNotes, draft: x.draft })) });
  });

  /** Add recipes from an import or a profile (by spell name or id); a recipe already there is skipped. With `dry`, only counts. */
  function importRecipeList(res: Response, list: any[], replace: boolean, dry: boolean, inTx = false): { added: number; skipped: string[] } {
    const out = { added: 0, skipped: [] as string[] };
    const sig = (x: { resultId: string; prereqs: string[] }) => `${x.resultId}|${[...x.prereqs].sort().join(',')}`;
    const have = new Set(replace ? [] : recipes(db, W(res)).map(sig));
    const go = () => {
      if (replace && !dry) run(db, 'DELETE FROM spells_recipes WHERE world_id = ?', W(res));
      list.forEach((raw: any, i: number) => {
        let x;
        try { x = normalizeRecipe(raw, resolver(res)); } catch (e: any) { out.skipped.push(`Recipe ${i + 1}: ${e.message}`); return; }
        if (have.has(sig(x))) { out.skipped.push(`Recipe ${i + 1}: already there`); return; }
        have.add(sig(x));
        if (!dry) run(db, 'INSERT INTO spells_recipes (id, world_id, result_id, prereqs, items, stats, min_level, mana_cost, visibility, gm_notes, draft, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
          id('rcp_'), W(res), x.resultId, JSON.stringify(x.prereqs), JSON.stringify(x.items), JSON.stringify(x.stats), x.minLevel, x.manaCost, x.visibility, x.gmNotes, x.draft ? 1 : 0, me(res), now(), now());
        out.added++;
      });
    };
    if (dry || inTx) go(); else tx(db, go);
    return out;
  }

  r.post('/recipes/import', requireGM, (req, res) => {
    const b = req.body ?? {};
    let list = b.recipes ?? b.json;
    if (typeof list === 'string') { try { list = JSON.parse(list); } catch { throw new HttpError(400, 'That is not valid JSON'); } }
    if (list && !Array.isArray(list) && Array.isArray(list.recipes)) list = list.recipes;
    if (!Array.isArray(list) || list.length > 2000) throw new HttpError(400, 'Send recipes: a list of up to 2000 recipes');
    const res2 = importRecipeList(res, list, b.replace === true, false);
    audit(db, W(res), me(res), 'spells.recipe.import', `${res2.added} added, ${res2.skipped.length} skipped`);
    recipesChanged(res);
    res.json(res2);
  });

  // ---- spell lines (Spell_Plan.md §5) ----
  const linesChanged = (res: Response) => d.hub.emit(W(res), 'spells-lines', {}, everyone);
  /** Lines with their spells; a player gets only the spells they may read. */
  r.get('/lines', (_req, res) => {
    const visible = new Set(visibleCatalog(res).list.map((x) => x.id));
    res.json({ lines: lines(db, W(res)).map((l) => ({ ...l, spells: isGM(res) ? l.spells : l.spells.filter((x) => visible.has(x)) })) });
  });

  /** Spells of a line from names or ids; unknown ones are a 400 naming them. */
  function lineSpellIds(res: Response, refs: unknown): string[] {
    if (refs === undefined) return [];
    if (!Array.isArray(refs) || refs.length > 1000) throw new HttpError(400, 'spells must be a list of up to 1000 spell names or ids');
    const out: string[] = [];
    const unknown: string[] = [];
    for (const ref of refs) { const x = findSpell(db, W(res), String(ref ?? '').trim()); if (x) out.push(x.id); else unknown.push(String(ref).slice(0, 60)); }
    if (unknown.length) throw new HttpError(400, `Unknown spell${unknown.length === 1 ? '' : 's'}: ${unknown.slice(0, 5).join(', ')}`);
    return out;
  }

  r.post('/lines', requireGM, (req, res) => {
    const x = normalizeLine(req.body);
    if (lineByName(db, W(res), x.name)) throw new HttpError(409, `There is already a line called ${x.name}`);
    const spells = lineSpellIds(res, req.body?.spells);
    const lid = tx(db, () => { const lid = saveLine(db, W(res), x); if (req.body?.spells !== undefined) setLineSpells(db, W(res), lid, spells); return lid; });
    audit(db, W(res), me(res), 'spells.line.create', x.name);
    linesChanged(res);
    res.status(201).json(lineById(db, W(res), lid));
  });

  r.put('/lines/:lid', requireGM, (req, res) => {
    const cur = lineById(db, W(res), String(req.params.lid));
    if (!cur) throw new HttpError(404, 'Line not found');
    const x = normalizeLine({ name: cur.name, color: cur.color, theme: cur.theme, ...req.body });
    const spells = lineSpellIds(res, req.body?.spells);
    tx(db, () => { saveLine(db, W(res), x, cur.id); if (req.body?.spells !== undefined) setLineSpells(db, W(res), cur.id, spells); });
    audit(db, W(res), me(res), 'spells.line.update', x.name);
    linesChanged(res);
    res.json(lineById(db, W(res), cur.id));
  });

  r.delete('/lines/:lid', requireGM, (req, res) => {
    const cur = lineById(db, W(res), String(req.params.lid));
    if (!cur) throw new HttpError(404, 'Line not found');
    tx(db, () => deleteLine(db, W(res), cur.id));
    audit(db, W(res), me(res), 'spells.line.delete', cur.name);
    linesChanged(res);
    res.json({ ok: true });
  });

  /** The lines of one spell, by line id or name. */
  r.put('/s/:id/lines', requireGM, (req, res) => {
    const sp = spellById(db, W(res), String(req.params.id));
    if (!sp) throw new HttpError(404, 'Spell not found');
    const refs = req.body?.lines;
    if (!Array.isArray(refs) || refs.length > MAX_LINES) throw new HttpError(400, `lines must be a list of up to ${MAX_LINES} line ids or names`);
    const all_ = lines(db, W(res));
    const ids = refs.map((ref: unknown) => { const v = String(ref ?? '').trim(); const l = all_.find((x) => x.id === v || x.name.toLowerCase() === v.toLowerCase()); if (!l) throw new HttpError(400, `Unknown line: ${v.slice(0, 40)}`); return l.id; });
    tx(db, () => setSpellLines(db, W(res), sp.id, ids));
    audit(db, W(res), me(res), 'spells.line.tag', sp.name);
    linesChanged(res);
    res.json({ spellId: sp.id, lines: [...new Set(ids)] });
  });

  // ---- the spell rules profile (Spell_Plan.md step 2): settings, lines and recipes, by spell name ----
  r.get('/profile/export', requireGM, (_req, res) => {
    const s = S(res);
    const n = nameOf(res);
    const stored = parseJson<Record<string, unknown>>(one<any>(db, 'SELECT settings FROM worlds WHERE id = ?', W(res))?.settings ?? '{}', {});
    res.json({
      format: PROFILE_FORMAT, version: 1,
      settings: Object.fromEntries(PROFILE_SETTINGS.map((k) => [k, k === 'spellRules' ? (stored.spellRules ?? {}) : featureSetting(s, k)])),
      lines: lines(db, W(res)).map((l) => ({ name: l.name, color: l.color, theme: l.theme, spells: l.spells.map(n) })),
      recipes: recipes(db, W(res)).map((x) => ({ result: n(x.resultId), prereqs: x.prereqs.map(n), items: x.items, stats: x.stats, minLevel: x.minLevel, manaCost: x.manaCost, visibility: x.visibility, gmNotes: x.gmNotes, draft: x.draft })),
    });
  });

  /**
   * What importing a profile would do, without doing it (`dry`), or do it.
   * Settings are checked as a whole first: one bad value refuses the import.
   * Lines merge by name; a spell this world lacks is skipped and named.
   * Recipes are added unless already there; `replace: true` clears the
   * world's lines and recipes first.
   */
  function applyProfile(res: Response, body: any, dry: boolean) {
    const p = readProfile(body);
    const replace = body?.replace === true;
    const patch = (p.settings ?? {}) as Record<string, unknown>;
    let next: WorldSettings;
    try { next = mergeSettings(S(res), patch); } catch (e: any) { throw new HttpError(400, e.message); }
    const changedSettings = Object.keys(patch).filter((k) => JSON.stringify((S(res) as any)[k]) !== JSON.stringify(patch[k]));
    const have = new Map(lines(db, W(res)).map((l) => [l.name.toLowerCase(), l]));
    const plan = { lines: { added: [] as string[], updated: [] as string[] }, missingSpells: [] as string[], tags: 0 };
    const parsed = (p.lines ?? []).map((raw: any, i: number) => {
      let x;
      try { x = normalizeLine(raw); } catch (e: any) { throw new HttpError(400, `Line ${i + 1}: ${e.message}`); }
      const ids: string[] = [];
      for (const ref of Array.isArray(raw.spells) ? raw.spells.slice(0, 1000) : []) {
        const sp = findSpell(db, W(res), String(ref ?? '').trim());
        if (sp) ids.push(sp.id); else plan.missingSpells.push(`${x.name}: ${String(ref).slice(0, 60)}`);
      }
      (!replace && have.has(x.name.toLowerCase()) ? plan.lines.updated : plan.lines.added).push(x.name);
      plan.tags += new Set(ids).size;
      return { x, ids };
    });
    const recipeList = Array.isArray(p.recipes) ? p.recipes : [];
    if (dry) return { settings: changedSettings, ...plan, recipes: importRecipeList(res, recipeList, replace, true) };
    const out = tx(db, () => {
      run(db, 'UPDATE worlds SET settings = ? WHERE id = ?', JSON.stringify(next), W(res));
      if (replace) for (const l of have.values()) deleteLine(db, W(res), l.id);
      for (const { x, ids } of parsed) setLineSpells(db, W(res), saveLine(db, W(res), x), ids);
      return { settings: changedSettings, ...plan, recipes: importRecipeList(res, recipeList, replace, false, true) };
    });
    audit(db, W(res), me(res), 'spells.profile.import', `${changedSettings.length} settings, ${parsed.length} lines, ${out.recipes.added} recipes`);
    d.hub.emitPer(W(res), 'settings', (v) => settingsFor(next, v.role));
    linesChanged(res);
    recipesChanged(res);
    return out;
  }

  r.post('/profile/import/preview', requireGM, (req, res) => res.json(applyProfile(res, req.body, true)));
  r.post('/profile/import', requireGM, (req, res) => res.json(applyProfile(res, req.body, false)));

  // ---- the codex of one character: learned, learnable now, and what is next ----
  function codexFor(res: Response, aid: string) {
    const s = S(res);
    const rules = R(res);
    const c = character(db, W(res), aid);
    const max = poolMax(c, rules);
    const manaNow = poolNow(c, max);
    const known = knownIds(db, W(res), aid);
    const list = catalog(db, W(res), publicSrd(s));
    const knownRowsList = knownRows(db, W(res), aid);
    const learned = list.filter((x) => known.has(x.id)).map((x) => ({ ...spellOut(x, isGM(res), rules, true), how: knownRowsList.find((k) => k.spellId === x.id)?.how ?? '' }));
    const on = craftOn(s);
    const gm = isGM(res);
    const all_ = recipes(db, W(res)).filter((x) => !x.draft);
    const t = tiers(all_);
    const pending = new Map(all<any>(db, "SELECT id, recipe_id FROM spells_learn WHERE world_id = ? AND account_id = ? AND status = 'pending'", W(res), aid).map((x) => [x.recipe_id, x.id]));
    const n = nameOf(res);
    const hold = (nm: string) => holding(db, W(res), aid, nm);
    const shown = all_.filter((x) => gm || x.visibility === 'visible');
    const rows = on || gm ? shown.map((x) => {
      const el = eligibility(db, W(res), x, c, known, n, { on: rules.on, now: manaNow });
      return { ...recipeOut(res, x, t.get(x.id) ?? 1, el, hold), pending: pending.get(x.id) ?? null };
    }) : [];
    const mystery = !on || gm || featureSetting<string>(s, 'spellCraftHidden') === 'hide' ? [] : all_.filter((x) => x.visibility === 'hidden' && !known.has(x.resultId)).map((x) => ({ mystery: true, buildsOnKnown: x.prereqs.some((p) => known.has(p)) }));
    const reqs = all<any>(db, 'SELECT * FROM spells_learn WHERE world_id = ? AND account_id = ? ORDER BY at DESC LIMIT 30', W(res), aid);
    return {
      crafting: { on, approval: featureSetting<string>(s, 'spellCraftApproval'), playerStats: featureSetting<boolean>(s, 'spellPlayerStats') !== false },
      character: charOut(db, W(res), c, rules),
      learned,
      ready: rows.filter((x) => x.status === 'ready'),
      next: rows.filter((x) => x.status === 'locked').sort((a, b) => (b.met ?? 0) / (b.total || 1) - (a.met ?? 0) / (a.total || 1) || a.tier - b.tier),
      learnedRecipes: rows.filter((x) => x.status === 'learned').map((x) => x.id),
      mystery,
      requests: reqs.map((x) => learnOut(res, x)),
    };
  }

  r.get('/codex', (req, res) => {
    if (ctx(res).viewer.role === 'guest') return res.json({ crafting: { on: false }, character: null, learned: [], ready: [], next: [], mystery: [], requests: [] });
    const aid = isGM(res) ? (req.query.account ? who(res, req.query.account) : null) : me(res);
    if (!aid) throw new HttpError(400, 'Choose a character: ?account=<id>');
    res.json(codexFor(res, aid));
  });

  // ---- learning: request, approve or reject ----
  function learnOut(res: Response, x: any) {
    const sp = spellById(db, W(res), x.spell_id);
    return { id: x.id, accountId: x.account_id, recipeId: x.recipe_id, spellId: x.spell_id, spell: sp?.name ?? 'Unknown spell', status: x.status, note: x.note, reason: x.reason, consumed: parseJson(x.consumed, []), at: x.at, decidedAt: x.decided_at };
  }
  const learnEvent = (res: Response, x: { id: string; account_id: string; status: string }) => d.hub.emit(W(res), 'spells-learn', { id: x.id, accountId: x.account_id, status: x.status }, gmAnd(x.account_id));

  /** Learn it now: check again, use up the items the recipe consumes, pay the mana, add the spell, log it. Inside a transaction. */
  function complete(res: Response, rc: Recipe, aid: string, by: string, force: boolean): { consumed: { name: string; qty: number }[] } {
    const rules = R(res);
    const c = character(db, W(res), aid);
    const known = knownIds(db, W(res), aid);
    const max = poolMax(c, rules);
    const manaNow = poolNow(c, max);
    const el = eligibility(db, W(res), rc, c, known, nameOf(res), { on: rules.on, now: manaNow });
    if (el.status === 'learned') throw new HttpError(409, 'Already known');
    // The GM may approve anyway (force): what is there is used up and mana does not go below zero.
    if (el.status !== 'ready' && !force) throw new HttpError(409, `Not ready: ${el.missing.map(missingText).join('; ')}`);
    const consumed: { name: string; qty: number }[] = [];
    for (const it of rc.items.filter((x) => x.consumed)) {
      let left = it.qty;
      const key = it.name.replace(/\s+/g, ' ').trim().toLowerCase();
      const rows = all<any>(db, "SELECT * FROM items WHERE world_id = ? AND owner = ? AND status = 'approved' ORDER BY qty, updated_at", W(res), aid).filter((x) => String(x.name).replace(/\s+/g, ' ').trim().toLowerCase() === key);
      for (const row of rows) {
        if (left <= 0) break;
        const take = Math.min(left, Number(row.qty) || 0);
        left -= take;
        const after = Number(row.qty) - take;
        const snap = (q: number) => JSON.stringify({ owner: row.owner, name: row.name, qty: q, weight: row.weight ?? null, note: row.note ?? '', gm_note: row.gm_note ?? '', link: row.link ?? null, image: row.image ?? null });
        if (after <= 0) run(db, 'DELETE FROM items WHERE id = ?', row.id);
        else run(db, 'UPDATE items SET qty = ?, updated_at = ?, updated_by = ? WHERE id = ?', after, now(), by, row.id);
        // The owner is told, as for any change the GM makes to their things.
        if (by !== aid) run(db, `INSERT INTO item_changes (id, world_id, item_id, owner, kind, before_json, after_json, reason, by_id, at, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'alert')`,
          id('chg_'), W(res), row.id, aid, after <= 0 ? 'remove' : 'edit', snap(Number(row.qty)), after <= 0 ? null : snap(after), `Used up learning ${nameOf(res)(rc.resultId)}`, by, now());
        if (after <= 0) d.hub.emit(W(res), 'item-removed', { id: row.id }, gmAnd(aid));
        else d.hub.emit(W(res), 'item', { id: row.id, owner: aid, name: row.name, qty: after, note: row.note, link: row.link, image: row.image ?? null, status: 'approved' }, gmAnd(aid));
      }
      if (left > 0 && !force) throw new HttpError(409, `Not enough ${it.name}`);
      consumed.push({ name: it.name, qty: it.qty - left });
    }
    if (rc.manaCost && rules.on) {
      const cur = manaNow ?? 0;
      if (cur < rc.manaCost && !force) throw new HttpError(409, 'Not enough mana');
      saveCharacter(db, W(res), aid, { mana: force ? Math.max(0, cur - rc.manaCost) : cur - rc.manaCost });
    }
    addKnown(db, W(res), aid, rc.resultId, 'crafted');
    logEntry(db, W(res), aid, 'learn', by, { spellId: rc.resultId, amount: rc.manaCost && rules.on ? -rc.manaCost : null, note: `Learned ${nameOf(res)(rc.resultId)} from ${rc.prereqs.map(nameOf(res)).join(' + ')}${consumed.length ? `, using ${consumed.map((x) => `${x.qty} × ${x.name}`).join(', ')}` : ''}` });
    return { consumed };
  }


  // ---- studying a spell (Spell_Plan.md §6; needs spellRulesOn) ----

  const castingScore = (c: Character): number | null => {
    if (c.castingAbility) return c.abilities[c.castingAbility] ?? null;
    const xs = (['int', 'wis', 'cha'] as Ability[]).map((k) => c.abilities[k]).filter((x): x is number => typeof x === 'number');
    return xs.length ? Math.max(...xs) : null;
  };
  const gateText = (m: LearnMissing): string => {
    switch (m.kind) {
      case 'gate': return `know ${m.need} of its recipe's spells${m.from === 'cantrip' ? ' that are cantrips' : m.from === 'below' ? ' that are one level lower' : ''} (knows ${m.have})`;
      case 'arcana': return `an Arcana check, DC ${m.dc}, to start`;
      case 'ability': return `spellcasting ability ${m.need} (has ${m.have ?? 'not set'})`;
      case 'level': return `able to cast level ${m.spellLevel} spells (can cast up to ${m.highest})`;
      case 'pool': return `a mana pool of ${m.need} (has ${m.have})`;
      case 'source': return `study it with ${m.allowed.join(' or ')}`;
      case 'research': return 'a research project the GM approves';
      case 'mastery': return `${m.line} mastery ${m.need} (has ${m.have})`;
      case 'bubble': return `learn ${m.name}`;
    }
  };
  /** The school bubbles of this world's spells (learning.bubbles), once per request. Null when the rules have them off. */
  const bubblesFor = (res: Response): { list: Bubble[]; of: Map<string, Bubble>; byId: Map<string, Bubble> } | null => {
    const e = R(res).engine;
    if (!e?.learning.bubbles?.on) return null;
    if (res.locals.spellBubbles) return res.locals.spellBubbles;
    const lof = linesOfSpells(db, W(res));
    const names = new Map(lines(db, W(res)).map((l) => [l.id, l.name]));
    // Every player sees the bubbles and the names they ask for: a spell the GM keeps private is in none of them.
    const list = makeBubbles(catalog(db, W(res)).filter((x) => x.kind === 'srd' || x.public).map((x) => ({ id: x.id, name: x.name, level: x.level, school: x.school || 'Others', lines: (lof.get(x.id) ?? []).map((l) => names.get(l) ?? l), text: x.text })), e.learning.bubbles.size);
    return (res.locals.spellBubbles = { list, of: bubbleOf(list), byId: new Map(list.map((b) => [b.id, b])) });
  };

  /** The Weaving bench's rules when it is on (learning.weave), else null. */
  const weaveRules = (res: Response) => { const w = R(res).engine?.learning.weave; return w?.on ? w : null; };
  /** A spell as the bench reads it: its school, and its lines and damage types for its theme. */
  const weaveSpell = (res: Response, sp: WorldSpell): WeaveSpell => {
    const lof = (res.locals.spellLof ??= linesOfSpells(db, W(res))) as Map<string, string[]>;
    const names = (res.locals.spellLineNames ??= new Map(lines(db, W(res)).map((l) => [l.id, l.name]))) as Map<string, string>;
    const cost = weaveRules(res)?.catalyst !== false && sp.materialCost ? costlyOf(sp.material, sp.materialConsumed, R(res).engine?.components?.minGp)[0] ?? null : null;
    return { id: sp.id, name: sp.name, level: sp.level, school: sp.school || 'Others', lines: [...new Set([...(lof.get(sp.id) ?? []).map((l) => names.get(l) ?? l), ...(sp.damageTypes ?? [])])], text: sp.text, cost };
  };
  /**
   * The character's Arcana bonus: an "Arcana" row on their sheet's Stats (what they typed, or the D&D Beyond import), else
   * the Intelligence modifier plus proficiency when the sheet's Character lists Arcana (twice it with expertise).
   */
  /**
   * The Arcana bonus: the sheet's bonus line (features/sheet/bonuses.ts: ability + proficiency, a typed Stats row, item /
   * effect / condition bonuses, condition rules) with its advantage; INT mod + proficiency when the sheet has none.
   */
  const arcanaOf = (res: Response, aid: string): { bonus: number; proficient: boolean; from: 'sheet' | 'int'; roll: Roll } => {
    const c = character(db, W(res), aid);
    const int = c?.abilities?.int;
    const mod = typeof int === 'number' ? Math.floor((int - 10) / 2) : 0;
    let mods: any[] = [];
    try { mods = JSON.parse(one<any>(db, 'SELECT modules FROM sheets WHERE world_id = ? AND account_id = ?', W(res), aid)?.modules ?? '[]'); } catch { mods = []; }
    if (!Array.isArray(mods)) mods = [];
    const sk = mods.find((m) => m?.type === 'character')?.data?.skills?.find((x: any) => /arcana/i.test(String(x?.name ?? '')));
    let b: ReturnType<typeof bonusOf> = null;
    try { b = bonusOf(db, W(res), aid, 'arcana'); } catch { b = null; }
    if (b && typeof b.total === 'number') return { bonus: b.total, proficient: !!sk || !!(b.line as any)?.proficient, from: 'sheet', roll: b.roll };
    return { bonus: mod + (sk ? proficiency(c?.level ?? 1) * (sk.expertise ? 2 : 1) : 0), proficient: !!sk, from: 'int', roll: null };
  };
  /** The Arcana bonus for one roll: the player's own number when they changed it (an item, Guidance), else the sheet's. */
  const arcanaBonus = (res: Response, aid: string, sent: unknown): { bonus: number; own: boolean } => {
    const n = Number(sent);
    if (sent !== undefined && sent !== null && sent !== '' && Number.isInteger(n) && n >= -10 && n <= 30) return { bonus: n, own: n !== arcanaOf(res, aid).bonus };
    return { bonus: arcanaOf(res, aid).bonus, own: false };
  };
  /** A d20 rolled here: two and the higher with advantage, two and the lower with disadvantage. */
  const d20With = (roll: Roll): number => { const x = randomInt(1, 21); if (roll !== 'adv' && roll !== 'dis') return x; const y = randomInt(1, 21); return roll === 'adv' ? Math.max(x, y) : Math.min(x, y); };
  /** A scroll of the spell the character carries ("Spell scroll (Wish)", "Scroll of Fireball"), or null. */
  const scrollOf = (res: Response, aid: string, sp: WorldSpell) => {
    const all_ = (res.locals[`spellItems:${aid}`] ??= ownItems(res, aid)) as any[];
    const want = sp.name.toLowerCase().replace(/[’']/g, "'");
    return all_.find((x) => Number(x.qty) > 0 && /scroll/i.test(String(x.name)) && `${x.name} ${x.note ?? ''}`.toLowerCase().replace(/[’']/g, "'").includes(want)) ?? null;
  };
  /** The character's own approved items: what they may lay on the bench or spend on a component. */
  const ownItems = (res: Response, aid: string) => all<any>(db, "SELECT * FROM items WHERE world_id = ? AND owner = ? AND status = 'approved' ORDER BY name, updated_at", W(res), aid);
  /** Use up `qty` of an item row (the owner and the GM hear of it, as for any change to their things). */
  const useItem = (res: Response, aid: string, row: any, qty: number, why: string) => {
    const after = Number(row.qty) - qty;
    const snap = (q: number) => JSON.stringify({ owner: row.owner, name: row.name, qty: q, weight: row.weight ?? null, note: row.note ?? '', gm_note: row.gm_note ?? '', link: row.link ?? null, image: row.image ?? null });
    if (after <= 0) run(db, 'DELETE FROM items WHERE id = ?', row.id);
    else run(db, 'UPDATE items SET qty = ?, updated_at = ?, updated_by = ? WHERE id = ?', after, now(), me(res), row.id);
    if (me(res) !== aid) run(db, `INSERT INTO item_changes (id, world_id, item_id, owner, kind, before_json, after_json, reason, by_id, at, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'alert')`,
      id('chg_'), W(res), row.id, aid, after <= 0 ? 'remove' : 'edit', snap(Number(row.qty)), after <= 0 ? null : snap(after), why, me(res), now());
    if (after <= 0) d.hub.emit(W(res), 'item-removed', { id: row.id }, gmAnd(aid));
    else d.hub.emit(W(res), 'item', { id: row.id, owner: aid, name: row.name, qty: after, note: row.note, link: row.link, image: row.image ?? null, status: 'approved' }, gmAnd(aid));
  };
  /**
   * The gold-cost components for casting (rules.components.costly, worth minGp+): the caster must carry a matching item
   * for each one (Clone: the diamond and the vessel), and each one the spell consumes uses one up. Returns what was used
   * (names joined), or null when the spell needs none. Throws 409 naming the first one missing.
   */
  const castComponent = (res: Response, aid: string, sp: WorldSpell, force: boolean): { name: string; used: boolean } | null => {
    const e = R(res).engine;
    if (!e?.components?.costly || !sp.materialCost || force) return null;
    const cs = costlyOf(sp.material, sp.materialConsumed, e.components.minGp);
    if (!cs.length) return null;
    const m = matchComponents(cs, ownItems(res, aid).map((x) => ({ row: x, name: x.name, note: x.note, qty: Number(x.qty) || 0 })));
    if (!m.ok) throw new HttpError(409, `${sp.name} needs ${m.missing.what} worth ${m.missing.gp.toLocaleString('en-US')}+ GP to cast (mana does not stand in for it)`);
    const used = m.picks.filter((p) => p.c.consumed);
    // One item may stand for two consumed components (two diamonds): use each row up once per component, freshly read.
    for (const p of used) { const row = ownItems(res, aid).find((x) => x.id === p.item.row.id); if (row) useItem(res, aid, row, 1, `Used up casting ${sp.name}`); }
    return { name: (used.length ? used : m.picks).map((p) => p.item.name).join(', '), used: used.length > 0 };
  };

  /** Everything about studying a spell for a character: the recipe, what is missing, the points, days and gold. */
  /** A spell's school as its teacher: the known spells of the same school or of one of its lines. */
  /**
   * Whether a character learns a spell faster: when it is on the class list of their class text ("Wizard",
   * "Wizard 6 / Paladin 4": a multiclass has both lists), or on what the GM adds (castMemory affinity):
   * class lists, schools or themes, for a background or a patron ("Divination" for a Sage, "Healing").
   */
  function ownClass(res: Response, sp: WorldSpell, c: Character) {
    const aff = castMemory(db, W(res), c.accountId).affinity;
    const text = String(c.class ?? '').toLowerCase();
    const onClass = !!text.trim() && (sp.classes ?? []).some((x) => { const w = String(x).toLowerCase().replace(/[^a-z ]/g, ''); return !!w && new RegExp(`\\b${w}\\b`).test(text); });
    if (onClass) return true;
    if (aff?.length) {
      const want = new Set(aff.map((x) => x.toLowerCase()));
      const lof = linesOfSpells(db, W(res));
      const names = new Map(lines(db, W(res)).map((l) => [l.id, l.name]));
      const th = themesOf({ id: sp.id, name: sp.name, level: sp.level, school: sp.school, lines: (lof.get(sp.id) ?? []).map((l) => names.get(l) ?? l), text: sp.text });
      return [...(sp.classes ?? []), sp.school ?? '', ...th].some((x) => want.has(String(x).toLowerCase()));
    }
    return false;
  }
  const studyRate = (res: Response, x: Study) => dailyProgress(x.source, x.lab, R(res).engine!);

  function schoolPath(res: Response, sp: WorldSpell, known: Set<string>) {
    const lof = linesOfSpells(db, W(res));
    const lineNames = new Map(lines(db, W(res)).map((l) => [l.id, l.name]));
    const mine = new Set(lof.get(sp.id) ?? []);
    const sch = sp.school || 'Others';
    const kin = [...known].filter((k) => k !== sp.id).map((k) => spellById(db, W(res), k)).filter((k): k is WorldSpell => !!k && ((k.school || 'Others') === sch || (lof.get(k.id) ?? []).some((l) => mine.has(l))));
    const ln = [...mine].map((l) => lineNames.get(l) ?? l);
    return { id: `school:${sch}`, levels: kin.map((k) => k.level), text: `${sch} spells${ln.length ? ` or ${ln.join(' or ')} spells` : ''}` };
  }

  function studyPlan(res: Response, aid: string, sp: WorldSpell, o: { recipeId?: unknown; source?: unknown; lab?: unknown; research?: boolean }) {
    const rules = R(res);
    if (!rules.engine) throw new HttpError(409, 'The spell rules are off in this world');
    const e = rules.engine;
    const dm = isGM(res);
    const source = (STUDY_SOURCES as readonly string[]).includes(String(o.source)) ? (o.source as StudySource) : 'alone';
    const lab = o.lab === true;
    const known = knownIds(db, W(res), aid);
    const c = character(db, W(res), aid);
    const all_ = recipes(db, W(res)).filter((x) => x.resultId === sp.id && !x.draft && (dm || x.visibility === 'visible'));
    const bySchool = typeof o.recipeId === 'string' && (o.recipeId.startsWith('school:') || o.recipeId.startsWith('bubble:') || o.recipeId.startsWith('weave:') || o.recipeId.startsWith('scroll:'));
    const rc = o.recipeId && !bySchool ? all_.find((x) => x.id === String(o.recipeId)) ?? null : bySchool ? null : [...all_].sort((a, b) => b.prereqs.filter((p) => known.has(p)).length - a.prereqs.filter((p) => known.has(p)).length)[0] ?? null;
    if (o.recipeId && !bySchool && !rc) throw new HttpError(404, 'Recipe not found');
    // No recipe: its school teaches it (spellSchoolPaths, on by default). The tier gate then counts the known spells of the
    // same school or of a line it is in, the way the Spell Tree app does.
    // With the Weaving bench on, a spell no recipe teaches is taught by the recipe the character wove (or is open at low levels).
    const wv = !rc ? weaveRules(res) : null;
    const found = wv ? foundRecipe(db, W(res), aid, sp.id) : null;
    // A scroll of the spell in their inventory opens it too, connected to nothing (learning.scroll.opens).
    const scrollItem = wv && !found && sp.level > wv.openLevel && e.learning.scroll.opens !== false ? scrollOf(res, aid, sp) : null;
    const woven = wv ? (found ? { id: `weave:${found.id}`, levels: found.a === 'pick' ? [] : [found.a, found.b].map((x) => spellById(db, W(res), x)?.level ?? 0), text: found.a === 'pick' ? found.hint || 'Level-up recipe' : [found.a, found.b, ...(found.c ? [found.c] : [])].map(nameOf(res)).join(' + ') } : sp.level <= wv.openLevel ? { id: 'weave:open', levels: [] as number[], text: sp.level === 0 ? 'open: cantrips need no weave' : `open: level ${sp.level} spells need no weave` } : scrollItem ? { id: `scroll:${scrollItem.id}`, levels: [] as number[], text: `from a scroll: ${scrollItem.name}` } : null) : null;
    const school = wv ? woven : !rc && featureSetting<boolean>(S(res), 'spellSchoolPaths') !== false ? schoolPath(res, sp, known) : null;
    // With bubbles on, the school teaches it bubble by bubble: its bubble opens once a spell in the one before it is known.
    const bubs = school && !wv ? bubblesFor(res) : null;
    const bub = (() => {
      const b = bubs?.of.get(sp.id);
      if (!bubs || !b) return null;
      const parent = b.parent ? bubs.byId.get(b.parent) ?? null : null;
      return { b, parent, need: parent ? bubbleNeed(b, bubs.byId) : '', open: bubbleOpen(b, bubs.byId, known) };
    })();
    const missing: string[] = [];
    let arcanaDC: number | null = null;
    if (known.has(sp.id)) missing.push('already known');
    if (!rc && !school) missing.push(wv ? 'weave it first: find its recipe on the Weaving bench' : 'no recipe teaches this spell yet (ask the GM)');
    // Not found yet and over their casting level: say that too, since no weave will reach it before then.
    if (wv && !school && e.learning.levelGate && sp.level > (maxCastLevel(c, rules) ?? 9)) missing.push(gateText({ kind: 'level', spellLevel: sp.level, highest: maxCastLevel(c, rules) ?? 9 }));
    // Any class may study any spell; one on their own class list needs fewer points (learning.classDiscount).
    const onList = ownClass(res, sp, c);
    const own = sp.manaOverride ?? sp.manaCost ?? null;
    const cx = complexity(sp.level, rules.costs, own);
    const spellLines = linesOfSpells(db, W(res)).get(sp.id) ?? [];
    const hybrid = isHybrid(spellLines);
    const needed = studyPoints(cx, { hybrid, extraSpells: rc ? extraRecipeSpells(rc.prereqs.length, sp.level, e) : 0, ownClass: onList }, e);
    const coin = studyCoin(cx, source, e);
    if (rc || school) {
      if (rc) { const el = eligibility(db, W(res), rc, c, known, nameOf(res), { on: false, now: null }); for (const m of el.missing) missing.push(missingText(m)); }
      const kr = knownRows(db, W(res), aid);
      const lof = linesOfSpells(db, W(res));
      const mastery = lineMastery(kr.map((k) => ({ id: k.spellId, how: k.how })), (x) => lof.get(x) ?? [], e);
      const max = poolMax(c, rules) ?? 0;
      const gates = learnGates({
        // A woven recipe is its own gate: weaving it took the spells the count gate would ask for.
        bubble: bub ? { open: bub.open, parent: bub.need } : wv ? { open: true, parent: '' } : undefined,
        spellLevel: sp.level, castCost: castCost(sp, sp.level, rules), knownRecipeLevels: rc ? rc.prereqs.filter((p) => known.has(p)).map((p) => spellById(db, W(res), p)?.level ?? 0) : school!.levels,
        highest: maxCastLevel(c, rules) ?? 9, casterLevel: c.level ?? 0, abilityScore: castingScore(c), poolMax: max, source, research: o.research === true, arcanaPassed: false,
        hybridMastery: hybrid ? Object.fromEntries(spellLines.map((l) => [l, mastery[l] ?? 0])) : undefined,
      }, e);
      for (const g of gates) {
        if (g.kind === 'arcana') { arcanaDC = g.dc; continue; }
        if (g.kind === 'mastery') { const name = lines(db, W(res)).find((x) => x.id === g.line)?.name ?? g.line; missing.push(gateText({ ...g, line: name })); continue; }
        missing.push(gateText(g));
      }
    }
    // Reading a spell from a scroll alone: an Arcana check to start, DC 10 + its level (5e), unless a gate already asks a harder one.
    if (scrollItem && e.learning.scroll.arcana !== false) arcanaDC = Math.max(arcanaDC ?? 0, 10 + sp.level);
    const per = dailyProgress(source, lab, e);
    const days = Object.fromEntries(STUDY_SOURCES.map((x) => [x, studyDays(needed, 0, dailyProgress(x, lab, e))]));
    const bonus = (() => { const sc = castingScore(c); return (sc === null ? 0 : Math.floor((sc - 10) / 2)) + proficiency(c.level); })();
    return { spellId: sp.id, name: sp.name, level: sp.level, recipe: rc ? { id: rc.id, prereqs: rc.prereqs.map(nameOf(res)) } : wv && school ? { id: school.id, prereqs: [school.text] } : bub ? { id: `bubble:${bub.b.id}`, prereqs: bub.parent ? [bub.need] : [`${sp.school || 'Others'}: open from the start`] } : school ? { id: school.id, prereqs: [school.text] } : null, bubble: bub ? { id: bub.b.id, name: bub.b.name, open: bub.open, parent: bub.parent ? bub.need : null } : null, ...(wv ? { weave: { found: !!found, from: found ? (found.a === 'pick' ? [found.hint || 'Level-up recipe'] : [found.a, found.b, ...(found.c ? [found.c] : [])].map(nameOf(res))) : [], open: !found && sp.level <= wv.openLevel, scroll: scrollItem ? scrollItem.name : null } } : {}), source, lab, ownClass: onList, classDiscount: onList ? e.learning.classDiscount ?? 0 : 0, hybrid, missing, canStart: missing.length === 0, arcanaDC, arcanaBonus: arcanaDC !== null ? arcanaOf(res, aid).bonus : null, arcanaRoll: arcanaDC !== null ? arcanaOf(res, aid).roll : null, needed, perDay: per, days, materials: coin.materials, mentorFee: coin.mentorFee, gold: Object.fromEntries(STUDY_SOURCES.map((x) => { const g = studyCoin(cx, x, e); return [x, g.materials + g.mentorFee]; })), finalDC: finalCheckDC(sp.level, e), checkBonus: bonus, scrollPoints: scrollRule(sp.level, needed, e).points };
  }

  const studyOut = (res: Response, x: Study) => ({ ...x, name: nameOf(res)(x.spellId), perDay: studyRate(res, x), daysLeft: studyDays(x.needed, x.banked, studyRate(res, x)) });
  const studyMine = (res: Response, sid: string): Study => {
    const x = studyById(db, W(res), sid);
    if (!x || (!isGM(res) && x.accountId !== me(res))) throw new HttpError(404, 'Study not found');
    if (!R(res).engine) throw new HttpError(409, 'The spell rules are off in this world');
    return x;
  };
  const studyChanged = (res: Response, aid: string) => d.hub.emit(W(res), 'spells-study', { accountId: aid }, gmAnd(aid));

  r.get('/study', (req, res) => {
    if (!R(res).engine) return res.json({ on: false, studies: [] });
    const aid = isGM(res) && !req.query.accountId ? undefined : who(res, req.query.accountId ?? 'me');
    res.json({ on: true, studies: studies(db, W(res), aid).map((x) => studyOut(res, x)) });
  });

  /** What studying a spell needs and costs, without starting. */
  r.post('/study/plan', requirePlayerOrGM, (req, res) => {
    const b = req.body ?? {};
    const aid = who(res, b.accountId ?? 'me');
    const { s: sp } = castTarget(res, aid, b.spellId, undefined, true);
    res.json(studyPlan(res, aid, sp, { recipeId: b.recipeId, source: b.source, lab: b.lab, research: isGM(res) && b.research === true }));
  });

  /** Start (or pick up) studying a spell. A gate with an Arcana check needs its total in `arcana`. */
  r.post('/study', requirePlayerOrGM, (req, res) => {
    const b = req.body ?? {};
    const aid = who(res, b.accountId ?? 'me');
    const { s: sp } = castTarget(res, aid, b.spellId, undefined, true);
    const plan = studyPlan(res, aid, sp, { recipeId: b.recipeId, source: b.source, lab: b.lab, research: isGM(res) && b.research === true });
    if (!plan.canStart) throw new HttpError(409, `Not yet: ${plan.missing.join('; ')}`);
    const cur = openStudy(db, W(res), aid, sp.id);
    // A new study needs room: a character studies only so many spells at once (spellStudyLimit). A stopped one picked up counts again.
    if ((!cur || cur.status === 'stopped') && !isGM(res)) {
      const room = studyRoom(db, W(res), S(res), aid);
      if (room.full) throw new HttpError(409, `You can study ${room.limit} spell${room.limit === 1 ? '' : 's'} at once (${room.how}): finish or stop one first`);
    }
    let checked = '';
    if (plan.arcanaDC !== null && !cur) {
      // The check: a total (arcana), the face their die showed (d20, bonus added here), or roll: true to roll it here.
      const face = Number(b.d20);
      const { bonus, own } = arcanaBonus(res, aid, b.bonus);
      const d20 = Number.isInteger(face) && face >= 1 && face <= 20 ? face : b.roll === true ? d20With(arcanaOf(res, aid).roll) : null;
      const roll = d20 !== null ? d20 + bonus : Number(b.arcana);
      if (!Number.isFinite(roll)) throw new HttpError(400, `Starting needs an Arcana check, DC ${plan.arcanaDC}: send the die face as d20, roll: true, or the total as arcana`);
      const shown = d20 !== null ? `d20 ${d20} + ${bonus} = ${roll}${own ? ', bonus set by the player' : ''}` : `${roll}`;
      if (roll < plan.arcanaDC) {
        logEntry(db, W(res), aid, 'study', me(res), { spellId: sp.id, note: `Arcana ${shown} vs ${plan.arcanaDC}: not yet able to study ${sp.name}` });
        throw new HttpError(409, `The Arcana check failed (${shown} vs DC ${plan.arcanaDC}); try again after a long rest`);
      }
      checked = `, Arcana ${shown} vs ${plan.arcanaDC}`;
    }
    const scrollHelp = b.scroll === true;
    const sid = tx(db, () => {
      if (cur) {
        saveStudy(db, W(res), cur.id, { source: plan.source, lab: plan.lab, recipeId: plan.recipe!.id, needed: plan.needed, status: cur.banked >= plan.needed ? 'ready' : 'studying', materials: plan.materials, mentorFee: plan.mentorFee,
          ...(scrollHelp && !cur.scrollHelp ? { scrollHelp: true, banked: Math.min(plan.needed, cur.banked + plan.scrollPoints) } : {}) });
        return cur.id;
      }
      const nid = id('stu_');
      const banked = scrollHelp ? Math.min(plan.needed, plan.scrollPoints) : 0;
      run(db, 'INSERT INTO spells_study (id, world_id, account_id, spell_id, recipe_id, source, lab, research, needed, banked, materials, mentor_fee, scroll_help, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        nid, W(res), aid, sp.id, plan.recipe!.id, plan.source, plan.lab ? 1 : 0, isGM(res) && b.research === true ? 1 : 0, plan.needed, banked, plan.materials, plan.mentorFee, scrollHelp ? 1 : 0, banked >= plan.needed ? 'ready' : 'studying', now(), now());
      return nid;
    });
    logEntry(db, W(res), aid, 'study', me(res), { spellId: sp.id, note: `${cur ? 'Back to studying' : 'Started studying'} ${sp.name} (${plan.source}${plan.lab ? ', lab' : ''}${scrollHelp ? ', with a scroll' : ''}): ${plan.needed} points, ${plan.materials} gp of materials${plan.mentorFee ? ` + ${plan.mentorFee} gp to the mentor` : ''}${checked}` });
    audit(db, W(res), me(res), 'spells.study.start', `${aid} ${sp.name}`);
    studyChanged(res, aid);
    res.status(cur ? 200 : 201).json(studyOut(res, studyById(db, W(res), sid)!));
  });

  /** Log downtime days of study. The GM's days count at once; a player's wait for the GM unless approval is automatic. */
  r.post('/study/:sid/days', requirePlayerOrGM, (req, res) => {
    const x = studyMine(res, String(req.params.sid));
    if (x.status !== 'studying') throw new HttpError(409, x.status === 'ready' ? 'The study is complete: roll the final check' : `This study is ${x.status}`);
    const n = Number(req.body?.days);
    if (!Number.isInteger(n) || n < 1 || n > 365) throw new HttpError(400, 'days must be 1 to 365');
    const auto = isGM(res) || featureSetting<string>(S(res), 'spellCraftApproval') === 'auto';
    if (auto) applyDays(res, x, n); else saveStudy(db, W(res), x.id, { pendingDays: x.pendingDays + n });
    logEntry(db, W(res), x.accountId, 'study', me(res), { spellId: x.spellId, note: `${n} downtime day${n === 1 ? '' : 's'} of study${auto ? '' : ' (waiting for the GM)'}` });
    studyChanged(res, x.accountId);
    res.json(studyOut(res, studyById(db, W(res), x.id)!));
  });

  function applyDays(res: Response, x: Study, n: number) {
    const per = studyRate(res, x);
    const banked = Math.min(x.needed, x.banked + n * per);
    saveStudy(db, W(res), x.id, { banked, days: x.days + n, status: banked >= x.needed ? 'ready' : 'studying' });
  }

  /** The GM approves the days a player logged (all, or `days` of them), or sets progress by hand. */
  r.post('/study/:sid/approve', requireGM, (req, res) => {
    const x = studyMine(res, String(req.params.sid));
    const n = req.body?.days === undefined ? x.pendingDays : Number(req.body.days);
    if (!Number.isInteger(n) || n < 0 || n > 365) throw new HttpError(400, 'days must be 0 to 365');
    saveStudy(db, W(res), x.id, { pendingDays: 0 });
    if (n > 0 && x.status === 'studying') applyDays(res, { ...x, pendingDays: 0 }, n);
    audit(db, W(res), me(res), 'spells.study.approve', `${x.id} ${n} days`);
    studyChanged(res, x.accountId);
    res.json(studyOut(res, studyById(db, W(res), x.id)!));
  });

  r.put('/study/:sid', requireGM, (req, res) => {
    const x = studyMine(res, String(req.params.sid));
    const b = req.body ?? {};
    const patch: Partial<Study> = {};
    if (b.banked !== undefined) { const n = Number(b.banked); if (!Number.isInteger(n) || n < 0 || n > x.needed) throw new HttpError(400, `banked must be 0 to ${x.needed}`); patch.banked = n; patch.status = n >= x.needed ? 'ready' : 'studying'; }
    if (b.research !== undefined) patch.research = b.research === true;
    if (b.waitLongRest === false) patch.waitLongRest = false;
    saveStudy(db, W(res), x.id, patch);
    audit(db, W(res), me(res), 'spells.study.adjust', `${x.id} ${JSON.stringify(patch)}`);
    studyChanged(res, x.accountId);
    res.json(studyOut(res, studyById(db, W(res), x.id)!));
  });

  /** The final check: d20 (sent, or rolled here) + casting modifier + proficiency against the DC. */
  r.post('/study/:sid/check', requirePlayerOrGM, (req, res) => {
    const x = studyMine(res, String(req.params.sid));
    if (x.status !== 'ready') throw new HttpError(409, x.status === 'studying' ? `Study first: ${x.banked} of ${x.needed} points` : `This study is ${x.status}`);
    if (x.waitLongRest) throw new HttpError(409, 'The last check failed: try again after a long rest');
    const b = req.body ?? {};
    const d20 = b.d20 === undefined ? randomInt(1, 21) : Number(b.d20);
    if (!Number.isInteger(d20) || d20 < 1 || d20 > 20) throw new HttpError(400, 'd20 must be 1 to 20, or left out to roll here');
    const plan = studyPlan(res, x.accountId, spellById(db, W(res), x.spellId)!, { recipeId: x.recipeId, source: x.source, lab: x.lab, research: x.research });
    const out = gradeFinalCheck(d20, plan.checkBonus, plan.level, x.banked, x.materials, R(res).engine!);
    tx(db, () => {
      if (out.learned) {
        const rc = recipeById(db, W(res), x.recipeId);
        if (rc) complete(res, rc, x.accountId, me(res), true); else addKnown(db, W(res), x.accountId, x.spellId, 'crafted');
        saveStudy(db, W(res), x.id, { status: 'learned', attempts: x.attempts + 1, lastCheck: out.outcome });
      } else {
        saveStudy(db, W(res), x.id, { banked: out.banked, status: out.banked >= x.needed ? 'ready' : 'studying', waitLongRest: true, attempts: x.attempts + 1, lastCheck: out.outcome });
      }
      logEntry(db, W(res), x.accountId, 'study', me(res), { spellId: x.spellId, note: `Final check for ${plan.name}: d20 ${d20} + ${plan.checkBonus} = ${out.total} vs DC ${out.dc}: ${out.outcome}${out.refund ? `, ${out.refund} gp of materials back` : ''}${out.coinLost ? `, ${out.coinLost} gp lost` : ''}${out.fatigue ? `, ${out.fatigue} fatigue` : ''}` });
    });
    audit(db, W(res), me(res), 'spells.study.check', `${x.id} ${out.outcome}`);
    studyChanged(res, x.accountId);
    emitChar(d, W(res), x.accountId);
    res.json({ ...out, d20, bonus: plan.checkBonus, study: studyOut(res, studyById(db, W(res), x.id)!) });
  });

  /** The scroll of the spell was cast: it is spent, and its help to the study goes with it. */
  r.post('/study/:sid/scroll-cast', requirePlayerOrGM, (req, res) => {
    const x = studyMine(res, String(req.params.sid));
    if (!x.scrollHelp) throw new HttpError(409, 'This study has no scroll');
    const lose = x.status === 'learned' ? 0 : scrollRule(spellById(db, W(res), x.spellId)?.level ?? 0, x.needed, R(res).engine!).points;
    const banked = Math.max(0, x.banked - lose);
    saveStudy(db, W(res), x.id, { scrollHelp: false, banked, status: x.status === 'learned' ? 'learned' : banked >= x.needed ? 'ready' : 'studying' });
    logEntry(db, W(res), x.accountId, 'study', me(res), { spellId: x.spellId, note: `Cast the scroll of ${nameOf(res)(x.spellId)}${lose ? `: ${lose} study points of its help are lost` : ''}` });
    studyChanged(res, x.accountId);
    res.json(studyOut(res, studyById(db, W(res), x.id)!));
  });

  r.post('/study/:sid/stop', requirePlayerOrGM, (req, res) => {
    const x = studyMine(res, String(req.params.sid));
    if (x.status === 'learned') throw new HttpError(409, 'Already learned');
    saveStudy(db, W(res), x.id, { status: 'stopped' });
    logEntry(db, W(res), x.accountId, 'study', me(res), { spellId: x.spellId, note: `Stopped studying ${nameOf(res)(x.spellId)} (${x.banked} of ${x.needed} points kept)` });
    studyChanged(res, x.accountId);
    res.json(studyOut(res, studyById(db, W(res), x.id)!));
  });

  // ---- the spell tree: every spell, by school, hybrids between schools, Others ----
  // ---- the Weaving bench (learning.weave): two known spells weave the recipe of a new one ----

  function benchState(res: Response, aid: string) {
    const w = weaveRules(res);
    const used = weavesUsed(db, W(res), aid);
    const perDay = w ? weavesPerDay(w, character(db, W(res), aid)?.abilities?.int) : 0;
    const list = weaves(db, W(res), aid);
    const known = knownIds(db, W(res), aid);
    const nm = nameOf(res);
    return {
      on: !!w, sideways: w?.sideways !== false, perRest: perDay ?? 0, limit: w?.limit ?? 'int', used, left: w ? (perDay ? Math.max(0, perDay - used) : null) : 0, step: w?.step ?? 1, openLevel: w?.openLevel ?? 0,
      cap: maxCastLevel(character(db, W(res), aid), R(res)) ?? 9,
      found: list.filter((x) => x.resultId).map((x) => x.a === 'pick' ? ({ id: x.id, a: x.hint || 'Level-up recipe', b: '', pick: true, spellId: x.resultId!, name: nm(x.resultId!), level: spellById(db, W(res), x.resultId!)?.level ?? 0, learned: known.has(x.resultId!), at: x.at, way: x.way }) : ({ id: x.id, a: nm(x.a), b: nm(x.b), aId: x.a, bId: x.b, ...(x.c ? { c: nm(x.c), cId: x.c } : {}), spellId: x.resultId!, name: nm(x.resultId!), level: spellById(db, W(res), x.resultId!)?.level ?? 0, learned: known.has(x.resultId!), at: x.at, way: x.way })),
      picks: (() => {
        const pk = picksOf(res, aid); const w = weaveRules(res);
        if (!pk || !w) return pk;
        const all_ = pk.left > 0 && pk.mode !== 'random' ? pickPool(res, aid, w, pk.cap, pk.from).map((t) => t.id) : [];
        const chk = pk.mode === 'pick' && w.picks.check?.on ? w.picks.check : null;
        const offer = chk && pk.left > 0 ? pickOffer(db, W(res), aid, 0) : null;
        const left_ = offer ? offer.ids.filter((x) => all_.includes(x)) : [];
        return { ...pk, options: chk ? left_ : all_, ...(chk ? { check: { ability: 'arcana', bonus: arcanaOf(res, aid).bonus, counts: chk.counts, dcs: w.lore?.dcs ?? [10, 15, 20, 25], pool: all_.length, offer: offer && left_.length ? { d20: offer.d20, bonus: offer.bonus, total: offer.total, shown: left_.length, taken: offer.taken } : null } } : {}) };
      })(),
      tried: list.filter((x) => !x.resultId).map((x) => ({ id: x.id, a: nm(x.a), b: nm(x.b), ...(x.c ? { c: nm(x.c) } : {}), hint: x.hint, at: x.at, way: x.way, catalyst: x.cat, arcana: x.arcana })),
      // What a weave costs: the mana of casting a spell of the level it reaches (`mana` on), and the items that may sit on the bench.
      mana: !!w?.mana && !!R(res).on, manaNow: (() => { const c = character(db, W(res), aid); const max = poolMax(c, R(res)); return max === null ? null : poolNow(c, max) ?? max; })(),
      costs: R(res).costs,
      catalyst: w?.catalyst !== false,
      mighty: w?.mighty?.on !== false ? { from: w?.mighty?.from ?? 9, names: w?.mighty?.names !== false } : null,
      cost: w?.cost ?? null, highUsed: highUsed(db, W(res), aid),
      lore: w?.lore?.on !== false ? { ...arcanaOf(res, aid), dcs: w?.lore?.dcs ?? [10, 15, 20, 25], today: dayArcana(db, W(res), aid) } : null,
      items: w?.catalyst !== false ? ownItems(res, aid).map((x) => ({ id: x.id, name: x.name, qty: Number(x.qty) || 0, note: x.note ?? '' })) : [],
    };
  }

  r.get('/weave', (req, res) => {
    const aid = who(res, req.query.accountId ?? 'me');
    res.json(benchState(res, aid));
  });

  /** Weave two known spells: the recipe of a new spell (kept as found), or a hint. A pair that found a recipe gives the same one again for free; a miss may be tried again later. */
  r.post('/weave', requirePlayerOrGM, (req, res) => {
    const w = weaveRules(res);
    if (!w) throw new HttpError(409, 'The Weaving bench is off in this world');
    const b = req.body ?? {};
    const aid = who(res, b.accountId ?? 'me');
    const known = knownIds(db, W(res), aid);
    const pick = (raw: unknown) => {
      const sp = findSpell(db, W(res), String(raw ?? '').slice(0, 200));
      if (!sp || !known.has(sp.id)) throw new HttpError(400, `${String(raw ?? 'That spell').slice(0, 60) || 'That spell'} is not one this character knows`);
      return sp;
    };
    const [a, c] = [pick(b.a), pick(b.b)];
    // A third spell, for the mighty ones (learning.weave.mighty).
    const t3 = b.c ? pick(b.c) : null;
    if (a.id === c.id || (t3 && (t3.id === a.id || t3.id === c.id))) throw new HttpError(400, 'Lay different spells on the bench');
    // Reach higher (the default) or Branch sideways: each way is its own try of the pair.
    const way = w.sideways === false ? 'up' : weaveWay(b.way);
    const before = triedPair(db, W(res), aid, a.id, c.id, way, t3?.id ?? null);
    if (before?.resultId) return res.json({ again: true, way, result: { spellId: before.resultId, name: nameOf(res)(before.resultId), level: spellById(db, W(res), before.resultId)?.level ?? 0 }, hint: before.hint, bench: benchState(res, aid) });
    const ch = character(db, W(res), aid);
    const perDay = weavesPerDay(w, ch?.abilities?.int);
    const usedNow = weavesUsed(db, W(res), aid);
    if (perDay && usedNow >= perDay) throw new HttpError(409, `No weaves left today: ${perDay} a day${w.limit !== 'fixed' && typeof ch?.abilities?.int === 'number' ? ' (Intelligence modifier + 1)' : ''}, back on a long rest`);
    const cap = maxCastLevel(ch, R(res)) ?? 9;
    // A try toward a high level uses 2 weaves (all of them, for a character with fewer), and the highest once a day.
    const aim = weaveReach(a, c, cap, w, way);
    const spend = perDay ? Math.min(perDay, weavesFor(aim, w.cost)) : weavesFor(aim, w.cost);
    const high = !!w.cost && aim >= w.cost.oncePerDayFrom;
    if (perDay && usedNow + spend > perDay) throw new HttpError(409, `A weave toward level ${aim} takes ${spend} weaves; you have ${perDay - usedNow} left today`);
    if (high && highUsed(db, W(res), aid) >= 1) throw new HttpError(409, `One weave toward level ${w.cost!.oncePerDayFrom} or higher a day: try again after a long rest`);
    // A catalyst: one of the character's own items, laid on the bench (kept).
    let catalyst: Catalyst | null = null;
    if (b.catalyst) {
      const row = ownItems(res, aid).find((x) => x.id === String(b.catalyst));
      if (!row) throw new HttpError(400, 'That item is not one this character carries');
      catalyst = { name: row.name, note: row.note ?? '' };
    }
    // The weave's price: the mana of casting a spell of the level it reaches. Nothing to reach (open levels only): no price.
    const reach = weaveReach(a, c, cap, w, way);
    const price = w.mana && R(res).on && reach > w.openLevel ? (R(res).costs[reach] ?? 0) : 0;
    const max = poolMax(ch, R(res));
    const have = max === null ? null : poolNow(ch, max) ?? max;
    if (price && have !== null && have < price) throw new HttpError(409, `Not enough mana: weaving toward level ${reach} costs ${price}, you have ${have}. Weave after a long rest.`);
    // Open levels need no weave, so a weave never spends itself on one.
    const pool = weavePool(res, aid, w).map((sp) => weaveSpell(res, sp));
    const out = weaveSpells(weaveSpell(res, a), weaveSpell(res, c), pool, cap, w, catalyst, way, t3 ? weaveSpell(res, t3) : null, w.mighty ?? null);
    // The day's Arcana roll (Wizard 2026-12-06: one roll a day for the whole bench, weaves and the level-up list alike).
    // The first weave of the day takes it: the face rolled at the table (d20), a whole total (arcana), else rolled here.
    let lore: { d20: number | null; bonus: number; total: number; tier: number; own?: boolean } | null = null;
    const day = w.lore?.on !== false ? dayRoll(res, aid, b) : null;
    if (!out.result && day) {
      const told = loreHint(out.hint, out.near, day.total, w.lore?.dcs ?? [10, 15, 20, 25]);
      lore = { d20: day.d20, bonus: day.bonus, total: day.total, tier: told.tier, ...(day.own ? { own: true } : {}) };
      (out as any).hint = told.hint;
    }
    const saved = tx(db, () => { useWeave(db, W(res), aid, spend, high); if (price && have !== null) saveCharacter(db, W(res), aid, { mana: have - price }); return saveWeave(db, W(res), aid, a.id, c.id, out.result?.id ?? null, out.hint ?? '', way, t3?.id ?? null, { cat: catalyst?.name ?? null, arcana: lore?.total ?? null }); });
    logEntry(db, W(res), aid, 'weave', me(res), { spellId: out.result?.id, amount: price ? -price : undefined, note: `${way === 'side' ? '(sideways) ' : ''}${out.result ? `Wove ${a.name} + ${c.name}${t3 ? ` + ${t3.name}` : ''}${catalyst ? ` with ${catalyst.name}` : ''}: found the recipe of ${out.result.name}` : `Wove ${a.name} + ${c.name}${t3 ? ` + ${t3.name}` : ''}${catalyst ? ` with ${catalyst.name}` : ''}: nothing (${out.hint})`}${lore ? ` [Arcana ${lore.d20 !== null ? `d20 ${lore.d20} + ${lore.bonus} = ` : ''}${lore.total}${lore.own ? ', bonus set by the player' : ''}]` : ''}${price ? ` (${price} mana)` : ''}` });
    // A weave draws a new level-up list once at least one pick was taken from the last one (or there is none yet).
    if (day) { const cur = pickOffer(db, W(res), aid, 0); if (!cur || cur.taken > 0) drawOffer(res, aid, day, !!cur); }
    if (price) emitChar(d, W(res), aid);
    audit(db, W(res), me(res), 'spells.weave', `${aid} ${a.id}+${c.id} -> ${out.result?.id ?? 'nothing'}`);
    d.hub.emit(W(res), 'spells-study', { accountId: aid }, gmAnd(aid));
    let plan = null;
    if (out.result) { const sp = spellById(db, W(res), out.result.id); if (sp) plan = studyPlan(res, aid, sp, { source: 'text' }); }
    // The bench shows its third ring once they know a third spell is wanted (an Arcana read of 15+, or no read).
    const wantsThird = !out.result && out.near?.kind === 'third' && (!lore || lore.tier >= 2);
    res.json({ again: false, way, lore, wantsThird, spent: spend, weave: saved.id, mana: price, result: out.result ? { spellId: out.result.id, name: out.result.name, level: out.result.level } : null, hint: out.hint ?? '', plan, bench: benchState(res, aid) });
  });

  // ---- level-up recipe picks (learning.weave.picks): a free recipe for each level gained ----
  /** Spells a weave or a pick could still give: not known, not found, no GM recipe, ones the player may see, above the open levels. */
  const weavePool = (res: Response, aid: string, w: { openLevel: number }) => {
    const known = knownIds(db, W(res), aid);
    const seen = new Set([...known, ...weaves(db, W(res), aid).map((x) => x.resultId).filter((x): x is string => !!x)]);
    const rcs = recipes(db, W(res));
    return catalog(db, W(res), publicSrd(S(res))).filter((sp) => sp.level > w.openLevel && !seen.has(sp.id) && (sp.kind === 'srd' || sp.public) && !rcs.some((x) => x.resultId === sp.id && !x.draft));
  };
  /** Free recipes earned (perLevel for each level past 1, plus atStart) and taken. */
  const picksOf = (res: Response, aid: string) => {
    const p = weaveRules(res)?.picks;
    if (!p?.on) return null;
    const c = character(db, W(res), aid);
    const cl = c?.casterLevels ?? {};
    const lvl = Math.max(1, (cl.full ?? 0) + Math.floor((cl.half ?? 0) / 2) + Math.floor((cl.third ?? 0) / 3) || c?.level || 1);
    const earned = Math.max(0, p.atStart + p.perLevel * (lvl - 1));
    const used = weaves(db, W(res), aid).filter((x) => x.a === 'pick').length;
    const cast = maxCastLevel(c, R(res)) ?? 9;
    const cap = p.maxLevel > 0 ? Math.min(cast, p.maxLevel) : cast;
    return { mode: p.mode, from: p.from ?? 'near', cap, earned, used, left: Math.max(0, earned - used), level: lvl };
  };
  /** The spells a level-up recipe may give: in the pool, up to the cap, and (from 'near') sharing a school or theme with one they know. */
  const pickPool = (res: Response, aid: string, w: NonNullable<ReturnType<typeof weaveRules>>, cap: number, from: 'near' | 'any') => {
    const pool = weavePool(res, aid, w).filter((sp) => sp.level <= cap).map((sp) => weaveSpell(res, sp));
    if (from === 'any') return pool;
    const known = [...knownIds(db, W(res), aid)].map((x) => findSpell(db, W(res), x)).filter((x): x is WorldSpell => !!x).map((sp) => weaveTags(weaveSpell(res, sp)));
    const schools = new Set(known.map((k) => k.school));
    const themes = new Set(known.map((k) => k.theme).filter((x): x is string => !!x));
    return pool.filter((t) => { const g = weaveTags(t); return schools.has(g.school) || (!!g.theme && themes.has(g.theme)); });
  };

  /** The day's Arcana roll, taken now from the body (d20 face, arcana total, or rolled here) when there is none yet. */
  const dayRoll = (res: Response, aid: string, b: any): { d20: number | null; bonus: number; total: number; own: boolean; fresh: boolean } => {
    const have = dayArcana(db, W(res), aid);
    if (have) return { ...have, own: false, fresh: false };
    const ab = arcanaBonus(res, aid, b?.bonus);
    const face = Number(b?.d20);
    const sent = Number(b?.arcana);
    const hasFace = b?.d20 !== undefined && b?.d20 !== null && Number.isInteger(face) && face >= 1 && face <= 20;
    if (b?.d20 !== undefined && b?.d20 !== null && !hasFace) throw new HttpError(400, 'd20 must be the face the die showed, 1 to 20');
    const hasTotal = !hasFace && Number.isFinite(sent) && b?.arcana !== null && b?.arcana !== undefined && b?.arcana !== '';
    const d20 = hasTotal ? null : hasFace ? face : d20With(arcanaOf(res, aid).roll);
    const r = { d20, bonus: ab.bonus, total: d20 === null ? Math.round(sent) : d20 + ab.bonus };
    saveDayArcana(db, W(res), aid, r);
    logEntry(db, W(res), aid, 'weave', me(res), { note: `Today's Arcana roll for the bench: ${r.d20 !== null ? `d20 ${r.d20} + ${r.bonus} = ` : ''}${r.total}${ab.own ? ' (bonus set by the player)' : ''}` });
    return { ...r, own: ab.own, fresh: true };
  };
  /** Draw a level-up list with a roll: counts[tier] spells at random from what a pick may give (picks.check, mode 'pick'). */
  const drawOffer = (res: Response, aid: string, r: { d20: number | null; bonus: number; total: number }, redraw = false) => {
    const w = weaveRules(res);
    const chk = w?.picks?.on && w.picks.mode === 'pick' ? w.picks.check : null;
    const pk = picksOf(res, aid);
    if (!w || !chk?.on || !pk || pk.left < 1) return null;
    const tier = (w.lore?.dcs ?? [10, 15, 20, 25]).filter((x) => r.total >= x).length;
    const count = Math.max(1, chk.counts[Math.min(tier, chk.counts.length - 1)] ?? 3);
    const pool = pickPool(res, aid, w, pk.cap, pk.from).map((t) => t.id);
    for (let i = pool.length - 1; i > 0; i--) { const j = randomInt(0, i + 1); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    const offer = savePickOffer(db, W(res), aid, { n: 0, ids: pool.slice(0, count), d20: r.d20, bonus: r.bonus, total: r.total });
    logEntry(db, W(res), aid, 'weave', me(res), { note: `Level-up recipes${redraw ? ', a new list' : ''}: ${offer.ids.length} spell${offer.ids.length === 1 ? '' : 's'} came to mind (Arcana ${r.total}): ${offer.ids.map(nameOf(res)).join(', ')}` });
    return offer;
  };

  /**
   * The day's Arcana roll, taken first on the bench (Wizard 2026-12-06: roll before anything on the weave pages): `d20`
   * the face rolled at the table, else rolled here; `bonus` the player's own. Draws the level-up list when there is none
   * yet or one was picked from.
   */
  r.post('/weave/arcana', requirePlayerOrGM, (req, res) => {
    const w = weaveRules(res);
    if (!w || w.lore?.on === false) throw new HttpError(409, 'The bench takes no Arcana roll in this world');
    const b = req.body ?? {};
    const aid = who(res, b.accountId ?? 'me');
    if (dayArcana(db, W(res), aid)) throw new HttpError(409, "Today's Arcana roll is already made; a new one after a long rest");
    const day = dayRoll(res, aid, b);
    const cur = pickOffer(db, W(res), aid, 0);
    if (!cur || cur.taken > 0) drawOffer(res, aid, day, !!cur);
    d.hub.emit(W(res), 'spells-study', { accountId: aid }, gmAnd(aid));
    res.json({ today: { d20: day.d20, bonus: day.bonus, total: day.total }, bench: benchState(res, aid) });
  });
  /**
   * The level-up list (picks.check): with the day's Arcana roll (taken now if there is none: `d20` face, else rolled
   * here; `bonus` the player's own). Draws only when there is no list yet or nothing on it is left to take; after a pick,
   * the next weave draws a new one.
   */
  r.post('/weave/pick/roll', requirePlayerOrGM, (req, res) => {
    const w = weaveRules(res);
    const chk = w?.picks?.on && w.picks.mode === 'pick' ? w.picks.check : null;
    if (!w || !chk?.on) throw new HttpError(409, 'Level-up picks need no roll in this world');
    const b = req.body ?? {};
    const aid = who(res, b.accountId ?? 'me');
    const pk = picksOf(res, aid)!;
    if (pk.left < 1) throw new HttpError(409, `No level-up recipes left: ${pk.earned} earned by level ${pk.level}, ${pk.used} taken`);
    const cur = pickOffer(db, W(res), aid, 0);
    const avail = new Set(pickPool(res, aid, w, pk.cap, pk.from).map((t) => t.id));
    if (cur && cur.ids.some((x) => avail.has(x))) throw new HttpError(409, cur.taken > 0 ? 'Weave to draw a new list: pick from this one until then' : 'Pick from the spells that came to mind');
    const day = dayRoll(res, aid, b);
    const offer = drawOffer(res, aid, day, !!cur);
    d.hub.emit(W(res), 'spells-study', { accountId: aid }, gmAnd(aid));
    res.json({ offer, bench: benchState(res, aid) });
  });
  /**
   * Take a level-up recipe: `spellId` (mode 'pick'), `tag` a school or theme (mode 'theme', a random spell in it), or
   * nothing (mode 'random'). A spell with a gold-cost component needs `catalyst`, one of their items (kept).
   */
  r.post('/weave/pick', requirePlayerOrGM, (req, res) => {
    const w = weaveRules(res);
    if (!w?.picks?.on) throw new HttpError(409, 'Level-up recipes are off in this world');
    const b = req.body ?? {};
    const aid = who(res, b.accountId ?? 'me');
    const pk = picksOf(res, aid)!;
    if (pk.left < 1) throw new HttpError(409, `No level-up recipes left: ${pk.earned} earned by level ${pk.level}, ${pk.used} taken`);
    const cap = pk.cap;
    let catalyst: Catalyst | null = null;
    if (b.catalyst) {
      const row = ownItems(res, aid).find((x) => x.id === String(b.catalyst));
      if (!row) throw new HttpError(400, 'That item is not one this character carries');
      catalyst = { name: row.name, note: row.note ?? '' };
    }
    const pool = pickPool(res, aid, w, cap, pk.from);
    const fine = (t: WeaveSpell) => !t.cost || fitsComponent(t.cost, catalyst);
    let got: WeaveSpell | undefined;
    if (w.picks.mode === 'pick') {
      const sp = findSpell(db, W(res), String(b.spellId ?? '').slice(0, 200));
      if (!sp) throw new HttpError(400, 'Pick a spell');
      got = pool.find((t) => t.id === sp.id);
      if (w.picks.check?.on) {
        const offer = pickOffer(db, W(res), aid, 0);
        if (!offer) throw new HttpError(409, 'Roll first: the check shows which spells come to mind');
        if (!offer.ids.includes(sp.id)) throw new HttpError(409, `${sp.name} is not on the list that came to mind`);
      }
      if (!got) throw new HttpError(409, `${sp.name} can't be picked: it must be a spell they can cast (level ${cap} or lower, above the open levels) that they don't know or have a recipe for yet${pk.from === 'near' ? ', sharing a school or theme with a spell they know' : ''}`);
      if (!fine(got)) throw new HttpError(409, `${got.name} wants ${got.cost!.what} worth ${got.cost!.gp.toLocaleString('en-US')}+ GP laid on the bench as a catalyst`);
    } else {
      const tag = String(b.tag ?? '').trim().toLowerCase();
      if (w.picks.mode === 'theme' && !tag) throw new HttpError(400, 'Pick a school or a theme');
      const inTag = w.picks.mode === 'theme' ? pool.filter((t) => { const g = weaveTags(t); return g.school.toLowerCase() === tag || (g.theme ?? '').toLowerCase() === tag; }) : pool;
      const ok = inTag.filter(fine);
      if (!ok.length) throw new HttpError(409, inTag.length ? 'Every spell left there wants a costly catalyst on the bench' : 'Nothing left to learn there at a level they can cast');
      got = ok[randomInt(0, ok.length)];
    }
    if (w.picks.mode === 'pick' && w.picks.check?.on) takeFromOffer(db, W(res), aid, got.id);
    const saved = saveWeave(db, W(res), aid, 'pick', `pick:${pk.used + 1}:${got.id}`, got.id, `Level-up recipe${w.picks.mode === 'theme' ? ` (${String(b.tag)})` : w.picks.mode === 'random' ? ' (random)' : ''}`);
    logEntry(db, W(res), aid, 'weave', me(res), { spellId: got.id, note: `Level-up recipe: ${got.name}${catalyst ? ` with ${catalyst.name}` : ''}` });
    audit(db, W(res), me(res), 'spells.weave.pick', `${aid} -> ${got.id}`);
    d.hub.emit(W(res), 'spells-study', { accountId: aid }, gmAnd(aid));
    const sp = spellById(db, W(res), got.id);
    res.json({ weave: saved.id, result: { spellId: got.id, name: got.name, level: got.level }, plan: sp ? studyPlan(res, aid, sp, { source: 'text' }) : null, bench: benchState(res, aid) });
  });

  /** GM: take a found recipe or a tried pair back (the pair may be woven again). */
  r.delete('/weave/:wid', requireGM, (req, res) => {
    if (!deleteWeave(db, W(res), String(req.params.wid))) throw new HttpError(404, 'Weave not found');
    res.json({ ok: true });
  });

  /** GM: give weaves back now (a long rest does it for everyone). */
  r.post('/weave/rest', requireGM, (req, res) => {
    const aid = who(res, req.body?.accountId);
    weaveLongRest(db, W(res), aid);
    res.json(benchState(res, aid));
  });

  /** GM: the ways a character could weave a spell from what they know (pairs), for helping at the table. */
  r.get('/weave/ways', requireGM, (req, res) => {
    const aid = who(res, req.query.accountId ?? 'me');
    const sp = findSpell(db, W(res), String(req.query.spell ?? '').slice(0, 200));
    if (!sp) throw new HttpError(404, 'Spell not found');
    const known = [...knownIds(db, W(res), aid)].map((x) => spellById(db, W(res), x)).filter((x): x is WorldSpell => !!x).map((x) => weaveSpell(res, x));
    res.json({ spell: sp.name, ways: waysIn(weaveSpell(res, sp), known, weaveRules(res) ?? { step: 1 }).slice(0, 25).map(([a, b]) => [a.name, b.name]) });
  });

  /** Every spell this viewer sees on a character's tree, with its status (known, learn, locked, dark...). */
  function treeRows(res: Response, aid: string) {
    const rules = R(res);
    const dm = isGM(res);
    const list = catalog(db, W(res), publicSrd(S(res)));
    const kr = new Map(knownRows(db, W(res), aid).map((k) => [k.spellId, k.how]));
    const st = new Map((rules.engine ? studies(db, W(res), aid) : []).filter((x) => x.status !== 'learned').map((x) => [x.spellId, x]));
    const lof = linesOfSpells(db, W(res));
    const lineNames = new Map(lines(db, W(res)).map((l) => [l.id, l.name]));
    const rcs = recipes(db, W(res)).filter((x) => !x.draft);
    const known = new Set(kr.keys());
    // Every SRD spell shows by name (darkened until it opens up). A homebrew spell shows to a player only when it is public,
    // known, studied or taught by a recipe they can see, and a hidden recipe looks like no recipe at all.
    const shown = dm ? list : list.filter((sp) => sp.kind === 'srd' || sp.public || kr.has(sp.id) || st.has(sp.id) || rcs.some((x) => x.resultId === sp.id && x.visibility === 'visible'));
    const scrollFrom = new Map<string, string>();
    const out = shown.map((sp) => {
      const made = rcs.filter((x) => x.resultId === sp.id);
      const seen = made.filter((x) => dm || x.visibility === 'visible');
      let status: string;
      let missing: string[] = [];
      const how = kr.get(sp.id);
      if (how) status = how === 'gift' || how === 'gm' ? 'gift' : 'known';
      else if (st.has(sp.id)) status = st.get(sp.id)!.status === 'stopped' ? 'stopped' : 'studying';
      else if (!made.length && weaveRules(res)) {
        // The Weaving bench: a spell shows once it is found (woven) or open at low levels; the rest stay dark, so the
        // tree is the character's own map rather than the whole spell list.
        const p = studyPlan(res, aid, sp, {});
        missing = p.missing;
        status = !p.weave?.found && !p.weave?.open && !p.weave?.scroll ? 'dark' : p.canStart ? 'learn' : 'locked';
        if (p.weave?.scroll) scrollFrom.set(sp.id, `Scroll: ${p.weave.scroll}`);
      } else if (!made.length && rules.engine && featureSetting<boolean>(S(res), 'spellSchoolPaths') !== false) {
        // Taught by its school. Out of reach (dark) when it is over a level beyond what they cast, or nothing they know leads there.
        const p = studyPlan(res, aid, sp, {});
        missing = p.missing;
        const bubs = bubblesFor(res);
        const b = bubs?.of.get(sp.id);
        // Bubbles: dark when two steps away or more (nothing that opens it is open). Otherwise: nothing known in its school leads there.
        const away = bubs && b ? !bubbleNear(b, bubs.byId, known) : sp.level > 0 && schoolPath(res, sp, known).levels.length === 0;
        const far = sp.level > (maxCastLevel(character(db, W(res), aid), rules) ?? 9) + 1 || away;
        status = p.canStart ? 'learn' : far ? 'dark' : 'locked';
      } else if (!made.length) status = 'dark';
      else if (!seen.length) status = dm ? 'hidden' : 'dark';
      else if (rules.engine) { const p = studyPlan(res, aid, sp, {}); missing = p.missing; status = p.canStart ? 'learn' : 'locked'; }
      else status = seen.some((x) => x.prereqs.every((p) => known.has(p))) ? 'learn' : 'locked';
      const ln = (lof.get(sp.id) ?? []).map((l) => lineNames.get(l) ?? l);
      const x = st.get(sp.id);
      const bb = !made.length && !weaveRules(res) ? bubblesFor(res)?.of.get(sp.id) : undefined;
      const bp = bb?.parent ? bubbleNeed(bb, bubblesFor(res)!.byId) : undefined;
      return { id: sp.id, name: sp.name, level: sp.level, school: sp.school || 'Others', lines: ln, hybrid: ln.length >= 2, status, missing, ...(bb ? { bubble: bb.id } : {}), from: status === 'hidden' ? [] : made.length ? (seen[0]?.prereqs ?? []).map(nameOf(res)) : weaveRules(res) ? (() => { const f = status === 'known' || status === 'gift' ? null : foundRecipe(db, W(res), aid, sp.id); return f ? (f.a === 'pick' ? [f.hint || 'Level-up recipe'] : [f.a, f.b, ...(f.c ? [f.c] : [])].map(nameOf(res))) : scrollFrom.has(sp.id) ? [scrollFrom.get(sp.id)!] : []; })() : rules.engine && featureSetting<boolean>(S(res), 'spellSchoolPaths') !== false && status !== 'known' && status !== 'gift' ? [bb ? (bp ?? 'open from the start') : schoolPath(res, sp, known).text] : [], ...(x ? { study: { id: x.id, banked: x.banked, needed: x.needed } } : {}) };
    });
    return out;
  }

  r.get('/tree', (req, res) => {
    const rules = R(res);
    const aid = who(res, req.query.accountId ?? 'me');
    const dm = isGM(res);
    const out = treeRows(res, aid);
    const counts = Object.fromEntries(['known', 'gift', 'studying', 'stopped', 'learn', 'locked', 'hidden', 'dark'].map((k) => [k, out.filter((x) => x.status === k).length]));
    // ?compact=1 (the assistant): a flat, filtered list instead of the whole tree.
    if (req.query.compact) {
      const want = String(req.query.status ?? '').split(',').map((x) => x.trim()).filter(Boolean);
      const school = String(req.query.school ?? '').trim().toLowerCase();
      const q = String(req.query.q ?? '').trim().toLowerCase();
      const limit = Math.max(1, Math.min(500, Number(req.query.limit) || 25));
      const hits = out.filter((x) => (!want.length || want.includes(x.status)) && (!school || x.school.toLowerCase() === school || x.lines.some((l) => l.toLowerCase() === school)) && (!q || x.name.toLowerCase().includes(q)))
        .sort((a, b) => a.level - b.level || a.name.localeCompare(b.name));
      return res.json({ engine: !!rules.engine, counts, total: hits.length, spells: hits.slice(0, limit).map(({ hybrid: _h, ...x }) => (x.status === 'dark' && !dm ? { id: x.id, name: x.name, level: x.level, school: x.school, status: x.status } : x)) });
    }
    const schools = [...new Set(out.filter((x) => !x.hybrid).map((x) => x.school))].sort((a, b) => (a === 'Others' ? 1 : b === 'Others' ? -1 : a.localeCompare(b)));
    // Bubbles: only the ones with a spell this viewer sees, and only their visible spells.
    const vis = new Set(out.map((x) => x.id));
    const bubbles = (weaveRules(res) ? [] : bubblesFor(res)?.list ?? []).map((b) => ({ ...b, spells: b.spells.filter((id) => vis.has(id)) })).filter((b) => b.spells.length);
    res.json({ engine: !!rules.engine, schools: schools.map((name) => ({ name, spells: out.filter((x) => !x.hybrid && x.school === name) })), hybrids: out.filter((x) => x.hybrid), counts, ...(bubbles.length ? { bubbles } : {}), ...(weaveRules(res) ? { weave: true } : {}), ...(rules.engine ? { studyDays: studies(db, W(res), aid).reduce((t, x) => t + x.days, 0) } : {}) });
  });

  r.post('/learn', requirePlayerOrGM, (req, res) => {
    const b = req.body ?? {};
    const aid = who(res, isGM(res) ? b.accountId : 'me');
    if (!isGM(res) && !craftOn(S(res))) throw new HttpError(403, 'Spell crafting is off in this world');
    const rc = recipeById(db, W(res), String(b.recipeId ?? ''));
    if (!rc || (!isGM(res) && (rc.draft || rc.visibility !== 'visible'))) throw new HttpError(404, 'Recipe not found');
    if (rc.draft) throw new HttpError(409, 'Approve the draft recipe first');
    if (one(db, "SELECT 1 FROM spells_learn WHERE world_id = ? AND account_id = ? AND recipe_id = ? AND status = 'pending'", W(res), aid, rc.id)) throw new HttpError(409, 'Already asked; waiting for the GM');
    const rules = R(res);
    const c = character(db, W(res), aid);
    const el = eligibility(db, W(res), rc, c, knownIds(db, W(res), aid), nameOf(res), { on: rules.on, now: poolNow(c, poolMax(c, rules)) });
    if (el.status === 'learned') throw new HttpError(409, 'Already known');
    if (el.status !== 'ready') throw new HttpError(409, `Not yet: ${el.missing.map(missingText).join('; ')}`);
    const lid = id('lrn_');
    const auto = isGM(res) || featureSetting<string>(S(res), 'spellCraftApproval') === 'auto';
    const row = tx(db, () => {
      run(db, 'INSERT INTO spells_learn (id, world_id, account_id, recipe_id, spell_id, status, note, at) VALUES (?,?,?,?,?,?,?,?)', lid, W(res), aid, rc.id, rc.resultId, 'pending', String(b.note ?? '').slice(0, 300), now());
      if (auto) {
        const done = complete(res, rc, aid, me(res), false);
        run(db, "UPDATE spells_learn SET status = 'approved', consumed = ?, decided_at = ?, decided_by = ? WHERE id = ?", JSON.stringify(done.consumed), now(), me(res), lid);
      }
      return one<any>(db, 'SELECT * FROM spells_learn WHERE id = ?', lid);
    });
    audit(db, W(res), me(res), auto ? 'spells.learn' : 'spells.learn.request', `${aid} ${nameOf(res)(rc.resultId)}`);
    learnEvent(res, row);
    if (auto) emitChar(d, W(res), aid);
    res.json(learnOut(res, row));
  });

  r.get('/learn', (req, res) => {
    if (ctx(res).viewer.role === 'guest') return res.json({ requests: [] });
    const rows = isGM(res)
      ? all<any>(db, `SELECT * FROM spells_learn WHERE world_id = ? ${req.query.status ? 'AND status = ?' : ''} ORDER BY (status = 'pending') DESC, at DESC LIMIT 200`, W(res), ...(req.query.status ? [String(req.query.status)] : []))
      : all<any>(db, 'SELECT * FROM spells_learn WHERE world_id = ? AND account_id = ? ORDER BY at DESC LIMIT 100', W(res), me(res));
    res.json({ requests: rows.map((x) => learnOut(res, x)) });
  });

  const pendingReq = (res: Response, lid: string) => {
    const x = one<any>(db, 'SELECT * FROM spells_learn WHERE world_id = ? AND id = ?', W(res), lid);
    if (!x || (!isGM(res) && x.account_id !== me(res))) throw new HttpError(404, 'Request not found');
    if (x.status !== 'pending') throw new HttpError(409, `This request is already ${x.status}`);
    return x;
  };

  r.post('/learn/:lid/approve', requireGM, (req, res) => {
    const x = pendingReq(res, String(req.params.lid));
    const rc = recipeById(db, W(res), x.recipe_id);
    if (!rc) throw new HttpError(409, 'The recipe was removed');
    const row = tx(db, () => {
      const done = complete(res, rc, x.account_id, me(res), req.body?.force === true);
      run(db, "UPDATE spells_learn SET status = 'approved', consumed = ?, reason = ?, decided_at = ?, decided_by = ? WHERE id = ?", JSON.stringify(done.consumed), String(req.body?.reason ?? '').slice(0, 300), now(), me(res), x.id);
      return one<any>(db, 'SELECT * FROM spells_learn WHERE id = ?', x.id);
    });
    audit(db, W(res), me(res), 'spells.learn.approve', `${x.account_id} ${nameOf(res)(rc.resultId)}`);
    learnEvent(res, row);
    emitChar(d, W(res), x.account_id);
    res.json(learnOut(res, row));
  });

  r.post('/learn/:lid/reject', requireGM, (req, res) => {
    const x = pendingReq(res, String(req.params.lid));
    run(db, "UPDATE spells_learn SET status = 'rejected', reason = ?, decided_at = ?, decided_by = ? WHERE id = ?", String(req.body?.reason ?? '').slice(0, 300), now(), me(res), x.id);
    const row = one<any>(db, 'SELECT * FROM spells_learn WHERE id = ?', x.id);
    learnEvent(res, row);
    res.json(learnOut(res, row));
  });

  r.post('/learn/:lid/cancel', requirePlayerOrGM, (req, res) => {
    const x = pendingReq(res, String(req.params.lid));
    run(db, "UPDATE spells_learn SET status = 'cancelled', decided_at = ? WHERE id = ?", now(), x.id);
    const row = one<any>(db, 'SELECT * FROM spells_learn WHERE id = ?', x.id);
    learnEvent(res, row);
    res.json(learnOut(res, row));
  });

  // ---- players gain and import spells (picks, imports, edits the GM approves): changes.ts ----
  changeRoutes(r, d, {
    W, S, R, who, treeRows, emitChar: (w, aid) => emitChar(d, w, aid), audit: (w, aid, action, detail) => audit(db, w, aid, action, detail),
    studyPlan: (res, aid, sp, o) => studyPlan(res, aid, sp, o),
  });

  return r;
}

export function missingText(m: import('./craft.ts').Missing): string {
  switch (m.kind) {
    case 'spell': return `know ${m.name}`;
    case 'item': return `${m.need} × ${m.name} (have ${m.have})`;
    case 'stat': return `${ABILITY_NAMES[m.ability]} ${m.need} (${m.have ?? 'not set'})`;
    case 'level': return `level ${m.need} (${m.have ?? 'not set'})`;
    case 'mana': return `${m.need} mana (${m.have ?? 'none'})`;
  }
}

const enc = encodeURIComponent;
const qs = (a: Record<string, unknown>) => Object.entries(a).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${k}=${enc(String(v))}`).join('&');

const feature: Feature = {
  id: 'spells',
  schema: SCHEMA + LINES_SCHEMA + STATE_SCHEMA + STUDY_SCHEMA + GAIN_SCHEMA + WEAVE_SCHEMA,
  migrate: (db) => { migrateStudy(db); migrateState(db); migrateGain(db); migrateWeave(db); },
  settings: {
    spellMana: { type: 'boolean', default: false },
    spellManaCosts: { type: 'json', default: DEFAULT_COSTS, validate: checkCosts },
    spellManaPool: { type: 'json', default: DEFAULT_POOL, validate: checkPool },
    spellManaRest: { type: 'json', default: DEFAULT_REST, validate: checkRest },
    spellManaMaxLevel: { type: 'json', default: DEFAULT_MAX_LEVEL, validate: checkMaxLevel },
    spellManaOverdraw: { type: 'boolean', default: false },
    spellRules: { type: 'json', default: {}, validate: checkSpellRules },
    // Official books turned off in this world ({XGE: false, ...}); the SRD is always on.
    spellBooks: { type: 'json', default: {}, validate: (v: unknown) => { if (!v || typeof v !== 'object' || Array.isArray(v) || Object.values(v).some((x) => typeof x !== 'boolean')) throw new Error('spellBooks: an object of book codes to true or false'); } },
    spellRulesOn: { type: 'boolean', default: false },
    spellManaPlayerEdit: { type: 'boolean', default: true },
    spellCrafting: { type: 'boolean', default: false },
    spellCraftApproval: { type: 'enum', values: ['gm', 'auto'], default: 'gm' },
    spellCraftHidden: { type: 'enum', values: ['mystery', 'hide'], default: 'mystery' },
    spellPlayerStats: { type: 'boolean', default: true },
    spellsPublicSrd: { type: 'boolean', default: false },
    spellSchoolPaths: { type: 'boolean', default: true },
    // Players gain spells by themselves: picks per level up to a cap (gain.ts), and how their imports and edits go.
    spellPicks: { type: 'json', default: DEFAULT_PICKS, validate: checkPicks },
    spellPlayerEdits: { type: 'enum', values: [...EDIT_MODES], default: 'trial' },
    // How many spells a character studies at once (proficiency + INT modifier by default).
    spellStudyLimit: { type: 'json', default: DEFAULT_STUDY_LIMIT, validate: checkStudyLimit },
  },
  worldMount: 'spells',
  worldRoutes: routes,
  // House rules (World → House rules): each one switches this feature's settings as a set. The rule files are in the repo's mods/ folder.
  houseRules: ['spell-points', 'mana-pool', 'spell-crafting'],
  mcpTools: [
    {
      name: 'list_spells',
      description: "Search the world's spell list (the Codex: SRD 5.2.1 spells, the official books the GM turned on, homebrew and imports) by name and filters. Returns each spell's id, level, school, casting time, range, components and mana cost. One version per name is in use (the newest book wins unless the GM picked another); older or other copies are alternatives, read them with read_spell. Players get only spells they know or the GM made public.",
      props: {
        query: { type: 'string', description: 'Words in the name' },
        level: { type: 'string', description: 'A level (0 for cantrips), a list like 1,2 or a range like 1-3' },
        school: { type: 'string' }, class: { type: 'string', description: 'A class whose list has the spell, e.g. Wizard' },
        concentration: { type: 'boolean' }, ritual: { type: 'boolean' },
        damage: { type: 'string', description: 'Damage type, e.g. Fire' }, save: { type: 'string', description: 'Saving throw ability, e.g. Dexterity' },
        castingTime: { type: 'string', description: 'action, bonus, reaction or words in the casting time' },
        limit: { type: 'number', description: 'At most this many (default 20)' },
      },
      call: (a) => ({ method: 'GET', path: `/spells/list?${qs({ q: a.query, level: a.level, school: a.school, class: a.class, concentration: a.concentration === undefined ? undefined : a.concentration ? 1 : 0, ritual: a.ritual === undefined ? undefined : a.ritual ? 1 : 0, damage: a.damage, save: a.save, castingTime: a.castingTime, limit: a.limit ?? 20 })}` }),
    },
    {
      name: 'read_spell',
      description: 'Read one spell from the Codex in full (description, components, duration, mana cost) by the id list_spells returned. `alternatives` lists other versions of the same name (source, inUse); an alternative is not in use at this table unless the GM allows it, so answer from the version in use and only mention the others.',
      props: { id: { type: 'string', description: 'Spell id, like srd:fireball' } },
      required: ['id'],
      call: (a) => ({ method: 'GET', path: `/spells/s/${enc(a.id)}` }),
    },
    {
      name: 'list_spell_recipes', gmOnly: true,
      description: 'GM: the spell crafting recipes of this world (result spell, prerequisite spells, items, minimum ability scores and level, mana to learn, who sees it, drafts and GM notes), and their tier.',
      props: {},
      call: () => ({ method: 'GET', path: '/spells/recipes' }),
    },
    {
      name: 'draft_spell_recipe', write: true,
      description: 'GM: suggest a spell crafting recipe: combining 1 to 5 known spells (and optionally items, minimum ability scores, a minimum level, a mana cost) teaches the result spell, e.g. Fire Bolt + Burning Hands -> Scorching Ray. Spells by name or id from list_spells. It is saved as a draft that players never see until the GM approves it in the recipe editor.',
      props: {
        result: { type: 'string', description: 'The spell learned' },
        prereqs: { type: 'array', items: { type: 'string' }, description: '1 to 5 spells the character must know' },
        items: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, qty: { type: 'integer' }, consumed: { type: 'boolean' } } }, description: 'Items needed (by name), optionally used up' },
        stats: { type: 'object', description: 'Minimum ability scores, e.g. {"int": 13}' },
        minLevel: { type: 'integer' }, manaCost: { type: 'integer', description: 'Mana spent to learn it' },
        visibility: { type: 'string', enum: ['visible', 'hidden'], description: 'Players see the recipe, or only "???"' },
        gmNotes: { type: 'string', description: 'Why, for the GM only' },
      },
      required: ['result', 'prereqs'],
      call: (a) => ({ method: 'POST', path: '/spells/recipes', body: { result: a.result, prereqs: a.prereqs, items: a.items, stats: a.stats, minLevel: a.minLevel, manaCost: a.manaCost, visibility: a.visibility, gmNotes: a.gmNotes, draft: true, createdBy: 'assistant' } }),
    },
    {
      name: 'my_spell_codex', playerOnly: true,
      description: "The asking player's own spell codex: spells they know, mana, and the spell recipes they can learn now or what each still needs.",
      props: {},
      call: () => ({ method: 'GET', path: '/spells/codex' }),
    },
    // The asking player's own spell tree and studying. Player-only and not marked write: the routes keep them to the caller's character.
    {
      name: 'my_spell_tree', playerOnly: true,
      description: "The asking player's spell tree: every spell with its status for them (known, gift, studying, learn = can start studying now, locked = what is still missing, dark = out of reach). Filter by status, school or element, or name. Use for \"what spells can I learn\" and \"what do I need for X\".",
      props: {
        status: { type: 'string', description: 'Comma list of statuses, e.g. learn or learn,locked or studying' },
        school: { type: 'string', description: 'A school (Evocation) or an element line (Fire)' },
        query: { type: 'string', description: 'Words in the spell name' },
        limit: { type: 'number', description: 'At most this many (default 25)' },
      },
      call: (a) => ({ method: 'GET', path: `/spells/tree?${qs({ compact: 1, status: a.status, school: a.school, q: a.query, limit: a.limit ?? 25 })}` }),
    },
    {
      name: 'my_study_plan', playerOnly: true,
      description: 'What studying one spell would take for the asking player, without starting: what is still missing, study points needed, days and gold alone, with a text or with a mentor (a lab adds a point a day), the Arcana check to start, the final check DC, and the points a scroll of it adds.',
      props: {
        spell: { type: 'string', description: 'Spell name or id' },
        source: { type: 'string', enum: ['alone', 'text', 'mentor'], description: 'How they study (default text)' },
        lab: { type: 'boolean', description: 'Studying in a lab' },
      },
      required: ['spell'],
      call: (a) => ({ method: 'POST', path: '/spells/study/plan', body: { spellId: a.spell, source: a.source, lab: a.lab } }),
    },
    {
      name: 'my_studies', playerOnly: true,
      description: "The asking player's spell studies: each spell, points banked of needed, days studied, days left, how they study, a scroll's help, and whether it waits for the final check or a long rest.",
      props: {},
      call: () => ({ method: 'GET', path: '/spells/study' }),
    },
    {
      name: 'my_start_study', playerOnly: true, selfAction: true,
      description: 'Start (or pick up) studying a spell for the asking player. Only when they ask to start. A spell with an Arcana check needs its total in arcana (they roll it). Say a scroll only if they have one.',
      props: {
        spell: { type: 'string', description: 'Spell name or id' },
        source: { type: 'string', enum: ['alone', 'text', 'mentor'] },
        lab: { type: 'boolean' }, scroll: { type: 'boolean', description: 'They have a scroll of the spell (it is kept)' },
        arcana: { type: 'number', description: 'Their Arcana check total, when the plan asks for one' },
      },
      required: ['spell', 'source'],
      call: (a) => ({ method: 'POST', path: '/spells/study', body: { spellId: a.spell, source: a.source, lab: a.lab === true, scroll: a.scroll === true, ...(a.arcana === undefined ? {} : { arcana: a.arcana }) } }),
    },
    {
      name: 'my_study_days', playerOnly: true, selfAction: true,
      description: 'Log downtime days the asking player spent studying (8 hours each). The GM may need to approve them. The study id comes from my_studies.',
      props: { studyId: { type: 'string' }, days: { type: 'integer', description: '1 to 60' } },
      required: ['studyId', 'days'],
      call: (a) => ({ method: 'POST', path: `/spells/study/${enc(a.studyId)}/days`, body: { days: a.days } }),
    },
    {
      name: 'my_study_check', playerOnly: true, selfAction: true,
      description: "Roll the final check for a study whose points are all in (d20 + casting modifier + proficiency against the DC). Give d20 when the player rolled their own die; leave it out to roll here. A failure keeps the points; they try again after a long rest.",
      props: { studyId: { type: 'string' }, d20: { type: 'integer', description: 'The die they rolled, 1 to 20' } },
      required: ['studyId'],
      call: (a) => ({ method: 'POST', path: `/spells/study/${enc(a.studyId)}/check`, body: a.d20 === undefined ? {} : { d20: a.d20 } }),
    },
    {
      name: 'my_cast_quote', playerOnly: true,
      description: 'What casting a spell would cost the asking player now, without casting: mana at a level, whether they may cast it this turn and why not, and the saves a strain or low mana would bring.',
      props: { spell: { type: 'string', description: 'Spell name or id' }, level: { type: 'integer', description: 'Cast at this level (default the spell\'s own)' } },
      required: ['spell'],
      call: (a) => ({ method: 'POST', path: '/spells/cast/quote', body: { spellId: a.spell, ...(a.level === undefined ? {} : { level: a.level }) } }),
    },
    {
      name: 'weave_bench', gmOnly: true,
      description: "GM: a character's Weaving bench: weaves a day and left today, the spell level they can reach, mana, recipes found by weaving two known spells (and whether learned), pairs tried with their hints, and the items they could lay on as a catalyst.",
      props: { character: { type: 'string', description: "The player's character name or account id" } },
      required: ['character'],
      call: (a) => ({ method: 'GET', path: `/spells/weave?${qs({ accountId: a.character })}` }),
    },
    {
      name: 'weave_ways', gmOnly: true,
      description: 'GM: which pairs of spells a character already knows could weave toward a given spell (to hint at the table). Spoilers: for the GM only.',
      props: { character: { type: 'string', description: "The player's character name or account id" }, spell: { type: 'string', description: 'Spell name or id' } },
      required: ['character', 'spell'],
      call: (a) => ({ method: 'GET', path: `/spells/weave/ways?${qs({ accountId: a.character, spell: a.spell })}` }),
    },
    {
      name: 'my_weave_bench', playerOnly: true,
      description: "The asking player's Weaving bench: weaves left today (Intelligence modifier + 1 a day, back on a long rest), the spell level they can reach, mana, recipes already found by weaving two known spells, pairs tried and their hints, and items they could lay on as a catalyst. Weaving itself is done on the bench page with their own Arcana roll; point them there.",
      props: {},
      call: () => ({ method: 'GET', path: '/spells/weave' }),
    },
    {
      // A player's own request, like the Learn button: the GM approves it (or the world learns at once when set to auto). Not a
      // GM write, so the player's helper may make it; the route only ever acts for the caller and checks the recipe is ready.
      name: 'request_spell_learning', playerOnly: true, selfAction: true,
      description: "Ask to learn a spell from a recipe the asking player is ready for (my_spell_codex lists them under ready, with the recipe id). The GM approves it, unless the world learns at once. Only when the player says they want to learn it.",
      props: { recipeId: { type: 'string', description: 'The recipe id from my_spell_codex' }, note: { type: 'string', description: 'A note for the GM' } },
      required: ['recipeId'],
      call: (a) => ({ method: 'POST', path: '/spells/learn', body: { recipeId: a.recipeId, note: a.note } }),
    },
  ],
};
export default feature;
