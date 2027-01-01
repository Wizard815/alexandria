// The same test from a shell, for a server that does not have the page yet or to keep the result as a file. The database
// is opened read-only, so this cannot write to it at all.
//
//   node --experimental-strip-types src/features/modelbench/cli.ts --data /data --world my-world --suggest > questions.json
//   node --experimental-strip-types src/features/modelbench/cli.ts --data /data --world my-world --spec test.json --out result.json [--tmp /tmp/bench]
//
// test.json: { "candidates": [{ "label": "As now", "gm": null, "player": null }, { "label": "New", "gm": { "providerId": "...", "model": "..." }, "player": null }], "questions": [...] }
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { one } from '../../core/db.ts';
import { suggestQuestions } from './questions.ts';
import { runBench } from './run.ts';

const { values: a } = parseArgs({ options: { data: { type: 'string' }, world: { type: 'string' }, spec: { type: 'string' }, out: { type: 'string' }, tmp: { type: 'string' }, suggest: { type: 'boolean' } } });
if (!a.data || !a.world || (!a.suggest && !a.spec)) { console.error('Needs --data, --world and --spec (or --suggest). See the top of this file.'); process.exit(2); }
const db = new DatabaseSync(path.join(a.data, 'librarian.db'), { readOnly: true });
const world = one<{ id: string }>(db, 'SELECT id FROM worlds WHERE id = ? OR slug = ?', a.world, a.world);
if (!world) { console.error('No such world'); process.exit(2); }
if (a.suggest) { console.log(JSON.stringify(suggestQuestions(db, world.id), null, 2)); process.exit(0); }

const member = (role: string) => one<{ account_id: string }>(db, 'SELECT account_id FROM members WHERE world_id = ? AND role = ? ORDER BY account_id', world.id, role)?.account_id ?? null;
const live = () => !!one(db, `SELECT 1 FROM sessionchat_sessions WHERE ended_at IS NULL AND started_at > ?`, new Date(Date.now() - 864e5).toISOString()) || !!one(db, `SELECT 1 FROM audio_sessions WHERE stopped_at IS NULL AND started_at > ?`, new Date(Date.now() - 864e5).toISOString());
if (live()) { console.error('A session is running. Test models after it.'); process.exit(3); }
const stop = new AbortController();
const watch = setInterval(() => { if (live()) stop.abort(new Error('A session started, so the test stopped')); }, 3000);
for (const s of ['SIGINT', 'SIGTERM'] as const) process.once(s, () => stop.abort(new Error('Stopped')));
const spec = JSON.parse(fs.readFileSync(a.spec!, 'utf8'));
const save = (x: unknown) => { if (a.out) fs.writeFileSync(a.out, JSON.stringify(x, null, 2)); };
let said = 0;
try {
  const r = await runBench({ world: a.world, worldId: world.id, gmAccountId: spec.gmAccountId ?? member('gm'), playerAccountId: spec.playerAccountId ?? member('player'), candidates: spec.candidates, questions: spec.questions }, {
    db, tmpDir: path.join(a.tmp ?? os.tmpdir(), `alx-modelbench-${process.pid}`), addonsDir: path.join(a.data, 'addons'), signal: stop.signal,
    onProgress: (results) => {
      save({ questions: spec.questions, results });
      const n = results.reduce((t, c) => t + c.answers.length, 0);
      if (n > said) { said = n; const c = results.at(-1)!; const x = c.answers.at(-1)!; console.error(`${c.label} ${x.question + 1}/${spec.questions.length}: ${x.grade}, ${(x.totalMs / 1000).toFixed(1)} s`); }
    },
  });
  save({ questions: spec.questions, ...r });
  if (!a.out) console.log(JSON.stringify(r, null, 2));
} finally { clearInterval(watch); }
