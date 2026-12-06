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
