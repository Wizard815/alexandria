// The rumour table: what a party could hear in a tavern at a sim place, as a d6/d8/d10/d12/d20 table for the Game
// Master of a 5e TTRPG game. Pure functions over the news items the sidecar gives (GET /w/<id>/events, as the mod's
// GET news and GET news/review hand them on: id, day, place, place_name, region, kind, text, vis, salience, because,
// and the event's own fields such as agent, by, faction). Nothing here is lore: every name in a rumour is one the item
// already carries (its text, place_name, region) or one the GM's settings.names gives for an id the item carries.
//
// Kept out, always (never on the table, not even garbled):
//   secret: true, gm_only: true, hidden: true; a review state other than 'shown' (News you approve: 'waiting' and
//   'hidden' items); a vis list with no 'all' and no 'party:'/'agent:' audience (vis ['gm'] is the GM's alone).
//   With settings.review on (News you approve), only items marked state 'shown' count.
// Reached the place (the sidecar's may_hear, server/life_service.gd): told to the party (vis 'party:'/'agent:'),
//   happened there, the item says heard: true (gossip carried it), or it is old enough to have travelled:
//   age_days >= distance_days / news_speed. No place given: every public item counts, distance unknown.
// Distance (days): settings.days(from, to) if given (the sidecar's map), else the item's days_away, else the kit's
//   guess: 0 at the place, settings.region_days (2) in the same region, settings.far_days (5) elsewhere.
//
// The garbling rule (deterministic for a given rand):
//   An item is old when age_days > fresh_days (7) and far when distance_days > near_days (2). Only old or far items
//   are garbled. Each garbled item gets one distortion, two when it is very old or very far (over 3x the limit),
//   picked with rand() from those that fit it, in this order:
//     numbers  every number in the text grows x2 or x3 (rand picks), as tales grow;
//     name     a person the item names (agent, by, subject, other, about, winner) becomes "one of the <side>", the
//              side being the item's own faction;
//     place    the place's name becomes "somewhere in <region>", the item's own region.
//   If none fits, the rumour is told as it is (garbled: false). truth_note always says what really happened.
// Order: newer first, then nearer, then the more talked-about (salience). "Nothing new" rows pad only a short table.

export const DICE = [6, 8, 10, 12, 20];
export const DEFAULTS = { news_speed: 1, fresh_days: 7, near_days: 2, region_days: 2, far_days: 5, review: false };
const PEOPLE = ['agent', 'by', 'subject', 'other', 'about', 'winner'];
const NOTHING = [
  'Nothing new has reached %s lately; the talk is of everyday things.',
  'No one in %s has heard anything worth repeating.',
  'Old news only: nothing the party has not heard already.',
];

/** A small seeded rand() (mulberry32): the same seed gives the same table. */
export function seededRand(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---- what may be told --------------------------------------------------------------------------------------------
/** Is this item secret from the players (never shown, never garbled)? */
export function isSecret(e, { review = false } = {}) {
  if (!e || typeof e.text !== 'string' || !e.text.trim()) return true;
  if (e.secret || e.gm_only || e.gmOnly || e.hidden) return true;
  if (e.state !== undefined && e.state !== 'shown') return true;
  if (review && e.state !== 'shown') return true;
  const vis = Array.isArray(e.vis) ? e.vis : ['all'];
  return !vis.some((v) => v === 'all' || String(v).startsWith('party:') || String(v).startsWith('agent:'));
}
const toldToParty = (e) => (Array.isArray(e.vis) ? e.vis : []).some((v) => /^(party|agent):/.test(String(v)));

/** Days of travel from the item's place to the party's place (null when no place is known). */
export function distanceDays(e, place, s) {
  if (!place) return null;
  const from = String(e.place ?? '');
  if (from === place) return 0;
  if (typeof s.days === 'function') { const d = Number(s.days(from, place)); if (Number.isFinite(d)) return d; }
  if (Number.isFinite(Number(e.days_away)) && e.days_away !== null && e.days_away !== '') return Number(e.days_away);
  return s.region && e.region && e.region === s.region ? s.region_days : s.far_days;
}

/** Could people at the place have heard it? (the sidecar's may_hear, done again on what we were given) */
export function reached(e, ageDays, dist, s) {
  if (toldToParty(e) || e.heard === true || dist === null || dist === 0) return true;
  return ageDays >= dist / Math.max(0.01, Number(s.news_speed) || 1);
}

// ---- garbling ----------------------------------------------------------------------------------------------------
const nameOf = (s, id) => (id ? String(s.names?.[id] ?? '') : '');
const regionName = (e, s) => String(e.region_name ?? nameOf(s, e.region) ?? '') || (e.region ? String(e.region).replace(/_/g, ' ') : '');
const has = (text, word) => !!word && text.includes(word);

/** The distortions that fit this item: each turns text into a garbled text, using only the item's own names. */
function distortions(e, s) {
  const out = [];
  if (/\d/.test(e.text)) out.push({ kind: 'numbers', apply: (t, r) => {
    const k = r() < 0.5 ? 2 : 3;
    return { text: t.replace(/\d+(?:\.\d+)?/g, (n) => String(n.includes('.') ? Math.round(Number(n) * k * 10) / 10 : Number(n) * k)), note: `numbers told x${k}` };
  } });
  const side = String(e.faction_name ?? nameOf(s, e.faction) ?? '') || (e.faction ? String(e.faction).replace(/_/g, ' ') : '');
  const who = PEOPLE.map((k) => String(e[`${k}_name`] ?? nameOf(s, e[k]))).find((n) => n && n !== side && has(e.text, n));
  if (side && who) out.push({ kind: 'name', apply: (t) => ({ text: t.split(who).join(`one of the ${side}`), note: `told as "one of the ${side}", it was ${who}` }) });
  const pn = String(e.place_name ?? '');
  const reg = regionName(e, s);
  if (has(e.text, pn) && reg && reg !== pn) out.push({ kind: 'place', apply: (t) => ({ text: t.split(pn).join(`somewhere in ${reg}`), note: `place blurred to ${reg}, it was ${pn}` }) });
  return out;
}

/** Garble one item if it is old or far (see the rule above). */
export function garble(e, ageDays, dist, s, rand) {
  const old = ageDays > s.fresh_days, far = dist !== null && dist > s.near_days;
  if (!old && !far) return { text: e.text, garbled: false, notes: [] };
  const very = ageDays > 3 * s.fresh_days || (dist !== null && dist > 3 * s.near_days);
  const pool = distortions(e, s);
  let text = e.text;
  const notes = [];
  for (let n = very ? 2 : 1; n > 0 && pool.length; n--) {
    const [d] = pool.splice(Math.floor(rand() * pool.length), 1);
    const r = d.apply(text, rand);
    text = r.text;
    notes.push(r.note);
  }
  return { text, garbled: text !== e.text, notes };
}

// ---- the table ---------------------------------------------------------------------------------------------------
const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
/** Split faces 1..die over n rows, the first rows getting the extra faces: ["1-2", "3-4", "5", ...]. */
export function ranges(die, n) {
  const out = [];
  let at = 1;
  for (let i = 0; i < n; i++) {
    const w = Math.floor(die / n) + (i < die % n ? 1 : 0);
    out.push(w === 1 ? String(at) : `${at}-${at + w - 1}`);
    at += w;
  }
  return out;
}

/** A d-N table of rumours a party could hear in a tavern at place, from the news items that reached it. */
export function rumourTable(news = [], { die = 8, place = '', today, settings = {}, rand = Math.random } = {}) {
  if (!DICE.includes(die)) throw new Error(`die is one of ${DICE.join(', ')}`);
  const s = { ...DEFAULTS, ...settings };
  const items = (Array.isArray(news) ? news : []).filter((e) => !isSecret(e, s));
  const day = Number.isFinite(today) ? today : Math.max(0, ...items.map((e) => Number(e.day) || 0));
  const here = s.place_name ?? (items.find((e) => e.place === place && e.place_name)?.place_name ?? (place ? String(place).replace(/_/g, ' ') : 'town'));
  const seen = new Set();
  const heard = items
    .map((e) => ({ e, age: Math.max(0, day - (Number(e.day) || 0)), dist: distanceDays(e, place, s) }))
    .filter((x) => reached(x.e, x.age, x.dist, s) && !seen.has(x.e.text) && seen.add(x.e.text))
    .sort((a, b) => a.age - b.age || (a.dist ?? 0) - (b.dist ?? 0) || (Number(b.e.salience) || 0) - (Number(a.e.salience) || 0) || (Number(b.e.id) || 0) - (Number(a.e.id) || 0))
    .slice(0, die);
  const rows = heard.map(({ e, age, dist }) => {
    const g = garble(e, age, dist, s, rand);
    const where = e.place_name || e.place || 'no one place';
    const truth = `Day ${e.day ?? '?'}${e.date ? ` (${e.date})` : ''}, ${where}: ${e.text}${e.because ? ` (because: ${e.because})` : ''}`;
    return { text: cap(g.text), source_event_id: e.id ?? null, age_days: age, garbled: g.garbled,
      truth_note: g.garbled ? `Garbled (${g.notes.join('; ')}). What really happened: ${truth}` : `True as told. ${truth}` };
  });
  // Pad only a short table: at least half the faces get a row of their own meaning.
  for (let i = 0; rows.length < Math.ceil(die / 2); i++) {
    rows.push({ text: NOTHING[i % NOTHING.length].replace('%s', here), source_event_id: null, age_days: null, garbled: false,
      truth_note: 'Nothing new: no public news has reached here.' });
  }
  const r = ranges(die, rows.length);
  return { die, place, today: day, rows: rows.map((row, i) => ({ roll: r[i], ...row })) };
}

/** Roll the table's die and give its row. */
export function rollRumour(table, rand = Math.random) {
  const n = 1 + Math.floor(rand() * table.die);
  return table.rows.find((row) => {
    const [lo, hi = lo] = row.roll.split('-').map(Number);
    return n >= lo && n <= hi;
  }) ?? null;
}
