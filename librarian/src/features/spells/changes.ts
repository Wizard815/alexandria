// The routes for players gaining and importing spells (gain.ts has the rules):
//
//   GET  /spells/gain                 picks left, the cap, what a pick may be, how this player's changes go
//   POST /spells/picks                use a pick on a spell
//   POST /spells/changes/preview      spell names from the Character module, a pasted list or a handwritten page, matched
//   POST /spells/changes              send an import or an edit (add / remove known spells)
//   GET  /spells/changes              a player's own; the GM's all
//   POST /spells/changes/:cid/approve the GM approves (all, or some of the spells), /reject, /cancel (the player)
//   PUT  /spells/characters/:aid/rights  the GM: "can edit freely", bonus picks
//
// Who sees what: a player matches names only against spells they could see on their tree (the SRD and official
// books, public spells, their own), so an import never tells them a hidden homebrew spell exists.
import type { Response, Router } from 'express';
import type { Deps } from '../../app.ts';
import { all, one, run, tx } from '../../core/db.ts';
import { requireGM, requirePlayerOrGM } from '../../core/auth.ts';
import { featureSetting, type WorldSettings } from '../../core/policy.ts';
import { gmAnd } from '../../core/events.ts';
import { isPartOn } from '../../core/liveparts.ts';
import { partOffIn } from '../../core/worldaddons.ts';
import { HttpError, id, now, parseJson } from '../../core/util.ts';
import { ctx, isGM, me } from '../../routes/_shared.ts';
import type { Viewer } from '../../core/policy.ts';

/** Text of a handwritten page for a spell import, from the Oracle's handwriting addon (it registers this). */
export type PaperReader = (d: Deps, worldId: string, docId: string, viewer: Viewer, accountId: string, gm: boolean) => string | null;
let paperReader: { part: string; read: PaperReader } | null = null;
export function setPaperReader(part: string, read: PaperReader) { paperReader = { part, read }; }
import { type ManaRules, maxCastLevel } from './mana.ts';
import { DEFAULT_STUDY_LIMIT, EDIT_MODES, GRANT_TYPES, STUDY_LIMIT_TEXT, editModeFor, grantOut, matchNames, namesIn, pickBudget, pickCap, resolvePicks, rightsOf, saveRights, studyLimitFor, type EditMode, type Grant, type Picks, type StudyLimit } from './gain.ts';
import { openStudy, proficiency, saveStudy, studies } from './study.ts';
import { addKnown, catalog, character, knownIds, logEntry, playerIds, spellById, type WorldSpell } from './store.ts';

export interface GainHelpers {
  W: (res: Response) => string;
  S: (res: Response) => WorldSettings;
  R: (res: Response) => ManaRules;
  who: (res: Response, raw: unknown) => string;
  treeRows: (res: Response, aid: string) => { id: string; status: string }[];
  studyPlan: (res: Response, aid: string, sp: WorldSpell, o: Record<string, unknown>) => { needed: number; materials: number; mentorFee: number; recipe: { id: string } | null };
  emitChar: (worldId: string, accountId: string) => void;
  audit: (worldId: string, accountId: string, action: string, detail?: string) => void;
}

type Op = 'add' | 'remove';
interface ChangeSpell { id: string; name: string; level: number; op: Op; done?: boolean; was?: string; mode?: 'learn' | 'study'; grant?: string }
const SOURCES = ['sheet', 'list', 'paper', 'manual', 'pick'] as const;
type Source = (typeof SOURCES)[number];
const SOURCE_TEXT: Record<Source, string> = { sheet: 'the Character module', list: 'a pasted list', paper: 'a handwritten page', manual: 'an edit', pick: 'a spell pick' };

export const picksOf = (s: WorldSettings): Picks => resolvePicks(featureSetting(s, 'spellPicks'));
export const studyLimitOf = (s: WorldSettings): StudyLimit => ({ ...DEFAULT_STUDY_LIMIT, ...(featureSetting<StudyLimit>(s, 'spellStudyLimit') ?? {}) });
/** How many spells a character may study at once, and how many studies they have open (studying or ready). */
export function studyRoom(db: import('../../core/db.ts').DB, worldId: string, s: WorldSettings, accountId: string) {
  const l = studyLimitOf(s);
  const c = character(db, worldId, accountId);
  const cast = c.castingAbility ? c.abilities[c.castingAbility as 'int'] ?? null : Math.max(...(['int', 'wis', 'cha'] as const).map((k) => c.abilities[k] ?? -99)) > -99 ? Math.max(...(['int', 'wis', 'cha'] as const).map((k) => c.abilities[k] ?? -99)) : null;
  const limit = studyLimitFor(l, proficiency(c.level), c.abilities.int ?? null, cast);
  const open = studies(db, worldId, accountId).filter((x) => x.status === 'studying' || x.status === 'ready').length;
  return { limit, open, how: STUDY_LIMIT_TEXT[l.mode], full: limit !== null && open >= limit };
}

export const editModeOf = (s: WorldSettings): EditMode => {
  const v = featureSetting<string>(s, 'spellPlayerEdits');
  return (EDIT_MODES as readonly string[]).includes(v) ? (v as EditMode) : 'approve';
};

export function changeRoutes(r: Router, d: Deps, h: GainHelpers) {
  const { db } = d;
  const { W, S, R, who } = h;
  const playerIdsOf = (res: Response) => playerIds(db, W(res));
  const changed = (res: Response, aid: string, cid: string, status: string) => d.hub.emit(W(res), 'spells-change', { id: cid, accountId: aid, status }, gmAnd(aid));

  /** The spells this viewer may name: everything for the GM; for a player what their tree shows (SRD, books, public, their own). */
  function nameable(res: Response, aid: string): WorldSpell[] {
    const list = catalog(db, W(res));
    if (isGM(res)) return list;
    const known = knownIds(db, W(res), aid);
    return list.filter((s) => s.kind === 'srd' || s.public || known.has(s.id));
  }

  const changeOut = (x: any) => ({
    id: x.id, accountId: x.account_id, kind: x.kind, source: x.source, spells: parseJson<ChangeSpell[]>(x.spells, []), unmatched: parseJson<string[]>(x.unmatched, []),
    note: x.note, status: x.status, applied: !!x.applied, reason: x.reason, at: x.at, decidedAt: x.decided_at,
  });

  // ---- picks ----

  function used(res: Response, aid: string) {
    const rows = all<any>(db, "SELECT spells, status FROM spells_changes WHERE world_id = ? AND account_id = ? AND kind = 'pick' AND status IN ('approved', 'pending')", W(res), aid);
    const n = { used: { spells: 0, cantrips: 0 }, pending: { spells: 0, cantrips: 0 } };
    for (const x of rows) for (const sp of parseJson<ChangeSpell[]>(x.spells, [])) {
      if (sp.grant) continue;
      const into = x.status === 'pending' ? n.pending : n.used;
      if (sp.level === 0) into.cantrips++; else into.spells++;
    }
    return n;
  }

  function gainFor(res: Response, aid: string) {
    const p = picksOf(S(res));
    const rights = rightsOf(db, W(res), aid);
    const c = character(db, W(res), aid);
    const cap = pickCap(p, maxCastLevel(c, R(res)), c.level);
    const u = used(res, aid);
    const budget = pickBudget(p, c.level, rights, u.used, u.pending);
    const studyMode = p.mode === 'study' && !!R(res).engine;
    const grants = grantsOf(res, aid).map((x) => ({ ...x, cap: x.cap ?? cap, type: x.type === 'study' && !R(res).engine ? 'unlock' as const : x.type }));
    return { picks: { on: p.on, ...budget, cap, from: p.from, mode: studyMode ? 'study' as const : 'learn' as const, headStart: p.headStart, approval: rights.freeEdit ? 'auto' as const : p.approval }, grants, studies: studyRoom(db, W(res), S(res), aid), edits: editModeFor(editModeOf(S(res)), rights), rights, world: { edits: editModeOf(S(res)) } };
  }

  const grantsOf = (res: Response, aid: string): Grant[] => all<any>(db, "SELECT * FROM spells_grants WHERE world_id = ? AND account_id = ? AND status = 'open' ORDER BY created_at", W(res), aid).map(grantOut);

  /** The spells a pick may be now: not known, at or under the cap, and (from the tree) open on their tree. */
  function pickOptions(res: Response, aid: string, grant?: { cap: number; from: 'any' | 'tree' }) {
    const g0 = gainFor(res, aid);
    const g = grant ? { picks: { ...g0.picks, cap: grant.cap, from: grant.from, cantrips: { left: 1 }, spells: { left: 1 } } } : g0;
    const known = knownIds(db, W(res), aid);
    const open = g.picks.from === 'tree' ? new Set(h.treeRows(res, aid).filter((x) => ['learn', 'studying', 'stopped'].includes(x.status)).map((x) => x.id)) : null;
    const pending = new Set(all<any>(db, "SELECT spells FROM spells_changes WHERE world_id = ? AND account_id = ? AND status = 'pending'", W(res), aid).flatMap((x) => parseJson<ChangeSpell[]>(x.spells, []).map((s) => s.id)));
    return nameable(res, aid).filter((s) => !known.has(s.id) && !pending.has(s.id) && s.level <= g.picks.cap && (!open || open.has(s.id)) && (s.level === 0 ? g.picks.cantrips.left > 0 : g.picks.spells.left > 0));
  }

  r.get('/gain', (req, res) => {
    if (ctx(res).viewer.role === 'guest') return res.json({ picks: { on: false }, edits: 'off' });
    const aid = who(res, req.query.accountId ?? 'me');
    const g = gainFor(res, aid);
    const slim = (xs: WorldSpell[]) => xs.map((s) => ({ id: s.id, name: s.name, level: s.level, school: s.school }));
    const want = req.query.options !== '0';
    const options = g.picks.on && want ? slim(pickOptions(res, aid)) : [];
    res.json({ ...g, grants: g.grants.map((x) => ({ ...x, options: want ? slim(pickOptions(res, aid, { cap: x.cap, from: x.from })) : [] })), options });
  });

  /** Apply one change's spells: a pick (learned, or a study with a head start), an import or an edit. Returns what was done. */
  function apply(res: Response, x: { account_id: string; kind: string; source: string }, list: ChangeSpell[], by: string): ChangeSpell[] {
    const w = W(res);
    const aid = x.account_id;
    const g = gainFor(res, aid);
    const out: ChangeSpell[] = [];
    for (const s of list) {
      const sp = spellById(db, w, s.id);
      if (!sp) { out.push({ ...s, done: false }); continue; }
      if (s.op === 'remove') {
        const was = one<any>(db, 'SELECT how FROM spells_known WHERE world_id = ? AND account_id = ? AND spell_id = ?', w, aid, sp.id)?.how ?? undefined;
        const gone = run(db, 'DELETE FROM spells_known WHERE world_id = ? AND account_id = ? AND spell_id = ?', w, aid, sp.id) > 0;
        if (gone) logEntry(db, w, aid, 'forget', by, { spellId: sp.id, note: `Removed (${SOURCE_TEXT[x.source as Source] ?? 'an edit'}): ${sp.name}` });
        out.push({ ...s, done: gone, ...(was ? { was } : {}) });
        continue;
      }
      if (x.kind === 'pick' && (s.mode ?? g.picks.mode) === 'study' && R(res).engine) {
        const plan = h.studyPlan(res, aid, sp, {});
        // A free-to-learn spell from the GM starts from nothing and costs nothing; a level pick has its head start.
        const head = s.grant ? 0 : Math.min(plan.needed, Math.round(plan.needed * g.picks.headStart));
        const cur = openStudy(db, w, aid, sp.id);
        if (cur) saveStudy(db, w, cur.id, { banked: Math.max(cur.banked, head), status: Math.max(cur.banked, head) >= cur.needed ? 'ready' : 'studying' });
        else run(db, 'INSERT INTO spells_study (id, world_id, account_id, spell_id, recipe_id, source, lab, research, needed, banked, materials, mentor_fee, scroll_help, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
          id('stu_'), w, aid, sp.id, plan.recipe?.id ?? `school:${sp.school || 'Others'}`, 'alone', 0, 0, plan.needed, head, s.grant ? 0 : plan.materials, 0, 0, head >= plan.needed ? 'ready' : 'studying', now(), now());
        logEntry(db, w, aid, 'study', by, { spellId: sp.id, note: s.grant ? `Start learning (a gift from the GM): has the recipe for ${sp.name}, studying it to master it` : `Spell pick: ${sp.name}, study started with ${head} of ${plan.needed} points done` });
        d.hub.emit(w, 'spells-study', { accountId: aid }, gmAnd(aid));
        out.push({ ...s, done: true });
        continue;
      }
      const how = x.kind === 'pick' ? 'pick' : x.kind === 'import' ? 'import' : 'player';
      const added = addKnown(db, w, aid, sp.id, how);
      if (added) {
        // A pick of a spell they were studying finishes the study.
        const st = openStudy(db, w, aid, sp.id);
        if (st) saveStudy(db, w, st.id, { status: 'learned' });
        logEntry(db, w, aid, 'learn', by, { spellId: sp.id, note: s.grant ? `Learn instantly (a gift from the GM): ${sp.name}` : x.kind === 'pick' ? `Spell pick: ${sp.name}` : `Added from ${SOURCE_TEXT[x.source as Source] ?? 'an edit'}: ${sp.name}` });
      }
      out.push({ ...s, done: added });
    }
    return out;
  }

  /** Record a change and, when it needs nobody's approval, apply it at once. */
  /** Take back what a change did (a denied or withdrawn change that was in use): added spells go, removed ones come back. */
  function undo(res: Response, aid: string, list: ChangeSpell[], by: string, why: string) {
    for (const s of list) {
      if (!s.done) continue;
      if (s.op === 'add') {
        if (run(db, "DELETE FROM spells_known WHERE world_id = ? AND account_id = ? AND spell_id = ? AND how IN ('import', 'player')", W(res), aid, s.id)) logEntry(db, W(res), aid, 'forget', by, { spellId: s.id, note: `${why}: ${s.name} taken back` });
      } else if (addKnown(db, W(res), aid, s.id, s.was ?? 'player')) logEntry(db, W(res), aid, 'learn', by, { spellId: s.id, note: `${why}: ${s.name} given back` });
    }
  }

  function submit(res: Response, aid: string, kind: 'pick' | 'import' | 'edit', source: Source, list: ChangeSpell[], unmatched: string[], note: string, auto: boolean, also?: () => void, trial = false) {
    const cid = id('spc_');
    const row = tx(db, () => {
      run(db, 'INSERT INTO spells_changes (id, world_id, account_id, kind, source, spells, unmatched, note, status, at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        cid, W(res), aid, kind, source, JSON.stringify(list), JSON.stringify(unmatched.slice(0, 100)), note.slice(0, 300), 'pending', now());
      if (auto) {
        const done = apply(res, { account_id: aid, kind, source }, list, me(res));
        run(db, "UPDATE spells_changes SET status = 'approved', spells = ?, decided_at = ?, decided_by = ? WHERE id = ?", JSON.stringify(done), now(), me(res), cid);
      } else if (trial) {
        // In use now; the GM reviews it later, and a denial takes it back.
        const done = apply(res, { account_id: aid, kind, source }, list, me(res));
        run(db, 'UPDATE spells_changes SET applied = 1, spells = ? WHERE id = ?', JSON.stringify(done), cid);
      }
      also?.();
      return one<any>(db, 'SELECT * FROM spells_changes WHERE id = ?', cid);
    });
    h.audit(W(res), me(res), `spells.${kind}${auto ? '' : '.request'}`, `${aid} ${list.map((s) => `${s.op === 'remove' ? '-' : '+'}${s.name}`).join(', ')}`.slice(0, 300));
    changed(res, aid, cid, row.status);
    if (auto || trial) h.emitChar(W(res), aid);
    return changeOut(row);
  }

  r.post('/picks', requirePlayerOrGM, (req, res) => {
    const b = req.body ?? {};
    const aid = who(res, isGM(res) ? b.accountId : 'me');
    const g = gainFor(res, aid);
    const ref = String(b.spellId ?? b.spell ?? '');
    const sp = nameable(res, aid).find((s) => s.id === ref || s.name.toLowerCase() === ref.toLowerCase());
    if (!sp) throw new HttpError(404, 'Spell not found');
    if (knownIds(db, W(res), aid).has(sp.id)) throw new HttpError(409, 'Already known');
    // A free spell the GM bestowed: spent on this spell at once.
    if (b.grantId) {
      const gr = g.grants.find((x) => x.id === String(b.grantId));
      if (!gr) throw new HttpError(404, 'That free spell is not yours, or it is spent');
      if (sp.level > (gr.cap ?? g.picks.cap)) throw new HttpError(409, `This free spell goes up to level ${gr.cap} spells`);
      if (!pickOptions(res, aid, { cap: gr.cap ?? g.picks.cap, from: gr.from }).some((s) => s.id === sp.id)) throw new HttpError(409, gr.from === 'tree' ? 'This free spell comes from your spell tree: this spell is not open on it yet' : 'Already asked; waiting for the GM');
      return res.json(submit(res, aid, 'pick', 'pick', [{ id: sp.id, name: sp.name, level: sp.level, op: 'add', mode: gr.type === 'study' ? 'study' : 'learn', grant: gr.id }], [], String(b.note ?? gr.note ?? ''), true,
        () => run(db, "UPDATE spells_grants SET status = 'used', spell_id = ?, used_at = ? WHERE id = ?", sp.id, now(), gr.id)));
    }
    if (!g.picks.on) throw new HttpError(403, 'Spell picks are off in this world');
    if (g.picks.mode === 'study' && !isGM(res) && g.studies.full) throw new HttpError(409, `You can study ${g.studies.limit} spells at once (${g.studies.how}): finish or stop one first`);
    const ok = pickOptions(res, aid).some((s) => s.id === sp.id);
    if (!ok) {
      if (sp.level > g.picks.cap) throw new HttpError(409, `Picks go up to level ${g.picks.cap} spells for now`);
      if ((sp.level === 0 ? g.picks.cantrips.left : g.picks.spells.left) <= 0) throw new HttpError(409, sp.level === 0 ? 'No cantrip picks left' : 'No spell picks left');
      if (g.picks.from === 'tree') throw new HttpError(409, 'Picks come from your spell tree: this spell is not open on it yet');
      throw new HttpError(409, 'Already asked; waiting for the GM');
    }
    const auto = isGM(res) || g.picks.approval === 'auto';
    res.json(submit(res, aid, 'pick', 'pick', [{ id: sp.id, name: sp.name, level: sp.level, op: 'add' }], [], String(b.note ?? ''), auto));
  });

  // ---- imports and edits ----

  function textFrom(res: Response, aid: string, source: Source, b: any): string {
    if (source === 'list') return String(b.text ?? '');
    if (source === 'sheet') {
      const mods = parseJson<any[]>(one<any>(db, 'SELECT modules FROM sheets WHERE world_id = ? AND account_id = ?', W(res), aid)?.modules, []);
      const ch = mods.find((m) => m?.type === 'character');
      const spells: unknown[] = Array.isArray(ch?.data?.spells) ? ch.data.spells : [];
      if (!spells.length) throw new HttpError(409, 'The Character module has no spells: import the character first');
      return spells.map((s: any) => String(s?.name ?? '')).join('\n');
    }
    if (source === 'paper') {
      if (featureSetting<boolean>(S(res), 'handwritingOn') !== true) throw new HttpError(403, 'Handwriting intake is off in this world');
      if (!paperReader || !isPartOn(paperReader.part) || partOffIn(db, W(res), paperReader.part)) throw new HttpError(409, 'Handwriting (Oracle) is not on in this world');
      const text = paperReader.read(d, W(res), String(b.docId ?? ''), ctx(res).viewer, aid, isGM(res));
      if (text === null) throw new HttpError(404, 'Handwritten page not found');
      if (!text.trim()) throw new HttpError(409, 'Oracle has not read that page yet');
      return text;
    }
    throw new HttpError(400, `source must be ${SOURCES.filter((x) => x !== 'pick' && x !== 'manual').join(', ')}`);
  }

  function preview(res: Response, aid: string, b: any) {
    const source = String(b.source ?? '') as Source;
    const text = textFrom(res, aid, source, b);
    const { matched, unmatched } = matchNames(namesIn(text), nameable(res, aid));
    const known = knownIds(db, W(res), aid);
    return {
      source,
      matched: matched.map((m) => ({ written: m.written, close: m.close, known: known.has(m.spell.id), id: m.spell.id, name: m.spell.name, level: m.spell.level, school: m.spell.school })),
      unmatched,
    };
  }

  const editMode = (res: Response, aid: string): EditMode => (isGM(res) ? 'free' : editModeFor(editModeOf(S(res)), rightsOf(db, W(res), aid)));

  /** The spell names this player may import (for typing ahead): the ones their tree shows, with the known ones marked. */
  r.get('/changes/names', (req, res) => {
    if (ctx(res).viewer.role === 'guest') return res.json({ spells: [] });
    const aid = who(res, isGM(res) ? req.query.accountId ?? 'me' : 'me');
    const known = knownIds(db, W(res), aid);
    res.json({ spells: nameable(res, aid).map((s) => ({ id: s.id, name: s.name, level: s.level, school: s.school || 'Others', known: known.has(s.id) })).sort((a, b) => a.name.localeCompare(b.name)) });
  });

  r.post('/changes/preview', requirePlayerOrGM, (req, res) => {
    const b = req.body ?? {};
    const aid = who(res, isGM(res) ? b.accountId : 'me');
    if (editMode(res, aid) === 'off') throw new HttpError(403, 'The GM keeps your spell list in this world');
    res.json({ ...preview(res, aid, b), edits: editMode(res, aid) });
  });

  /** { kind: 'import' | 'edit', source, add: [spell ids], remove: [spell ids], unmatched?: [names], note? } */
  r.post('/changes', requirePlayerOrGM, (req, res) => {
    const b = req.body ?? {};
    const aid = who(res, isGM(res) ? b.accountId : 'me');
    const mode = editMode(res, aid);
    if (mode === 'off') throw new HttpError(403, 'The GM keeps your spell list in this world');
    const kind = b.kind === 'import' ? 'import' : 'edit';
    const source = (SOURCES as readonly string[]).includes(b.source) && b.source !== 'pick' ? (b.source as Source) : 'manual';
    const can = new Map(nameable(res, aid).map((s) => [s.id, s]));
    const known = knownIds(db, W(res), aid);
    const ids = (v: unknown) => (Array.isArray(v) ? v.slice(0, 300).map(String) : []);
    const list: ChangeSpell[] = [];
    for (const sid of ids(b.add)) { const s = can.get(sid); if (!s) throw new HttpError(404, `Spell not found: ${sid.slice(0, 60)}`); if (!known.has(sid) && !list.some((x) => x.id === sid)) list.push({ id: s.id, name: s.name, level: s.level, op: 'add' }); }
    for (const sid of ids(b.remove)) { if (!known.has(sid)) continue; const s = spellById(db, W(res), sid); if (s && !list.some((x) => x.id === sid)) list.push({ id: s.id, name: s.name, level: s.level, op: 'remove' }); }
    const unmatched = ids(b.unmatched).map((x) => x.replace(/\s+/g, ' ').trim().slice(0, 60)).filter(Boolean);
    if (!list.length && !unmatched.length) throw new HttpError(400, 'Nothing to change: every spell is known already');
    res.json(submit(res, aid, kind, source, list, unmatched, String(b.note ?? ''), mode === 'free', undefined, mode === 'trial'));
  });

  r.get('/changes', (req, res) => {
    if (ctx(res).viewer.role === 'guest') return res.json({ changes: [] });
    const st = req.query.status ? String(req.query.status) : '';
    const rows = isGM(res)
      ? all<any>(db, `SELECT * FROM spells_changes WHERE world_id = ? ${req.query.accountId ? 'AND account_id = ?' : ''} ${st ? 'AND status = ?' : ''} ORDER BY (status = 'pending') DESC, at DESC LIMIT 200`, W(res), ...(req.query.accountId ? [who(res, req.query.accountId)] : []), ...(st ? [st] : []))
      : all<any>(db, `SELECT * FROM spells_changes WHERE world_id = ? AND account_id = ? ${st ? 'AND status = ?' : ''} ORDER BY at DESC LIMIT 100`, W(res), me(res), ...(st ? [st] : []));
    res.json({ changes: rows.map(changeOut) });
  });

  const pending = (res: Response, cid: string) => {
    const x = one<any>(db, 'SELECT * FROM spells_changes WHERE world_id = ? AND id = ?', W(res), cid);
    if (!x || (!isGM(res) && x.account_id !== me(res))) throw new HttpError(404, 'Request not found');
    if (x.status !== 'pending') throw new HttpError(409, `This request is already ${x.status}`);
    return x;
  };

  /** The GM approves: all of it, or only `spellIds` (the rest is left out and noted as denied). */
  r.post('/changes/:cid/approve', requireGM, (req, res) => {
    const x = pending(res, String(req.params.cid));
    const list = parseJson<ChangeSpell[]>(x.spells, []);
    const want = Array.isArray(req.body?.spellIds) ? new Set((req.body.spellIds as unknown[]).map(String)) : null;
    const row = tx(db, () => {
      // In use already: keep what is approved, take back the rest. Otherwise apply what is approved now.
      const done = x.applied ? list.filter((s) => !want || want.has(s.id)) : apply(res, x, list.filter((s) => !want || want.has(s.id)), me(res));
      if (x.applied) undo(res, x.account_id, list.filter((s) => want && !want.has(s.id)), me(res), 'Not approved by the GM');
      const left = list.filter((s) => want && !want.has(s.id)).map((s) => ({ ...s, done: false }));
      run(db, "UPDATE spells_changes SET status = 'approved', spells = ?, reason = ?, decided_at = ?, decided_by = ? WHERE id = ?", JSON.stringify([...done, ...left]), String(req.body?.reason ?? '').slice(0, 300), now(), me(res), x.id);
      return one<any>(db, 'SELECT * FROM spells_changes WHERE id = ?', x.id);
    });
    h.audit(W(res), me(res), `spells.${x.kind}.approve`, `${x.account_id} ${x.id}`);
    changed(res, x.account_id, x.id, 'approved');
    h.emitChar(W(res), x.account_id);
    res.json(changeOut(row));
  });

  r.post('/changes/:cid/reject', requireGM, (req, res) => {
    const x = pending(res, String(req.params.cid));
    if (x.applied) { undo(res, x.account_id, parseJson<ChangeSpell[]>(x.spells, []), me(res), 'Denied by the GM'); h.emitChar(W(res), x.account_id); }
    run(db, "UPDATE spells_changes SET status = 'rejected', reason = ?, decided_at = ?, decided_by = ? WHERE id = ?", String(req.body?.reason ?? '').slice(0, 300), now(), me(res), x.id);
    h.audit(W(res), me(res), `spells.${x.kind}.reject`, `${x.account_id} ${x.id}`);
    changed(res, x.account_id, x.id, 'rejected');
    res.json(changeOut(one<any>(db, 'SELECT * FROM spells_changes WHERE id = ?', x.id)));
  });

  r.post('/changes/:cid/cancel', requirePlayerOrGM, (req, res) => {
    const x = pending(res, String(req.params.cid));
    if (x.applied) { undo(res, x.account_id, parseJson<ChangeSpell[]>(x.spells, []), me(res), 'Taken back'); h.emitChar(W(res), x.account_id); }
    run(db, "UPDATE spells_changes SET status = 'cancelled', decided_at = ? WHERE id = ?", now(), x.id);
    changed(res, x.account_id, x.id, 'cancelled');
    res.json(changeOut(one<any>(db, 'SELECT * FROM spells_changes WHERE id = ?', x.id)));
  });

  // ---- free spells the GM bestows: { type: 'unlock' (learn instantly) | 'study' (start learning), cap?, from?, note?, count? } ----

  type GiftIn = { type: 'unlock' | 'study'; cap: number | null; from: 'any' | 'tree'; count: number; note: string; spellId: string | null };
  const kindText = (t: string) => (t === 'study' ? 'start learning' : 'learn instantly');
  function giftOf(res: Response, b: any, note0 = ''): GiftIn {
    if (!(GRANT_TYPES as readonly string[]).includes(b?.type)) throw new HttpError(400, "type must be 'unlock' (learn instantly) or 'study' (start learning)");
    if (b.type === 'study' && !R(res).engine) throw new HttpError(409, 'Start learning needs the spell rules (studying) on in this world');
    const cap = b.cap === undefined || b.cap === null || b.cap === '' ? null : Number(b.cap);
    if (cap !== null && (!Number.isInteger(cap) || cap < 0 || cap > 9)) throw new HttpError(400, 'cap must be a spell level 0 to 9, or empty for what they can cast');
    const n = b.count === undefined ? 1 : Number(b.count);
    if (!Number.isInteger(n) || n < 1 || n > 20) throw new HttpError(400, 'count must be 1 to 20');
    let spellId: string | null = null;
    if (b.spellId) { const sp = spellById(db, W(res), String(b.spellId)) ?? catalog(db, W(res)).find((x) => x.name.toLowerCase() === String(b.spellId).toLowerCase()); if (!sp) throw new HttpError(404, `Spell not found: ${String(b.spellId).slice(0, 60)}`); spellId = sp.id; }
    return { type: b.type, cap, from: b.from === 'tree' ? 'tree' : 'any', count: n, note: String(b.note ?? note0 ?? '').slice(0, 300), spellId };
  }
  /** One gift to one player: a named spell is applied now; "they choose" becomes open free spells. What happened, for the reply. */
  function give(res: Response, aid: string, g: GiftIn): { spell?: string; skipped?: string; choices?: number } {
    if (g.spellId) {
      const sp = spellById(db, W(res), g.spellId)!;
      if (knownIds(db, W(res), aid).has(sp.id)) return { skipped: sp.name };
      if (g.type === 'study' && openStudy(db, W(res), aid, sp.id)?.status === 'studying') return { skipped: sp.name };
      submit(res, aid, 'pick', 'pick', [{ id: sp.id, name: sp.name, level: sp.level, op: 'add', mode: g.type === 'study' ? 'study' : 'learn', grant: 'gm' }], [], g.note, true);
      return { spell: sp.name };
    }
    for (let i = 0; i < g.count; i++) run(db, 'INSERT INTO spells_grants (id, world_id, account_id, type, cap, pick_from, note, status, by_id, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)', id('grt_'), W(res), aid, g.type, g.cap, g.from, g.note, 'open', me(res), now());
    logEntry(db, W(res), aid, 'grant', me(res), { note: `The GM gave ${g.count} free spell${g.count === 1 ? '' : 's'} to ${kindText(g.type)}${g.cap !== null ? ` (up to ${g.cap === 0 ? 'cantrips' : `level ${g.cap}`})` : ''}${g.from === 'tree' ? ', from the spell tree' : ''}${g.note ? `: ${g.note.slice(0, 100)}` : ''}` });
    h.audit(W(res), me(res), 'spells.grant', `${aid} ${g.count} × ${g.type}`);
    d.hub.emit(W(res), 'spells-change', { accountId: aid }, gmAnd(aid));
    return { choices: g.count };
  }

  r.post('/characters/:aid/grants', requireGM, (req, res) => {
    const aid = who(res, req.params.aid);
    give(res, aid, giftOf(res, req.body ?? {}));
    res.status(201).json({ grants: grantsOf(res, aid) });
  });

  /**
   * Gift spells to several players at once: { accountIds: [ids] or 'all', note?, gifts: [{ type, spellId? (a named spell,
   * given now) or cap?/from?/count? (they choose), note? }] }. A player who knows a named spell already is skipped for it.
   */
  r.post('/gifts', requireGM, (req, res) => {
    const b = req.body ?? {};
    const ids = b.accountIds === 'all' ? playerIdsOf(res) : Array.isArray(b.accountIds) ? b.accountIds.slice(0, 50).map((x: unknown) => who(res, x)) : [];
    if (!ids.length) throw new HttpError(400, 'Choose at least one player');
    if (!Array.isArray(b.gifts) || !b.gifts.length || b.gifts.length > 50) throw new HttpError(400, 'Add 1 to 50 gifts');
    const gifts = b.gifts.map((x: unknown) => giftOf(res, x, String(b.note ?? '')));
    const out = ids.map((aid: string) => {
      const r0 = gifts.map((g: GiftIn) => give(res, aid, g));
      return { accountId: aid, spells: r0.flatMap((x: any) => (x.spell ? [x.spell] : [])), skipped: r0.flatMap((x: any) => (x.skipped ? [x.skipped] : [])), choices: r0.reduce((t: number, x: any) => t + (x.choices ?? 0), 0) };
    });
    res.status(201).json({ given: out });
  });

  r.delete('/characters/:aid/grants/:gid', requireGM, (req, res) => {
    const aid = who(res, req.params.aid);
    if (!run(db, "UPDATE spells_grants SET status = 'revoked', used_at = ? WHERE world_id = ? AND account_id = ? AND id = ? AND status = 'open'", now(), W(res), aid, String(req.params.gid))) throw new HttpError(404, 'No such free spell (or it is spent)');
    h.audit(W(res), me(res), 'spells.grant.revoke', `${aid} ${req.params.gid}`);
    d.hub.emit(W(res), 'spells-change', { accountId: aid }, gmAnd(aid));
    res.json({ grants: grantsOf(res, aid) });
  });

  // ---- the GM's per-player switches ----

  r.put('/characters/:aid/rights', requireGM, (req, res) => {
    const aid = who(res, req.params.aid);
    const b = req.body ?? {};
    const patch: { freeEdit?: boolean; bonusPicks?: number; bonusCantrips?: number } = {};
    if (b.freeEdit !== undefined) { if (typeof b.freeEdit !== 'boolean') throw new HttpError(400, 'freeEdit must be true or false'); patch.freeEdit = b.freeEdit; }
    for (const k of ['bonusPicks', 'bonusCantrips'] as const) if (b[k] !== undefined) {
      const n = Number(b[k]);
      if (!Number.isInteger(n) || n < -50 || n > 50) throw new HttpError(400, `${k} must be -50 to 50`);
      patch[k] = n;
    }
    const out = saveRights(db, W(res), aid, patch);
    h.audit(W(res), me(res), 'spells.rights', `${aid} ${JSON.stringify(patch)}`);
    d.hub.emit(W(res), 'spells-change', { accountId: aid }, gmAnd(aid));
    res.json({ accountId: aid, ...out, ...gainFor(res, aid) });
  });
}
