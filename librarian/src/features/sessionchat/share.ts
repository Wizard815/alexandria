// Sharing a thing into table or party chat: a Compendium entry, a transcript
// line, an assistant reply or a combatant. The server reads the thing as the
// sharer may see it and keeps a short snapshot (title, kind, preview, where
// "Go to" leads), so a player can only share what they can see, and a later
// change to the original never reveals more in an old message.
import { type DB, one } from '../../core/db.ts';
import type { Viewer, WorldSettings } from '../../core/policy.ts';
import { combatViewFor } from '../../core/combatView.ts';
import { HttpError } from '../../core/util.ts';
import { entry as compendiumEntry } from '../compendium/store.ts';
import { findMonster } from '../modules/search.ts';

export const SHARE_TYPES = ['compendium', 'transcript', 'assistant', 'combatant'] as const;
export type ShareType = (typeof SHARE_TYPES)[number];

export interface Share {
  type: ShareType;
  id: string;
  title: string;
  /** A small label: the entry kind, "Transcript", "Assistant", "Combat". */
  kind: string;
  /** Under the title: a source, a speaker, a health word. */
  sub: string;
  /** Markdown, at most PREVIEW characters. */
  text: string;
  /** Where Go to leads, relative to the world (players' paths; the GM page adds gm/). Null: nowhere. */
  go: { page: 'compendium' | 'audio' | 'combat'; query: Record<string, string> } | null;
}

const PREVIEW = 700;
const clip = (s: string, n = PREVIEW) => (s.length <= n ? s : `${s.slice(0, n - 1).replace(/\s+\S*$/, '')}…`);

export function readShare(db: DB, worldId: string, v: Viewer, s: WorldSettings, raw: unknown): Share {
  const r: any = raw && typeof raw === 'object' ? raw : {};
  const type = String(r.type ?? '') as ShareType;
  const rid = typeof r.id === 'string' ? r.id.slice(0, 200) : '';
  if (!(SHARE_TYPES as readonly string[]).includes(type) || !rid) throw new HttpError(400, `share needs a type (${SHARE_TYPES.join(', ')}) and an id`);
  const gone = () => new HttpError(404, 'You can only share what you can see');

  if (type === 'compendium') {
    const e = compendiumEntry(db, worldId, rid, { gm: v.role === 'gm', accountId: v.accountId, settings: s });
    if (!e) throw gone();
    // A GM sharing to the table shares the player card (no hidden numbers, no GM notes).
    const card = v.role === 'gm' ? compendiumEntry(db, worldId, rid, { gm: false, accountId: '', settings: s }) : e;
    if (!card) throw new HttpError(400, 'Players cannot see that entry yet: show it to players first');
    return { type, id: rid, title: card.name, kind: card.kind, sub: [card.type, card.sourceName].filter(Boolean).join(' · '), text: clip(card.text), go: { page: 'compendium', query: { entry: rid } } };
  }

  if (type === 'transcript') {
    const l = one<any>(db, 'SELECT * FROM audio_lines WHERE id = ? AND world_id = ?', rid, worldId);
    // Players share only lines the players' transcript shows; a GM aside never leaves the GM, even when the GM shares.
    if (!l || l.audience !== 'players') throw gone();
    return { type, id: rid, title: l.speaker_label || 'Someone at the table', kind: 'transcript', sub: 'Said at the table', text: clip(`“${l.text}”`), go: { page: 'audio', query: { line: l.id, session: l.session_id } } };
  }

  if (type === 'assistant') {
    const m = one<any>(db, "SELECT m.content, m.status, c.account_id, c.world_id FROM agent_messages m JOIN agent_chats c ON c.id = m.chat_id WHERE m.id = ? AND m.role = 'assistant'", rid);
    if (!m || m.world_id !== worldId || m.account_id !== v.accountId || m.status !== 'done' || !String(m.content).trim()) throw gone();
    return { type, id: rid, title: 'From the assistant', kind: 'assistant', sub: '', text: clip(String(m.content)), go: null };
  }

  // A combatant, as the sharer's combat view shows it (a player never shares a hidden foe or exact HP they cannot see).
  const view: any = combatViewFor(db, worldId, v.role === 'gm' ? { accountId: '', role: 'player' } : v, s);
  const c = (view.combatants ?? []).find((x: any) => x.id === rid);
  if (!c) throw gone();
  const bits = [c.health ? `Looks ${c.health}` : '', ...(c.effects ?? []).map((e: any) => `${e.name}${typeof e.rounds === 'number' ? ` (${e.rounds} rounds)` : ''}`)].filter(Boolean);
  let go: Share['go'] = { page: 'combat', query: {} };
  if (!c.is_pc) {
    try { const t = findMonster(db, worldId, c.name); if (t) go = { page: 'compendium', query: { entry: t.ref } }; } catch { /* no statblock */ }
  }
  return { type, id: rid, title: c.name, kind: 'combat', sub: c.is_pc ? 'Party member' : 'In the fight', text: bits.join(' · '), go };
}
