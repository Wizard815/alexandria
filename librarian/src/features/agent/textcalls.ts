// Tool calls a model wrote as text instead of making them. Small local models (Gemma 3 12B and the like, on servers
// with no tool-call parser for their template) often answer `[get_inventory(owner="Jessamine")]`, a ```tool_code
// block or `<tool_call>{...}</tool_call>`, then make up the result. The harness turns those back into real calls so
// the tool runs and the model answers from what it returns.
import type { ToolCall } from '../../core/ai.ts';

/** Arguments written like Python keywords: owner="Jessamine", limit=5, exact=true. Null when they don't read cleanly. */
function keywordArgs(src: string): Record<string, unknown> | null {
  const out: Record<string, unknown> = {};
  const s = src.trim();
  if (!s) return out;
  if (s.startsWith('{')) { try { const j = JSON.parse(s); return j && typeof j === 'object' && !Array.isArray(j) ? j : null; } catch { return null; } }
  const re = /\s*([A-Za-z_]\w*)\s*[=:]\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|-?\d+(?:\.\d+)?|true|false|True|False|null|None)\s*(,|$)/y;
  let at = 0;
  while (at < s.length) {
    re.lastIndex = at;
    const m = re.exec(s);
    if (!m) return null;
    const raw = m[2];
    let v: unknown;
    if (raw.startsWith('"')) { try { v = JSON.parse(raw); } catch { v = raw.slice(1, -1); } }
    else if (raw.startsWith("'")) v = raw.slice(1, -1).replace(/\\'/g, "'");
    else if (/^(true|True)$/.test(raw)) v = true;
    else if (/^(false|False)$/.test(raw)) v = false;
    else if (/^(null|None)$/.test(raw)) v = null;
    else v = Number(raw);
    out[m[1]] = v;
    at = re.lastIndex;
  }
  return out;
}

/**
 * The calls of offered tools written in `text`, at most `max`. Only names in `offered` count, so a citation like
 * [Greywater Ferry] or a word followed by brackets in prose never becomes a call.
 */
export function textToolCalls(text: string, offered: Iterable<string>, max = 4): ToolCall[] {
  const names = new Set(offered);
  if (!text || !names.size) return [];
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const add = (name: string, args: Record<string, unknown> | null) => {
    if (!names.has(name) || !args || calls.length >= max) return;
    const key = name + JSON.stringify(args);
    if (!calls.some((c) => c.name + JSON.stringify(c.args) === key)) calls.push({ name, args });
  };
  // <tool_call>{"name": ..., "arguments": {...}}</tool_call> (Hermes / Qwen style), or a bare JSON object.
  for (const m of text.matchAll(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g)) {
    try { const j = JSON.parse(m[1]); add(String(j.name ?? ''), typeof j.arguments === 'string' ? JSON.parse(j.arguments) : j.arguments ?? j.parameters ?? {}); } catch { /* not JSON */ }
  }
  const t = text.trim();
  if (!calls.length && /^\{[\s\S]*\}$/.test(t)) {
    try { const j = JSON.parse(t); if (j && typeof j.name === 'string') add(j.name, j.arguments ?? j.parameters ?? {}); } catch { /* prose */ }
  }
  // [{"name": ..., "arguments": {...}}, ...] alone (Mistral Nemo writes its calls like this), or after [TOOL_CALLS].
  const list = t.replace(/^\[TOOL_CALLS\]\s*/, '');
  if (!calls.length && /^\[\s*\{[\s\S]*\}\s*\]$/.test(list)) {
    try {
      const j = JSON.parse(list);
      if (Array.isArray(j)) for (const x of j) if (x && typeof x.name === 'string') add(x.name, typeof x.arguments === 'string' ? JSON.parse(x.arguments) : x.arguments ?? x.parameters ?? {});
    } catch { /* prose */ }
  }
  // name(k="v", ...) in a ```tool_code block, in [brackets], in `backticks`, or alone on a line.
  if (!calls.length) {
    const re = /(^|[\s[`(>])([a-z][a-z0-9_]{2,})\(([^()]*)\)/g;
    for (const m of text.matchAll(re)) {
      if (!names.has(m[2])) continue;
      add(m[2], keywordArgs(m[3]));
    }
  }
  return calls.map((c, i) => ({ id: `text_${Date.now().toString(36)}_${i}`, type: 'function' as const, function: { name: c.name, arguments: JSON.stringify(c.args) } }));
}

/**
 * The reply without tool calls written into it: `[play_music(scene="ominous")]`, `[get_inventory]`, a ```json list
 * of calls or a ```tool_code block. They mean nothing to the GM reading the answer. Only names in `known` are cut
 * (with brackets), so a citation [Lantern Hall] stays.
 */
export function stripTextCalls(text: string, known: Iterable<string>): string {
  const names = new Set(known);
  let s = String(text ?? '');
  s = s.replace(/```(?:json|tool_code|tool_call|python)?\s*\n?([\s\S]*?)```/g, (all, body: string) => {
    const b = body.trim();
    if (/^(tool_code|tool_call)\b/.test(all.slice(3)) ) return '';
    if (/^[[{]/.test(b) && /"(function|name)"\s*:/.test(b) && /"(arguments|parameters|function)"\s*:/.test(b)) return '';
    const m = /^([a-z][a-z0-9_]{2,})\(/.exec(b);
    return m && names.has(m[1]) ? '' : all;
  });
  s = s.replace(/<tool_call>[\s\S]*?<\/tool_call>/g, '');
  s = s.replace(/\[(write_tool|tool_call|tool_code|TOOL_CALLS)\]/g, '');
  s = s.replace(/\[([a-z][a-z0-9_]{2,})(\([^()\]]*\))?\]/g, (all, name: string) => (names.has(name) ? '' : all));
  return s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
