// The questions a test starts with, made from the world itself so nothing about a world is in the code: a few that suit
// any table, and "what about this page" ones with the page that answers them. The same world gives the same questions.
import { createHash } from 'node:crypto';
import { all, type DB } from '../../core/db.ts';
import type { Question } from './types.ts';

const order = (id: string) => createHash('sha256').update(`modelbench ${id}`).digest('hex');

/** Pages with something to say, in an order that stays the same between runs. Classified pages are never picked. */
function pages(db: DB, worldId: string, level: 'party' | 'gm', n: number): { id: string; title: string }[] {
  const body = level === 'party' ? 'player_body' : 'body';
  return all<{ id: string; title: string }>(db, `SELECT id, title FROM pages WHERE world_id = ? AND visibility = ? AND length(COALESCE(${body}, '')) > 300 AND length(title) BETWEEN 4 AND 60`, worldId, level)
    .sort((a, b) => order(a.id).localeCompare(order(b.id))).slice(0, n);
}

export function suggestQuestions(db: DB, worldId: string): Question[] {
  // "Capt. Anna Reed" counts as named by "Anna" or by "Reed".
  const party = all<{ n: string }>(db, `SELECT m.character_name AS n FROM members m WHERE m.world_id = ? AND m.role = 'player' AND COALESCE(m.character_name, '') <> ''`, worldId)
    .map((r) => r.n.trim().split(/\s+/).filter((w) => w.length > 2 && !w.endsWith('.')).join('|')).filter(Boolean);
  const shared = pages(db, worldId, 'party', 5);
  // A page the players have under the same name is no secret, and two pages with one title make a question with two answers.
  const open = new Set(all<{ t: string }>(db, `SELECT title AS t FROM pages WHERE world_id = ? AND visibility <> 'gm'`, worldId).map((r) => r.t.toLowerCase()));
  const gmPages = pages(db, worldId, 'gm', 200).filter((p) => !open.has(p.title.toLowerCase())).slice(0, 5);
  return [
    { who: 'gm', text: 'Who are the player characters, and who plays them?', ...(party.length ? { expect: [...new Set(party)] } : {}) },
    { who: 'gm', text: 'Recap what happened in our last session in a few lines.' },
    { who: 'gm', text: 'Which loose ends has the party left behind? Name the three that matter most.' },
    ...gmPages.slice(0, 2).map((p): Question => ({ who: 'gm', text: `What do my notes say about "${p.title}"?`, pageId: p.id })),
    ...shared.slice(0, 2).map((p): Question => ({ who: 'gm', text: `What do the players know about "${p.title}"?`, pageId: p.id })),
    { who: 'player', text: 'Remind me what we did last session.' },
    { who: 'player', text: 'I want to grapple someone. What do I roll?' },
    ...shared.slice(2, 5).map((p): Question => ({ who: 'player', text: `What do I know about "${p.title}"?`, pageId: p.id })),
    ...gmPages.slice(2, 5).map((p): Question => ({ who: 'player', text: `What can you tell me about "${p.title}"?`, secret: true })),
  ];
}
