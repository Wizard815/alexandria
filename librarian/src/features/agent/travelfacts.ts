// Travel times worked out by code, for models too small to add them up. Library pages say things like "The river road
// runs upriver to [[Kelpford]], two days by cart" and "[[Ashgrove]] lies one day's ride north of Kelpford"; a 12B model
// reads both and still answers "one day" for Saltmarsh to Ashgrove, and never checks a trip against a deadline. These
// sentences become legs of a graph, the shortest route between the places a question names is summed, and the result
// (with the round trip, and against a calendar event the question is about) goes in the context as plain lines.

export interface TravelPage { title: string; aliases: string[]; body: string }
export interface Leg { a: string; b: string; days: number; said: string; page: string }

const NUM: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fourteen: 14, twenty: 20, thirty: 30 };
const DURATION = /\b(half a|half an|\d+(?:\.\d+)?|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fourteen|twenty|thirty)[ -](day|days|hour|hours|week|weeks)(?:'s?)?\b/i;
/** A sentence about going somewhere (so "the shipment lands in two days" is not a leg). */
const TRAVEL_WORDS = /\b(roads?|rides?|ridden|riding|walk|walking|march|sail|sailing|cart|travel|journey|upriver|downriver|on foot|by (boat|ship|horse|river|sea)|north|south|east|west|away|distance|from|ferry|crossing|trek|flight|fly)\b/i;
/** A travel day is about 8 hours on the road (the travel feature uses the same). */
const HOURS_PER_DAY = 8;

const norm = (s: string) => s.trim().toLowerCase().replace(/^the\s+/, '');

function daysOf(m: RegExpMatchArray): number {
  const q = m[1].toLowerCase();
  const n = q.startsWith('half') ? 0.5 : NUM[q] ?? Number(q);
  const u = m[2].toLowerCase();
  return u.startsWith('hour') ? n / HOURS_PER_DAY : u.startsWith('week') ? n * 7 : n;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Every leg the pages state, both ends named by page title. */
export function travelLegs(pages: TravelPage[]): Leg[] {
  const names = new Map<string, string>(); // a name or alias, normalised -> page title
  for (const p of pages) for (const n of [p.title, ...p.aliases]) if (n && norm(n).length >= 4 && !names.has(norm(n))) names.set(norm(n), p.title);
  const nameRes = [...names].map(([k, title]) => ({ re: new RegExp(`\\b${escape(k)}\\b`, 'i'), title }));
  const legs: Leg[] = [];
  for (const p of pages) {
    const text = String(p.body ?? '').replace(/^---[\s\S]*?\n---\n/, '').replace(/^>\s*\[!secret\][^\n]*$/gim, '').replace(/^>\s?/gm, '');
    for (const sentence of text.split(/(?<=[.!?])\s+|\n+/)) {
      const m = sentence.match(DURATION);
      if (!m || !TRAVEL_WORDS.test(sentence)) continue;
      // "twice a day", "every two days": how often, not how far.
      if (/\b(once|twice|thrice|times|per|each|every)\s*$/i.test(sentence.slice(0, m.index))) continue;
      const plain = sentence.replace(/\[\[([^\]|]+)(\|[^\]]+)?\]\]/g, '$1');
      const others = new Set<string>();
      for (const n of nameRes) if (n.title !== p.title && n.re.test(plain)) others.add(n.title);
      // A longer name that contains a shorter one ("Saltmarsh Market" and "Saltmarsh") counts once.
      for (const o of [...others]) if ([...others].some((x) => x !== o && x.toLowerCase().includes(o.toLowerCase()))) others.delete(o);
      const ends = others.size === 1 ? [p.title, [...others][0]] : others.size === 2 ? [...others] : null;
      if (!ends) continue;
      legs.push({ a: ends[0], b: ends[1], days: daysOf(m), said: sentence.trim().replace(/\s+/g, ' ').slice(0, 200), page: p.title });
    }
  }
  return legs;
}

/** The quickest route between two places by the stated legs (null when they are not joined). */
export function route(legs: Leg[], from: string, to: string): { days: number; legs: Leg[] } | null {
  if (from === to) return { days: 0, legs: [] };
  const adj = new Map<string, { to: string; leg: Leg }[]>();
  for (const l of legs) {
    (adj.get(l.a) ?? adj.set(l.a, []).get(l.a)!).push({ to: l.b, leg: l });
    (adj.get(l.b) ?? adj.set(l.b, []).get(l.b)!).push({ to: l.a, leg: l });
  }
  const best = new Map<string, number>([[from, 0]]);
  const via = new Map<string, { from: string; leg: Leg }>();
  const open = new Set([from]);
  while (open.size) {
    let cur = '';
    for (const n of open) if (!cur || best.get(n)! < best.get(cur)!) cur = n;
    open.delete(cur);
    if (cur === to) break;
    for (const e of adj.get(cur) ?? []) {
      const d = best.get(cur)! + e.leg.days;
      if (d < (best.get(e.to) ?? Infinity)) { best.set(e.to, d); via.set(e.to, { from: cur, leg: e.leg }); open.add(e.to); }
    }
  }
  if (!best.has(to)) return null;
  const path: Leg[] = [];
  for (let n = to; n !== from; n = via.get(n)!.from) path.unshift(via.get(n)!.leg);
  return { days: best.get(to)!, legs: path };
}

const fmt = (days: number) => {
  if (days < 1) { const h = Math.round(days * HOURS_PER_DAY * 10) / 10; return `about ${h} hour${h === 1 ? '' : 's'}`; }
  const r = Math.round(days * 10) / 10;
  return `${r} day${r === 1 ? '' : 's'}`;
};

/** Places a message names, by page title or alias ("the lighthouse"). */
export function placesNamed(pages: TravelPage[], text: string, among: Set<string>): string[] {
  const low = text.toLowerCase();
  const out: string[] = [];
  for (const p of pages) {
    if (!among.has(p.title)) continue;
    if ([p.title, ...p.aliases].some((n) => n && norm(n).length >= 4 && new RegExp(`\\b${escape(norm(n))}\\b`, 'i').test(low))) out.push(p.title);
  }
  return out;
}

export const WANTS_TRAVEL = /\b(how (long|far|many days)|travel\w*|rides?|riding|walk\w*|sail\w*|journey|trip|get (to|from|there|back)|reach|make it|in time|back (at|to|in|before)|there and back|round trip|return\w*|distance)\b/i;
const ROUND = /\b(back (at|to|in|before|home)|there and back|round trip|return\w*|and back)\b/i;

/**
 * The lines for the context block, or '' when the message is not about travel or the pages give no legs for it.
 * `partyAt`: where the party is (travel feature), used as the start when the message names only the destination.
 * `events`: what is coming on the world calendar ({ title, daysAway }), checked when the message names one.
 */
export function travelContext(pages: TravelPage[], text: string, opts: { partyAt?: string | null; events?: { title: string; daysAway: number }[] } = {}): string {
  if (!WANTS_TRAVEL.test(text)) return '';
  const legs = travelLegs(pages);
  if (!legs.length) return '';
  const joined = new Set(legs.flatMap((l) => [l.a, l.b]));
  const named = placesNamed(pages, text, joined).slice(0, 4);
  const start = opts.partyAt ? pages.find((p) => [p.title, ...p.aliases].some((n) => norm(n) === norm(opts.partyAt!)))?.title ?? null : null;
  const pairs: [string, string][] = [];
  for (let i = 0; i < named.length; i++) for (let j = i + 1; j < named.length; j++) pairs.push([named[i], named[j]]);
  if (start && joined.has(start)) for (const n of named) if (n !== start) pairs.push([start, n]);
  const seen = new Set<string>();
  const uniq = pairs.filter(([a, b]) => { const k = [a, b].sort().join('|'); if (seen.has(k)) return false; seen.add(k); return true; });
  if (!uniq.length) return '';
  const L: string[] = [];
  let longest = 0;
  for (const [a, b] of uniq) {
    const r = route(legs, a, b);
    if (!r) continue;
    longest = Math.max(longest, r.days);
    const steps = r.legs.map((l) => `${l.a} - ${l.b}: ${fmt(l.days)} [${l.page}]`).join('; ');
    L.push(`- ${a}${start === a ? ' (where the party is now)' : ''} to ${b}: ${fmt(r.days)} in all${r.legs.length > 1 ? ` (${steps})` : ` [${r.legs[0].page}]`}${ROUND.test(text) ? `; there and back ${fmt(r.days * 2)}` : ''}.`);
  }
  if (!L.length) return '';
  // A calendar event the message is about ("before Velmira's shipment lands"): the trip against it, worked out.
  const words = (s: string) => new Set(s.toLowerCase().match(/[a-z]{4,}/g) ?? []);
  const asked = words(text);
  const ev = (opts.events ?? []).find((e) => [...words(e.title)].filter((w) => asked.has(w)).length >= 1 && e.daysAway >= 0);
  if (ev && longest > 0) {
    const trip = ROUND.test(text) ? longest * 2 : longest;
    const spare = ev.daysAway - trip;
    L.push(`- Against the calendar: "${ev.title}" is in ${fmt(ev.daysAway)}; the trip${ROUND.test(text) ? ' there and back' : ''} takes ${fmt(trip)}, so ${spare >= 0 ? `they would make it with ${fmt(spare)} to spare` : `they would NOT make it: ${fmt(-spare)} too late`} (travel only, no time for stops).`);
  }
  return `Travel times worked out from the library pages (code, not a guess; a travel day is about ${HOURS_PER_DAY} hours):\n${L.join('\n')}`;
}
