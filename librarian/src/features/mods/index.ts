// House rules: Alexandria's mods. A house rule is a mod file (format.ts) that
// adds counters, actions, chat words and rule text, or switches a whole
// system on through presets (spell points, MANA, spell crafting). The GM turns
// rules on under World settings → House rules; players use them from their
// sheet and session chat; the assistant can explain, grant, spend and draft
// them. See docs/MODS.md.
import { Router, type Response } from 'express';
import { gmValue } from '../../core/gmcompat.ts';
import type { Deps } from '../../app.ts';
import { requireGM, requirePlayerOrGM } from '../../core/auth.ts';
import { all, one, run, tx, type DB } from '../../core/db.ts';
import { gmOnly, only, type Audience } from '../../core/events.ts';
import { DEFAULT_SETTINGS, settingsFor, type Role } from '../../core/policy.ts';
import { HttpError, now, parseJson } from '../../core/util.ts';
import { ctx, isGM, me, names } from '../../routes/_shared.ts';
import { addTermSource, enabledIds as gameModuleIds } from '../modules/store.ts';
import { shippedMods, targetInfo } from './catalog.ts';
import { exampleFiles, guideText, previewMod } from './guide.ts';
import { keepDraft, takeDraft } from './drafts.ts';
import { ruleText } from './assist.ts';
import { switchChanges, switchList, switchPresets, switchesOf, switchValue, SWITCHES } from './switches.ts';
import { critRoll, damageMatches, dcOf, fill, hookSays, rollKind, rollMatches, type Hook } from './hooks.ts';
import { addHookRunner, type HookEffect, type HookRoll } from '../../core/hooks.ts';
import { chatJson, hasJob } from '../../core/ai.ts';
import { randomInt } from 'node:crypto';
import { satisfies } from './semver.ts';
import { canRead, type Channel } from '../sessionchat/chat.ts';
import { hideSecrets } from './system.ts';
import { SCHEMA as RECORDS_SCHEMA, answerPrompt, closePrompt, listRecords, openPrompt, openRounds, readRecordLog, recordAct, runTimers, type Rec, type Said } from './recstore.ts';
import { addCommandResolver, latestRoll, postChat, rollMessage } from '../sessionchat/hooks.ts';
import type { Feature } from '../types.ts';
import './widgets.ts';
import { VERSION } from '../../version.ts';
import { SUGGEST_SYSTEM, cleanSuggestions, homebrewFile, nextVersion, rollExpr, ruleSuggestions, slugify } from './homebrew.ts';
import { MAX_PACKAGE, MOD_API, PERMISSIONS, checkMod, commandActions, impliedPermissions, toFile, makePackage, presetValues, unpack, val, type Action, type ModFile, type SheetRoll } from './format.ts';
import {
  MAX_OWN, SCHEMA, act, appliesTo, hookCounter, playersOn, setPlayerOn, tx as storeTx, counters, enabledMods, getMod, getModRaw, importMod, listMods, roomFor, planAct, playerIds, readLog, removeMod, runTriggers, setEnabled, setOptions,
  type Actor, type Installed,
} from './store.ts';

const audit = (db: DB, worldId: string, accountId: string, action: string, detail = '') => run(db, 'INSERT INTO audit (world_id, account_id, action, detail, at) VALUES (?, ?, ?, ?, ?)', worldId, accountId, action, detail.slice(0, 500), now());
const worldSettings = (db: DB, worldId: string) => ({ ...DEFAULT_SETTINGS, ...parseJson(one<any>(db, 'SELECT settings FROM worlds WHERE id = ?', worldId)?.settings, {}) });

/** A rule as the app shows it. Players see only rules that are on, without the settings they switch. */
function view(m: Installed, gm: boolean) {
  const mod = m.mod;
  return {
    id: mod.id, name: mod.name, summary: mod.summary, version: mod.version, author: mod.author, group: mod.group || null, audience: mod.audience,
    source: m.source, feature: m.feature ?? null, enabled: m.enabled, options: m.options, optionSpecs: mod.options,
    resources: mod.resources.map((r) => ({ id: r.id, label: r.label, icon: r.icon, private: r.private })),
    actions: mod.actions.map((a) => ({ id: a.id, label: a.label, by: a.by, resource: a.resource, askReason: a.askReason, reroll: a.effect?.reroll?.whose ?? null })),
    commands: commandActions(mod).map((c) => `/${c.word}${c.arg ? ` ${c.arg}` : ''}`),
    sheet: mod.sheet, gmBand: mod.gmBand, table: mod.table, rules: mod.rules,
    rolls: mod.rolls, widgets: mod.widgets, homebrew: mod.homebrew, always: !!(mod.homebrew || mod.assistant?.always),
    // What it changes in Alexandria itself, in words (switches, mods/switches.ts): shown on the rule for everyone.
    changes: switchChanges(presetValues(mod, m.options)),
    // Where it steps in on rolls and combat (hooks), in words.
    hooks: mod.hooks.map((h) => ({ id: h.id, on: h.on, says: hookSays(h, m.options) })),
    kit: mod.kit, targets: m.targets, requires: mod.requires.mods, conflicts: mod.conflicts,
    system: mod.system.records.length ? {
      records: mod.system.records.map((k) => ({ id: k.id, label: k.label, plural: k.plural, owned: k.owned, title: k.title, fields: k.fields })),
      recordActions: mod.system.recordActions.map((a) => ({ id: a.id, label: a.label, by: a.by, record: a.record, do: a.do, ask: a.ask, field: a.field ?? null, amount: a.amount ?? null, where: a.where })),
      prompts: mod.system.prompts, views: mod.system.views,
    } : null,
    ...(gm && mod.homebrew ? { form: homebrewForm(mod) } : {}),
    ...(gm ? { note: mod.assistant?.gm ?? '', words: mod.assistant?.words ?? [] } : {}),
    ...(gm ? { presets: presetValues(mod, m.options), missing: m.missing, waiting: m.waiting, needs: m.needs, alexandria: mod.alexandria || null, api: mod.api, permissions: impliedPermissions(mod).map((k) => PERMISSIONS[k]) } : {}),
  };
}

/** The house rules for the assistant: the ones that are on in a few lines each (the GM's own and imported ones
 * first, so a long list never cuts off the new one), and only the names of the rest. The full view runs to tens of
 * kilobytes once thirty rules ship, and a model's tool result is cut long before that. */
function brief(list: Installed[], gm: boolean) {
  const on = list.filter((m) => m.enabled).sort((a, b) => Number(b.source === 'imported') - Number(a.source === 'imported'));
  const line = (m: Installed) => {
    const mod = m.mod;
    const acts = mod.actions.map((a) => `${a.id} (${a.label}, by ${a.by})`);
    return {
      id: mod.id, name: mod.name, source: m.source === 'imported' ? 'added by the GM' : 'ships with Alexandria', summary: mod.summary,
      rule: ruleText(mod.rules, 500) || undefined,
      counters: mod.resources.length ? mod.resources.map((r) => `${r.id} (${r.label}${r.max !== null && r.max !== undefined ? `, max ${r.max}` : ''})`) : undefined,
      actions: acts.length ? acts : undefined,
      commands: mod.commands.length ? commandActions(mod).map((c) => `/${c.word}`) : undefined,
      records: mod.system.records.length ? mod.system.records.map((k) => k.plural) : undefined,
      prompts: mod.system.prompts.length ? mod.system.prompts.map((p) => p.button) : undefined,
      changes: (() => { const c = switchChanges(presetValues(mod, m.options)); return c.length ? c.map((x) => `${x.label}: ${x.says}`) : undefined; })(),
    };
  };
  return {
    on: on.map(line),
    ...(gm ? { off: list.filter((m) => !m.enabled).map((m) => `${m.mod.name} (${m.mod.id}${m.source === 'imported' ? ', added by the GM' : ''})`) } : {}),
    note: 'Ask with a rule id (house_rule_records, house_rule_counters) for its details.',
  };
}

/** A homebrew rule back in the quick form's fields, to edit it. */
function homebrewForm(mod: ModFile) {
  const text = mod.rules[0]?.text ?? '';
  const dm = mod.assistant?.gm ?? '';
  const r = mod.rolls[0];
  return {
    name: mod.name, text, gm: dm.startsWith(text) ? dm.slice(text.length).trim() : '',
    words: mod.assistant?.words ?? [],
    roll: r ? { label: r.label, kind: r.kind, mode: r.mode, places: r.places, word: r.word } : null,
    settings: switchesOf(mod.presets),
  };
}

/** The attacks on a player's Character module (from the D&D Beyond import), as { name, hit }. */
export function sheetAttacks(db: DB, worldId: string, accountId: string): { name: string; hit: number }[] {
  const mods = parseJson<any[]>(one<any>(db, 'SELECT modules FROM sheets WHERE world_id = ? AND account_id = ?', worldId, accountId)?.modules, []);
  const c = Array.isArray(mods) ? mods.find((m) => m?.type === 'character') : null;
  return Array.isArray(c?.data?.attacks) ? c.data.attacks.filter((a: any) => a && typeof a.name === 'string').map((a: any) => ({ name: a.name, hit: Number.isInteger(a.hit) ? a.hit : 0 })) : [];
}

/**
 * The chat line for a house rule's roll: a d20 with the rule's advantage or disadvantage plus a weapon's attack bonus
 * (`attack`, an index into the Character module's attacks, or a weapon name) or a typed bonus. Rolled on the server.
 */
export function rollLine(db: DB, worldId: string, m: Installed, roll: SheetRoll, accountId: string, pick: { attack?: unknown; bonus?: unknown }): { body: string; expr: string; note: string } {
  let bonus = 0;
  let what = '';
  if (roll.kind === 'attack' && pick.attack !== undefined && pick.attack !== null && pick.attack !== '') {
    const all = sheetAttacks(db, worldId, accountId);
    const atk = typeof pick.attack === 'number' || /^\d+$/.test(String(pick.attack)) ? all[Number(pick.attack)] : all.find((a) => a.name.toLowerCase().startsWith(String(pick.attack).toLowerCase()));
    if (!atk) throw new HttpError(404, 'That attack is not on your Character module');
    bonus = atk.hit;
    what = atk.name;
  } else if (pick.bonus !== undefined && pick.bonus !== null && pick.bonus !== '') {
    const n = Number(pick.bonus);
    if (!Number.isInteger(n) || n < -30 || n > 30) throw new HttpError(400, 'bonus must be a whole number from -30 to 30');
    bonus = n;
  }
  const mode = roll.mode === 'normal' ? '' : ` at ${roll.mode}`;
  const note = `${what ? `${what}: ` : ''}${roll.label}${mode}${roll.note ? `, ${roll.note}` : ''} (${m.mod.name})`;
  const expr = rollExpr(roll.mode, bonus);
  return { body: `/roll ${expr} ${note}`.slice(0, 400), expr, note };
}

/** A player by account id, character name or display name. */
function findPlayer(db: DB, worldId: string, who: unknown): string {
  const s = typeof who === 'string' ? who.trim() : '';
  if (!s) throw new HttpError(400, 'Say which player');
  const rows = all<any>(db, "SELECT a.id, a.display_name, m.character_name FROM members m JOIN accounts a ON a.id = m.account_id WHERE m.world_id = ? AND m.role = 'player'", worldId);
  const hit = rows.find((r) => r.id === s) ?? rows.find((r) => (r.character_name ?? '').toLowerCase() === s.toLowerCase()) ?? rows.find((r) => r.display_name.toLowerCase() === s.toLowerCase());
  if (!hit) throw new HttpError(404, `No player called ${s.slice(0, 60)} in this world`);
  return hit.id;
}

const label = (m: Installed, rid: string) => m.mod.resources.find((r) => r.id === rid)?.label ?? rid;

/** The roll a reroll effect applies to: the one named, or the latest that fits in the channel. */
function rerollTarget(db: DB, worldId: string, a: Action, actor: Actor, owner: string, rollId: string | null, channel: Channel) {
  const whose = a.effect!.reroll!.whose;
  const fits = (author: string, role: Role) => (whose === 'own' ? author === owner : whose === 'anyPlayer' ? role === 'player' : role === 'gm');
  const want = whose === 'own' ? 'one of your own rolls' : whose === 'anyPlayer' ? 'a player\'s roll' : 'one of the GM\'s rolls';
  if (rollId) {
    const r = rollMessage(db, worldId, rollId);
    if (!r || !canRead(actor, r.row.channel)) throw new HttpError(404, 'That roll is not in this chat');
    if (one(db, 'SELECT 1 FROM sessionchat_sessions WHERE id = ? AND ended_at IS NOT NULL', r.row.session_id)) throw new HttpError(409, 'That roll is from a session that has ended');
    if (!fits(r.row.author_id, r.authorRole)) throw new HttpError(409, `This reroll works on ${want}`);
    return r.row;
  }
  const row = latestRoll(db, worldId, channel, fits);
  if (!row) throw new HttpError(409, `There is no roll to reroll: it works on ${want} in this session's chat`);
  return row;
}

function rerollBody(db: DB, worldId: string, m: Installed, rid: string, row: any): string {
  const roll = parseJson<any>(row.roll, null);
  if (!roll?.expr) throw new HttpError(409, 'That roll cannot be rolled again');
  const who = names(db, worldId)[row.author_id] ?? 'someone';
  return `/roll ${roll.expr} ${roll.note ? `${roll.note} · ` : ''}reroll of ${who}'s ${roll.total} (${label(m, rid)})`.slice(0, 400);
}

function routes(d: Deps) {
  const r = Router({ mergeParams: true });
  const { db } = d;
  const W = (res: Response) => ctx(res).world.id;
  const actor = (res: Response): Actor => ({ accountId: me(res), role: ctx(res).viewer.role });

  const changedList = (w: string) => d.hub.emit(w, 'mods', {}, () => true);
  const changedSettings = (w: string) => { const s = worldSettings(db, w); d.hub.emitPer(w, 'settings', (v) => settingsFor(s, v.role)); };
  const changedCounts = (w: string, aid: string) => d.hub.emit(w, 'mods-counts', { accountId: aid }, (v) => v.role === 'gm' || v.accountId === aid);

  // Rests on the world clock and session start/end run the rules' triggers (server-only events).
  d.hub.tap((worldId, type, data: any) => {
    const when = type === 'rest' ? (data?.kind === 'long' ? 'longRest' : data?.kind === 'short' ? 'shortRest' : null) : type === 'next-day' ? 'nextDay' : type === 'session-start' ? 'sessionStart' : type === 'session-end' ? 'sessionEnd' : null;
    if (!when) return;
    for (const aid of runTriggers(db, worldId, when)) changedCounts(worldId, aid);
    // Data systems: timers on rests and sessions.
    for (const m of enabledMods(db, worldId)) {
      if (!m.mod.system.timers.some((t) => t.on === when)) continue;
      const out = runTimers(db, worldId, m, when, nameFn(worldId));
      if (out.players.length) { changedRecords(worldId, m.mod.id); say(worldId, null, out.said, m.mod.id); }
    }
  });

  // ---- hooks (kit 2): rules stepping in on rolls and combat damage (hooks.ts, core/hooks.ts) ----
  const hooked = (w: string, on: Hook['on']) => { try { return enabledMods(db, w).filter((m) => m.mod.hooks.some((h) => h.on === on)); } catch { return []; } };
  const num = (v: number | string, opts: Record<string, unknown>) => Number(typeof v === 'string' ? opts[v.slice(1)] : v) || 0;
  addHookRunner(db, {
    roll(w, roll, author) {
      const mods = hooked(w, 'roll');
      if (!mods.length) return null;
      const d20 = roll.terms.find((t) => /^[+-]?\d*d20/.test(t.term));
      const natural = d20 ? (d20.kept?.[0] ?? d20.dice[0] ?? null) : null;
      const who = author.role === 'gm' ? 'monster' as const : 'pc' as const;
      const name = names(db, w)[author.accountId] ?? 'someone';
      let cur: HookRoll = roll;
      const after: (() => void)[] = [];
      const added: string[] = [];
      for (const m of mods) {
        if (m.mod.audience === 'player' && !appliesTo(db, w, m, author.accountId)) continue;
        if (m.mod.audience === 'gm' && author.role !== 'gm') continue;
        for (const h of m.mod.hooks.filter((x) => x.on === 'roll')) {
          const dc = dcOf(cur.note);
          const facts = { kind: rollKind(cur.note, !!d20), natural, total: cur.total, note: cur.note, who, name, dc };
          if (!rollMatches(h, facts, m.options)) continue;
          const vars = { name, total: cur.total, natural, dc, margin: dc === null ? null : cur.total - dc, by: dc === null ? null : Math.abs(cur.total - dc) };
          const said = { chat: [] as string[], gmnote: [] as string[] };
          for (const x of h.do) {
            if (x.bonus !== undefined) {
              const b = num(x.bonus, m.options);
              if (b) { cur = { ...cur, terms: [...cur.terms, { term: `${b >= 0 ? '+' : ''}${b}`, dice: [], sum: b }], total: cur.total + b }; added.push(`${b >= 0 ? '+' : ''}${b} ${h.label || m.mod.name}`); }
            } else if (x.critDamage) {
              const out = critRoll(cur, x.critDamage, (s) => randomInt(1, s + 1));
              cur = out.roll; if (out.extra) added.push(`+${out.extra} ${h.label || m.mod.name}`);
            } else if (x.chat) said.chat.push(fill(x.chat, { ...vars, total: cur.total }, m.options));
            else if (x.gmnote) said.gmnote.push(fill(x.gmnote, { ...vars, total: cur.total }, m.options));
            else if (x.counter && who === 'pc') {
              const add = num(x.counter.add, m.options);
              after.push(() => { if (hookCounter(db, w, m, author.accountId, x.counter!.resource, add, h.id)) changedCounts(w, author.accountId); });
            }
          }
          if (said.chat.length || said.gmnote.length) after.push(() => say(w, null, said, m.mod.id));
        }
      }
      if (added.length) cur = { ...cur, note: `${cur.note}${cur.note ? ' ' : ''}(${added.join(', ')})`.slice(0, 200) };
      return { roll: cur, after };
    },
    damage(w, ev) {
      const mods = hooked(w, 'damage');
      if (!mods.length) return null;
      const facts = { who: ev.isPc ? 'pc' as const : 'monster' as const, name: ev.name, amount: ev.amount, maxHp: ev.maxHp, hpBefore: ev.hpBefore, hpAfter: ev.hpAfter, crit: ev.crit };
      const overflow = ev.hpBefore !== null && ev.hpAfter !== null && ev.hpAfter < 0 ? -ev.hpAfter : ev.hpBefore !== null ? Math.max(0, ev.amount - Math.max(0, ev.hpBefore)) : 0;
      const tags: HookEffect[] = [];
      const after: (() => void)[] = [];
      for (const m of mods) {
        if (m.mod.audience === 'player' && !appliesTo(db, w, m, ev.accountId)) continue;
        for (const h of m.mod.hooks.filter((x) => x.on === 'damage')) {
          if (!damageMatches(h, facts)) continue;
          const vars = { name: ev.name, amount: ev.amount, overflow };
          const said = { chat: [] as string[], gmnote: [] as string[] };
          for (const x of h.do) {
            if (x.tag) tags.push({ ...x.tag });
            else if (x.chat) (ev.hidden ? said.gmnote : said.chat).push(fill(x.chat, vars, m.options));
            else if (x.gmnote) said.gmnote.push(fill(x.gmnote, vars, m.options));
            else if (x.counter && ev.accountId) { const aid = ev.accountId; const add = num(x.counter.add, m.options); after.push(() => { if (hookCounter(db, w, m, aid, x.counter!.resource, add, h.id)) changedCounts(w, aid); }); }
          }
          if (said.chat.length || said.gmnote.length) after.push(() => say(w, null, said, m.mod.id));
        }
      }
      return { tags, after };
    },
    foesHalfDown(w) {
      const after: (() => void)[] = [];
      for (const m of hooked(w, 'foesHalfDown').filter((x) => x.mod.audience !== 'player')) {
        for (const h of m.mod.hooks.filter((x) => x.on === 'foesHalfDown')) {
          const said = { chat: h.do.filter((x) => x.chat).map((x) => fill(x.chat!, {}, m.options)), gmnote: h.do.filter((x) => x.gmnote).map((x) => fill(x.gmnote!, {}, m.options)) };
          after.push(() => say(w, null, said, m.mod.id));
        }
      }
      return after;
    },
  });

  // ---- data systems (kit 2): records, record actions, prompts ----

  const nameFn = (w: string) => { const nm = names(db, w); return (aid: string | null) => (aid ? nm[aid] ?? 'someone' : 'everyone'); };
  /** Who hears about a rule's records and prompts: a GM-only rule is the GM's alone. */
  const hearers = (w: string, modId: string): Audience => { let gm = false; try { gm = getModRaw(db, w, modId).mod.audience === 'gm'; } catch { /* gone */ } return gm ? gmOnly : () => true; };
  const changedRecords = (w: string, modId: string) => d.hub.emit(w, 'mods-records', { mod: modId }, hearers(w, modId));
  /** Post what a change says: chat lines to the table (as the actor, or the GM), GM notes to the GM. */
  const say = (w: string, who: Actor | null, said: Said, modId: string) => {
    const author = who ?? (() => { const gm = one<any>(db, "SELECT account_id FROM members WHERE world_id = ? AND role = 'gm' ORDER BY rowid LIMIT 1", w); return gm ? { accountId: gm.account_id as string, role: 'gm' as Role } : null; })();
    for (const line of said.chat) if (author && line.trim()) { try { postChat(d, w, 'table', author.accountId, author.role, line); } catch { /* no session running: the log has it */ } }
    for (const line of said.gmnote) if (line.trim()) d.hub.emit(w, 'mods-note', { mod: modId, text: line }, (v) => v.role === 'gm');
  };
  /** A record as a viewer may see it: the GM all, a player shared records and their own. */
  const canSee = (res: Response, rec: Rec) => isGM(res) || rec.player === null || rec.player === me(res);
  const liveMod = (res: Response, idParam: string) => {
    const m = getModRaw(db, W(res), idParam);
    if (!isGM(res) && (!m.enabled || m.mod.audience === 'gm')) throw new HttpError(404, `No house rule ${idParam.slice(0, 60)}`);
    return m;
  };

  r.get('/:id/records', requirePlayerOrGM, (req, res) => {
    const m = liveMod(res, String(req.params.id));
    const kinds = req.query.kind ? [String(req.query.kind)] : m.mod.system.records.map((k) => k.id);
    const player = typeof req.query.player === 'string' && req.query.player ? req.query.player : undefined;
    const out: Record<string, Rec[]> = {};
    for (const k of kinds) { const kind = m.mod.system.records.find((x) => x.id === k); out[k] = listRecords(db, W(res), m, k, { player }).filter((x) => canSee(res, x)).map((x) => isGM(res) ? x : hideSecrets(kind, x)); }
    res.json({ records: out });
  });

  r.get('/:id/records-log', requirePlayerOrGM, (req, res) => {
    const m = liveMod(res, String(req.params.id));
    const lines = readRecordLog(db, W(res), { modId: m.mod.id, recordId: typeof req.query.record === 'string' ? req.query.record : undefined, player: isGM(res) ? (typeof req.query.player === 'string' ? req.query.player : undefined) : me(res), limit: Number(req.query.limit) || 100 });
    const kindOf = (id: string) => m.mod.system.records.find((x) => x.id === id);
    res.json({ log: isGM(res) ? lines : lines.map((l) => ({ ...l, before: hideSecrets(kindOf(l.kind), l.before as Record<string, unknown> | null), after: hideSecrets(kindOf(l.kind), l.after as Record<string, unknown> | null) })) });
  });

  r.post('/:id/records/:action', requirePlayerOrGM, (req, res) => {
    const w = W(res);
    const m = liveMod(res, String(req.params.id));
    const b = req.body ?? {};
    const who = actor(res);
    const player = b.player === undefined ? undefined : findPlayer(db, w, b.player);
    const out = tx(db, () => recordAct(db, w, m, String(req.params.action), who, { recordId: typeof b.recordId === 'string' ? b.recordId : undefined, player, values: b.values, amount: b.amount, note: typeof b.note === 'string' ? b.note.slice(0, 300) : '' }, nameFn(w)));
    audit(db, w, me(res), 'mods.record', `${m.mod.id}:${out.action}:${out.record.id}`);
    say(w, who, out.said, m.mod.id);
    changedRecords(w, m.mod.id);
    const kind = m.mod.system.records.find((x) => x.id === out.record.kind);
    res.status(out.before === null ? 201 : 200).json(isGM(res) ? out : { ...out, record: hideSecrets(kind, out.record), before: hideSecrets(kind, out.before), after: hideSecrets(kind, out.after), said: { chat: out.said.chat, gmnote: [] } });
  });

  // The GM opens a prompt: every player gets its choices.
  r.post('/:id/prompts/:prompt', requireGM, (req, res) => {
    const w = W(res);
    const m = getModRaw(db, w, String(req.params.id));
    const round = openPrompt(db, w, m, String(req.params.prompt), me(res));
    audit(db, w, me(res), 'mods.prompt', `${m.mod.id}:${round.prompt}`);
    d.hub.emit(w, 'mods-prompt', { mod: m.mod.id, round: round.id }, hearers(w, m.mod.id));
    res.status(201).json(round);
  });

  r.get('/prompts/open', requirePlayerOrGM, (_req, res) => {
    const w = W(res);
    const rounds = openRounds(db, w).filter((x) => { try { const m = getModRaw(db, w, x.modId); return m.enabled && (isGM(res) || m.mod.audience !== 'gm'); } catch { return false; } });
    res.json({ rounds: rounds.map((x) => (isGM(res) ? x : { ...x, answers: x.answers[me(res)] ? { [me(res)]: x.answers[me(res)] } : {} })) });
  });

  r.post('/:id/prompts/round/:round/answer', requirePlayerOrGM, (req, res) => {
    const w = W(res);
    const m = liveMod(res, String(req.params.id));
    const b = req.body ?? {};
    const who = actor(res);
    const out = tx(db, () => answerPrompt(db, w, m, String(req.params.round), who, Number(b.choice), { recordId: typeof b.recordId === 'string' ? b.recordId : undefined, values: b.values, note: typeof b.note === 'string' ? b.note.slice(0, 300) : '' }, nameFn(w)));
    say(w, who, out.said, m.mod.id);
    changedRecords(w, m.mod.id);
    d.hub.emit(w, 'mods-prompt', { mod: m.mod.id, round: out.round.id }, (v) => v.role === 'gm' || v.accountId === who.accountId);
    if (isGM(res)) { res.json(out); return; }
    // A player gets back their own answer and the record without GM-only fields or notes.
    const kind = out.result ? m.mod.system.records.find((x) => x.id === out.result!.record.kind) : undefined;
    const mine = out.round.answers[me(res)];
    res.json({ round: { ...out.round, answers: mine ? { [me(res)]: mine } : {} }, said: { chat: out.said.chat, gmnote: [] },
      result: out.result && { ...out.result, record: hideSecrets(kind, out.result.record), before: hideSecrets(kind, out.result.before), after: hideSecrets(kind, out.result.after), said: { chat: out.result.said.chat, gmnote: [] } } });
  });

  r.post('/:id/prompts/round/:round/close', requireGM, (req, res) => {
    const w = W(res);
    const round = closePrompt(db, w, String(req.params.round));
    d.hub.emit(w, 'mods-prompt', { mod: round.modId, round: round.id }, hearers(w, round.modId));
    res.json(round);
  });

  // The switches a rule can flip in Alexandria, with this world's value of each now (for the editor and the assistant).
  r.get('/switches', requireGM, (_req, res) => {
    const s = worldSettings(db, W(res)) as Record<string, unknown>;
    res.json({ switches: switchList().map((sw) => ({ ...sw, now: switchValue(SWITCHES.find((x) => x.id === sw.id)!, s) })) });
  });

  r.get('/', (req, res) => {
    const gm = isGM(res);
    // Players never see a GM-only rule; a player rule shows whether they turned it on for themselves.
    const list = listMods(db, W(res)).filter((m) => gm || (m.enabled && m.mod.audience !== 'gm'));
    if (req.query.brief === '1') { res.json(brief(list.filter((m) => gm || appliesTo(db, W(res), m, me(res))), gm)); return; }
    res.json({ mods: list.map((m) => {
      const v: any = view(m, gm);
      if (m.mod.audience === 'player') { const who = playersOn(db, W(res), m.mod.id); if (gm) v.playersOn = [...who]; else v.mine = who.has(me(res)); }
      return v;
    }) });
  });

  // A player turns a player rule (audience "player") on or off for themselves, once the GM has allowed it.
  r.put('/:id/mine', requirePlayerOrGM, (req, res) => {
    const m = getMod(db, W(res), String(req.params.id));
    if (m.mod.audience !== 'player') throw new HttpError(400, `${m.mod.name} is for ${m.mod.audience === 'gm' ? 'the GM' : 'the whole table'}: the GM turns it on`);
    if (!m.enabled) throw new HttpError(409, `The GM has not allowed ${m.mod.name} in this world`);
    const on = req.body?.on === true;
    setPlayerOn(db, W(res), m.mod.id, me(res), on);
    audit(db, W(res), me(res), on ? 'mods.mine.on' : 'mods.mine.off', m.mod.id);
    changedList(W(res));
    res.json({ id: m.mod.id, mine: on });
  });

  r.get('/rules', (_req, res) => {
    res.json({ rules: enabledMods(db, W(res)).filter((m) => isGM(res) || (m.mod.audience !== 'gm' && appliesTo(db, W(res), m, me(res)))).flatMap((m) => m.mod.rules.map((x) => ({ mod: m.mod.id, name: m.mod.name, ...x }))) });
  });

  // ---- the Mod studio: what the assistant reads to write a rule ----

  const exampleIds = () => [...new Set([...exampleFiles().keys(), ...shippedMods().map((s) => s.mod.id)])];
  r.get('/guide', requireGM, (req, res) => {
    const part = typeof req.query.part === 'string' ? req.query.part : undefined;
    res.json({ part: part ?? 'start', text: guideText(part, DEFAULT_SETTINGS as any, exampleIds()) });
  });

  // A rule as a file, to read, copy or change: the world's own and built-in rules, or an example from mods/examples.
  r.get('/:id/file', requireGM, (req, res) => {
    const id = String(req.params.id);
    const have = listMods(db, W(res)).find((m) => m.mod.id === id);
    if (have) { res.json({ id, source: have.source, enabled: have.enabled, file: toFile(have.mod), note: have.source === 'shipped' ? 'This rule comes with Alexandria: to change it, save a copy under a new id and name.' : 'Keep the id and raise the version to replace it.' }); return; }
    const ex = exampleFiles().get(id);
    if (ex) { res.json({ id, source: 'example', enabled: false, file: ex, note: 'An example to copy: give yours its own id if you change it.' }); return; }
    throw new HttpError(404, `No house rule or example ${id.slice(0, 40)}; examples: ${exampleIds().join(', ')}`);
  });

  // ---- the mod editor (web Editor.tsx): save an edited rule, ask the assistant for a change ----

  // Save an edited rule. A world's own rule is replaced (and switched off and on again so new switches apply); a rule
  // that comes with Alexandria is protected: the edit is saved as this world's own copy (id "<id>-edit"), which takes
  // the original's place (the original goes off, the copy on, when the original was on).
  r.put('/:id/file', requireGM, (req, res) => {
    const w = W(res);
    const cur = getMod(db, w, String(req.params.id));
    const { mods, errors } = unpack(req.body?.mod);
    if (mods.length !== 1) throw new HttpError(400, errors.length ? `This house rule has problems: ${errors.join('; ')}` : 'Send one house rule');
    let next = mods[0];
    const shipped = cur.source === 'shipped';
    if (shipped) {
      const copyId = `${cur.mod.id}-edit`.slice(0, 40);
      next = { ...next, id: copyId, name: next.name === cur.mod.name ? `${cur.mod.name} (edited)`.slice(0, 60) : next.name };
      const taken = listMods(db, w).find((m) => m.mod.id === copyId);
      if (taken && taken.source === 'shipped') throw new HttpError(409, `${copyId} is taken by a rule that comes with Alexandria`);
      if (!taken && roomFor(db, w) < 1) throw new HttpError(409, `A world holds at most ${MAX_OWN} imported house rules`);
    } else if (next.id !== cur.mod.id) throw new HttpError(400, 'Keep the id when you edit a rule (to make a new one, import it)');
    const target = shipped ? next.id : cur.mod.id;
    const wasOn = shipped ? cur.enabled || !!listMods(db, w).find((m) => m.mod.id === target)?.enabled : cur.enabled;
    storeTx(db, () => {
      const had = listMods(db, w).find((m) => m.mod.id === target);
      if (had?.enabled) setEnabled(db, w, target, false, me(res));
      if (shipped && cur.enabled) setEnabled(db, w, cur.mod.id, false, me(res));
      importMod(db, w, toFile(next), me(res));
      if (wasOn) setEnabled(db, w, target, true, me(res));
    });
    audit(db, w, me(res), 'mods.edit', `${cur.mod.id}${shipped ? ` -> ${target}` : ''}`);
    changedList(w);
    changedSettings(w);
    res.json({ ...view(getMod(db, w, target), true), copiedFrom: shipped ? cur.mod.id : null });
  });

  // The assistant changes a rule file as the GM asks ("make flanking +1 and only for melee"); returns the new file and
  // its problems for the editor to show. Nothing is saved: the GM looks, then saves.
  r.post('/:id/ask', requireGM, async (req, res) => {
    const cur = getMod(db, W(res), String(req.params.id));
    const request = String(req.body?.request ?? '').trim().slice(0, 1000);
    if (!request) throw new HttpError(400, 'Say what to change');
    const file = req.body?.file && typeof req.body.file === 'object' ? req.body.file : toFile(cur.mod);
    if (!hasJob(d, 'chat')) throw new HttpError(409, 'No chat model is set up on this server, so the assistant cannot edit rules. Edit the blocks by hand.');
    const sys = [
      'You edit one house rule file (a mod) for Alexandria, a tabletop role-playing game app. Answer with the whole changed file as one JSON object and nothing else.',
      'Keep the id. Change only what the Game Master asks; keep everything else as it is. Raise the patch version.',
      guideText('hooks', DEFAULT_SETTINGS as any, []),
      `Switches (set them in "presets" with the setting name): ${JSON.stringify(switchList().map((s) => ({ setting: s.setting, field: s.field, values: s.values.map((v) => v.value), label: s.label })))}`,
    ].join('\n\n');
    const out: any = await chatJson(d, 'chat', [{ role: 'system', content: sys }, { role: 'user', content: `The file:\n${JSON.stringify(file)}\n\nThe change: ${request}` }], undefined, { maxTokens: 3000, noThink: true }).catch(() => null);
    if (!out || typeof out !== 'object') throw new HttpError(502, 'The assistant did not answer with a rule file. Try again, or edit the blocks by hand.');
    const checked = checkMod({ ...out, id: cur.mod.id });
    res.json({ file: checked.mod ? toFile(checked.mod) : out, errors: checked.errors });
  });

  // ---- the GM: check, import, export, turn on and off, options, remove ----

  r.post('/check', requireGM, (req, res) => {
    const { mods, errors, info } = unpack(req.body?.mod);
    if (!mods.length) { res.json({ ok: false, errors }); return; }
    const notes: string[] = [];
    const have = listMods(db, W(res));
    let games: string[] = [];
    try { games = gameModuleIds(db, W(res)); } catch { /* none */ }
    for (const mod of mods) {
      const at = mods.length > 1 ? `${mod.id}: ` : '';
      for (const k of Object.keys(mod.presets)) if (!(k in DEFAULT_SETTINGS)) notes.push(`${at}presets.${k} is not a setting of this Alexandria yet; it is skipped until it exists`);
      for (const k of mod.requires.settings) if (!(k in DEFAULT_SETTINGS)) notes.push(`${at}requires ${k}, which this Alexandria does not have: the rule cannot be turned on here yet`);
      if (mod.alexandria && !satisfies(VERSION, mod.alexandria)) notes.push(`${at}built for Alexandria ${mod.alexandria}; this server runs ${VERSION}, so it cannot be turned on here`);
      if (mod.api > MOD_API) notes.push(`${at}needs mod API ${mod.api}; this Alexandria offers ${MOD_API}`);
      for (const t of mod.targets.builtFor.map((x) => targetInfo(x, games))) if (!t.ok) notes.push(`${at}built for ${t.label}, which this world does not have: it cannot be turned on here`);
      for (const [rid, range] of Object.entries(mod.requires.mods)) {
        const r = have.find((m) => m.mod.id === rid)?.mod ?? mods.find((m) => m.id === rid);
        if (!r) notes.push(`${at}needs the house rule ${rid}, which this world does not have yet: add it too`);
        else if (!satisfies(r.version, range)) notes.push(`${at}needs ${r.name} ${range}, but the one here is ${r.version}`);
      }
      const taken = have.find((m) => m.mod.id === mod.id);
      if (taken) notes.push(taken.source === 'shipped' ? `${at}the id ${mod.id} belongs to a rule that comes with Alexandria: pick another id` : `${at}saving replaces the world's rule ${mod.id} (counters of kept resources stay)`);
    }
    res.json({ ok: true, errors: [], notes, draft: keepDraft(W(res), mods), preview: mods.length === 1 ? previewMod(mods[0]) : mods.map((m) => ({ id: m.id, lines: previewMod(m) })), mod: toFile(mods[0]), mods: mods.map(toFile), package: info });
  });

  // ---- homebrew rules: the quick form (a name and a sentence, optionally a roll button) ----

  r.post('/homebrew', requireGM, (req, res) => {
    const b = req.body ?? {};
    const w = W(res);
    const name = typeof b.name === 'string' ? b.name.trim() : '';
    const text = typeof b.text === 'string' ? b.text.trim() : '';
    if (!name) throw new HttpError(400, 'Give the rule a name');
    if (!text) throw new HttpError(400, 'Say what the rule does');
    const have = listMods(db, w);
    let id = typeof b.id === 'string' && b.id ? b.id : '';
    const cur = id ? have.find((m) => m.mod.id === id) : undefined;
    if (id && (!cur || !cur.mod.homebrew || cur.source !== 'imported')) throw new HttpError(404, 'No homebrew rule with that id in this world');
    if (!id) {
      const root = `hb-${slugify(name) || 'rule'}`;
      id = root;
      for (let n = 2; have.some((m) => m.mod.id === id); n++) id = `${root.slice(0, 36)}-${n}`;
    }
    const words = Array.isArray(b.words) ? b.words.filter((x: unknown) => typeof x === 'string').slice(0, 24) : typeof b.words === 'string' ? b.words.split(',').slice(0, 24) : [];
    // Switches it flips in Alexandria ({ "mana-long-rest": "half" }), worked out against this world's settings.
    let sw: { presets: Record<string, unknown>; needs: string[] } = { presets: {}, needs: [] };
    if (b.settings && typeof b.settings === 'object' && !Array.isArray(b.settings)) {
      const picked = Object.fromEntries(Object.entries(b.settings).filter(([, v]) => typeof v === 'string' && v)) as Record<string, string>;
      // A rule that is on already holds these settings: work from the values it put back when it goes off.
      const baseSettings = { ...worldSettings(db, w), ...(cur?.enabled ? cur.saved : {}) };
      try { sw = switchPresets(picked, baseSettings); } catch (e: any) { throw new HttpError(400, e.message); }
    } else if (cur) sw = { presets: cur.mod.presets, needs: cur.mod.requires.settings.filter((k) => !(k in cur.mod.presets)) };
    const file = homebrewFile(id, { name, text, gm: typeof b.gm === 'string' ? b.gm : '', words, roll: b.roll && typeof b.roll === 'object' ? b.roll : null, presets: sw.presets, needs: sw.needs }, cur ? nextVersion(cur.mod.version) : '1.0.0');
    const word = (file.rolls as SheetRoll[] | undefined)?.[0]?.word;
    if (word) {
      const taken = enabledMods(db, w).find((m) => m.mod.id !== id && (commandActions(m.mod).some((c) => c.word === word) || m.mod.rolls.some((x) => x.word === word)));
      if (taken) throw new HttpError(409, `/${word} is already used by ${taken.mod.name}; pick another chat word`);
    }
    const out = importMod(db, w, file, me(res));
    audit(db, w, me(res), out.updated ? 'mods.update' : 'mods.import', `${id} (homebrew)`);
    // A new rule goes on at once (the quick form is for rules the table plays with now); an edit keeps its switch.
    const on = typeof b.on === 'boolean' ? b.on : cur ? cur.enabled : true;
    // A rule that is on and changes its switches: off (the old values come back) and on again (the new ones apply).
    const presetsChanged = !!cur && JSON.stringify(cur.mod.presets) !== JSON.stringify(sw.presets);
    if (on && cur?.enabled && presetsChanged) { setEnabled(db, w, id, false, me(res)); setEnabled(db, w, id, true, me(res)); changedSettings(w); }
    else if (on !== !!cur?.enabled) { const r2 = setEnabled(db, w, id, on, me(res)); if (r2.settingsChanged) changedSettings(w); }
    changedList(w);
    res.status(cur ? 200 : 201).json(view(getMod(db, w, id), true));
  });

  // What could go with a saved homebrew rule: the Game Master's chat model suggests a roll button, a note for the
  // assistant and words; without a model (or when it says nothing usable) word rules suggest a roll button.
  const suggest = async (req: any, res: Response) => {
    const m = getMod(db, W(res), String(req.params.id));
    if (m.source !== 'imported') throw new HttpError(409, 'Only this world\'s own mods can take extras; save a copy of a built-in mod first');
    const text = ruleText(m.mod.rules, 1500) || m.mod.summary;
    const raw = await chatJson(d, 'gm', [
      { role: 'system', content: SUGGEST_SYSTEM },
      { role: 'user', content: JSON.stringify({ name: m.mod.name, rule: text }) },
    ], undefined, { maxTokens: 500 }).catch(() => null);
    const fromModel = raw ? cleanSuggestions(raw, 'model') : null;
    const out = fromModel && (fromModel.roll || fromModel.gm || fromModel.words || fromModel.settings) ? fromModel : ruleSuggestions(m.mod.name, text);
    // Leave out what the mod already has.
    if (out.roll && m.mod.rolls.length) out.roll = null;
    const own = m.mod.homebrew ? (m.mod.assistant?.gm ?? '').slice((m.mod.rules[0]?.text ?? '').length).trim() : (m.mod.assistant?.gm ?? '');
    if (out.gm && own) out.gm = null;
    if (out.settings) { const have = switchesOf(m.mod.presets); out.settings = out.settings.filter((x) => have[x.id] !== x.value); if (!out.settings.length) out.settings = null; }
    if (out.words) { const have = new Set(m.mod.assistant?.words ?? []); out.words.list = out.words.list.filter((w) => !have.has(w)); if (!out.words.list.length) out.words = null; }
    res.json(out);
  };
  // What could go with a mod: the GM's chat model suggests a roll button, a note for the assistant and words; without
  // a model (or when it says nothing usable) word rules suggest a roll button. Any of this world's own mods.
  r.post('/:id/suggest', requireGM, suggest);
  r.post('/homebrew/:id/suggest', requireGM, suggest);

  /**
   * Add or change the extras of one of this world's own mods (not a house rule: those go through POST /homebrew):
   * { roll?: { label, kind, mode, places, word } | null, gm?: string, words?: string[] }. Raises the version.
   */
  r.put('/:id/extras', requireGM, (req, res) => {
    const w = W(res);
    const m = getMod(db, w, String(req.params.id));
    if (m.source !== 'imported') throw new HttpError(409, 'Only this world\'s own mods can take extras; save a copy of a built-in mod first');
    if (m.mod.homebrew) throw new HttpError(400, 'A house rule is changed with POST /homebrew');
    const b = req.body ?? {};
    const file: any = toFile(m.mod);
    if (b.roll !== undefined) {
      const rest = (file.rolls ?? []).filter((x: any) => x.id !== 'roll');
      file.rolls = b.roll ? [{ id: 'roll', note: '', places: ['sheet'], word: '', ...b.roll }, ...rest].slice(0, 6) : rest;
      if (!file.rolls.length) delete file.rolls;
    }
    if (b.gm !== undefined || b.words !== undefined) {
      const a = file.assistant ?? { words: [], gm: '', player: '', tools: [] };
      if (typeof b.gm === 'string') a.gm = b.gm.trim().slice(0, 1200);
      if (Array.isArray(b.words)) a.words = [...new Set([...(a.words ?? []), ...b.words.filter((x: unknown) => typeof x === 'string').map((x: string) => x.trim().toLowerCase()).filter((x: string) => x.length >= 3)])].slice(0, 24);
      file.assistant = a;
    }
    const word = file.rolls?.find((x: any) => x.id === 'roll')?.word;
    if (word) {
      const taken = enabledMods(db, w).find((x) => x.mod.id !== m.mod.id && (commandActions(x.mod).some((c) => c.word === word) || x.mod.rolls.some((y) => y.word === word)));
      if (taken) throw new HttpError(409, `/${word} is already used by ${taken.mod.name}; pick another chat word`);
    }
    file.version = nextVersion(m.mod.version);
    importMod(db, w, file, me(res));
    audit(db, w, me(res), 'mods.update', `${m.mod.id} (extras)`);
    changedList(w);
    res.json(view(getMod(db, w, m.mod.id), true));
  });

  /**
   * Roll a rule's sheet button: { attack?: index into the Character module's attacks, bonus?: number }. The server
   * rolls the d20 the rule says (advantage, disadvantage or neither) and posts it in table chat as the roller.
   */
  r.post('/:id/rolls/:roll', requirePlayerOrGM, (req, res) => {
    const w = W(res);
    const m = getModRaw(db, w, String(req.params.id));
    if (!isGM(res) && m.mod.audience === 'gm') liveMod(res, m.mod.id);
    if (!m.enabled) throw new HttpError(409, `${m.mod.name} is not on`);
    const roll = m.mod.rolls.find((x) => x.id === String(req.params.roll));
    if (!roll) throw new HttpError(404, `${m.mod.name} has no roll ${String(req.params.roll).slice(0, 40)}`);
    const who = actor(res);
    const line = rollLine(db, w, m, roll, who.accountId, req.body ?? {});
    const posted = postChat(d, w, 'table', who.accountId, who.role, line.body);
    const out = parseJson<any>(posted.roll, null);
    res.json({ id: posted.id, total: out?.total ?? null, expr: out?.expr ?? line.expr, note: line.note });
  });
  r.get('/attacks', requirePlayerOrGM, (_req, res) => { res.json({ attacks: sheetAttacks(db, W(res), me(res)) }); });

  r.post('/import', requireGM, (req, res) => {
    const draft = typeof req.body?.draft === 'string' && req.body.mod === undefined ? takeDraft(W(res), req.body.draft) : null;
    if (typeof req.body?.draft === 'string' && req.body.mod === undefined && !draft) throw new HttpError(404, `No checked draft ${req.body.draft.slice(0, 60)} (drafts last an hour): check the file again with house_rule_check`);
    const { mods, errors } = draft ? { mods: draft, errors: [] as string[] } : unpack(req.body?.mod);
    if (!mods.length) throw new HttpError(400, `This house rule has problems: ${errors.join('; ')}`);
    const shipped = mods.filter((m) => listMods(db, W(res)).some((x) => x.mod.id === m.id && x.source === 'shipped'));
    if (shipped.length) throw new HttpError(409, `${shipped.map((m) => m.id).join(', ')} ${shipped.length > 1 ? 'are ids' : 'is the id'} of a house rule that comes with Alexandria; give yours another id`);
    // A package goes in whole or not at all: room for every new rule first.
    const fresh = mods.filter((m) => !listMods(db, W(res)).some((x) => x.mod.id === m.id)).length;
    if (fresh > roomFor(db, W(res))) throw new HttpError(409, `A world holds at most ${MAX_OWN} imported house rules: this adds ${fresh} and there is room for ${Math.max(0, roomFor(db, W(res)))}`);
    const out = storeTx(db, () => mods.map((m) => importMod(db, W(res), toFile(m), me(res))));
    for (const o of out) audit(db, W(res), me(res), o.updated ? 'mods.update' : 'mods.import', o.mod.id);
    changedList(W(res));
    const views = out.map((o) => view(getMod(db, W(res), o.mod.id), true));
    // One rule: the rule itself (as before); a package: every rule it added.
    res.status(out.some((o) => !o.updated) ? 201 : 200).json(views.length === 1 ? views[0] : { rules: views });
  });

  // A package to share: the rules named in ?ids= (comma-separated), else every rule that is on.
  r.get('/export', requireGM, (req, res) => {
    const ids = String(req.query.ids ?? '').split(',').map((x) => x.trim()).filter(Boolean);
    const mods = ids.length ? ids.slice(0, MAX_PACKAGE).map((id) => getMod(db, W(res), id).mod) : enabledMods(db, W(res)).map((m) => m.mod).slice(0, MAX_PACKAGE);
    if (!mods.length) throw new HttpError(400, 'No house rule to export: turn one on or name it');
    res.setHeader('Content-Disposition', `attachment; filename="${mods.length === 1 ? mods[0].id : 'house-rules'}.alxmod.json"`);
    res.json(makePackage(mods, { alexandria: VERSION }));
  });

  r.get('/:id/export', requireGM, (req, res) => {
    const m = getMod(db, W(res), String(req.params.id));
    res.setHeader('Content-Disposition', `attachment; filename="${m.mod.id}.alxmod.json"`);
    res.json(makePackage([m.mod], { alexandria: VERSION }));
  });

  r.put('/:id/enabled', requireGM, (req, res) => {
    if (typeof req.body?.on !== 'boolean') throw new HttpError(400, 'on must be true or false');
    const id = String(req.params.id);
    const out = setEnabled(db, W(res), id, req.body.on, me(res), { cascade: req.body.cascade === true });
    audit(db, W(res), me(res), req.body.on ? 'mods.on' : 'mods.off', [id, ...out.turnedOn.map((x) => `+${x}`), ...out.turnedOff.map((x) => `-${x}`)].join(','));
    changedList(W(res));
    if (out.settingsChanged) changedSettings(W(res));
    res.json({ ...view(getMod(db, W(res), id), true), turnedOff: out.turnedOff, turnedOn: out.turnedOn });
  });

  r.put('/:id/options', requireGM, (req, res) => {
    const id = String(req.params.id);
    const out = setOptions(db, W(res), id, req.body?.options, me(res));
    audit(db, W(res), me(res), 'mods.options', id);
    changedList(W(res));
    if (out.settingsChanged) changedSettings(W(res));
    res.json(view(getMod(db, W(res), id), true));
  });

  r.delete('/:id', requireGM, (req, res) => {
    const id = String(req.params.id);
    const was = getMod(db, W(res), id).enabled;
    removeMod(db, W(res), id, me(res));
    audit(db, W(res), me(res), 'mods.remove', id);
    changedList(W(res));
    if (was) changedSettings(W(res));
    res.json({ ok: true });
  });

  // ---- counters and the log ----

  r.get('/counters', (req, res) => {
    const w = W(res);
    const gm = isGM(res);
    const nm = names(db, w);
    const ids = gm ? playerIds(db, w) : [me(res)];
    const mods = enabledMods(db, w).filter((m) => m.mod.resources.length);
    res.json({
      players: ids.map((aid) => ({ accountId: aid, name: nm[aid] ?? '', mods: Object.fromEntries(mods.map((m) => [m.mod.id, counters(db, w, m, aid)])) })),
    });
  });

  r.get('/log', (req, res) => {
    const w = W(res);
    const q = req.query;
    const accountId = isGM(res) ? (typeof q.accountId === 'string' && q.accountId ? q.accountId : undefined) : me(res);
    res.json({ log: readLog(db, w, { accountId, modId: typeof q.mod === 'string' && q.mod ? q.mod : undefined, limit: Number(q.limit) || 50 }) });
  });

  /**
   * Run an action: { action, player? (id or name; default: me), resource? (for a '*' action), note?, rollId?, channel?, atTable? }.
   * A reroll rerolls the roll named (or the latest that fits) on the server and posts it under the old one; atTable: true
   * spends the token for a roll made with real dice.
   */
  r.post('/:id/act', requirePlayerOrGM, (req, res) => {
    const w = W(res);
    const m = isGM(res) ? getModRaw(db, w, String(req.params.id)) : liveMod(res, String(req.params.id));
    const b = req.body ?? {};
    const who = actor(res);
    const target = b.player === undefined && who.role === 'player' ? who.accountId : findPlayer(db, w, b.player);
    const note = typeof b.note === 'string' ? b.note.trim().slice(0, 300) : '';
    const p = planAct(db, w, m, String(b.action ?? ''), who, target, typeof b.resource === 'string' ? b.resource : null);
    const reroll = p.a.effect?.reroll;
    let roll: any = null;
    if (reroll && b.atTable !== true) {
      const channel: Channel = b.channel === 'party' ? 'party' : 'table';
      const row = rerollTarget(db, w, p.a, who, target, typeof b.rollId === 'string' ? b.rollId : null, channel);
      const body = rerollBody(db, w, m, p.r.id, row);
      const out = act(db, w, m, p.a.id, who, target, p.r.id, note || `reroll of ${row.id}`);
      const posted = postChat(d, w, row.channel, who.accountId, who.role, body, row.id);
      roll = { id: posted.id, total: parseJson<any>(posted.roll, null)?.total ?? null, was: parseJson<any>(row.roll, null)?.total ?? null };
      if (val(reroll.keepBetter, m.options) && roll.total !== null && roll.was !== null) {
        roll.kept = Math.max(roll.total, roll.was);
        postChat(d, w, row.channel, who.accountId, who.role, `Keeps the better roll: ${roll.kept}`, posted.id);
      }
      changedCounts(w, target);
      res.json({ ...out, roll });
      return;
    }
    const out = act(db, w, m, p.a.id, who, target, p.r.id, note || (reroll ? 'at the table' : ''));
    afterEffects(d, w, m, p.a, who, target, note);
    changedCounts(w, target);
    res.json(out);
  });

  return r;
}

/** The chat and GM-note effects of an action (rerolls are handled where the roll is known). */
function afterEffects(d: Deps, w: string, m: Installed, a: Action, who: Actor, target: string, note: string) {
  const e = a.effect;
  if (!e) return;
  const nm = names(d.db, w)[target] ?? 'someone';
  const fill = (s: string) => s.replace(/\{name\}/g, nm).replace(/\{note\}/g, note);
  if (e.chat) { try { postChat(d, w, 'table', who.accountId, who.role, fill(e.chat)); } catch { /* no session running: the log has it */ } }
  if (e.gmnote) d.hub.emit(w, 'mods-note', { mod: m.mod.id, text: fill(e.gmnote), accountId: target }, (v) => v.role === 'gm');
}

// ---- chat words ("/reroll personal") --------------------------------------------------------------------------------

// A house rule roll's chat word: "/bastrike" (a plain d20 the rule's way), "/bastrike 5" (plus 5) or "/bastrike longsword".
addCommandResolver((d, call) => {
  for (const m of enabledMods(d.db, call.worldId)) {
    const roll = m.mod.rolls.find((r) => r.word && r.word === call.word);
    if (!roll) continue;
    const a = call.args.join(' ');
    const pick = /^[+-]?\d+$/.test(a) ? { bonus: Number(a) } : a && roll.kind === 'attack' ? { attack: a } : {};
    return { body: rollLine(d.db, call.worldId, m, roll, call.viewer.accountId, pick).body };
  }
  return null;
});

addCommandResolver((d, call) => {
  const { db } = d;
  const mods = enabledMods(db, call.worldId);
  const hits = mods.flatMap((m) => commandActions(m.mod).filter((c) => c.word === call.word).map((c) => ({ m, c })));
  if (!hits.length) return null;
  const arg = (gmValue(call.args[0] ?? null) as string | null); // "/reroll dm" still works
  const hit = hits.find((h) => h.c.arg === arg) ?? (hits.length === 1 && hits[0].c.arg === null ? hits[0] : undefined);
  if (!hit) throw new HttpError(400, `Use ${hits.map((h) => `/${h.c.word}${h.c.arg ? ` ${h.c.arg}` : ''}`).join(', ')}`);
  const who: Actor = { accountId: call.viewer.accountId, role: call.viewer.role };
  const target = who.accountId;
  const p = planAct(db, call.worldId, hit.m, hit.c.action, who, target, null);
  const note = call.args.slice(hit.c.arg ? 1 : 0).join(' ').slice(0, 300);
  if (p.a.effect?.reroll) {
    const row = rerollTarget(db, call.worldId, p.a, who, target, call.replyTo, call.channel);
    const body = rerollBody(db, call.worldId, hit.m, p.r.id, row);
    act(db, call.worldId, hit.m, p.a.id, who, target, p.r.id, note || `reroll of ${row.id}`);
    d.hub.emit(call.worldId, 'mods-counts', { accountId: target }, (v) => v.role === 'gm' || v.accountId === target);
    return { body, replyTo: row.id };
  }
  const out = act(db, call.worldId, hit.m, p.a.id, who, target, p.r.id, note);
  d.hub.emit(call.worldId, 'mods-counts', { accountId: target }, (v) => v.role === 'gm' || v.accountId === target);
  return { body: `${p.a.label}: ${label(hit.m, p.r.id)} ${out.before} → ${out.after}${note ? ` (${note})` : ''}` };
});

// ---- rule text in the glossary (hover cards, rules lookups, the broker and the assistant) ----------------------------

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'rule';
addTermSource((db, worldId) => enabledMods(db, worldId).filter((m) => m.mod.rules.length && m.mod.audience !== 'gm').map((m) => ({
  moduleId: `house-${m.mod.id}`,
  moduleName: `House rule: ${m.mod.name}`,
  terms: m.mod.rules.map((x) => ({ id: slug(x.term), term: x.term, aliases: [], kind: 'rule' as const, summary: x.text.replace(/[*`_]/g, '').split(/(?<=\.)\s/)[0].slice(0, 200), text: x.text })),
})));

const enc = encodeURIComponent;



/**
 * Worlds that used the player sheet's re-roll switch before it became the inspiration house rule: the rule is turned
 * on with their cap, and the counts move over (kind "party" is the rule's "everyone"). Runs on every start; does
 * nothing once a world has a row for the rule.
 */
export function migrateSheetRerolls(db: DB) {
  const hasOld = !!one<any>(db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sheet_rerolls'");
  for (const w of all<any>(db, 'SELECT id, settings FROM worlds')) {
    if (one(db, "SELECT 1 FROM mods WHERE world_id = ? AND id = 'inspiration-rerolls'", w.id)) continue;
    const s = parseJson<any>(w.settings, {});
    const counts = hasOld ? all<any>(db, 'SELECT account_id, kind, count FROM sheet_rerolls WHERE world_id = ?', w.id) : [];
    if (s.sheetRerolls !== true && !counts.length) continue;
    const cap = Number.isInteger(s.sheetRerollCap) ? Math.min(9, Math.max(1, s.sheetRerollCap)) : 3;
    run(db, `INSERT INTO mods (world_id, id, source, json, enabled, options, saved, updated_at, updated_by) VALUES (?, 'inspiration-rerolls', 'shipped', NULL, ?, ?, ?, ?, NULL)`,
      w.id, s.sheetRerolls === true ? 1 : 0, JSON.stringify({ cap }), JSON.stringify(s.sheetRerolls === true ? { sheetRerolls: false, sheetRerollCap: 3 } : {}), now());
    for (const c of counts) {
      const res = c.kind === 'party' ? 'everyone' : c.kind;
      run(db, 'INSERT OR IGNORE INTO mod_counts (world_id, mod_id, account_id, resource, value) VALUES (?, ?, ?, ?, ?)', w.id, 'inspiration-rerolls', c.account_id, res, c.count);
    }
  }
}

const feature: Feature = {
  id: 'mods',
  schema: SCHEMA + RECORDS_SCHEMA,
  migrate: migrateSheetRerolls,
  worldMount: 'mods',
  worldRoutes: routes,
  mcpTools: [
    {
      name: 'house_rules', description: "The world's house rules (mods) that are on: what each does, its rule text, its counters (e.g. reroll tokens) and the actions and chat words it adds. The GM also sees rules that are off. Use it to explain a house rule or before granting or spending.",
      props: {}, call: () => ({ method: 'GET', path: '/mods?brief=1' }),
    },
    {
      name: 'house_rule_counters', description: 'How many of each house rule counter (reroll tokens, hero points...) each player holds. A player sees their own.',
      props: {}, call: () => ({ method: 'GET', path: '/mods/counters' }),
    },
    {
      name: 'house_rule_grant', write: true, gmOnly: true,
      description: 'Run a GM action of a house rule on a player, usually Grant (e.g. give Mira a personal reroll for good roleplay). Always pass the reason as note: it is logged and shown to the player.',
      props: {
        mod: { type: 'string', description: 'House rule id, e.g. inspiration-rerolls' },
        player: { type: 'string', description: 'Player account id or character name' },
        action: { type: 'string', description: 'Action id (default grant)' },
        resource: { type: 'string', description: 'Which counter, e.g. personal, everyone or gm' },
        note: { type: 'string', description: 'Why (the roleplay being rewarded)' },
      },
      required: ['mod', 'player'],
      call: (a) => ({ method: 'POST', path: `/mods/${enc(a.mod)}/act`, body: { action: a.action ?? 'grant', player: a.player, resource: a.resource, note: a.note } }),
    },
    {
      name: 'house_rule_records',
      description: "A house rule's own lists (a data system such as downtime: its activities, each player's tasks and how far along they are). The GM sees every record; a player sees shared ones and their own. Use house_rules first to see each rule's record kinds and actions.",
      props: { mod: { type: 'string', description: 'The rule id, e.g. downtime' }, kind: { type: 'string', description: 'A record kind of the rule, e.g. task (default: all)' }, player: { type: 'string', description: 'GM: only this player\'s (account id)' } },
      required: ['mod'],
      call: (a) => ({ method: 'GET', path: `/mods/${enc(a.mod)}/records?${new URLSearchParams(Object.entries({ kind: a.kind, player: a.player }).filter(([, v]) => v) as [string, string][]).toString()}` }),
    },
    {
      name: 'house_rule_record_act', write: true, gmOnly: true,
      description: "GM: run one of a house rule's record actions: create a record (values for the fields it asks), change one (recordId), add to a number (amount, negative takes away, e.g. days of downtime lost) or remove one. Logged with the note. For a player's own record, pass player when creating.",
      props: {
        mod: { type: 'string' }, action: { type: 'string', description: 'The record action id' }, recordId: { type: 'string' },
        player: { type: 'string', description: 'Whose (account id or name), for a record a player owns' }, values: { type: 'object', description: 'Field values the action asks for' },
        amount: { type: 'number', description: 'For an add action that asks how much' }, note: { type: 'string' },
      },
      required: ['mod', 'action'],
      call: (a) => ({ method: 'POST', path: `/mods/${enc(a.mod)}/records/${enc(a.action)}`, body: { recordId: a.recordId, player: a.player, values: a.values, amount: a.amount, note: a.note } }),
    },
    {
      name: 'house_rule_prompt', write: true, gmOnly: true,
      description: "GM: open one of a house rule's prompts, e.g. a downtime day: every player gets its choices (keep working, start something, skip) and their answers move their records.",
      props: { mod: { type: 'string' }, prompt: { type: 'string', description: 'The prompt id' } },
      required: ['mod', 'prompt'],
      call: (a) => ({ method: 'POST', path: `/mods/${enc(a.mod)}/prompts/${enc(a.prompt)}`, body: {} }),
    },
    {
      name: 'house_rule_my_record', playerOnly: true,
      description: "Run one of a house rule's record actions on your own records (start a downtime activity, keep working, drop it) or make a shared one (a new activity), when the rule lets a player do it.",
      props: { mod: { type: 'string' }, action: { type: 'string' }, recordId: { type: 'string' }, values: { type: 'object' }, note: { type: 'string' } },
      required: ['mod', 'action'],
      call: (a) => ({ method: 'POST', path: `/mods/${enc(a.mod)}/records/${enc(a.action)}`, body: { recordId: a.recordId, values: a.values, note: a.note } }),
    },
    {
      name: 'house_rule_spend', playerOnly: true,
      description: "Spend one of your own house rule counters (e.g. a personal reroll). A reroll rerolls your latest roll in session chat on the server, or pass atTable: true for a roll made with real dice.",
      props: {
        mod: { type: 'string' }, action: { type: 'string', description: 'Action id, e.g. use-personal' },
        rollId: { type: 'string', description: 'The chat roll to reroll (default: the latest that fits)' },
        atTable: { type: 'boolean', description: 'The roll was made with real dice' }, note: { type: 'string' },
      },
      required: ['mod', 'action'],
      call: (a) => ({ method: 'POST', path: `/mods/${enc(a.mod)}/act`, body: { action: a.action, rollId: a.rollId, atTable: a.atTable, note: a.note } }),
    },
    {
      name: 'make_house_rule', write: true, gmOnly: true,
      description: "Make (or change) a house rule: one change to the 5e rules at this table in a sentence, such as \"you can make one weapon attack with your bonus action, at disadvantage\". It is on at once and every assistant keeps it in mind. Use this, not the house_rule_* file tools, when the GM's rule fits in a few sentences and needs no counters, lists or prompts. text is the rule as players read it. Add roll only when the rule changes a d20 roll a player makes (a roll button on their sheet and a chat word). Add settings when the rule changes something Alexandria already does, e.g. half mana back on a long rest is { \"mana-long-rest\": \"half\" }. To change one, pass its id (hb-...) from house_rules.",
      props: {
        name: { type: 'string', description: 'Short name, e.g. Bonus action strike' },
        text: { type: 'string', description: 'The rule as players read it, one to three sentences' },
        gm: { type: 'string', description: 'Optional note only the GM assistant sees: how to rule edge cases' },
        roll: { type: 'object', description: 'Optional roll button: { label (at most 30 letters), kind: attack (a weapon attack) or d20 (a check or save), mode: normal, advantage or disadvantage, places: [sheet, home], word: a chat word without the slash }' },
        settings: { type: 'object', description: `Optional switches in Alexandria the rule changes, { switchId: value }. Only when the rule really changes one: ${SWITCHES.map((w) => `${w.id} (${w.label}: ${w.values.map((v) => v.value).join('/')})`).join('; ')}` },
        id: { type: 'string', description: 'Only to change an existing house rule' },
      },
      required: ['name', 'text'],
      call: (a) => ({ method: 'POST', path: '/mods/homebrew', body: { id: a.id, name: a.name, text: a.text, gm: a.gm, roll: a.roll, settings: a.settings } }),
    },
    {
      name: 'house_rule_guide', gmOnly: true,
      description: 'How to write a house rule file (a mod): read it before making or changing one. Part start (default) says which kind fits and how to work; counters (points and tokens), data (lists, tasks, progress, a popup for each player such as downtime), presets (switch on spell points, MANA and other systems with world settings), manifest (targets, requires, conflicts) and assistant (how the GM assistant and the player helper help with the rule) give every field.',
      props: { part: { type: 'string', enum: ['start', 'counters', 'data', 'presets', 'hooks', 'manifest', 'assistant'], description: 'Which part (default start)' } },
      call: (a) => ({ method: 'GET', path: `/mods/guide${a.part ? `?part=${enc(a.part)}` : ''}` }),
    },
    {
      name: 'house_rule_file', gmOnly: true,
      description: "A house rule as its file: one of the world's rules (to change it), one that comes with Alexandria, or an example to copy (hero-points, downtime-lite). Read a close one before writing a new rule.",
      props: { mod: { type: 'string', description: 'The rule or example id' } }, required: ['mod'],
      call: (a) => ({ method: 'GET', path: `/mods/${enc(a.mod)}/file` }),
    },
    {
      name: 'house_rule_check', gmOnly: true,
      description: 'Check a draft house rule (mod file JSON, see house_rule_guide) without saving it. Returns plain errors to fix, notes, a preview (what the rule does, in plain words, to tell the GM), the cleaned file and a draft id. Use it until ok is true, then tell the GM the preview and save with house_rule_save { draft } once they agree.',
      props: { mod: { type: 'object', description: 'The mod file, or a package of several' } }, required: ['mod'],
      call: (a) => ({ method: 'POST', path: '/mods/check', body: { mod: a.mod } }),
    },
    {
      name: 'house_rule_save', write: true, gmOnly: true,
      description: "Save a checked house rule to the world (it starts off; the GM turns it on under Mods → Mods). Pass draft, the id house_rule_check gave, so exactly the checked file is saved; or the whole mod. Saving a rule with an existing id replaces it and keeps its counters. One rule or a package (several).",
      props: { draft: { type: 'string', description: 'The draft id from house_rule_check (preferred)' }, mod: { type: 'object', description: 'The mod file, or a package of several, when there is no draft' } },
      call: (a) => ({ method: 'POST', path: '/mods/import', body: a.draft ? { draft: a.draft } : { mod: a.mod } }),
    },
  ],
};
export default feature;

export type { ModFile };
