// What a tool answered, made smaller before it goes to the model. The REST answer stays as it is (the web app and
// MCP clients use it); only the copy in the model's context loses what it cannot use or already has in another form:
// - a page's editor blocks when its Markdown body is there too (the blocks are 3-4x the text, and their links are bare
//   ids, so the readable body used to be cut off behind them);
// - a page's links and link titles become one map of title -> page id (ids still there for the next read_page);
// - HTML copies of a snippet or title, app links, and empty values.
// Nothing is reworded: every text value the model could read before is still there, once.

const DROP_WITH: Record<string, string> = { blocks: 'body', snippetHtml: 'snippet', titleHtml: 'title' };
const DROP = new Set(['link']);

function empty(v: unknown): boolean {
  return v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0) || (!!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v as object).length === 0);
}

function shrink(v: unknown, depth = 0): unknown {
  if (depth > 40) return v;
  if (Array.isArray(v)) return v.map((x) => shrink(x, depth + 1));
  if (!v || typeof v !== 'object') return v;
  const o = v as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const merged = o.links && o.linkTitles && typeof o.links === 'object' && typeof o.linkTitles === 'object';
  for (const [k, x] of Object.entries(o)) {
    if (DROP.has(k) && typeof x === 'string') continue;
    const twin = DROP_WITH[k];
    if (twin && typeof o[twin] === 'string' && (o[twin] as string).length) continue;
    if (merged && k === 'linkTitles') continue;
    if (merged && k === 'links') {
      const titles = o.linkTitles as Record<string, unknown>;
      const map: Record<string, unknown> = {};
      for (const [ref, pid] of Object.entries(x as Record<string, unknown>)) map[String(titles[ref] ?? ref)] = pid;
      if (Object.keys(map).length) out.links = map;
      continue;
    }
    if (empty(x)) continue;
    out[k] = shrink(x, depth + 1);
  }
  return out;
}

/** The tool's answer as the model gets it: JSON made smaller (see above); anything else as it is. */
export function compactForModel(text: string): string {
  const t = text.trimStart();
  if (!t.startsWith('{') && !t.startsWith('[')) return text;
  try { return JSON.stringify(shrink(JSON.parse(text))); } catch { return text; }
}

/**
 * A tool's answer cut to fit `max` characters while staying readable JSON: cutting the text at `max` used to end it in
 * the middle of a passage with the closing brackets gone, and a model that sees half a list asks again. Here the
 * longest text values are shortened first (each ends with "…"), then the last items of the longest lists go, with a
 * note of how many were left out. Anything that is not JSON is cut at `max` as before.
 */
export function fitForModel(text: string, max: number): string {
  if (text.length <= max) return text;
  const t = text.trimStart();
  if (!t.startsWith('{') && !t.startsWith('[')) return cut(text, max);
  let v: unknown;
  try { v = JSON.parse(text); } catch { return cut(text, max); }
  // Shorten long strings: every string over the cap is clipped, the cap halving until the whole fits or reaches 160.
  let out = JSON.stringify(v);
  for (let cap = 2000; out.length > max && cap >= 160; cap = Math.floor(cap * 0.7)) {
    v = clipStrings(v, cap);
    out = JSON.stringify(v);
  }
  // Then drop items from the end of the longest list: most of what is over at once (a list of every page in a large
  // world took seconds one item at a time, with the server standing still), the last few one by one.
  for (let guard = 0; out.length > max && guard < 500; guard++) {
    const arr = longestList(v);
    if (!arr || arr.list.length <= 1) break;
    const each = arr.size / arr.list.length;
    const n = Math.max(1, Math.min(arr.list.length - 1, Math.floor(((out.length - max) / each) * 0.9)));
    arr.list.length -= n;
    arr.dropped(n);
    out = JSON.stringify(v);
  }
  return out.length > max ? cut(out, max) : out;
}

const cut = (s: string, max: number) => `${s.slice(0, Math.max(0, max - 30))} …(cut to fit)`;

function clipStrings(v: unknown, cap: number, depth = 0): unknown {
  if (depth > 40) return v;
  if (typeof v === 'string') return v.length > cap ? `${v.slice(0, cap)}…` : v;
  if (Array.isArray(v)) return v.map((x) => clipStrings(x, cap, depth + 1));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, clipStrings(x, cap, depth + 1)]));
  return v;
}

/** The longest list in the value (by its JSON length), and a way to note on its parent how many items were dropped. */
function longestList(v: unknown): { list: unknown[]; size: number; dropped: (n: number) => void } | null {
  let best: { list: unknown[]; dropped: (n: number) => void; size: number } | null = null;
  const walk = (x: unknown, parent: Record<string, unknown> | null, key: string, depth: number) => {
    if (depth > 40 || !x || typeof x !== 'object') return;
    if (Array.isArray(x)) {
      const size = JSON.stringify(x).length;
      if (x.length > 1 && (!best || size > best.size)) {
        const note = `${key || 'items'}Omitted`;
        best = { list: x, size, dropped: (n) => { if (parent) parent[note] = (Number(parent[note]) || 0) + n; } };
      }
      x.forEach((y) => walk(y, null, '', depth + 1));
      return;
    }
    for (const [k, y] of Object.entries(x as Record<string, unknown>)) walk(y, x as Record<string, unknown>, k, depth + 1);
  };
  walk(v, null, '', 0);
  return best;
}
