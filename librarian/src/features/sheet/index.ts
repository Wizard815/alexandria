// The player sheet: a small, modular companion to the paper character sheet.
// Each player arranges their own modules (health and conditions, mana,
// inventory, allies and enemies, quick notes, recently seen people and
// places, and their own text, counters and checklists). Every HP and mana
// change is logged, and the GM gets each player's health and mana in one
// status bar (GET /party).
//
// Mana belongs to the spells feature (features/spells): this reads and
// changes it only through that feature's own store and rules, and its changes
// go to the spells log like any other.
import { Router, type Response } from 'express';
import type { Deps } from '../../app.ts';
import { requireGM, requirePlayerOrGM } from '../../core/auth.ts';
import { combatViewFor } from '../../core/combatView.ts';
import { all, one, run, tx } from '../../core/db.ts';
import { gmAnd } from '../../core/events.ts';
import { DEFAULT_SETTINGS, featureSetting, type WorldSettings } from '../../core/policy.ts';
import { HttpError, id, now, parseJson } from '../../core/util.ts';
import { ctx, isGM, me, memberIds, settings } from '../../routes/_shared.ts';
import { manaRules } from '../spells/index.ts';
import { poolMax, poolNow } from '../spells/mana.ts';
import { addKnown, character, findSpell, logEntry, saveCharacter } from '../spells/store.ts';
import { DDB_WARNING, ddbCharacterId, ddbStats, fetchDdb, mapDdb, type DdbCharacter } from './ddb.ts';
import type { Feature } from '../types.ts';
import { cleanModules, DEFAULT_MODULES, shownTo, statEntries, type Module } from './modules.ts';
import { recentFor } from './recent.ts';
import { changeReroll, REROLL_SCHEMA, rerollsOf } from './rerolls.ts';
import { changeVitals, vitalsLog, vitalsOf, type VitalsChange } from './vitals.ts';
import { BONUS_SCHEMA, BUILD, expireBonuses, addBonus, bonusSheet, bonusText, changeBonus, removeBonus, setMark, GROUP_TARGETS, SKILLS } from './bonuses.ts';
import { RESTS_SCHEMA, ddbReset, finishRest, pendingRest, playersOf, restSheet, spendHitDice } from './rests.ts';

const audit = (db: Deps['db'], worldId: string, accountId: string, action: string, detail = '') => run(db, 'INSERT INTO audit (world_id, account_id, action, detail, at) VALUES (?, ?, ?, ?, ?)', worldId, accountId, action, detail.slice(0, 500), now());
const CONDITIONS_MAX = 20;
const settingsOf = (db: Deps['db'], worldId: string): WorldSettings => ({ ...DEFAULT_SETTINGS, ...parseJson(one<any>(db, 'SELECT settings FROM worlds WHERE id = ?', worldId)?.settings ?? '{}', {}) });

function routes(d: Deps) {
  const r = Router({ mergeParams: true });
  const { db } = d;
  const W = (res: Response) => ctx(res).world.id;

  /** `me`, or (for the GM) any player. Players may only name themselves. */
  function who(res: Response, raw: unknown): string {
    const v = String(raw ?? 'me');
    let aid = v === 'me' ? me(res) : v;
    // The GM (and the assistant) may name a player by character or display name.
    if (isGM(res) && aid !== me(res) && !memberIds(db, W(res), ['player', 'gm']).includes(aid)) {
      const n = v.trim().toLowerCase();
      const hits = all<any>(db, "SELECT m.account_id, m.character_name, a.display_name FROM members m JOIN accounts a ON a.id = m.account_id WHERE m.world_id = ? AND m.role = 'player'", W(res))
        .filter((m) => [m.character_name, m.display_name].some((x) => typeof x === 'string' && x.trim().toLowerCase() === n));
      if (hits.length === 1) aid = hits[0].account_id;
    }
    if (!isGM(res) && aid !== me(res)) throw new HttpError(404, 'Sheet not found');
    if (!memberIds(db, W(res), ['player', 'gm']).includes(aid)) throw new HttpError(404, 'Sheet not found');
    return aid;
  }
  const nameOf = (worldId: string, aid: string) => {
    const m = one<any>(db, 'SELECT a.display_name, m.character_name FROM members m JOIN accounts a ON a.id = m.account_id WHERE m.world_id = ? AND m.account_id = ?', worldId, aid);
    return { name: m?.character_name || m?.display_name || '', player: m?.display_name ?? '' };
  };
  const manaOf = (res: Response, aid: string) => {
    const rules = manaRules(settings(res));
    if (!rules.on) return { on: false as const };
    const c = character(db, W(res), aid);
    const max = poolMax(c, rules);
    return { on: true as const, now: poolNow(c, max), max };
  };
  const modulesOf = (worldId: string, aid: string): Module[] => {
    const raw = one<any>(db, 'SELECT modules FROM sheets WHERE world_id = ? AND account_id = ?', worldId, aid)?.modules;
    return raw ? parseJson<Module[]>(raw, DEFAULT_MODULES) : DEFAULT_MODULES;
  };
  const changed = (worldId: string, aid: string, combat = false) => {
    d.hub.emit(worldId, 'sheet', { accountId: aid }, gmAnd(aid));
    if (combat) { const s = settingsOf(db, worldId); d.hub.emitPer(worldId, 'combat', (v) => combatViewFor(db, worldId, v, s)); }
  };

  // ---- rests: the world clock's short and long rests (features/clock emits `rest` to server listeners) ----
  // Bonuses that last until a rest, or until a time on the world clock, end by themselves.
  d.hub.tap((worldId, type, data: any) => {
    if (type === 'rest' && (data?.kind === 'long' || data?.kind === 'short')) for (const aid of expireBonuses(db, worldId, { rest: data.kind })) changed(worldId, aid);
    if (type === 'clock' && Number.isFinite(data?.minutes)) for (const aid of expireBonuses(db, worldId, { clock: data.minutes })) changed(worldId, aid);
  });
  d.hub.tap((worldId, type, data: any) => {
    if (type !== 'rest' || (data?.kind !== 'long' && data?.kind !== 'short')) return;
    const s = settingsOf(db, worldId);
    const half = featureSetting<string>(s, 'sheetHitDiceLong') === 'half' ? 'half' : 'all';
    for (const aid of playersOf(db, worldId)) {
      if (!one(db, 'SELECT 1 FROM sheets WHERE world_id = ? AND account_id = ?', worldId, aid)) continue;
      const out = restSheet(db, worldId, aid, data.kind, half, null);
      changed(worldId, aid, out.hp);
    }
  });

  /** Spend hit dice on a short rest: { counterId, rolls? | count? } (rolls = what the dice showed at the table). */
  r.post('/:aid/hitdice', requirePlayerOrGM, (req, res) => {
    const aid = who(res, req.params.aid);
    const b = req.body ?? {};
    // { counterId, rolls: [4, 2] } as rolled at the table, or { counterId, count: 2 } to roll here (count 1 by default), or { counterId, sum: 23, count: 6 } for a big pool.
    const spend = b.sum !== undefined && b.sum !== null && b.sum !== '' ? { sum: Number(b.sum), count: Number(b.count) } : Array.isArray(b.rolls) ? { rolls: b.rolls.map(Number) } : b.roll !== undefined && b.roll !== null && b.roll !== '' ? { rolls: [Number(b.roll)] } : { count: b.count === undefined ? 1 : Number(b.count) };
    const out = spendHitDice(db, W(res), aid, String(b.counterId ?? ''), spend, me(res));
    changed(W(res), aid, out.combat);
    res.json({ ...out, rest: pendingRest(db, W(res), aid) });
  });
  /** Done with the short rest (or not spending any hit dice). */
  r.post('/:aid/rest/done', requirePlayerOrGM, (req, res) => {
    const aid = who(res, req.params.aid);
    finishRest(db, W(res), aid);
    changed(W(res), aid);
    res.json({ ok: true });
  });

  // ---- the GM's status bar: every player's health and mana ----
  r.get('/party', requireGM, (_req, res) => {
    const w = W(res);
    const rows = all<any>(db, "SELECT m.account_id FROM members m JOIN accounts a ON a.id = m.account_id WHERE m.world_id = ? AND m.role = 'player' ORDER BY COALESCE(NULLIF(m.character_name, ''), a.display_name) COLLATE NOCASE", w);
    res.json({
      players: rows.map(({ account_id: aid }) => {
        const cb = one<any>(db, 'SELECT death_saves FROM combatants WHERE world_id = ? AND account_id = ? LIMIT 1', w, aid);
        return { accountId: aid, ...nameOf(w, aid), ...vitalsOf(db, w, aid), mana: manaOf(res, aid), rerolls: rerollsOf(db, settings(res), w, aid), inCombat: !!cb, deathSaves: cb ? parseJson(cb.death_saves, null) : null };
      }),
    });
  });

  // ---- every HP and mana change, newest first ----
  r.get('/log', (req, res) => {
    const aid = isGM(res) ? (req.query.account ? who(res, req.query.account) : null) : me(res);
    const w = W(res);
    const hp = vitalsLog(db, w, aid).map((x) => ({ id: x.id, accountId: x.account_id, kind: x.kind, before: x.before, after: x.after, amount: x.amount, note: x.note, source: x.source, by: x.by_id, at: x.at }));
    let mana: any[] = [];
    try {
      mana = all<any>(db, `SELECT * FROM spells_log WHERE world_id = ? AND amount IS NOT NULL ${aid ? 'AND account_id = ?' : ''} ORDER BY at DESC, rowid DESC LIMIT 200`, w, ...(aid ? [aid] : []))
        .map((x) => ({ id: x.id, accountId: x.account_id, kind: 'mana', before: x.mana_after !== null && x.amount !== null ? x.mana_after - x.amount : null, after: x.mana_after, amount: x.amount, note: x.note, source: x.kind, by: x.by_id, at: x.at }));
    } catch { /* no spells tables */ }
    res.json({ log: [...hp, ...mana].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, 200) });
  });

  // ---- one sheet ----
  r.get('/:aid', (req, res) => {
    const aid = who(res, req.params.aid);
    const w = W(res);
    const own = aid === me(res);
    res.json({ accountId: aid, ...nameOf(w, aid), mine: own, ...vitalsOf(db, w, aid), rest: pendingRest(db, w, aid), mana: manaOf(res, aid), rerolls: rerollsOf(db, settings(res), w, aid), modules: shownTo(modulesOf(w, aid), own), fromGm: gmNotes(w, aid) });
  });

  // ---- notes and goals the GM sets for one player: only that player and the GM see them ----
  const gmNotes = (w: string, aid: string) => all<any>(db, 'SELECT * FROM sheet_gm_notes WHERE world_id = ? AND account_id = ? ORDER BY kind DESC, done, created_at', w, aid)
    .map((x) => ({ id: x.id, kind: x.kind, text: x.text, done: !!x.done, createdAt: x.created_at, updatedAt: x.updated_at }));
  const noteText = (v: unknown) => {
    const t = String(v ?? '').trim();
    if (!t || t.length > 2000) throw new HttpError(400, 'text must be 1 to 2000 characters');
    return t;
  };
  const noteKind = (v: unknown): 'note' | 'goal' => {
    if (v !== 'note' && v !== 'goal') throw new HttpError(400, 'kind must be note or goal');
    return v;
  };
  r.post('/:aid/gm-notes', requireGM, (req, res) => {
    const aid = who(res, req.params.aid);
    if (aid === me(res)) throw new HttpError(400, 'Pick a player');
    const w = W(res);
    const nid = id('sdn_');
    run(db, 'INSERT INTO sheet_gm_notes (id, world_id, account_id, kind, text, done, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)', nid, w, aid, noteKind(req.body?.kind ?? 'note'), noteText(req.body?.text), now(), now());
    changed(w, aid);
    res.status(201).json({ fromGm: gmNotes(w, aid) });
  });
  // The GM edits anything; the player may only tick a goal done or not.
  r.patch('/:aid/gm-notes/:nid', requirePlayerOrGM, (req, res) => {
    const aid = who(res, req.params.aid);
    const w = W(res);
    const x = one<any>(db, 'SELECT * FROM sheet_gm_notes WHERE id = ? AND world_id = ? AND account_id = ?', String(req.params.nid), w, aid);
    if (!x) throw new HttpError(404, 'Note not found');
    const b = req.body ?? {};
    if (!isGM(res) && (b.text !== undefined || b.kind !== undefined)) throw new HttpError(403, 'Only the GM changes what it says');
    if (!isGM(res) && x.kind !== 'goal') throw new HttpError(400, 'Only goals can be ticked');
    run(db, 'UPDATE sheet_gm_notes SET kind = ?, text = ?, done = ?, updated_at = ? WHERE id = ?',
      b.kind !== undefined ? noteKind(b.kind) : x.kind, b.text !== undefined ? noteText(b.text) : x.text, b.done !== undefined ? (b.done ? 1 : 0) : x.done, now(), x.id);
    changed(w, aid);
    res.json({ fromGm: gmNotes(w, aid) });
  });
  r.delete('/:aid/gm-notes/:nid', requireGM, (req, res) => {
    const aid = who(res, req.params.aid);
    if (!run(db, 'DELETE FROM sheet_gm_notes WHERE id = ? AND world_id = ? AND account_id = ?', String(req.params.nid), W(res), aid)) throw new HttpError(404, 'Note not found');
    changed(W(res), aid);
    res.json({ fromGm: gmNotes(W(res), aid) });
  });

  r.get('/:aid/recent', (req, res) => {
    const aid = who(res, req.params.aid);
    // What that player may see, even when the GM asks.
    res.json(recentFor(d, W(res), { accountId: aid, role: 'player' }));
  });

  // ---- import a character from D&D Beyond (unofficial: it can break without notice) ----
  // { url | json, dryRun?, apply?: { health, conditions, name, stats, sheetStats, counters, spells } }. Off unless the
  // GM turns on the "D&D Beyond import" house rule (sheetDdbImport). The player imports onto their own
  // sheet, the GM onto anyone's. dryRun only reads it, so the screen can show what will change first.
  // Items are not added here: the sheet sends them through Inventory, where the GM approves them as usual.
  r.post('/:aid/import/ddb', requirePlayerOrGM, async (req, res) => {
    const aid = who(res, req.params.aid);
    const w = W(res);
    const b = req.body ?? {};
    const gm = isGM(res);
    if (featureSetting<boolean>(settings(res), 'sheetDdbImport') !== true) throw new HttpError(403, gm ? 'Turn on the D&D Beyond import under World → Mods & rules first' : 'The GM has not turned on the D&D Beyond import in this world');
    let raw: unknown;
    let url = '';
    if (b.json !== undefined && b.json !== null && b.json !== '') {
      try { raw = typeof b.json === 'string' ? JSON.parse(b.json) : b.json; } catch { throw new HttpError(400, 'That is not valid JSON'); }
    } else {
      const ddbId = ddbCharacterId(b.url);
      if (!ddbId) throw new HttpError(400, 'Paste a D&D Beyond character link like https://www.dndbeyond.com/characters/12345678');
      url = `https://www.dndbeyond.com/characters/${ddbId}`;
      raw = await fetchDdb(d.fetch, ddbId);
    }
    const ch = mapDdb(raw, url);
    if (b.dryRun === true) return res.json({ character: ch, warning: DDB_WARNING, applied: [] });

    const want = { health: true, conditions: true, name: true, stats: true, sheetStats: true, counters: true, spells: false, ...(b.apply && typeof b.apply === 'object' ? b.apply : {}) };
    const applied: string[] = [];
    const notes: string[] = [];
    const s = settings(res);
    // A MANA world: mana takes the place of spell slots, and spells are learned in the world (the codex).
    const manaOn = manaRules(s).on;
    if (manaOn && (ch.slots.length || ch.pact?.max)) notes.push("This world uses mana instead of spell slots, so your D&D Beyond slots are not used. Your mana comes from your class and level, and the Character module shows it where the slots were.");
    if (manaOn && !gm && ch.spells.length) notes.push('Spells you can cast here are the ones in your codex. Your D&D Beyond spells are listed on the Character module; the GM can add them, or you can study them.');
    const out = tx(db, () => {
      // The Character module: replaced in place, or put first on the sheet.
      const mods = modulesOf(w, aid);
      const mod: Module = { id: 'character', type: 'character', title: 'Character', wide: false, private: false, collapsed: false, data: ch };
      const at = mods.findIndex((m) => m.type === 'character');
      let list = at >= 0 ? mods.map((m, i) => (i === at ? { ...m, data: ch } : m)) : [mod, ...mods];
      // Limited uses (Rage, Ki…) and hit dice as counters: an entry with the same name is updated, others are added.
      if (want.counters) {
        // Spell slots too, so the player ticks them in play, unless the world uses mana instead of slots.
        const slots = manaOn ? [] : [...ch.slots.map((x) => ({ label: `Spell slots L${x.level}`, max: x.max, value: x.max - x.used })),
          ...(ch.pact && ch.pact.max ? [{ label: `Pact slots (L${ch.pact.level})`, max: ch.pact.max, value: ch.pact.max - ch.pact.used }] : [])];
        const wanted = [...slots, ...ch.uses.map((u) => ({ label: u.name, max: u.max, value: u.max - u.used, ...(ddbReset(u.reset) ? { reset: ddbReset(u.reset) } : {}) })),
          ...ch.hitDice.map((h) => ({ label: `Hit dice (d${h.die})`, max: h.total, value: h.total - h.used }))].map((e) => ({ ...e, label: e.label.slice(0, 40) }));
        const ci0 = list.findIndex((m) => m.type === 'counters');
        // A mana world: slot counters from an earlier import go, so the sheet shows mana only.
        const stale = manaOn && ci0 >= 0 && (list[ci0].data?.entries ?? []).some((x: any) => /^(spell slots L\d|pact slots)/i.test(String(x.label)));
        if (wanted.length || stale) {
          const ci = ci0;
          const entries: any[] = (ci >= 0 ? [...(list[ci].data?.entries ?? [])] : [])
            .filter((x: any) => !(manaOn && /^(spell slots L\d|pact slots)/i.test(String(x.label))));
          for (const e of wanted) {
            const j = entries.findIndex((x) => String(x.label).toLowerCase() === e.label.toLowerCase());
            if (j >= 0) entries[j] = { ...entries[j], value: e.value, max: e.max, ...((e as any).reset ? { reset: (e as any).reset } : {}) };
            else if (entries.length < 30) entries.push({ id: id('c'), ...e });
          }
          list = ci >= 0 ? list.map((m, i) => (i === ci ? { ...m, data: { entries } } : m)) : [...list, { id: 'counters', type: 'counters', title: 'Counters', wide: false, private: false, collapsed: false, data: { entries } }];
          applied.push('counters');
        }
      }
      // The Stats module: rows with the same label get D&D Beyond's number, the player's own rows stay.
      if (want.sheetStats) {
        const vals = ddbStats(ch);
        const si = list.findIndex((m) => m.type === 'stats');
        const entries: any[] = si >= 0 ? [...(list[si].data?.entries ?? [])] : statEntries();
        for (const [label, value] of Object.entries(vals)) {
          if (!value) continue;
          const j = entries.findIndex((x) => String(x.label).toLowerCase() === label.toLowerCase());
          if (j >= 0) entries[j] = { ...entries[j], value };
          else if (entries.length < 30) entries.push({ id: id('s'), label, value });
        }
        const statsMod: Module = { id: 'stats', type: 'stats', title: 'Stats', wide: false, private: false, collapsed: false, data: { entries } };
        if (si >= 0) list = list.map((m, i) => (i === si ? { ...m, data: { entries } } : m));
        else { const ci = list.findIndex((m) => m.type === 'character'); list = [...list.slice(0, ci + 1), statsMod, ...list.slice(ci + 1)]; }
        applied.push('sheetStats');
      }
      const next = cleanModules(list);
      run(db, `INSERT INTO sheets (world_id, account_id, conditions, modules, updated_at) VALUES (?, ?, '[]', ?, ?)
        ON CONFLICT (world_id, account_id) DO UPDATE SET modules = excluded.modules, updated_at = excluded.updated_at`, w, aid, JSON.stringify(next), now());
      applied.push('character');
      let combat = false;
      const vc: VitalsChange = {};
      if (want.health) { vc.maxHp = ch.hp.max; vc.hp = ch.hp.now; vc.setTempHp = ch.hp.temp; }
      if (want.conditions && ch.conditions.length) {
        const cur = vitalsOf(db, w, aid).conditions;
        vc.conditions = [...cur, ...ch.conditions.filter((c) => !cur.some((x) => x.toLowerCase() === c.toLowerCase()))].slice(0, CONDITIONS_MAX);
      }
      if (Object.keys(vc).length) {
        const v = changeVitals(db, w, aid, vc, 'import', me(res), 'Imported from D&D Beyond');
        combat = v.combat;
        if (want.health) applied.push('health');
        if (vc.conditions) applied.push('conditions');
      }
      if (want.name && ch.name) {
        run(db, 'UPDATE members SET character_name = ? WHERE world_id = ? AND account_id = ?', ch.name, w, aid);
        applied.push('name');
      }
      if (want.stats) {
        if (!gm && featureSetting<boolean>(s, 'spellPlayerStats') === false) notes.push('The GM keeps ability scores in this world, so class, level and ability scores were not changed');
        else {
          const top = [...ch.classes].sort((a, b2) => b2.level - a.level)[0];
          saveCharacter(db, w, aid, { class: top?.name ?? '', level: ch.level, abilities: ch.abilities, ...(ch.castingAbility ? { castingAbility: ch.castingAbility } : {}) });
          applied.push('stats');
        }
      }
      // Known spells are the GM's to give: a player's import lists them on the Character module only.
      let learned = 0;
      const missing: string[] = [];
      if (want.spells && gm) {
        for (const sp of ch.spells) {
          const found = findSpell(db, w, sp.name);
          if (!found) { missing.push(sp.name); continue; }
          if (addKnown(db, w, aid, found.id, 'import')) { learned++; logEntry(db, w, aid, 'learn', me(res), { spellId: found.id, note: `Imported from D&D Beyond: ${found.name}` }); }
        }
        applied.push('spells');
        if (missing.length) notes.push(`Not in this world's spell list, so not added: ${missing.slice(0, 10).join(', ')}${missing.length > 10 ? ` and ${missing.length - 10} more` : ''}`);
      }
      return { combat, learned };
    });
    audit(db, w, me(res), 'sheet.import.ddb', `${aid}: ${ch.name} (${ch.ddbId || 'pasted'}) ${applied.join(',')}`);
    if (applied.includes('stats') || out.learned) d.hub.emit(w, 'spells-char', { accountId: aid }, gmAnd(aid));
    changed(w, aid, out.combat);
    res.json({ character: ch satisfies DdbCharacter, warning: DDB_WARNING, applied, notes, learned: out.learned });
  });

  // Only the player arranges their own sheet.
  r.put('/me/modules', requirePlayerOrGM, (req, res) => {
    const w = W(res);
    const mods = cleanModules(req.body?.modules);
    run(db, `INSERT INTO sheets (world_id, account_id, conditions, modules, updated_at) VALUES (?, ?, '[]', ?, ?)
      ON CONFLICT (world_id, account_id) DO UPDATE SET modules = excluded.modules, updated_at = excluded.updated_at`, w, me(res), JSON.stringify(mods), now());
    changed(w, me(res));
    res.json({ modules: mods });
  });

  // HP, max HP, temporary HP and conditions: the player or the GM.
  r.post('/:aid/vitals', requirePlayerOrGM, (req, res) => {
    const aid = who(res, req.params.aid);
    const b = req.body ?? {};
    const n = (k: string, min: number, max: number, nullable = false): number | null | undefined => {
      if (b[k] === undefined) return undefined;
      if (nullable && (b[k] === null || b[k] === '')) return null;
      const v = Number(b[k]);
      if (!Number.isInteger(v) || v < min || v > max) throw new HttpError(400, `${k} must be a whole number from ${min} to ${max}`);
      return v;
    };
    const ch: VitalsChange = {};
    const set = <K extends keyof VitalsChange>(k: K, v: VitalsChange[K] | undefined) => { if (v !== undefined) ch[k] = v; };
    set('damage', n('damage', 0, 99999) as number | undefined);
    set('heal', n('heal', 0, 99999) as number | undefined);
    set('hp', n('hp', -999, 99999, true));
    set('maxHp', n('maxHp', 0, 99999, true));
    set('tempHp', n('tempHp', 0, 99999) as number | undefined);
    set('setTempHp', n('setTempHp', 0, 99999) as number | undefined);
    if (b.crit === true) ch.crit = true;
    if (b.conditions !== undefined) {
      if (!Array.isArray(b.conditions) || b.conditions.length > CONDITIONS_MAX) throw new HttpError(400, `conditions must be a list of up to ${CONDITIONS_MAX} names`);
      const seen = new Set<string>();
      ch.conditions = b.conditions.map((c: unknown) => String(c ?? '').replace(/\s+/g, ' ').trim().slice(0, 40)).filter((c: string) => c && !seen.has(c.toLowerCase()) && seen.add(c.toLowerCase()));
    }
    if (!Object.keys(ch).length) throw new HttpError(400, 'Send damage, heal, hp, maxHp, tempHp, setTempHp or conditions');
    const note = String(b.note ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
    const source = isGM(res) && aid !== me(res) ? 'gm' : 'sheet';
    const out = tx(db, () => changeVitals(db, W(res), aid, ch, source, me(res), note));
    changed(W(res), aid, out.combat);
    res.json({ ...out.after, notes: out.notes });
  });

  // Mana up or down (a potion, a lost focus): the player within their pool, the GM any amount. The spells log keeps it.
  r.post('/:aid/mana', requirePlayerOrGM, (req, res) => {
    const aid = who(res, req.params.aid);
    const w = W(res);
    const rules = manaRules(settings(res));
    if (!rules.on) throw new HttpError(409, 'Mana is off in this world');
    const b = req.body ?? {};
    const gm = isGM(res);
    // The MANA branch's world setting (default on); the GM is never stopped by it.
    if (!gm && featureSetting<boolean>(settings(res), 'spellManaPlayerEdit') === false) throw new HttpError(403, 'The GM changes mana in this world');
    const note = String(b.note ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
    const out = tx(db, () => {
      const c = character(db, w, aid);
      const max = poolMax(c, rules);
      if (max === null) throw new HttpError(409, 'Set the character level (or a mana maximum) first');
      const cur = poolNow(c, max) ?? max;
      let next = b.full === true ? max : b.set !== undefined ? Number(b.set) : cur + Number(b.delta);
      if (!Number.isInteger(next) || next < -9999 || next > 99999) throw new HttpError(400, 'Send delta (a whole number), set (the new amount) or full: true');
      if (!gm) next = Math.max(0, Math.min(max, next));
      if (next !== cur) {
        saveCharacter(db, w, aid, { mana: next });
        logEntry(db, w, aid, 'adjust', me(res), { amount: next - cur, manaAfter: next, note: note || (gm ? 'Adjusted by the GM' : 'Changed on the sheet') });
      }
      return { now: next, max, changed: next !== cur, before: cur };
    });
    if (out.changed) {
      if (!gm) audit(db, w, me(res), 'spells.mana.player', `${out.before} -> ${out.now}${note ? ` (${note})` : ''}`);
      d.hub.emit(w, 'spells-char', { accountId: aid }, gmAnd(aid));
      changed(w, aid);
    }
    res.json({ on: true, now: out.now, max: out.max });
  });

  // ---- skills and bonuses: every d20 bonus with where it comes from (bonuses.ts) ----
  r.get('/:aid/bonuses', (req, res) => {
    const aid = who(res, req.params.aid);
    const s = bonusSheet(db, W(res), aid, settings(res));
    const own = ownBuild(res);
    res.json({ ...s, canMark: own, canBonus: isGM(res), canBuild: own, buildSources: BUILD, ...(req.query.text ? { text: bonusText(s) } : {}) });
  });
  /** The player may keep their own build (proficiencies, and bonuses from feats, background, species, class or a
   *  third-party option) unless the GM keeps ability scores in this world. Items, effects, conditions and edits stay the GM's. */
  const ownBuild = (res: Response) => isGM(res) || featureSetting<boolean>(settings(res), 'spellPlayerStats') !== false;
  const checkBuild = (res: Response, ...sources: unknown[]) => {
    if (isGM(res)) return;
    if (!ownBuild(res)) throw new HttpError(403, 'The GM keeps your build in this world');
    if (sources.some((x) => !BUILD.includes(x as any))) throw new HttpError(403, `Only the GM adds bonuses from items, effects and conditions; you can add your own from ${BUILD.join(', ')}`);
  };
  const bonusById = (res: Response, aid: string, bid: string) => one<any>(db, 'SELECT source FROM sheet_bonuses WHERE id = ? AND world_id = ? AND account_id = ?', bid, W(res), aid);
  // A bonus on a character: the GM's from an item, an effect, a condition, or a plain edit; the player's own from their build.
  r.post('/:aid/bonuses', requirePlayerOrGM, (req, res) => {
    const aid = who(res, req.params.aid);
    checkBuild(res, req.body?.source ?? 'gm');
    const bid = tx(db, () => addBonus(db, W(res), aid, req.body ?? {}, me(res), isGM(res) && aid !== me(res) ? 'gm' : 'sheet'));
    audit(db, W(res), me(res), 'sheet.bonus.add', `${aid}: ${bid}`);
    changed(W(res), aid);
    res.status(201).json({ id: bid, ...bonusSheet(db, W(res), aid, settings(res)) });
  });
  r.patch('/:aid/bonuses/:bid', requirePlayerOrGM, (req, res) => {
    const aid = who(res, req.params.aid);
    const was = bonusById(res, aid, String(req.params.bid));
    if (!was) throw new HttpError(404, 'Bonus not found');
    checkBuild(res, was.source, req.body?.source ?? was.source);
    tx(db, () => changeBonus(db, W(res), aid, String(req.params.bid), req.body ?? {}, me(res), isGM(res) && aid !== me(res) ? 'gm' : 'sheet'));
    changed(W(res), aid);
    res.json(bonusSheet(db, W(res), aid, settings(res)));
  });
  r.delete('/:aid/bonuses/:bid', requirePlayerOrGM, (req, res) => {
    const aid = who(res, req.params.aid);
    const was = bonusById(res, aid, String(req.params.bid));
    if (!was) throw new HttpError(404, 'Bonus not found');
    checkBuild(res, was.source);
    tx(db, () => removeBonus(db, W(res), aid, String(req.params.bid), me(res), isGM(res) && aid !== me(res) ? 'gm' : 'sheet'));
    changed(W(res), aid);
    res.json(bonusSheet(db, W(res), aid, settings(res)));
  });
  // Proficient, expertise, half or none on a skill, save or initiative ({ key, mark }, mark null = back to the import).
  // The GM always; the player too where they keep their own ability scores (spellPlayerStats).
  r.post('/:aid/proficiency', requirePlayerOrGM, (req, res) => {
    const aid = who(res, req.params.aid);
    const gm = isGM(res);
    if (!gm && featureSetting<boolean>(settings(res), 'spellPlayerStats') === false) throw new HttpError(403, 'The GM keeps proficiencies in this world');
    tx(db, () => setMark(db, W(res), aid, String(req.body?.key ?? ''), req.body?.mark === undefined ? null : req.body.mark, me(res), gm && aid !== me(res) ? 'gm' : 'sheet', req.body?.from));
    changed(W(res), aid);
    res.json(bonusSheet(db, W(res), aid, settings(res)));
  });

  // House rule: re-roll tokens. The GM gives or takes back; a player spends their own.
  r.post('/:aid/rerolls', requirePlayerOrGM, (req, res) => {
    const aid = who(res, req.params.aid);
    const w = W(res);
    const note = String(req.body?.note ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
    const out = tx(db, () => changeReroll(db, settings(res), w, aid, req.body?.kind, req.body?.delta, me(res), isGM(res), note));
    changed(w, aid);
    res.json({ ...out, rerolls: rerollsOf(db, settings(res), w, aid) });
  });

  return r;
}

const feature: Feature = {
  id: 'sheet',
  schema: `
    CREATE TABLE IF NOT EXISTS sheets (
      world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      hp INTEGER,
      max_hp INTEGER,
      temp_hp INTEGER NOT NULL DEFAULT 0,
      conditions TEXT NOT NULL DEFAULT '[]',
      modules TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (world_id, account_id)
    );
    CREATE TABLE IF NOT EXISTS sheet_log (
      id TEXT PRIMARY KEY,
      world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
      account_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      before INTEGER,
      after INTEGER,
      amount INTEGER,
      note TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL,
      by_id TEXT,
      at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sheet_log_world ON sheet_log (world_id, account_id, at);
    CREATE TABLE IF NOT EXISTS sheet_gm_notes (
      id TEXT PRIMARY KEY,
      world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
      account_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('note', 'goal')),
      text TEXT NOT NULL,
      done INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sheet_gm_notes_player ON sheet_gm_notes (world_id, account_id);
    ${REROLL_SCHEMA}
    ${RESTS_SCHEMA}
    ${BONUS_SCHEMA}
  `,
  settings: {
    sheetRerolls: { type: 'boolean', default: false },
    sheetRerollCap: { type: 'int', default: 3, min: 1, max: 20 },
    // House rule "D&D Beyond import" (mods/dndbeyond-import.alxmod.json) turns it on.
    sheetDdbImport: { type: 'boolean', default: false },
    // Hit dice back on a long rest: all of them (5e 2024) or half the total (the older rule).
    sheetHitDiceLong: { type: 'enum', values: ['all', 'half'], default: 'all' },
    // Exhaustion on the Skills and bonuses: -2 per level to every d20 test (2024), or disadvantage on checks, then saves (2014).
    sheetExhaustion: { type: 'enum', values: ['2024', '2014'], default: '2024' },
  },
  houseRules: ['dndbeyond-import'],
  worldMount: 'sheet',
  worldRoutes: routes,
  mcpTools: [
    {
      name: 'party_status', gmOnly: true,
      description: "Every player character's HP, max HP, temporary HP, conditions and mana (the GM's status bar).",
      props: {}, call: () => ({ method: 'GET', path: '/sheet/party' }),
    },
    {
      name: 'change_player_hp', write: true,
      description: "Change a player character's HP on their sheet (also the combat tracker if they are in it): damage, heal, set hp or maxHp, temporary HP, or the list of conditions. Logged.",
      props: {
        accountId: { type: 'string', description: 'The player: account id (from party_status) or character name' },
        damage: { type: 'integer', minimum: 0 }, heal: { type: 'integer', minimum: 0 }, hp: { type: 'integer' }, maxHp: { type: 'integer', minimum: 0 },
        tempHp: { type: 'integer', minimum: 0, description: 'Temporary HP gained (the higher amount stays)' },
        conditions: { type: 'array', items: { type: 'string' }, description: 'The whole new list of conditions' },
        note: { type: 'string', description: 'Why, for the log' },
      },
      required: ['accountId'],
      call: ({ accountId, ...rest }) => ({ method: 'POST', path: `/sheet/${encodeURIComponent(String(accountId))}/vitals`, body: rest }),
    },
    {
      name: 'give_reroll', write: true,
      description: "House rule (when the world uses re-rolls): give a player a re-roll token as a reward for good role play, or take one back with a negative delta. Kinds: personal (re-roll their own roll), party (re-roll anyone's roll), gm (make the GM re-roll). Logged.",
      props: {
        accountId: { type: 'string', description: 'The player: account id (from party_status) or character name' },
        kind: { type: 'string', enum: ['personal', 'party', 'gm'] },
        delta: { type: 'integer', description: 'How many to give (negative takes back)', default: 1 },
        note: { type: 'string', description: 'Why, for the log (the role play it rewards)' },
      },
      required: ['accountId', 'kind'],
      call: ({ accountId, delta, ...rest }) => ({ method: 'POST', path: `/sheet/${encodeURIComponent(String(accountId))}/rerolls`, body: { delta: delta ?? 1, ...rest } }),
    },
    // Read tools for both harnesses: a player only ever gets their own sheet (the
    // route answers 404 for anyone else's), the GM any player's. Modules a player
    // marked private are left out of every copy but their own.
    {
      name: 'read_sheet',
      description: "One character sheet: HP, max and temporary HP, conditions, mana, re-roll tokens, the notes and goals the GM set for that player, and the sheet modules (character summary, stats like AC, initiative, passive scores and spell DC, counters, checklists, notes). A player reads their own ('me'); the GM any player.",
      props: { accountId: { type: 'string', description: "'me', or (GM) a player's account id or character name" } },
      call: ({ accountId }) => ({ method: 'GET', path: `/sheet/${encodeURIComponent(String(accountId ?? 'me'))}` }),
    },
    {
      name: 'sheet_bonuses',
      description: "Every d20 bonus on one character sheet, with where each comes from: ability checks, saving throws, all 18 skills, initiative and passive scores (ability modifier, proficiency or expertise, the Stats module, items, effects, conditions, GM edits, advantage or disadvantage). Use it to tell a player what to add to a roll and why. A player reads their own ('me'); the GM any player.",
      props: { accountId: { type: 'string', description: "'me', or (GM) a player's account id or character name" } },
      call: ({ accountId }) => ({ method: 'GET', path: `/sheet/${encodeURIComponent(String(accountId ?? 'me'))}/bonuses?text=1` }),
    },
    {
      name: 'add_sheet_bonus', write: true, gmOnly: true,
      description: `GM: put a bonus or penalty on a player's skills, checks or saves, shown on their sheet and used by every roll prompt. From an item (counts only while they carry it), an effect (a spell, a blessing), a condition (counts only while they have it) or a plain GM edit. Target: a skill (Stealth), an ability check (Dexterity), a save (Wisdom save), initiative, passive Perception, or a group: ${Object.keys(GROUP_TARGETS).join(', ')}. mode set replaces the row's own number. Logged.`,
      props: {
        accountId: { type: 'string', description: 'The player: account id or character name' },
        target: { type: 'string', description: `What it changes, e.g. Stealth, Dexterity, Wisdom save, initiative, passive Perception, all, checks, saves, skills, uses:dex. Skills: ${SKILLS.map((x) => x[1]).join(', ')}` },
        amount: { type: 'integer', description: 'Plus or minus (0 with only advantage or disadvantage)' },
        mode: { type: 'string', enum: ['add', 'set'] },
        roll: { type: 'string', enum: ['adv', 'dis', 'fail', 'none'], description: 'Advantage, disadvantage or automatic fail' },
        source: { type: 'string', enum: ['item', 'effect', 'condition', 'gm', 'feat', 'background', 'species', 'class', 'other'], description: 'Where it comes from; other = a third-party or homebrew option' },
        label: { type: 'string', description: 'What it is, e.g. Bless, Cloak of Elvenkind' },
        item: { type: 'string', description: 'With source item: the name of one of their items' },
        condition: { type: 'string', description: 'With source condition: the condition it comes with' },
        ref: { type: 'string', description: 'The Compendium entry id it comes from (from search_compendium), so the sheet shows its card' },
        note: { type: 'string', description: 'Why, or when it applies' },
        until: { type: 'string', enum: ['none', 'short', 'long', 'time'], description: 'How long it lasts: until removed (none), until the next short or long rest (short), until the next long rest (long), or for a while on the world clock (time, with minutes)' },
        minutes: { type: 'integer', minimum: 1, description: 'With until time: how many in-world minutes from now (1 hour = 60, 8 hours = 480, a day = 1440)' },
      },
      required: ['accountId', 'target'],
      call: ({ accountId, ...rest }) => ({ method: 'POST', path: `/sheet/${encodeURIComponent(String(accountId))}/bonuses`, body: rest }),
    },
    {
      name: 'remove_sheet_bonus', write: true, gmOnly: true,
      description: "GM: take a bonus off a player's sheet (its id from sheet_bonuses, under bonuses).",
      props: { accountId: { type: 'string' }, bonusId: { type: 'string', description: 'The bonus id (sbn_...)' } },
      required: ['accountId', 'bonusId'],
      call: ({ accountId, bonusId }) => ({ method: 'DELETE', path: `/sheet/${encodeURIComponent(String(accountId))}/bonuses/${encodeURIComponent(String(bonusId))}` }),
    },
    {
      name: 'set_sheet_proficiency', write: true,
      description: "Mark a player's skill, save or initiative as proficient, expertise, half (Jack of All Trades) or none; mark null goes back to what the D&D Beyond import says. The GM for anyone; a player for themselves where the GM lets players keep their own ability scores. Logged.",
      props: { accountId: { type: 'string', description: "'me', or (GM) a player's account id or character name" }, key: { type: 'string', description: 'The skill, save (Wisdom save) or initiative' }, mark: { type: 'string', enum: ['none', 'half', 'prof', 'expert'] }, from: { type: 'string', description: 'Where it comes from, e.g. Background: Sage, Class: Rogue, Feat: Skilled' } },
      required: ['key'],
      call: ({ accountId, key, mark, from }) => ({ method: 'POST', path: `/sheet/${encodeURIComponent(String(accountId ?? 'me'))}/proficiency`, body: { key, mark: mark ?? null, from } }),
    },
    {
      name: 'sheet_log',
      description: 'The history of HP and mana changes, newest first: who changed what, by how much and why. A player sees their own; the GM sees everyone or one player.',
      props: { accountId: { type: 'string', description: "(GM) one player's account id or character name; leave out for everyone" } },
      call: ({ accountId }) => ({ method: 'GET', path: `/sheet/log${accountId && accountId !== 'me' ? `?account=${encodeURIComponent(String(accountId))}` : ''}` }),
    },
    {
      name: 'import_ddb_character', write: true,
      description: "GM: import a character from D&D Beyond onto a player's sheet (public characters only; the D&D Beyond import house rule must be on). Brings in the Character and Stats modules (AC, initiative, passive scores, spell DC), HP, conditions and limited uses. D&D Beyond has no official API, so it can break; a pasted character JSON works too.",
      props: { accountId: { type: 'string', description: "The player's account id or character name" }, url: { type: 'string', description: 'The D&D Beyond character link, like https://www.dndbeyond.com/characters/12345678' }, json: { type: 'string', description: 'Or the character JSON pasted by hand' } },
      required: ['accountId'],
      call: (a) => ({ method: 'POST', path: `/sheet/${encodeURIComponent(String(a.accountId))}/import/ddb`, body: { url: a.url, json: a.json } }),
    },
    {
      name: 'add_sheet_note', write: true,
      description: "GM: put a note or a goal on one player's sheet, under From the GM. Only that player and the GM see it; the player can tick a goal done.",
      props: {
        accountId: { type: 'string', description: 'The player: account id (from party_status) or character name' },
        kind: { type: 'string', enum: ['note', 'goal'] },
        text: { type: 'string', description: 'What it says (up to 2000 characters)' },
      },
      required: ['accountId', 'text'],
      call: ({ accountId, kind, text }) => ({ method: 'POST', path: `/sheet/${encodeURIComponent(String(accountId))}/gm-notes`, body: { kind: kind ?? 'note', text } }),
    },
    {
      name: 'update_sheet_note', write: true,
      description: "GM: change a note or goal on a player's sheet (its id comes from read_sheet, under fromGm): new text, note or goal, or tick a goal done.",
      props: {
        accountId: { type: 'string', description: 'The player: account id or character name' },
        noteId: { type: 'string', description: 'The note id (sdn_...)' },
        text: { type: 'string' }, kind: { type: 'string', enum: ['note', 'goal'] }, done: { type: 'boolean' },
      },
      required: ['accountId', 'noteId'],
      call: ({ accountId, noteId, ...rest }) => ({ method: 'PATCH', path: `/sheet/${encodeURIComponent(String(accountId))}/gm-notes/${encodeURIComponent(String(noteId))}`, body: rest }),
    },
    {
      name: 'change_player_mana', write: true,
      description: "When the world uses mana: change a player character's mana. Give delta (spend with a negative number), set (the new amount) or full: true (back to the maximum). Logged.",
      props: {
        accountId: { type: 'string', description: 'The player: account id (from party_status) or character name' },
        delta: { type: 'integer' }, set: { type: 'integer' }, full: { type: 'boolean' },
        note: { type: 'string', description: 'Why, for the log' },
      },
      required: ['accountId'],
      call: ({ accountId, ...rest }) => ({ method: 'POST', path: `/sheet/${encodeURIComponent(String(accountId))}/mana`, body: rest }),
    },
  ],
};
export default feature;
