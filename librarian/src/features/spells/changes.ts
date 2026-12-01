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
import { HttpError, id, now, parseJson } from '../../core/util.ts';
import { ctx, isGM, me } from '../../routes/_shared.ts';
import { canRead, pagesOf, textOf, type Doc } from '../handwriting/store.ts';
import { type ManaRules, maxCastLevel } from './mana.ts';
import { EDIT_MODES, editModeFor, matchNames, namesIn, pickBudget, pickCap, resolvePicks, rightsOf, saveRights, type EditMode, type Picks } from './gain.ts';
import { openStudy, saveStudy } from './study.ts';
import { addKnown, catalog, character, knownIds, logEntry, spellById, type WorldSpell } from './store.ts';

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
interface ChangeSpell { id: string; name: string; level: number; op: Op; done?: boolean }
const SOURCES = ['sheet', 'list', 'paper', 'manual', 'pick'] as const;
type Source = (typeof SOURCES)[number];
const SOURCE_TEXT: Record<Source, string> = { sheet: 'the Character module', list: 'a pasted list', paper: 'a handwritten page', manual: 'an edit', pick: 'a spell pick' };

export const picksOf = (s: WorldSettings): Picks => resolvePicks(featureSetting(s, 'spellPicks'));
export const editModeOf = (s: WorldSettings): EditMode => {
  const v = featureSetting<string>(s, 'spellPlayerEdits');
  return (EDIT_MODES as readonly string[]).includes(v) ? (v as EditMode) : 'approve';
};

export function changeRoutes(r: Router, d: Deps, h: GainHelpers) {
  const { db } = d;
  const { W, S, R, who } = h;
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
    note: x.note, status: x.status, reason: x.reason, at: x.at, decidedAt: x.decided_at,
  });

  // ---- picks ----

  function used(res: Response, aid: string) {
    const rows = all<any>(db, "SELECT spells, status FROM spells_changes WHERE world_id = ? AND account_id = ? AND kind = 'pick' AND status IN ('approved', 'pending')", W(res), aid);
    const n = { used: { spells: 0, cantrips: 0 }, pending: { spells: 0, cantrips: 0 } };
    for (const x of rows) for (const sp of parseJson<ChangeSpell[]>(x.spells, [])) {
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
    return { picks: { on: p.on, ...budget, cap, from: p.from, mode: studyMode ? 'study' as const : 'learn' as const, headStart: p.headStart, approval: rights.freeEdit ? 'auto' as const : p.approval }, edits: editModeFor(editModeOf(S(res)), rights), rights, world: { edits: editModeOf(S(res)) } };
  }

  /** The spells a pick may be now: not known, at or under the cap, and (from the tree) open on their tree. */
  function pickOptions(res: Response, aid: string) {
    const g = gainFor(res, aid);
    const known = knownIds(db, W(res), aid);
    const open = g.picks.from === 'tree' ? new Set(h.treeRows(res, aid).filter((x) => ['learn', 'studying', 'stopped'].includes(x.status)).map((x) => x.id)) : null;
    const pending = new Set(all<any>(db, "SELECT spells FROM spells_changes WHERE world_id = ? AND account_id = ? AND status = 'pending'", W(res), aid).flatMap((x) => parseJson<ChangeSpell[]>(x.spells, []).map((s) => s.id)));
    return nameable(res, aid).filter((s) => !known.has(s.id) && !pending.has(s.id) && s.level <= g.picks.cap && (!open || open.has(s.id)) && (s.level === 0 ? g.picks.cantrips.left > 0 : g.picks.spells.left > 0));
  }

  r.get('/gain', (req, res) => {
    if (ctx(res).viewer.role === 'guest') return res.json({ picks: { on: false }, edits: 'off' });
    const aid = who(res, req.query.accountId ?? 'me');
    const g = gainFor(res, aid);
    const options = g.picks.on && req.query.options !== '0' ? pickOptions(res, aid).map((s) => ({ id: s.id, name: s.name, level: s.level, school: s.school })) : [];
    res.json({ ...g, options });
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
        const gone = run(db, 'DELETE FROM spells_known WHERE world_id = ? AND account_id = ? AND spell_id = ?', w, aid, sp.id) > 0;
        if (gone) logEntry(db, w, aid, 'forget', by, { spellId: sp.id, note: `Removed (${SOURCE_TEXT[x.source as Source] ?? 'an edit'}): ${sp.name}` });
        out.push({ ...s, done: gone });
        continue;
      }
      if (x.kind === 'pick' && g.picks.mode === 'study') {
        const plan = h.studyPlan(res, aid, sp, {});
        const head = Math.min(plan.needed, Math.round(plan.needed * g.picks.headStart));
        const cur = openStudy(db, w, aid, sp.id);
        if (cur) saveStudy(db, w, cur.id, { banked: Math.max(cur.banked, head), status: Math.max(cur.banked, head) >= cur.needed ? 'ready' : 'studying' });
        else run(db, 'INSERT INTO spells_study (id, world_id, account_id, spell_id, recipe_id, source, lab, research, needed, banked, materials, mentor_fee, scroll_help, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
          id('stu_'), w, aid, sp.id, plan.recipe?.id ?? `school:${sp.school || 'Others'}`, 'alone', 0, 0, plan.needed, head, plan.materials, 0, 0, head >= plan.needed ? 'ready' : 'studying', now(), now());
        logEntry(db, w, aid, 'study', by, { spellId: sp.id, note: `Spell pick: ${sp.name}, study started with ${head} of ${plan.needed} points done` });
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
        logEntry(db, w, aid, 'learn', by, { spellId: sp.id, note: x.kind === 'pick' ? `Spell pick: ${sp.name}` : `Added from ${SOURCE_TEXT[x.source as Source] ?? 'an edit'}: ${sp.name}` });
      }
      out.push({ ...s, done: added });
    }
    return out;
  }

  /** Record a change and, when it needs nobody's approval, apply it at once. */
  function submit(res: Response, aid: string, kind: 'pick' | 'import' | 'edit', source: Source, list: ChangeSpell[], unmatched: string[], note: string, auto: boolean) {
    const cid = id('spc_');
    const row = tx(db, () => {
      run(db, 'INSERT INTO spells_changes (id, world_id, account_id, kind, source, spells, unmatched, note, status, at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        cid, W(res), aid, kind, source, JSON.stringify(list), JSON.stringify(unmatched.slice(0, 100)), note.slice(0, 300), 'pending', now());
      if (auto) {
        const done = apply(res, { account_id: aid, kind, source }, list, me(res));
        run(db, "UPDATE spells_changes SET status = 'approved', spells = ?, decided_at = ?, decided_by = ? WHERE id = ?", JSON.stringify(done), now(), me(res), cid);
      }
      return one<any>(db, 'SELECT * FROM spells_changes WHERE id = ?', cid);
    });
    h.audit(W(res), me(res), `spells.${kind}${auto ? '' : '.request'}`, `${aid} ${list.map((s) => `${s.op === 'remove' ? '-' : '+'}${s.name}`).join(', ')}`.slice(0, 300));
    changed(res, aid, cid, row.status);
    if (auto) h.emitChar(W(res), aid);
    return changeOut(row);
  }

  r.post('/picks', requirePlayerOrGM, (req, res) => {
    const b = req.body ?? {};
    const aid = who(res, isGM(res) ? b.accountId : 'me');
    const g = gainFor(res, aid);
    if (!g.picks.on) throw new HttpError(403, 'Spell picks are off in this world');
    const ref = String(b.spellId ?? b.spell ?? '');
    const sp = nameable(res, aid).find((s) => s.id === ref || s.name.toLowerCase() === ref.toLowerCase());
    if (!sp) throw new HttpError(404, 'Spell not found');
    if (knownIds(db, W(res), aid).has(sp.id)) throw new HttpError(409, 'Already known');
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
      const doc = one<Doc>(db, 'SELECT * FROM handwriting_docs WHERE id = ? AND world_id = ?', String(b.docId ?? ''), W(res));
      // A player's own page; the GM's view of a page a player shared, or their own.
      if (!doc || !canRead(doc, ctx(res).viewer) || (!isGM(res) && doc.owner_id !== aid)) throw new HttpError(404, 'Handwritten page not found');
      const text = pagesOf(d, doc).map(textOf).join('\n');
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
    res.json(submit(res, aid, kind, source, list, unmatched, String(b.note ?? ''), mode === 'free'));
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
      const done = apply(res, x, list.filter((s) => !want || want.has(s.id)), me(res));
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
    run(db, "UPDATE spells_changes SET status = 'rejected', reason = ?, decided_at = ?, decided_by = ? WHERE id = ?", String(req.body?.reason ?? '').slice(0, 300), now(), me(res), x.id);
    h.audit(W(res), me(res), `spells.${x.kind}.reject`, `${x.account_id} ${x.id}`);
    changed(res, x.account_id, x.id, 'rejected');
    res.json(changeOut(one<any>(db, 'SELECT * FROM spells_changes WHERE id = ?', x.id)));
  });

  r.post('/changes/:cid/cancel', requirePlayerOrGM, (req, res) => {
    const x = pending(res, String(req.params.cid));
    run(db, "UPDATE spells_changes SET status = 'cancelled', decided_at = ? WHERE id = ?", now(), x.id);
    changed(res, x.account_id, x.id, 'cancelled');
    res.json(changeOut(one<any>(db, 'SELECT * FROM spells_changes WHERE id = ?', x.id)));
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
