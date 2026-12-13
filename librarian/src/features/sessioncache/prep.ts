// Each player's Squire prep: what the Squire should have at hand when the next session starts, written with no model
// from what that player may see. It goes into the Squire's own store (playerhelp/notebook.ts setSessionCache), where
// both the dock's quick answers and the full chat read it first ("Prepared for this session"). Written when a session
// ends (after the seal) and again by the GM's Review before a session, so a change made in between is in it.
import type { Deps } from '../../app.ts';
import { all, one } from '../../core/db.ts';
import { liveShelf } from './store.ts';

const clip = (s: unknown, n: number) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/** The prep text for one player (empty when there is nothing to say). */
export async function playerPrep(d: Deps, w: string, a: string): Promise<string> {
  const L: string[] = [];
  try {
    const e = one<any>(d.db, 'SELECT number, title, summary FROM sessionlog_entries WHERE world_id = ? AND unpublished_at IS NULL ORDER BY number DESC LIMIT 1', w);
    // The summary can start with quoted raw transcript ('You said: "TRANSCRIPT (players' view): ...'): keep the prose.
    const prose = String(e?.summary ?? '').split(/\n+/).filter((l) => !/TRANSCRIPT|^\s*You said:/i.test(l)).join('\n').trim();
    if (e && prose) L.push(`Last session (#${e.number} ${e.title}): ${clip(prose, 900)}`);
  } catch { /* no session log */ }
  try {
    const { playerView } = await import('../minerva/player.ts');
    const v: any = playerView(d, w, a);
    const open = (v.goals ?? []).filter((g: any) => !/^(done|closed|resolved)$/i.test(String(g.heat ?? '')));
    if (open.length) L.push(`Open goals and quests:\n${open.slice(0, 8).map((g: any) => `- ${g.title}${g.heat ? ` (${g.heat})` : ''}: ${clip(g.body, 160)}`).join('\n')}`);
  } catch { /* no player view */ }
  try {
    const fromGm = all<any>(d.db, "SELECT text FROM sheet_gm_notes WHERE world_id = ? AND account_id = ? AND kind = 'goal' AND done = 0 ORDER BY created_at LIMIT 6", w, a);
    if (fromGm.length) L.push(`Goals the GM set on their sheet:\n${fromGm.map((x) => `- ${clip(x.text, 200)}`).join('\n')}`);
  } catch { /* no sheet feature */ }
  try {
    const { characterPart } = await import('../playerhelp/quick.ts');
    const sheet = characterPart(d, w, a).split('\n').filter((l) => !l.startsWith('Player:')).join('\n').trim();
    if (sheet) L.push(`Their sheet now:\n${sheet.slice(0, 1200)}`);
  } catch { /* no sheet */ }
  try {
    const { listNotes } = await import('../playerhelp/notebook.ts');
    const notes = listNotes(d.db, w, a).slice(0, 6);
    if (notes.length) L.push(`Newest in their notebook:\n${notes.map((n: any) => `- ${n.kind === 'page' ? `${n.title}: ` : ''}${clip(n.text, 160)}`).join('\n')}`);
  } catch { /* no notebook */ }
  const cache = liveShelf(d.db, w, a).slice(0, 6);
  if (cache.length) L.push(`What you looked up for them before (session cache):\n${cache.map((n) => `- ${n.title}: ${clip(n.text, 200)}`).join('\n')}`);
  return L.join('\n\n');
}

/**
 * Write every player's prep for the coming session. `key` names that session's row (one per session in the Squire's
 * store): the session that just ended, so the prep is "after <that session>". Returns how many players got one.
 */
export async function prepPlayers(d: Deps, w: string, key: string, only?: string): Promise<number> {
  let set: ((db: any, w: string, a: string, s: string | null, t: string) => void) | null = null;
  try { set = (await import('../playerhelp/notebook.ts')).setSessionCache; } catch { return 0; }
  if (!set) return 0;
  let n = 0;
  for (const p of all<{ account_id: string }>(d.db, "SELECT account_id FROM members WHERE world_id = ? AND role = 'player'", w)) {
    if (only && p.account_id !== only) continue;
    const text = await playerPrep(d, w, p.account_id);
    if (!text) continue;
    set(d.db, w, p.account_id, key, text);
    n++;
  }
  return n;
}
