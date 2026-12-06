// Replays a recorded session's chunks through the merge, without browsers or speech models, and scores the lines
// against what was really said. For tuning how many mics in one room become one transcript.
//
//   node --experimental-strip-types scripts/audio-replay.ts <data dir> <session id> <script.json> [--text]
//
// <data dir> is a librarian data folder from a real run (web/e2e/table-real.mjs prints it); it is copied first, never
// changed. The score: live lines (merged chunk by chunk, in the order the chunks arrived) and final lines.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.ts';
import { all, run } from '../src/core/db.ts';
import { engine } from '../src/features/audio/engine.ts';
import { SPLICE, setSplice, VOTE } from '../src/features/audio/merge.ts';
import { VOICE } from '../src/features/audio/voices.ts';
// VOICE_JSON='{"min":0.55}' to try other voice thresholds.
if (process.env.VOICE_JSON) Object.assign(VOICE, JSON.parse(process.env.VOICE_JSON));

// VOTE=floor,power,heard(0/1) to try other weights.
// SPLICE=0 for the older grouping by words; SPLICE_JSON='{"active":0.7}' to try other splicer settings.
if (process.env.SPLICE === '0') setSplice(false);
if (process.env.SPLICE_JSON) Object.assign(SPLICE, JSON.parse(process.env.SPLICE_JSON));
if (process.env.VOTE) { const [f, p, h] = process.env.VOTE.split(','); VOTE.floor = Number(f); VOTE.power = Number(p); VOTE.heard = h !== '0'; }

const [dataIn, sid, scriptFile] = process.argv.slice(2);
const showText = process.argv.includes('--text');
if (!dataIn || !sid || !scriptFile) { console.error('usage: audio-replay.ts <data dir> <session id> <script.json> [--text]'); process.exit(2); }
const script = JSON.parse(fs.readFileSync(scriptFile, 'utf8'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-replay-'));
const data = path.join(tmp, 'data');
fs.mkdirSync(data);
for (const f of ['librarian.db', 'librarian.db-wal']) if (fs.existsSync(path.join(dataIn, f))) fs.copyFileSync(path.join(dataIn, f), path.join(data, f));
const made = createApp({ noScheduler: true, dbFile: path.join(data, 'librarian.db'), dataDir: data, vaultsDir: path.join(tmp, 'vaults'), env: { ALX_AUDIO_SETTLE_MAX_MS: process.env.SETTLE ?? '10000', ALX_AUDIO_MERGE_MS: '0', ALX_AUDIO_FINAL_WAIT_MS: '0', ALX_AUDIO_REFINE_DELAY_MS: '3600000' } });
const db = made.deps.db;
const eng: any = engine(made.deps);
// VOICES=off: as if voice profiles were off (prints kept, not used).
if (process.env.VOICES === 'off') for (const w of all<any>(db, 'SELECT id, settings FROM worlds')) run(db, 'UPDATE worlds SET settings = ? WHERE id = ?', JSON.stringify({ ...JSON.parse(w.settings || '{}'), transcriptVoices: 'off' }), w.id);

// Live: chunks in the order they arrived, each merged as it came in.
run(db, 'DELETE FROM audio_lines WHERE session_id = ?', sid);
run(db, 'DELETE FROM audio_final WHERE session_id = ?', sid);
run(db, 'DELETE FROM audio_session_voices WHERE session_id = ?', sid);
// Each chunk counts as arrived only when its turn comes (the others are set aside as 'replay'); the one before it in
// arrival order was still being transcribed meanwhile ('awaiting'), as the server saw them live.
const chunks = all<any>(db, "SELECT id, start_ms, end_ms, status FROM audio_chunks WHERE session_id = ? AND status = 'done' ORDER BY created_at, start_ms", sid);
run(db, "UPDATE audio_chunks SET status = 'replay' WHERE session_id = ? AND status = 'done'", sid);
chunks.forEach((c, i) => {
  run(db, "UPDATE audio_chunks SET status = 'awaiting' WHERE id = ?", c.id);
  // Words come in for the chunk before this one (devices take about a chunk's time to transcribe).
  const prev = chunks.slice(Math.max(0, i - 2), i);
  for (const p of prev) run(db, "UPDATE audio_chunks SET status = 'done' WHERE id = ?", p.id);
  for (const p of prev) eng.merge(sid, p.start_ms, p.end_ms);
});
for (const c of chunks.slice(-2)) { run(db, "UPDATE audio_chunks SET status = 'done' WHERE id = ?", c.id); eng.merge(sid, c.start_ms, c.end_ms); }
const live = all<any>(db, 'SELECT * FROM audio_lines WHERE session_id = ? ORDER BY start_ms', sid);
await eng.finalize(sid);
const fin = all<any>(db, 'SELECT * FROM audio_lines WHERE session_id = ? ORDER BY start_ms', sid);
// What each mic's speech model wrote, whole session: a line no mic wrote cannot be the merge's fault.
const rawText = new Map<string, string[]>();
for (const c of all<any>(db, "SELECT mic_id, words FROM audio_chunks WHERE session_id = ? ORDER BY start_ms", sid)) rawText.set(c.mic_id, [...(rawText.get(c.mic_id) ?? []), ...JSON.parse(c.words || '[]').map((w: any) => String(w[0]))]);
const rawWords = [...rawText.values()].map((ws) => words(ws.join(' ')));
const users = new Map(all<any>(db, 'SELECT id, username FROM accounts').map((a) => [a.id, a.username]));
// A line nobody is credited with (the table) counts as the GM's, unless STRICT_WHO=1 (voice profiles should name the GM).
// "Voice N" lines count as whoever said most of the script lines they carry (the score sets voiceMap).
let voiceMap = new Map<string, string>();
const who = (l: any) => String(users.get(l.speaker_account) ?? voiceMap.get(l.speaker_label) ?? (/^Voice \d/.test(l.speaker_label) ? l.speaker_label : process.env.STRICT_WHO === '1' ? 'table' : 'gm'));

console.log(JSON.stringify({ chunks: chunks.length, live: score(live), final: score(fin) }));
if (showText) for (const [k, ls] of [['live', live], ['final', fin]] as const) { console.log(`-- ${k}`); for (const l of ls) console.log(`${(l.start_ms / 1000).toFixed(1)}-${(l.end_ms / 1000).toFixed(1)} [${who(l)}] ${l.text}`); }
made.deps.db.close?.();
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(0);

function words(s: string) { return s.toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/).filter(Boolean); }
function dist(a: string[], b: string[]) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
/**
 * Each script line against the transcript line(s) at its time: word errors of the best stretch, whether the speaker
 * is right, and how many transcript lines carry it (more than one: the line came in twice).
 */
function score(lines: any[]) {
  const ls = lines.map((l) => ({ ...l, w: words(l.text) }));
  voiceMap = new Map();
  const votes = new Map<string, Map<string, number>>();
  for (const s of script.lines) {
    const t = words(s.text);
    for (const l of ls) if (/^Voice \d/.test(l.speaker_label) && !l.speaker_account) {
      const hit = l.w.filter((x: string) => t.includes(x)).length;
      if (hit < 2) continue;
      const m = votes.get(l.speaker_label) ?? new Map<string, number>();
      m.set(s.who, (m.get(s.who) ?? 0) + hit);
      votes.set(l.speaker_label, m);
    }
  }
  const speakerOf0: Record<string, string> = { gm: 'gm', p1: 'jess', p2: 'tom', p3: 'ana' };
  for (const [lab, m] of votes) voiceMap.set(lab, speakerOf0[[...m].sort((a, b) => b[1] - a[1])[0][0]]);
  const allw = ls.flatMap((l) => l.w);
  let err = 0, total = 0, twice = 0, missing = 0, rightSpeaker = 0, lost = 0;
  const NAMES = ['Anselm', 'Saltmarsh', 'Odda Brightwater', 'Thessaly Vane', 'Gloomwood', 'Aldermere', 'Kethra', 'Sea Ghost', 'Ulric', 'Whispering Crypt'];
  const names = { hit: 0, of: 0 };
  const speakerOf: Record<string, string> = { gm: 'gm', p1: 'jess', p2: 'tom', p3: 'ana' };
  for (const s of script.lines) {
    const t = words(s.text);
    total += t.length;
    let best = t.length;
    for (let i = 0; i < allw.length; i++) for (let n = Math.max(1, t.length - 3); n <= t.length + 3 && i + n <= allw.length; n++) best = Math.min(best, dist(t, allw.slice(i, i + n)));
    err += best;
    if (best / t.length > 0.6) {
      missing++;
      // Some mic did write it: the merge lost it.
      if (rawWords.some((rw) => { for (let i = 0; i < rw.length; i++) for (let n = Math.max(1, t.length - 3); n <= t.length + 3 && i + n <= rw.length; n++) if (dist(t, rw.slice(i, i + n)) / t.length <= 0.6) return true; return false; })) lost++;
    }
    // Lines that carry this script line: they share at least 40% of its longer words.
    const long = t.filter((x) => x.length > 3);
    const at = ls.filter((l) => long.filter((x) => l.w.includes(x)).length >= Math.max(2, Math.ceil(long.length * 0.4)));
    if (at.length > 1) twice++;
    const main = at.sort((a, b) => b.w.filter((x: string) => t.includes(x)).length - a.w.filter((x: string) => t.includes(x)).length)[0];
    if (main && who(main) === speakerOf[s.who]) rightSpeaker++;
    for (const nm of NAMES.filter((x) => s.text.includes(x))) { names.of++; if (allw.join(' ').includes(nm.toLowerCase())) names.hit++; }
  }
  const spoken = script.lines.reduce((n: number, s: any) => n + words(s.text).length, 0);
  // Word by word: line the transcript's words (each with its line's speaker) up with the script's, then count words
  // put under the wrong person and words that came in twice (an extra copy of a nearby script word).
  const S = script.lines.flatMap((x: any) => words(x.text).map((w) => ({ w, who: speakerOf[x.who] })));
  const T = [...ls].sort((a, b) => a.start_ms - b.start_ms).flatMap((l) => l.w.map((w: string) => ({ w, who: who(l) })));
  const eq = (a: string, b: string) => a === b || (a.length >= 4 && b.length >= 4 && dist([...a], [...b]) <= 1);
  const D = Array.from({ length: S.length + 1 }, () => new Array(T.length + 1).fill(0));
  for (let i = 0; i <= S.length; i++) D[i][0] = -i;
  for (let j = 0; j <= T.length; j++) D[0][j] = -j;
  for (let i = 1; i <= S.length; i++) for (let j = 1; j <= T.length; j++) D[i][j] = Math.max(D[i - 1][j - 1] + (eq(S[i - 1].w, T[j - 1].w) ? 2 : -1), D[i - 1][j] - 1, D[i][j - 1] - 1);
  let i = S.length, j = T.length, matched = 0, wrongWho = 0, dupW = 0;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && D[i][j] === D[i - 1][j - 1] + (eq(S[i - 1].w, T[j - 1].w) ? 2 : -1)) { if (eq(S[i - 1].w, T[j - 1].w)) { matched++; if (S[i - 1].who !== T[j - 1].who) wrongWho++; } i--; j--; }
    else if (j > 0 && (i === 0 || D[i][j] === D[i][j - 1] - 1)) { if (T[j - 1].w.length > 2 && S.slice(Math.max(0, i - 10), i + 10).some((x: any) => eq(x.w, T[j - 1].w))) dupW++; j--; }
    else i--;
  }
  const n = script.lines.length;
  return { logicWords: Math.round(((wrongWho + dupW) / S.length) * 1000) / 10, wrongWho, dupW, logic: Math.round(((twice + lost + (n - missing - rightSpeaker)) / n) * 1000) / 10, lost, lines: lines.length, wer: Math.round((err / total) * 1000) / 10, names: `${names.hit}/${names.of}`, missing, twice, speaker: `${rightSpeaker}/${script.lines.length}`, extra: allw.length - spoken };
}
