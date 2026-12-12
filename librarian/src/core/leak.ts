// The player harness's output check (PLAN §6.3): a reply that shares an
// 8-word run with GM-only text is blocked. GM-only text is every GM page and
// GM-only part of a page (secret blocks, GM fact groups) and every GM-only
// transcript line, minus whatever the players may also see.
//
// Part of the Base System (it guards players whatever addons a world has on). Addons that keep pages the whole party
// may read stored as GM-only (Minerva's vault) say so with addPartyText, so that text does not count as a secret.
import type { DB } from './db.ts';
import { all } from './db.ts';
import { parseJson } from './util.ts';

/** The players' text of a page stored GM-only that the whole party may read, or null when the page is not one. */
export type PartyText = (db: DB, worldId: string, p: { id: string; path: string; frontmatter: string | null; updated_at: string }) => string | null;
const partyTexts: PartyText[] = [];
/** An addon adds a reader of party-readable pages it stores as GM-only. */
export function addPartyText(f: PartyText) { if (!partyTexts.includes(f)) partyTexts.push(f); }
const partyBody: PartyText = (db, worldId, p) => { for (const f of partyTexts) { const t = f(db, worldId, p); if (t) return t; } return null; };

export const LEAK_WORDS = 8;
export const BLOCKED_REPLY = "I can't answer that from what you know.";

export const words = (s: string): string[] => s.toLowerCase().replace(/[’]/g, "'").match(/[\p{L}\p{N}']+/gu) ?? [];

/** Every run of n words, as a space-joined string. */
export function grams(text: string, n = LEAK_WORDS): Set<string> {
  const w = words(text);
  const out = new Set<string>();
  for (let i = 0; i + n <= w.length; i++) out.add(w.slice(i, i + n).join(' '));
  return out;
}

/** All the text in a block or property tree, in order. */
export function treeText(v: unknown, out: string[] = []): string[] {
  if (Array.isArray(v)) { for (const x of v) treeText(x, out); return out; }
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (typeof o.text === 'string') out.push(o.text);
    if (typeof o.key === 'string' && 'value' in o) out.push(o.key);
    if (typeof o.title === 'string') out.push(o.title);
    for (const [k, x] of Object.entries(o)) if (k !== 'text' && x && typeof x === 'object') treeText(x, out);
  }
  return out;
}

interface PageRow { path?: string; frontmatter?: string | null; updated_at?: string; visibility: string; body: string; blocks: string | null; properties: string | null; player_body: string | null; player_blocks: string | null; player_properties: string | null }

/** The 8-word runs of GM-only text in a world. */
/**
 * Word sequences that only GM-only text contains. `skip(pageId, body)` may leave
 * a page out; Sculpting uses it for read-aloud pages it saved after they passed
 * this same check, while their text is unchanged.
 */
export function gmOnlyGrams(db: DB, worldId: string, skip?: (pageId: string, body: string) => boolean): Set<string> {
  const gm = new Set<string>();
  const players = new Set<string>();
  // Seven-word runs of what players may read: a GM line that differs from a public sentence by one end word ("The lighthouse has been dark for a month" / "Its lighthouse has been dark for a month") is that public fact, not a secret.
  const publicSeven = new Set<string>();
  const add = (into: Set<string>, text: string) => { for (const g of grams(text)) into.add(g); if (into === players) for (const g of grams(text, LEAK_WORDS - 1)) publicSeven.add(g); };
  for (const p of all<PageRow & { id: string }>(db, 'SELECT id, path, frontmatter, updated_at, visibility, body, blocks, properties, player_body, player_blocks, player_properties FROM pages WHERE world_id = ?', worldId)) {
    if (skip?.(p.id, p.body ?? '')) continue;
    add(gm, [p.body, treeText(parseJson(p.blocks, [])).join(' '), treeText(parseJson(p.properties, [])).join(' ')].join('\n'));
    // Vault pages the whole party may read are stored GM-only; their player text is the party's too.
    const shared = p.path && p.updated_at ? partyBody(db, worldId, { id: p.id, path: p.path, frontmatter: p.frontmatter ?? null, updated_at: p.updated_at }) : null;
    if (shared) add(players, shared);
    if (p.visibility === 'party') add(players, [p.player_body ?? '', treeText(parseJson(p.player_blocks, [])).join(' '), treeText(parseJson(p.player_properties, [])).join(' ')].join('\n'));
  }
  let lines: { text: string; audience: string }[] = [];
  try { lines = all(db, 'SELECT text, audience FROM audio_lines WHERE world_id = ?', worldId); } catch { /* no audio tables */ }
  for (const l of lines) add(l.audience === 'players' ? players : gm, l.text);
  for (const g of players) gm.delete(g);
  for (const g of [...gm]) {
    const w = g.split(' ');
    if (publicSeven.has(w.slice(0, -1).join(' ')) || publicSeven.has(w.slice(1).join(' '))) gm.delete(g);
  }
  return gm;
}

export interface LeakVerdict { blocked: boolean; match?: string }

/** A checker over one snapshot of the world's GM-only text, for checking many pieces of one reply cheaply. `allowed` is text the player wrote themselves. */
export function leakChecker(db: DB, worldId: string, allowed: string[] = []): (text: string) => LeakVerdict {
  const gm = gmOnlyGrams(db, worldId);
  for (const a of allowed) for (const g of grams(a)) gm.delete(g);
  return (text) => {
    for (const g of grams(text)) if (gm.has(g)) return { blocked: true, match: g };
    return { blocked: false };
  };
}

/** Does the reply share a run of 8 words with GM-only text? `allowed` is text the player wrote themselves. */
export function leakCheck(db: DB, worldId: string, reply: string, allowed: string[] = []): LeakVerdict {
  if (!grams(reply).size) return { blocked: false };
  return leakChecker(db, worldId, allowed)(reply);
}

/**
 * Lets a streamed reply through one sentence at a time, never sending a sentence
 * that shares a run of LEAK_WORDS words with GM-only text. A sentence is held
 * until the next one is complete too, so a run that crosses the sentence
 * boundary is caught before the first half goes out.
 */
export class SentenceGate {
  /** True once a sentence was refused; nothing more is sent. */
  blocked = false;
  match = '';
  /** Everything that was let through. */
  sent = '';
  /** Time spent checking, for the timings. */
  ms = 0;
  private buf = '';
  private ready: string[] = [];
  private tail: string[] = [];
  private check: (text: string) => LeakVerdict;
  private emit: (text: string) => void;
  constructor(check: (text: string) => LeakVerdict, emit: (text: string) => void) { this.check = check; this.emit = emit; }

  push(text: string) {
    if (this.blocked) return;
    this.buf += text;
    // A sentence ends at . ! ? (and closing quotes or brackets) followed by space, or at a line break.
    const re = /[\s\S]*?(?:[.!?]+["')\]*_]*(?=\s)|\n)\s*/y;
    let m: RegExpExecArray | null;
    let used = 0;
    re.lastIndex = 0;
    while ((m = re.exec(this.buf)) && m[0].length) { this.ready.push(m[0]); used = re.lastIndex; }
    this.buf = this.buf.slice(used);
    while (this.ready.length >= 2 && !this.blocked) this.release();
  }

  /** The reply is over: let the rest through, checked. Returns false if something was refused. */
  end(): boolean {
    if (this.blocked) return false;
    if (this.buf) { this.ready.push(this.buf); this.buf = ''; }
    while (this.ready.length && !this.blocked) this.release();
    return !this.blocked;
  }

  private release() {
    const t0 = performance.now();
    const s = this.ready[0];
    const next = this.ready[1] ?? '';
    const v = this.check(`${this.tail.join(' ')}. ${s} ${next}`);
    this.ms += performance.now() - t0;
    if (v.blocked) { this.blocked = true; this.match = v.match ?? ''; this.ready = []; return; }
    this.ready.shift();
    this.tail = words(`${this.tail.join(' ')} ${s}`).slice(-(LEAK_WORDS - 1));
    this.sent += s;
    this.emit(s);
  }
}
