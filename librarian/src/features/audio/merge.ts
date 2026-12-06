// One transcript from many mics (PLAN §3.3a). Pure functions: no database,
// no clock. The engine feeds in each mic's words and gets merged lines back.
//
//   1. utterances: a mic's words, split where it falls silent
//   2. groups: utterances from different mics that overlap in time and are
//      mostly the same words (token similarity >= 0.6)
//   3. merge: align every member to the best-scoring mic's words (a simple
//      dynamic-programming alignment) and, column by column, take the word
//      from the mic with the highest confidence x signal level
//   4. speaker: the mic with the strongest close signal (done by the engine)

export interface Word { w: string; s: number; e: number; c: number; l: number }
/** The longest a single line may run before it is cut at a sentence end (or the biggest pause). */
export const MAX_UTTERANCE_MS = 20_000;
export interface MergedWord { w: string; s: number; e: number; c: number; mic: string }
export interface Utterance { mic: string; start: number; end: number; words: Word[] }
export interface Group { members: Utterance[]; start: number; end: number }
export interface MergedLine { start: number; end: number; words: MergedWord[]; text: string; mics: string[]; stats: Record<string, { level: number; conf: number }> }

export const token = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

function lev1(a: string, b: string): boolean {
  // Edit distance <= 1.
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (i === a.length && i === b.length) return true;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : b.slice(i + 1) === a.slice(i);
}
export function sameToken(a: string, b: string): boolean {
  if (!a || !b) return false;
  return a === b || (a.length >= 4 && b.length >= 4 && lev1(a, b));
}

/** Dice coefficient over the longest common (fuzzy) subsequence of two token lists. */
export function similarity(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const dp: number[][] = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = sameToken(a[i - 1], b[j - 1]) ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
    }
  }
  return (2 * dp[a.length][b.length]) / (a.length + b.length);
}

/**
 * Split one mic's words into utterances at silences longer than gapMs, and
 * cut any longer than maxMs at its last sentence end (else its last word
 * before the limit). The cut depends only on the words before it, so a line
 * keeps its start (and its place in the transcript) while it grows.
 */
export function utterances(mic: string, words: Word[], gapMs = 700, maxMs = Infinity): Utterance[] {
  const out: Utterance[] = [];
  const sorted = [...words].filter((w) => token(w.w)).sort((x, y) => x.s - y.s);
  let cur: Utterance | null = null;
  const open = (w: Word) => { cur = { mic, start: w.s, end: w.e, words: [w] }; out.push(cur); };
  for (const w of sorted) {
    if (cur && w.s - cur.end <= gapMs) {
      if (w.e - cur.start > maxMs && cur.words.length > 1) {
        // Cut after the last sentence end that leaves a decent first half, else right here.
        let at = -1;
        for (let i = cur.words.length - 1; i >= 0; i--) if (/[.?!]["')]*$/.test(cur.words[i].w) && cur.words[i].e - cur.start >= maxMs * 0.4) { at = i; break; }
        if (at >= 0 && at < cur.words.length - 1) {
          const tail: Word[] = cur.words.splice(at + 1);
          cur.end = cur.words[cur.words.length - 1].e;
          const next: Utterance = { mic, start: tail[0].s, end: Math.max(tail[tail.length - 1].e, w.e), words: [...tail, w] };
          out.push(next);
          cur = next;
          continue;
        }
        open(w);
        continue;
      }
      cur.words.push(w);
      cur.end = Math.max(cur.end, w.e);
    } else open(w);
  }
  return out;
}

const toks = (u: { words: { w: string }[] }) => u.words.map((w) => token(w.w)).filter(Boolean);

function quality(u: Utterance): number {
  let q = 0;
  for (const w of u.words) q += w.c * Math.max(w.l, 0.05);
  return q;
}

/** Words of u that fall inside [from, to] (by their middle). */
const within = (u: Utterance, from: number, to: number) => u.words.filter((w) => (w.s + w.e) / 2 >= from && (w.s + w.e) / 2 <= to).map((w) => token(w.w)).filter(Boolean);

/**
 * How alike two utterances from different mics are. Two mics rarely cut the
 * same speech at the same place (their chunks start at different times), so
 * besides the whole-utterance score the words each heard in the stretch of
 * time they share are compared too.
 */
export function utteranceSimilarity(a: Utterance, b: Utterance, slackMs = 600): number {
  const whole = similarity(toks(a), toks(b));
  const from = Math.max(a.start, b.start) - slackMs / 2;
  const to = Math.min(a.end, b.end) + slackMs / 2;
  if (to - from < 1500) return whole;
  const x = within(a, from, to);
  const y = within(b, from, to);
  if (x.length < 4 || y.length < 4) return whole;
  return Math.max(whole, similarity(x, y));
}

/** Group utterances from different mics that are the same speech. */
export function groupUtterances(all: Utterance[], opts: { slackMs?: number; threshold?: number; maxSpanMs?: number } = {}): Group[] {
  const slack = opts.slackMs ?? 600;
  const threshold = opts.threshold ?? 0.6;
  const maxSpan = opts.maxSpanMs ?? MAX_UTTERANCE_MS * 1.5;
  const groups: Group[] = [];
  const sorted = [...all].sort((a, b) => a.start - b.start || a.end - b.end);
  for (const u of sorted) {
    let best: Group | null = null;
    let bestSim = 0;
    for (const g of groups) {
      if (g.end < u.start - slack || g.start > u.end + slack) continue;
      if (g.members.some((m) => m.mic === u.mic)) continue;
      if (Math.max(g.end, u.end) - Math.min(g.start, u.start) > maxSpan) continue;
      const sim = Math.max(...g.members.map((m) => utteranceSimilarity(m, u, slack)));
      if (sim >= threshold && sim > bestSim) { best = g; bestSim = sim; }
    }
    if (best) {
      best.members.push(u);
      best.start = Math.min(best.start, u.start);
      best.end = Math.max(best.end, u.end);
    } else groups.push({ members: [u], start: u.start, end: u.end });
  }
  return groups;
}

interface Op { i: number | null; j: number | null }
/** Needleman-Wunsch: match +2, mismatch -1, gap -1. Returns the aligned column pairs in order. */
export function align(ref: string[], other: string[]): Op[] {
  const n = ref.length;
  const m = other.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = 1; i <= n; i++) dp[i][0] = -i;
  for (let j = 1; j <= m; j++) dp[0][j] = -j;
  const sc = (i: number, j: number) => (sameToken(ref[i], other[j]) ? 2 : -1);
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) dp[i][j] = Math.max(dp[i - 1][j - 1] + sc(i - 1, j - 1), dp[i - 1][j] - 1, dp[i][j - 1] - 1);
  }
  const ops: Op[] = [];
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && dp[i][j] === dp[i - 1][j - 1] + sc(i - 1, j - 1)) { ops.push({ i: i - 1, j: j - 1 }); i--; j--; }
    else if (i > 0 && dp[i][j] === dp[i - 1][j] - 1) { ops.push({ i: i - 1, j: null }); i--; }
    else { ops.push({ i: null, j: j - 1 }); j--; }
  }
  return ops.reverse();
}

interface Cand { word: Word; mic: string }
interface Col { cands: Cand[]; token: string }

const score = (c: Cand) => c.word.c * Math.max(c.word.l, 0.05);

export function mergeGroup(g: Group): MergedLine {
  const ref = g.members.reduce((a, b) => (quality(b) > quality(a) ? b : a));
  const refWords = ref.words.filter((w) => token(w.w));
  const refToks = refWords.map((w) => token(w.w));
  const cols: Col[] = refWords.map((w, i) => ({ cands: [{ word: w, mic: ref.mic }], token: refToks[i] }));
  // Words other mics heard that the reference mic did not: slot k is "before ref word k".
  const slots: Col[][] = Array.from({ length: refWords.length + 1 }, () => []);
  for (const u of g.members) {
    if (u === ref) continue;
    const ow = u.words.filter((w) => token(w.w));
    const ot = ow.map((w) => token(w.w));
    let at = 0; // the next ref index
    const used = new Map<number, number>(); // slot -> position after the last column this mic used
    for (const op of align(refToks, ot)) {
      if (op.i !== null && op.j !== null) { cols[op.i].cands.push({ word: ow[op.j], mic: u.mic }); at = op.i + 1; }
      else if (op.i !== null) at = op.i + 1;
      else if (op.j !== null) {
        const slot = slots[at];
        const from = used.get(at) ?? 0;
        let k = -1;
        for (let x = from; x < slot.length; x++) if (sameToken(slot[x].token, ot[op.j])) { k = x; break; }
        if (k >= 0) slot[k].cands.push({ word: ow[op.j], mic: u.mic });
        else { k = from; slot.splice(k, 0, { cands: [{ word: ow[op.j], mic: u.mic }], token: ot[op.j] }); }
        used.set(at, k + 1);
      }
    }
  }
  const words: MergedWord[] = [];
  const pick = (col: Col, inserted: boolean) => {
    const best = col.cands.reduce((a, b) => (score(b) > score(a) ? b : a));
    if (inserted && best.word.c < 0.4) return;
    words.push({ w: best.word.w.trim(), s: best.word.s, e: best.word.e, c: best.word.c, mic: best.mic });
  };
  for (let k = 0; k <= cols.length; k++) {
    for (const col of slots[k]) pick(col, true);
    if (k < cols.length) pick(cols[k], false);
  }
  const stats: MergedLine['stats'] = {};
  for (const u of g.members) {
    stats[u.mic] = {
      level: u.words.reduce((a, w) => a + w.l, 0) / u.words.length,
      conf: u.words.reduce((a, w) => a + w.c, 0) / u.words.length,
    };
  }
  return {
    start: Math.min(...words.map((w) => w.s)),
    end: Math.max(...words.map((w) => w.e)),
    words,
    text: words.map((w) => w.w).join(' '),
    mics: g.members.map((m) => m.mic),
    stats,
  };
}

// ---- loudness over time, and voices one mic only overheard ----

/** 100 ms level frames, one character each (0..63 on a square-root scale of the 0..1 level). Devices send them per chunk. */
export const FRAME_MS = 100;
const LV = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_';
export const LEVELS_RE = /^[0-9A-Za-z_-]{1,600}$/;
export const encodeLevels = (levels: number[]) => levels.map((v) => LV[Math.round(Math.sqrt(Math.max(0, Math.min(1, v))) * 63)]).join('');
export const decodeLevels = (s: string): number[] => [...s].map((ch) => { const q = LV.indexOf(ch); return q < 0 ? 0 : (q / 63) ** 2; });

/** One mic's level frames on the session clock (from its chunks; where chunks overlap, the later chunk's frames win). */
export class LevelTrack {
  private frames = new Map<number, number>();
  add(startMs: number, levels: number[]) { const k0 = Math.round(startMs / FRAME_MS); levels.forEach((v, i) => this.frames.set(k0 + i, v)); }
  get size() { return this.frames.size; }
  /** The frames from s to e (ms), null where none was sent. */
  span(s: number, e: number): (number | null)[] { const out: (number | null)[] = []; for (let k = Math.floor(s / FRAME_MS); k <= Math.ceil(e / FRAME_MS); k++) out.push(this.frames.get(k) ?? null); return out; }
  mean(s: number, e: number): number | null { const v = this.span(s, e).filter((x): x is number => x !== null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; }
}

function corr(a: number[], b: number[]): number {
  const n = a.length;
  const ma = a.reduce((x, y) => x + y, 0) / n, mb = b.reduce((x, y) => x + y, 0) / n;
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < n; i++) { ab += (a[i] - ma) * (b[i] - mb); aa += (a[i] - ma) ** 2; bb += (b[i] - mb) ** 2; }
  return aa && bb ? ab / Math.sqrt(aa * bb) : 0;
}
/** Two-frame (200 ms) averages, so a little clock difference between devices does not hide the same voice. */
const smooth = (x: number[]) => x.map((_, i) => (x[i] + (x[i + 1] ?? x[i])) / 2);

/**
 * How closely mic a's loudness follows mic b's from s to e, at the best shift of up to `lagFrames` 100 ms frames (two
 * devices' clocks can differ by a few hundred ms). Null when there are too few frames to tell.
 */
function follows(a: LevelTrack, b: LevelTrack, s: number, e: number, lagFrames = 3): number | null {
  const x = a.span(s, e);
  let best: number | null = null;
  for (let lag = -lagFrames; lag <= lagFrames; lag++) {
    const y = b.span(s + lag * FRAME_MS, e + lag * FRAME_MS);
    const pa: number[] = [], pb: number[] = [];
    x.forEach((v, i) => { if (v !== null && y[i] !== null && y[i] !== undefined) { pa.push(v); pb.push(y[i]!); } });
    if (pa.length < 6) continue;
    const c = corr(smooth(pa), smooth(pb));
    if (best === null || c > best) best = c;
  }
  return best;
}

/**
 * Lines that only one mic made and that are another mic's speaker heard from across the room. Different mics rarely
 * write overheard speech the same way, so grouping by words misses them and the transcript gets the line twice. A line
 * goes when, over the time it shares with a line of another mic, its mic was much quieter (under `ratio`) AND its
 * loudness rose and fell with that other mic's (correlation >= `minCorr`): the same voice, only farther away. Two
 * people talking at once into their own mics rise and fall separately, so both lines stay.
 */
export function dropOverheard(groups: Group[], tracks: Map<string, LevelTrack>, opts: { ratio?: number; minCorr?: number; minMs?: number } = {}): { kept: Group[]; dropped: Group[] } {
  const ratio = opts.ratio ?? 0.45;
  const minCorr = opts.minCorr ?? 0.5;
  const minMs = opts.minMs ?? 800;
  const dropped = new Set<Group>();
  for (const g of groups) {
    if (g.members.length !== 1) continue;
    const m = g.members[0].mic;
    const tm = tracks.get(m);
    if (!tm?.size) continue;
    for (const h of groups) {
      if (h === g || dropped.has(h)) continue;
      const s = Math.max(g.start, h.start), e = Math.min(g.end, h.end);
      if (e - s < Math.min(minMs, (g.end - g.start) * 0.5)) continue;
      // h's loudest mic other than m: its speaker's own mic.
      let best: { mic: string; lv: number } | null = null;
      for (const u of h.members) { if (u.mic === m) continue; const lv = tracks.get(u.mic)?.mean(s, e); if (lv !== null && lv !== undefined && (!best || lv > best.lv)) best = { mic: u.mic, lv }; }
      const mine = tm.mean(s, e);
      if (!best || mine === null || mine >= best.lv * ratio) continue;
      const c = follows(tm, tracks.get(best.mic)!, s, e);
      if (c !== null && c >= minCorr) { dropped.add(g); break; }
    }
  }
  return { kept: groups.filter((g) => !dropped.has(g)), dropped: [...dropped] };
}

/**
 * The same test word by word, before grouping: a mic's words spoken while another mic was much louder and its loudness
 * rose and fell with that mic's (over a second around the word) were overheard, so they go. This splits a mic's line
 * that mixes its own speaker with someone across the room (a speech model writes both into one line).
 */
export function dropOverheardWords(byMic: Map<string, Word[]>, tracks: Map<string, LevelTrack>, opts: { ratio?: number; minCorr?: number; reachMs?: number } = {}): { words: Map<string, Word[]>; dropped: number } {
  const ratio = opts.ratio ?? 0.45;
  const minCorr = opts.minCorr ?? 0.5;
  const reach = opts.reachMs ?? 600;
  const out = new Map<string, Word[]>();
  let dropped = 0;
  for (const [m, words] of byMic) {
    const tm = tracks.get(m);
    if (!tm?.size || tracks.size < 2) { out.set(m, words); continue; }
    out.set(m, words.filter((w) => {
      const mid = (w.s + w.e) / 2, s = mid - reach, e = mid + reach;
      const mine = tm.mean(s, e);
      if (mine === null) return true;
      for (const [n, tn] of tracks) {
        if (n === m) continue;
        const theirs = tn.mean(s, e);
        if (theirs === null || mine >= theirs * ratio) continue;
        const c = follows(tm, tn, s, e);
        if (c !== null && c >= minCorr) { dropped++; return false; }
      }
      return true;
    }));
  }
  return { words: out, dropped };
}
