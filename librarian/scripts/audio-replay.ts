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

// Live: chunks in the order they arrived, each merged as it came in.
run(db, 'DELETE FROM audio_lines WHERE session_id = ?', sid);
run(db, 'DELETE FROM audio_final WHERE session_id = ?', sid);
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
const users = new Map(all<any>(db, 'SELECT id, username FROM accounts').map((a) => [a.id, a.username]));
const who = (l: any) => String(users.get(l.speaker_account) ?? 'gm');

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
  const allw = ls.flatMap((l) => l.w);
  let err = 0, total = 0, twice = 0, missing = 0, rightSpeaker = 0;
  const NAMES = ['Anselm', 'Saltmarsh', 'Odda Brightwater', 'Thessaly Vane', 'Gloomwood', 'Aldermere', 'Kethra', 'Sea Ghost', 'Ulric', 'Whispering Crypt'];
  const names = { hit: 0, of: 0 };
  const speakerOf: Record<string, string> = { gm: 'gm', p1: 'jess', p2: 'tom' };
  for (const s of script.lines) {
    const t = words(s.text);
    total += t.length;
    let best = t.length;
    for (let i = 0; i < allw.length; i++) for (let n = Math.max(1, t.length - 3); n <= t.length + 3 && i + n <= allw.length; n++) best = Math.min(best, dist(t, allw.slice(i, i + n)));
    err += best;
    if (best / t.length > 0.6) missing++;
    // Lines that carry this script line: they share at least 40% of its longer words.
    const long = t.filter((x) => x.length > 3);
    const at = ls.filter((l) => long.filter((x) => l.w.includes(x)).length >= Math.max(2, Math.ceil(long.length * 0.4)));
    if (at.length > 1) twice++;
    const main = at.sort((a, b) => b.w.filter((x: string) => t.includes(x)).length - a.w.filter((x: string) => t.includes(x)).length)[0];
    if (main && who(main) === speakerOf[s.who]) rightSpeaker++;
    for (const nm of NAMES.filter((x) => s.text.includes(x))) { names.of++; if (allw.join(' ').includes(nm.toLowerCase())) names.hit++; }
  }
  const spoken = script.lines.reduce((n: number, s: any) => n + words(s.text).length, 0);
  return { lines: lines.length, wer: Math.round((err / total) * 1000) / 10, names: `${names.hit}/${names.of}`, missing, twice, speaker: `${rightSpeaker}/${script.lines.length}`, extra: allw.length - spoken };
}
