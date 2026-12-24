// Names in an answer that appear nowhere in what the model was given. Small models fill a gap with a made-up name
// ("Velmira's ship is called The Black Serpent", "Anselm owes Silas Murk") instead of saying it is not recorded. The
// prompt already forbids it; this catches it after the fact, so the harness can ask once more.

const SKIP = new Set(['i', 'the', 'a', 'an', 'gm', 'game', 'master', 'yes', 'no', 'however', 'here', 'there', 'this', 'that', 'these', 'those', 'note', 'notes', 'answer', 'session', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']);
const JOIN = new Set(['of', 'the', 'de', 'von', 'van', 'and']);

/** Proper names in a text: runs of two or more capitalised words ("Black Serpent", "Silas Murk"), and quoted or emphasised names. */
export function namesIn(text: string): string[] {
  const t = String(text ?? '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\[\[([^\]|]+)(\|[^\]]+)?\]\]/g, '$1');
  const out = new Set<string>();
  // Capitalised runs; the first word of a sentence alone never counts (it needs a second capitalised word).
  for (const m of t.matchAll(/\b[A-Z][a-z'’]+(?:\s+(?:(?:of|the|de|von|van|and)\s+)?[A-Z][a-z'’]+)+/g)) {
    const words = m[0].split(/\s+/);
    while (words.length && (SKIP.has(words[0].toLowerCase()) || JOIN.has(words[0].toLowerCase()))) words.shift();
    while (words.length && JOIN.has(words[words.length - 1].toLowerCase())) words.pop();
    if (words.length >= 2 || (words.length === 1 && m[0].split(/\s+/).length >= 2 && words[0].length >= 4)) out.add(words.join(' ').replace(/['’]s$/, ''));
  }
  for (const m of t.matchAll(/["“*_]{1,2}([A-Z][\w'’ -]{2,40}?)["”*_]{1,2}/g)) out.add(m[1].trim().replace(/^The\s+/, ''));
  return [...out].filter((n) => n.length >= 3 && !SKIP.has(n.toLowerCase()));
}

/** The names in `reply` that `seen` (everything the model was shown) never contains. */
export function unseenNames(reply: string, seen: string): string[] {
  const hay = String(seen ?? '').toLowerCase().replace(/\s+/g, ' ');
  return namesIn(reply).filter((n) => !hay.includes(n.toLowerCase().replace(/\s+/g, ' ')));
}
