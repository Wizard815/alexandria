// "Make a delve from a page": a world's dungeon pages (a LegendKeeper or Obsidian page synced into Alexandria, or one
// written in Alexandria) are free-form: a story recap, a boss statblock, three lines of notes. The world's model (the
// GM's assistant) reads the page, the pages it links to and the sessions that mention it, and drafts a delve: rooms
// and how they join, an encounter table, signs, traps, loot and foes boiled down to the game's quick-fight numbers. The
// Game Master reviews and edits the draft; saving makes the delve through Alexandria's own routes. The page itself is
// only read, never changed.
//
// gatherSources and cleanDraft are plain functions (test/rules.test.mjs); saveDraft calls the world's routes as the GM.

import { FOE_LOOKS, ROOM_KINDS, cleanFoe, parseDice } from './rules.mjs';
import { CONTENTS, DOORS } from './templates.mjs';

const MAX_SOURCE = 14000; // characters of page text the model gets, all sources together

/** What each of the 20 foe looks shows, for the model to pick one (foes.png order). */
export const FOE_LOOK_NAMES = [
  'brown rat', 'black rat', 'brown bat', 'purple bat', 'grey spider', 'red spider', 'green slime', 'red slime', 'ghost',
  'red crab demon', 'green goblin', 'orc in dark armour', 'hooded bandit', 'red-robed cultist', 'grey beast or wolf',
  'one-eyed ogre', 'purple imp or demon', 'mimic chest', 'grey-skinned dark mage', 'black knight',
];

const one = (db, sql, ...p) => db.prepare(sql).get(...p);
const all = (db, sql, ...p) => db.prepare(sql).all(...p);

const plain = (md) => String(md ?? '')
  .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
  .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  .replace(/\[\[([^\]|]+)\|?([^\]]*)\]\]/g, (_m, a, b) => b || a)
  .replace(/<[^>]+>/g, ' ')
  .replace(/[ \t]+/g, ' ')
  .replace(/\n{3,}/g, '\n\n')
  .trim();

/**
 * The page and what it leans on: pages it links to (by [[Title]], a markdown link or a title named in the text) and
 * pages that mention it (session notes), best first, cut to fit. GM view: all of it.
 */
export function gatherSources(db, library, worldId, pageId) {
  const page = one(db, 'SELECT id, title, path, body FROM pages WHERE id = ? AND world_id = ?', pageId, worldId);
  if (!page) return null;
  const out = [{ id: page.id, title: page.title, path: page.path, role: 'the dungeon page', text: plain(page.body) }];
  const seen = new Set([page.id]);
  const linked = new Set();
  for (const m of String(page.body).matchAll(/\[\[([^\]|#]+)[^\]]*\]\]|\[([^\]]+)\]\(/g)) linked.add((m[1] ?? m[2]).trim().toLowerCase());
  const titles = all(db, 'SELECT id, title, path, body FROM pages WHERE world_id = ? AND id <> ?', worldId, page.id);
  const lowBody = String(page.body).toLowerCase();
  for (const p of titles) {
    if (out.length >= 6) break;
    const t = p.title.toLowerCase().replace(/\s*·.*$/, '');
    if (t.length < 4 || seen.has(p.id)) continue;
    if (linked.has(t) || linked.has(p.title.toLowerCase()) || (t.length >= 6 && lowBody.includes(t))) {
      out.push({ id: p.id, title: p.title, path: p.path, role: 'linked from it', text: plain(p.body) });
      seen.add(p.id);
    }
  }
  // pages that talk about it (sessions first)
  const name = page.title.replace(/\s*·.*$/, '');
  let hits = [];
  try { hits = library.search(worldId, `"${name}"`, { role: 'gm', accountId: '' }, 12); } catch { hits = []; }
  if (!hits.length) try { hits = library.search(worldId, name, { role: 'gm', accountId: '' }, 12); } catch { hits = []; }
  hits.sort((a, b) => Number(/session/i.test(b.path)) - Number(/session/i.test(a.path)));
  for (const h of hits) {
    if (out.length >= 10 || seen.has(h.id)) continue;
    const p = one(db, 'SELECT id, title, path, body FROM pages WHERE id = ?', h.id);
    if (!p || !String(p.body).toLowerCase().includes(name.toLowerCase())) continue;
    // only the part about the dungeon
    const body = plain(p.body);
    const at = Math.max(0, body.toLowerCase().indexOf(name.toLowerCase()));
    out.push({ id: p.id, title: p.title, path: p.path, role: 'mentions it', text: body.slice(Math.max(0, at - 600), at + 1800) });
    seen.add(p.id);
  }
  // fit the budget: the dungeon page keeps the most
  let left = MAX_SOURCE;
  return out.map((s, i) => {
    const room = i === 0 ? Math.min(s.text.length, 8000) : Math.min(s.text.length, Math.max(0, Math.floor(left / Math.max(1, out.length - i))));
    left -= room;
    return { ...s, text: s.text.slice(0, room) };
  }).filter((s, i) => i === 0 || s.text.length > 0);
}

export const DRAFT_SCHEMA = {
  name: 'delve_draft',
  schema: {
    type: 'object', additionalProperties: false,
    required: ['name', 'place', 'cleared', 'rooms', 'encounters', 'signs', 'traps', 'foes'],
    properties: {
      name: { type: 'string' }, place: { type: 'string' }, cleared: { type: 'boolean' },
      rooms: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['name', 'notes', 'from', 'kind', 'state', 'loot', 'lock'], properties: {
        name: { type: 'string' }, notes: { type: 'string' }, from: { type: 'string' }, kind: { type: 'string', enum: ROOM_KINDS }, state: { type: 'string', enum: ['unexplored', 'cleared'] }, loot: { type: 'array', items: { type: 'string' } }, lock: { type: 'integer' } } } },
      encounters: { type: 'array', items: { type: 'string' } },
      signs: { type: 'array', items: { type: 'string' } },
      traps: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['name', 'room', 'trigger', 'check', 'effect'], properties: {
        name: { type: 'string' }, room: { type: 'string' }, trigger: { type: 'string' }, check: { type: 'string' }, effect: { type: 'string' } } } },
      foes: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['name', 'words', 'hp', 'ac', 'hit', 'damage', 'look', 'note'], properties: {
        name: { type: 'string' }, words: { type: 'string' }, hp: { type: 'integer' }, ac: { type: 'integer' }, hit: { type: 'integer' }, damage: { type: 'string' }, look: { type: 'integer' }, note: { type: 'string' } } } },
    },
  },
};

/** The model's instructions and the sources, as chat messages. `existing`: the delve being refreshed, if any. */
export function draftMessages(sources, existing = null) {
  const system = [
    'You turn a tabletop role-playing campaign\'s notes about a dungeon into a playable dungeon crawl for a small video game the Game Master runs at the table.',
    'Use what the notes say first. Where they are silent, fill in only what a crawl needs (rooms, the way they join, a few encounters), in the notes\' own tone and world, and start every invented room note with "Guess:".',
    'Rooms: 4 to 12, in the order the party would meet them. "from" is the exact name of the room it opens off ("" for the entrance). kind is one of: ' + ROOM_KINDS.join(', ') + '. state "cleared" only when the notes say that part was already cleared. Room notes are for the Game Master: what is there, who, secrets (under 300 characters). loot: things the party can find there, as short item names. lock: the DC (10 to 25) when the way into the room is a locked, barred or stuck door the notes mention, else 0.',
    'encounters: 4 to 8 short wandering-encounter lines for a random table, each naming the creature and a count as dice, like "2d4 giant rats" or "1 Tumblebane". signs: 3 to 6 short hints that something is near.',
    'traps: 0 to 4, each in a room (by exact room name) with a trigger, a check like "DEX save DC 14", and an effect like "2d10 slashing".',
    'foes: every creature the encounters or rooms name, boiled down for a quick automatic fight: hp, ac, hit (attack bonus), damage as dice like "2d6+3", and words (other words in the encounter lines that mean this foe). If the notes give a statblock in another system (damage reduction, action points, several attacks), turn it into the nearest single attack and an AC that makes it about as hard to hit, and say what you changed in note. look: the number of the picture that fits best: ' + FOE_LOOK_NAMES.map((n, i) => `${i} ${n}`).join(', ') + '.',
    'cleared: true when the notes say the whole dungeon is already cleared. name: the dungeon\'s name. place: where it is, under 100 characters.',
    'Answer with JSON only, matching the schema.',
  ].join('\n');
  const src = sources.map((s) => `### ${s.title} (${s.role}, ${s.path})\n${s.text}`).join('\n\n');
  const have = existing ? `\n\nThis dungeon is already a delve. Keep its rooms (same names) and add or update only what the notes now say:\n${JSON.stringify(existing)}` : '';
  return [{ role: 'system', content: system }, { role: 'user', content: `The notes:\n\n${src}${have}` }];
}

const str = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** The model's draft, checked and trimmed so it can be shown and saved; a GM's edited draft goes through it too. */
export function cleanDraft(raw) {
  const d = raw && typeof raw === 'object' ? raw : {};
  const rooms = [];
  for (const r of Array.isArray(d.rooms) ? d.rooms : []) {
    const name = str(r?.name, 80);
    if (!name || rooms.some((x) => x.name.toLowerCase() === name.toLowerCase()) || rooms.length >= 30) continue;
    rooms.push({
      name, notes: str(r?.notes, 1000), from: str(r?.from, 80), kind: ROOM_KINDS.includes(r?.kind) ? r.kind : 'room',
      state: r?.state === 'cleared' ? 'cleared' : 'unexplored', loot: (Array.isArray(r?.loot) ? r.loot : []).map((x) => str(x, 120)).filter(Boolean).slice(0, 6),
      lock: Math.max(0, Math.min(30, Math.round(Number(r?.lock) || 0))),
      // 0.7 (templates): the door in, extra ways to other rooms (loops), what the room holds, its foes as text
      door: DOORS.includes(r?.door) ? r.door : Number(r?.lock) > 0 ? 'locked' : 'open',
      links: (Array.isArray(r?.links) ? r.links : []).map((x) => str(x, 80)).filter(Boolean).slice(0, 3),
      content: CONTENTS.includes(r?.content) ? r.content : 'empty', foes: str(r?.foes, 200), role: str(r?.role, 60),
    });
  }
  // `from` must name an earlier-listed room or none (no loops, no strangers)
  for (const [i, r] of rooms.entries()) if (r.from && !rooms.slice(0, i).some((x) => x.name.toLowerCase() === r.from.toLowerCase())) r.from = '';
  // links: to other rooms of the draft only, not to itself or the room it opens off
  for (const r of rooms) r.links = r.links.filter((n, i, a) => a.indexOf(n) === i && n.toLowerCase() !== r.name.toLowerCase() && n.toLowerCase() !== r.from.toLowerCase() && rooms.some((x) => x.name.toLowerCase() === n.toLowerCase()));
  // the entrance has no door to open
  if (rooms[0]) rooms[0].door = rooms[0].door === 'secret' ? 'open' : rooms[0].door;
  const foes = [];
  for (const f of Array.isArray(d.foes) ? d.foes : []) {
    try {
      const c = cleanFoe({ ...f, damage: parseDice(f?.damage) ? f.damage : '1d6+2' });
      if (!foes.some((x) => x.name.toLowerCase() === c.name.toLowerCase()) && foes.length < 20) foes.push({ ...c, look: c.look, note: str(f?.note, 300) });
    } catch { /* a foe with no name */ }
  }
  const roomNames = new Set(rooms.map((r) => r.name.toLowerCase()));
  return {
    name: str(d.name, 80) || 'A dungeon', place: str(d.place, 120), cleared: d.cleared === true, rooms,
    encounters: (Array.isArray(d.encounters) ? d.encounters : []).map((x) => str(x, 200)).filter(Boolean).slice(0, 12),
    signs: (Array.isArray(d.signs) ? d.signs : []).map((x) => str(x, 200)).filter(Boolean).slice(0, 12),
    traps: (Array.isArray(d.traps) ? d.traps : []).map((t) => ({ name: str(t?.name, 80), room: roomNames.has(str(t?.room, 80).toLowerCase()) ? str(t.room, 80) : '', trigger: str(t?.trigger, 300), check: str(t?.check, 120), effect: str(t?.effect, 500) })).filter((t) => t.name).slice(0, 10),
    foes,
  };
}

/** A random table's rows for n lines on the smallest standard die that fits. */
export function tableRows(lines) {
  const n = Math.max(1, Math.min(lines.length, 20));
  const die = [4, 6, 8, 10, 12, 20].find((x) => x >= n) ?? 20;
  const rows = [];
  let at = 1;
  for (let i = 0; i < n; i++) {
    const span = Math.floor(die / n) + (i < die % n ? 1 : 0);
    rows.push({ min: at, max: at + span - 1, text: lines[i], weight: 1 });
    at += span;
  }
  return { die: `d${die}`, rows };
}
