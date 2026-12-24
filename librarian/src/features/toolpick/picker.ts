// The Tool picker: a decision model that reads the whole toolbox and names the one to four tools a message needs, the
// way Wizard's getmytools hands a working model the right socket wrench (github.com/Wizard815/getmytools). Alexandria
// offers its assistants about sixteen of its 300-odd tools per message, chosen by words and meaning (agent/intent.ts,
// agent/toolselect.ts); a model that sees every tool picks far better (getmytools' house test: 19-20 of 20 against 10).
//
// Off unless the 'pick' job has a model (Admin -> Models) and the settings say on. A pick that fails or times out leaves
// the usual selection; picks are kept for an hour per harness and wording, so a repeated ask costs nothing.
import type { Deps } from '../../app.ts';
import { chat, hasJob } from '../../core/ai.ts';
import { one, run } from '../../core/db.ts';
import { parseJson } from '../../core/util.ts';
import type { ToolPick } from '../../core/ai.ts';

export const SCHEMA = `CREATE TABLE IF NOT EXISTS toolpick_settings (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL);`;

export interface PickSettings {
  on: boolean;
  /** narrow: the picks plus a few core tools; add: the usual list plus the picks. */
  mode: 'narrow' | 'add';
  /** Which chats ask it: the GM's assistant, players' chats, the Squire, macros and spoken commands. */
  gm: boolean; player: boolean; helper: boolean; task: boolean;
  /** Most tools per pick. */
  max: number;
  /** A pick slower than this is not waited for. */
  timeoutMs: number;
}
export const DEFAULTS: PickSettings = { on: true, mode: 'narrow', gm: true, player: true, helper: true, task: false, max: 4, timeoutMs: 6000 };

export function getSettings(d: Deps): PickSettings {
  const row = one<{ json: string }>(d.db, 'SELECT json FROM toolpick_settings WHERE id = 1');
  return { ...DEFAULTS, ...parseJson<Partial<PickSettings>>(row?.json ?? '{}', {}) };
}
export function setSettings(d: Deps, b: Record<string, unknown>): PickSettings {
  const s = getSettings(d);
  const out: PickSettings = {
    on: typeof b.on === 'boolean' ? b.on : s.on,
    mode: b.mode === 'narrow' || b.mode === 'add' ? b.mode : s.mode,
    gm: typeof b.gm === 'boolean' ? b.gm : s.gm,
    player: typeof b.player === 'boolean' ? b.player : s.player,
    helper: typeof b.helper === 'boolean' ? b.helper : s.helper,
    task: typeof b.task === 'boolean' ? b.task : s.task,
    max: Number.isInteger(b.max) && (b.max as number) >= 1 && (b.max as number) <= 8 ? (b.max as number) : s.max,
    timeoutMs: Number.isInteger(b.timeoutMs) && (b.timeoutMs as number) >= 500 && (b.timeoutMs as number) <= 60_000 ? (b.timeoutMs as number) : s.timeoutMs,
  };
  run(d.db, 'INSERT INTO toolpick_settings (id, json) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json', JSON.stringify(out));
  cache.clear();
  return out;
}

const WHO: Record<string, string> = {
  gm: "the Game Master's assistant (it may read everything and propose changes the GM confirms)",
  player: "a player's assistant (it may read what that player may see, and change only the player's own notes)",
  helper: "a player's quick table helper, the Squire (rules, the player's own sheet and notes)",
  task: 'a macro or spoken command the GM gave (it carries out changes at once)',
};

export const RULES = (max: number) => `You are the tool helper for an AI assistant in a tabletop role-playing game app. The assistant holds only a few tools and asks you for the ones it needs, like someone under a car asking for the right socket wrench. You hold the whole toolbox below.
How to pick:
1. What is the ask about: the library of world pages, the rules, combat, the calendar, coin and items, sound, the map, the session log and transcript, shops, travel, spells, the broker, the players' sheets?
2. Then the action: show, check, list, find, explain = a reading tool; add, give, set, send, play, start, change = a doing tool.
3. Give the fewest tools, at most ${max}. Two when the job needs both (find, then act) or when two could be the one meant.
Think about what the ask means, not only its words: "how far is Kelpford" is about distances in the world pages, not where the party stands; "is the lighthouse cursed" is about the world, not a rules term.
A question about the world itself (people, places, history, secrets) is answered from the library: search_library, read_page, who_is.
Pick only exact names from the toolbox. If no tool fits, pick none.
Answer with JSON only: {"tools": ["name"], "note": "a few words on why"}

The toolbox:
`;

// What the picker reads of each tool: its first sentence ("e.g." and "i.e." do not end one), and the next one too when
// the first is short, up to about 240 characters.
const firstSentence = (s: string) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  const ends = [...t.matchAll(/[.!?](\s|$)/g)].map((m) => m.index! + 1).filter((i) => !/\b(e\.g|i\.e|etc|vs)\.$/i.test(t.slice(Math.max(0, i - 5), i)));
  const cut = ends.find((i) => i >= 90) ?? ends.at(-1) ?? t.length;
  return (cut > 240 ? `${t.slice(0, 240).replace(/\s+\S*$/, '')}…` : t.slice(0, cut)).trim();
};
export const toolboxText = (tools: { name: string; description: string }[]) => [...tools].sort((a, b) => a.name.localeCompare(b.name)).map((t) => `- ${t.name}: ${firstSentence(t.description)}`).join('\n');

/** The names a model's answer gives, from known tools only. */
export function readPick(text: string, known: Set<string>, max: number): string[] {
  const raw = String(text ?? '');
  const m = raw.match(/\{[\s\S]*\}/);
  const j = parseJson<any>(m ? m[0] : '', null);
  const list: unknown[] = Array.isArray(j?.tools) ? j.tools : [...raw.matchAll(/\b([a-z][a-z0-9_]{2,})\b/g)].map((x) => x[1]);
  return [...new Set(list.map((x) => String(x).trim()).filter((x) => known.has(x)))].slice(0, max);
}

const cache = new Map<string, { at: number; names: string[] }>();
const HOUR = 3600_000;
const key = (harness: string, text: string, toolset: string) => `${harness}|${toolset}|${text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}`;

/** Ask the decision model; null when it is off for this chat, not set, or could not answer in time. */
export async function pickTools(d: Deps, ask: { text: string; harness: 'gm' | 'player' | 'helper' | 'task'; earlier?: string; tools: { name: string; description: string }[] }, o: { force?: boolean } = {}): Promise<(ToolPick & { ms: number; cached: boolean; note?: string }) | null> {
  const s = getSettings(d);
  if (!o.force && (!s.on || !s[ask.harness])) return null;
  if (!hasJob(d, 'pick') || !ask.tools.length || !ask.text.trim()) return null;
  const t0 = performance.now();
  const known = new Set(ask.tools.map((t) => t.name));
  const k = key(ask.harness, ask.text, String(ask.tools.length));
  const hit = cache.get(k);
  if (hit && Date.now() - hit.at < HOUR) return { names: hit.names, mode: s.mode, ms: 0, cached: true };
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), s.timeoutMs);
  try {
    // The toolbox goes in the system message in name order, so a server's prompt cache keeps it from one ask to the next.
    const r = await chat(d, 'pick', {
      messages: [
        { role: 'system', content: RULES(s.max) + toolboxText(ask.tools) },
        { role: 'user', content: `The assistant is ${WHO[ask.harness]}.${ask.earlier ? `\nEarlier in this chat it was asked: ${ask.earlier.slice(0, 300)}` : ''}\nIt is asked now: ${ask.text.slice(0, 1200)}\nWhich tools does it need?` },
      ],
      maxTokens: 400,
      temperature: 0,
      noThink: true,
    }, ac.signal);
    const names = readPick(r.content, known, s.max);
    const note = (parseJson<any>(r.content.match(/\{[\s\S]*\}/)?.[0] ?? '', null)?.note ?? '').toString().slice(0, 200) || undefined;
    if (names.length) { cache.set(k, { at: Date.now(), names }); if (cache.size > 500) cache.delete(cache.keys().next().value!); }
    return { names, mode: s.mode, ms: Math.round(performance.now() - t0), cached: false, note };
  } catch {
    return null;
  } finally { clearTimeout(timer); }
}

export const clearPickCache = () => cache.clear();
