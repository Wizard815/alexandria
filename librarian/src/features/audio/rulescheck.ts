// Minerva quietly checks the table's rules calls. When a rules term from the enabled modules (a spell, a condition,
// an action, a rule) is said while recording, the lines around it and the rule's own text go to the audit model,
// which answers only "fine" or one short sentence on what the rule says. A clear mistake becomes a note for the GM
// alone (a live event and GET /audio/sessions/:sid/rule-notes); nothing is said to the players, nothing is changed.
// Each term is checked at most once every ten minutes in a session, two per pass, and a line that repeats classified
// text is never sent. World setting rulesCheck: 'off' turns it off.
import type { Deps } from '../../app.ts';
import { chatJson, hasJob, ModelUnavailable, withPriority, wouldBeRefused } from '../../core/ai.ts';
import { all, one, run } from '../../core/db.ts';
import { id, now, parseJson } from '../../core/util.ts';
import { findMatches } from '../modules/match.ts';
import { worldModules } from '../modules/store.ts';
import { sessionLines, type TranscriptLine } from './api.ts';

export const RULES_SCHEMA = `
CREATE TABLE IF NOT EXISTS audio_rule_notes (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES audio_sessions(id) ON DELETE CASCADE,
  world_id TEXT NOT NULL,
  term TEXT NOT NULL,
  term_ref TEXT NOT NULL,
  line_id TEXT,
  ok INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS audio_rule_notes_session ON audio_rule_notes (session_id, created_at);
CREATE TABLE IF NOT EXISTS audio_rule_seen (session_id TEXT PRIMARY KEY REFERENCES audio_sessions(id) ON DELETE CASCADE, upto TEXT NOT NULL);`;

const KINDS = new Set(['spell', 'condition', 'rule', 'action']);
/** Words that say something checkable about a rule (an action type, a save, a range, a duration, a number...). */
const CLAIM = /\b(action|bonus|reaction|save|saving|check|dc|feet|foot|ft|miles?|minutes?|hours?|rounds?|turns?|concentration|advantage|disadvantage|damage|heals?|hit points?|hp|speed|range|radius|half|double|until|lasts?|levels?|slots?|d\d+|\d+|one|two|three|four|five|six|eight|ten|twenty|thirty|sixty)\b/i;
/** Something said near a rule that could be wrong: the line it came up in or the next two. A bare "roll initiative" is not sent to the model. */
export const hasClaim = (lines: { text: string }[]): boolean => lines.some((l) => CLAIM.test(l.text));
const AGAIN_MS = 10 * 60_000;
const PER_PASS = 2;
const busy = new Set<string>();

export interface RuleNote { id: string; term: string; ref: string; lineId: string | null; ok: boolean; note: string; at: string }
const noteOut = (r: any): RuleNote => ({ id: r.id, term: r.term, ref: r.term_ref, lineId: r.line_id, ok: r.ok === 1, note: r.note, at: r.created_at });

export function ruleNotes(d: Deps, sessionId: string, opts: { onlyFlags?: boolean; limit?: number } = {}): RuleNote[] {
  return all<any>(d.db, `SELECT * FROM audio_rule_notes WHERE session_id = ? ${opts.onlyFlags ? 'AND ok = 0' : ''} ORDER BY created_at DESC LIMIT ?`, sessionId, opts.limit ?? 50).map(noteOut);
}

const SYSTEM = [
  'You check how a tabletop RPG table used one rule, against the rule text you are given.',
  'Flag only a clear mistake that matters at the table: the wrong action type, the wrong save or check, the wrong range, duration or damage, a condition applied with the wrong effect.',
  'Do not flag flavour, jokes, a house rule the GM states, a rule from another edition the GM chose, or anything the transcript does not show.',
  'Judge only how THIS rule is used. A mistake about some other rule or spell in the lines is not this rule\'s mistake. A rule only named or called for ("roll initiative", "I cast Bless") with nothing said about how it works is fine.',
  'Answer with JSON only: {"ok": true} or {"ok": false, "note": "one short sentence on what the rule says"}.',
].join('\n');

/** One pass for one session: the new lines since the last pass, at most two terms checked. Never throws for a model problem. */
export async function rulesPass(d: Deps, worldId: string, sessionId: string): Promise<{ checked: number; flagged: number }> {
  const w = one<any>(d.db, 'SELECT settings FROM worlds WHERE id = ?', worldId);
  if (parseJson<any>(w?.settings, {})?.rulesCheck === 'off') return { checked: 0, flagged: 0 };
  if (!hasJob(d, 'audit') && !hasJob(d, 'chat')) return { checked: 0, flagged: 0 };
  if (busy.has(sessionId)) return { checked: 0, flagged: 0 };
  busy.add(sessionId);
  try {
    const seen = one<any>(d.db, 'SELECT upto FROM audio_rule_seen WHERE session_id = ?', sessionId)?.upto ?? '';
    // Only the lines that came in since the last pass are tested one by one (testing the whole night every 20 seconds froze the server);
    // the lines around a match are tested when they are read for the excerpt.
    const secret = (t: string) => d.library.containsClassified(worldId, t) || wouldBeRefused(d, t);
    const lines = sessionLines(d.db, worldId, sessionId, { includeGm: true });
    const fresh = lines.filter((l) => l.updatedAt > seen && !secret(l.text));
    if (!fresh.length) return { checked: 0, flagged: 0 };
    // One of the last two lines with nothing checkable yet may get its claim in the next line ("I cast Fireball" / "Constitution save"):
    // it waits for the next pass instead of being marked seen.
    const tailIds = new Set(lines.slice(-2).map((l) => l.id));
    const waiting = fresh.filter((l) => tailIds.has(l.id) && !hasClaim(lines.slice(lines.findIndex((x) => x.id === l.id), lines.findIndex((x) => x.id === l.id) + 3)));
    const holdAt = waiting.reduce((m, l) => (l.updatedAt < m ? l.updatedAt : m), '\uffff');
    const newest = fresh.reduce((m, l) => (l.updatedAt > m && l.updatedAt < holdAt ? l.updatedAt : m), seen);
    run(d.db, 'INSERT INTO audio_rule_seen (session_id, upto) VALUES (?, ?) ON CONFLICT(session_id) DO UPDATE SET upto = excluded.upto', sessionId, newest);
    const viewer = { role: 'gm', accountId: '', audience: 'ai' } as any;
    const recent = new Map(all<any>(d.db, 'SELECT term, max(created_at) AS at FROM audio_rule_notes WHERE session_id = ? GROUP BY term', sessionId).map((r) => [String(r.term), Date.parse(r.at)]));
    const by = worldModules(d.db, worldId).byRef;
    const todo: { term: string; ref: string; line: TranscriptLine }[] = [];
    for (const l of fresh) {
      const at = lines.findIndex((x) => x.id === l.id);
      if (!hasClaim(lines.slice(at, at + 3))) continue;
      for (const m of findMatches(d.db, worldId, viewer, l.text, { spoken: true })) {
        if (m.source !== 'module' || !KINDS.has(m.kind)) continue;
        if (Date.now() - (recent.get(m.term) ?? 0) < AGAIN_MS || todo.some((t) => t.term === m.term)) continue;
        todo.push({ term: m.term, ref: m.id, line: l });
      }
    }
    let checked = 0, flagged = 0;
    for (const t of todo.slice(0, PER_PASS)) {
      const term: any = by.get(t.ref);
      if (!term) continue;
      const at = lines.findIndex((l) => l.id === t.line.id);
      const excerpt = lines.slice(Math.max(0, at - 3), at + 5).filter((l) => l.id === t.line.id || !secret(l.text)).map((l) => `${l.speaker || 'Someone'}: ${l.text}`).join('\n');
      let j: any = null;
      try {
        j = await withPriority(0, () => chatJson(d, hasJob(d, 'audit') ? 'audit' : 'chat', [{ role: 'system', content: SYSTEM }, { role: 'user', content: `Rule: ${term.term}${term.moduleName ? ` (${term.moduleName})` : ''}\n${String(term.text ?? term.summary ?? '').slice(0, 2500)}\n\nTranscript (the rule came up in the line from ${t.line.speaker || 'someone'}: "${t.line.text.slice(0, 200)}"):\n${excerpt.slice(0, 3000)}` }]));
      } catch (e) {
        if (!(e instanceof ModelUnavailable)) console.error('audio: rules check failed', (e as any)?.message ?? e);
        break;
      }
      if (!j || typeof j.ok !== 'boolean') continue;
      checked++;
      const note = j.ok ? '' : String(j.note ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
      if (!j.ok && !note) continue;
      const row = { id: id('rn_'), at: now() };
      run(d.db, 'INSERT INTO audio_rule_notes (id, session_id, world_id, term, term_ref, line_id, ok, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', row.id, sessionId, worldId, t.term, t.ref, t.line.id, j.ok ? 1 : 0, note, row.at);
      if (!j.ok) {
        flagged++;
        d.hub.emit(worldId, 'rules-note', { sessionId, id: row.id, term: t.term, ref: t.ref, lineId: t.line.id, note, at: row.at }, (v) => v.role === 'gm');
      }
    }
    return { checked, flagged };
  } finally { busy.delete(sessionId); }
}
