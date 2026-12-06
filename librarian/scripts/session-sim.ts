// How many model calls a recorded session makes, per feature and per hour, with no real model (a counting fake)
// and a simulated clock: lines arrive at a steady pace and the background passes run on their real intervals
// (session summary 30 s, rules check 20 s, Minerva live suggestions 30 s). Prints calls, input and output size.
//   node --experimental-strip-types scripts/session-sim.ts --db <librarian.db> [--hours 3] [--lines-per-min 15]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const argv = process.argv.slice(2);
const arg = (n: string, d: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const SRC = arg('db', '');
if (!SRC) { console.error('--db <librarian.db> is required'); process.exit(2); }
const HOURS = Number(arg('hours', '3'));
const PER_MIN = Number(arg('lines-per-min', '15'));

// ---- a clock the run moves forward ----------------------------------------------------------------------------------
const T0 = Date.UTC(2026, 11, 1, 23, 0, 0);
let simMs = 0;
const RealDate = Date;
class SimDate extends RealDate {
  constructor(...a: any[]) { if (a.length) super(...(a as [any])); else super(T0 + simMs); }
  static now() { return T0 + simMs; }
}
(globalThis as any).Date = SimDate;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-sim-'));
const dbFile = path.join(dir, 'librarian.db');
{ const s = new DatabaseSync(SRC); s.exec(`VACUUM INTO '${dbFile.replace(/'/g, "''")}'`); s.close(); }

// ---- the fake model: answers each feature plausibly, counts what it was sent ----------------------------------------
type Seen = { feature: string; inChars: number; outChars: number };
const seen: Seen[] = [];
const featureOf = (sys: string) =>
  /running summary of a tabletop RPG game session/.test(sys) ? (/for the players/.test(sys) ? 'session summary (players)' : 'session summary (GM)')
    : /check how a tabletop RPG table used one rule/.test(sys) ? 'rules check'
      : /suggestions drafted from the last minutes/.test(sys) ? 'live suggestions filter'
        : 'other';
const fake = (async (_u: any, init?: any) => {
  const b = JSON.parse(init?.body ?? '{}');
  const sys = String(b.messages?.[0]?.content ?? '');
  const f = featureOf(sys);
  const inChars = (b.messages ?? []).reduce((n: number, m: any) => n + String(m.content ?? '').length, 0);
  const content = f.startsWith('session summary') ? `**So far**:\n${'- something happened at the table\n'.repeat(12)}**Right now**: the party is talking.\n**Open threads**:\n- a letter to read`
    : f === 'rules check' ? '{"ok": true}'
      : f === 'live suggestions filter' ? '{"keep": [0]}'
        : 'ok';
  seen.push({ feature: f, inChars, outChars: content.length });
  return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }], usage: { prompt_tokens: Math.round(inChars / 4), completion_tokens: Math.round(content.length / 4) } }), { headers: { 'Content-Type': 'application/json' } });
}) as typeof fetch;

const { createApp } = await import('../src/app.ts');
const { one, run } = await import('../src/core/db.ts');
const made = createApp({ dbFile, dataDir: dir, noScheduler: true, fetch: fake, env: { ALX_RATE_LIMIT: '0', ALX_BIBLE: 'off', ALX_SEARCH: 'off' } });
const d: any = made.deps;
const { setJobResolver } = await import('../src/core/ai.ts');
setJobResolver((_d, job) => (['chat', 'audit'].includes(job) ? { baseUrl: 'http://fake/v1', model: 'fake', enabled: true } as any : null));
const { updateBoth } = await import('../src/features/audio/summary.ts');
const { rulesPass } = await import('../src/features/audio/rulescheck.ts');
const { suggestionPass } = await import('../src/features/minerva/live.ts');
const { setEnabled } = await import('../src/features/minerva/store.ts');

const W = String(one<any>(d.db, 'SELECT world_id FROM pages GROUP BY world_id ORDER BY count(*) DESC LIMIT 1').world_id);
setEnabled(d.db, W, true);
const SID = 'sim_session';
run(d.db, 'INSERT INTO audio_sessions (id, world_id, name, started_at, started_by, stopped_at) VALUES (?, ?, ?, ?, NULL, NULL)', SID, W, 'Simulated night', new Date().toISOString());

// Lines like a table's: play, rules words (spells, conditions, actions) about one line in six, table talk.
const SAID = [
  'I cast Fireball at the group by the door.', 'He is prone now, I get advantage right?', 'I take the Dash action and run for the stairs.',
  'Can I cast Shield as a reaction?', 'I drink a potion and cast Cure Wounds on Tobin.', 'The ogre grapples you, you are grappled.',
  'I use Disengage and back off.', 'Bless on the three of us, concentration.', 'I want to Hide behind the crates.', 'I cast Counterspell!',
];
const PLAY = [
  'We go to the inn by the river and ask about the cloaked woman.', 'The guard looks nervous, I want to roll insight.', 'I pay him five gold for the name.',
  'We promised the steward we would come back tonight.', 'Who is the man with the red sigil ring?', 'I search the room for anything hidden.',
  'The letter is sealed with wax, can I open it carefully?', 'We take the map and head north along the road.', 'I ask the innkeeper about Valek.',
  'My character does not trust the captain.', 'Is there a back door?', 'The thugs flee out the back, we chase them.',
];
const TALK = ['Pizza is here, someone get the door.', 'Wait, whose turn is it?', 'Hang on, I need a drink.', 'That was a natural twenty!'];
const SPEAKERS = ['Game Master', 'Mara', 'Tobin', 'Ilsa', 'Rook'];
let n = 0;
const addLine = () => {
  const r = n % 12;
  const text = r === 0 || r === 6 ? SAID[(n / 6) % SAID.length | 0] : r === 11 ? TALK[n % TALK.length] : PLAY[n % PLAY.length];
  const who = SPEAKERS[n % SPEAKERS.length];
  run(d.db, 'INSERT INTO audio_lines (id, session_id, world_id, start_ms, end_ms, speaker_account, speaker_label, text, words, sources, audience, updated_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)',
    `sim_${n}`, SID, W, simMs, simMs + 3000, who, `${text} (${n})`, '[]', '[]', n % 9 === 0 ? 'gm' : 'players', new Date().toISOString());
  n++;
};

const STEP = 1000;
const end = HOURS * 3600_000;
const every = (ms: number) => simMs % ms === 0;
let lineDebt = 0;
for (simMs = STEP; simMs <= end; simMs += STEP) {
  lineDebt += PER_MIN / 60;
  while (lineDebt >= 1) { addLine(); lineDebt--; }
  if (every(30_000)) await updateBoth(d, W, SID);
  if (every(20_000)) await rulesPass(d, W, SID);
  if (every(30_000)) await suggestionPass(d, W);
}

const by = new Map<string, Seen[]>();
for (const s of seen) by.set(s.feature, [...(by.get(s.feature) ?? []), s]);
console.log(`${HOURS} h simulated, ${n} lines (${PER_MIN}/min)`);
console.log('feature                       calls  per hour  avg in chars  avg out chars');
for (const [f, xs] of by) {
  const avg = (k: 'inChars' | 'outChars') => Math.round(xs.reduce((a, x) => a + x[k], 0) / xs.length);
  console.log(`${f.padEnd(28)} ${String(xs.length).padStart(6)} ${(xs.length / HOURS).toFixed(1).padStart(9)} ${String(avg('inChars')).padStart(13)} ${String(avg('outChars')).padStart(14)}`);
}
fs.rmSync(dir, { recursive: true, force: true });
process.exit(0);
