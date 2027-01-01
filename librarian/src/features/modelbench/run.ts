// Runs a model test: copy the database, give each set of models its own copy in its own process (worker.ts), collect the
// answers, delete the copies. The real database is only read here, so there is nothing to put back afterwards.
import { fork, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import * as sqlite from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { all, type DB } from '../../core/db.ts';
import type { BenchSpec, CandidateResult, WorkerJob, WorkerSays } from './types.ts';

export interface RunOptions {
  db: DB;
  /** Where the copies go while the test runs. Emptied afterwards. */
  tmpDir: string;
  /** The installed addons, copied too so the assistants have the same tools. */
  addonsDir?: string | null;
  env?: Record<string, string | undefined>;
  signal?: AbortSignal;
  onProgress?: (results: CandidateResult[]) => void;
  questionMs?: number;
  loadMs?: number;
}

const WORKER = fileURLToPath(new URL('./worker.ts', import.meta.url));
const jobsNow = (db: DB) => JSON.stringify(all(db, 'SELECT * FROM models_jobs ORDER BY job'));

/** A whole copy of the database as it is this moment, without stopping the server. */
async function snapshot(db: DB, file: string) {
  const backup = (sqlite as any).backup as undefined | ((db: DB, file: string) => Promise<number>);
  if (backup) await backup(db, file);
  else db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`); // Node before 22.16
}

function dbSize(db: DB): number {
  const n = (p: string) => Number(Object.values(db.prepare(`PRAGMA ${p}`).get() as Record<string, number>)[0]);
  return n('page_count') * n('page_size');
}

function runOne(job: WorkerJob, o: RunOptions, onSay: (m: WorkerSays) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    // Nothing here may point back at the real server's files.
    const env: Record<string, string | undefined> = { ...(o.env ?? process.env), ALX_DATA_DIR: job.dataDir, ALX_ADDONS_DIR: path.join(job.dataDir, 'addons'), ALX_RATE_LIMIT: '0' };
    for (const k of ['ALX_DB', 'ALX_VAULTS_DIR', 'ALX_BUNDLED_ADDONS_DIR', 'ALX_WEB_DIR', 'NODE_OPTIONS', 'NODE_TEST_CONTEXT']) delete env[k];
    const child: ChildProcess = fork(WORKER, [], { env: env as NodeJS.ProcessEnv, execArgv: ['--experimental-strip-types', '--disable-warning=ExperimentalWarning'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    let done = false;
    let failed: string | null = null;
    let tail = '';
    child.stderr?.on('data', (b) => { tail = (tail + String(b)).slice(-600); });
    const stop = () => { child.kill('SIGKILL'); };
    o.signal?.addEventListener('abort', stop, { once: true });
    child.on('message', (m) => { const s = m as WorkerSays; if (s.kind === 'done') done = true; else if (s.kind === 'failed') failed = s.error; else onSay(s); });
    child.on('error', (e) => { failed = e.message; });
    child.on('close', () => {
      o.signal?.removeEventListener('abort', stop);
      if (o.signal?.aborted) reject(o.signal.reason instanceof Error ? o.signal.reason : new Error('Stopped'));
      else if (!done) reject(new Error(failed ?? `The test server stopped early. ${tail.trim().split('\n').at(-1) ?? ''}`.trim()));
      else resolve();
    });
    if (o.signal?.aborted) return stop();
    child.send(job);
  });
}

/** Ask every question of every set of models. Throws when it was stopped or broke; what was collected went to onProgress. */
export async function runBench(spec: BenchSpec & { worldId: string }, o: RunOptions): Promise<{ results: CandidateResult[]; settingsUnchanged: boolean }> {
  const before = jobsNow(o.db);
  const results: CandidateResult[] = [];
  fs.rmSync(o.tmpDir, { recursive: true, force: true });
  fs.mkdirSync(o.tmpDir, { recursive: true, mode: 0o700 });
  try {
    const free = fs.statfsSync(o.tmpDir);
    const need = dbSize(o.db) * 3;
    if (Number(free.bavail) * Number(free.bsize) < need) throw new Error(`Not enough free disk space for the copies (${Math.ceil(need / 1e6)} MB needed)`);
    // Every set of models starts from the same moment, and never sees what the one before it left behind.
    const first = path.join(o.tmpDir, 'snapshot.db');
    await snapshot(o.db, first);
    for (const [i, candidate] of spec.candidates.entries()) {
      o.signal?.throwIfAborted();
      const dataDir = path.join(o.tmpDir, String(i));
      fs.mkdirSync(dataDir, { mode: 0o700 });
      const dbFile = path.join(dataDir, 'librarian.db');
      await fs.promises.copyFile(first, dbFile);
      if (o.addonsDir && fs.existsSync(o.addonsDir)) await fs.promises.cp(o.addonsDir, path.join(dataDir, 'addons'), { recursive: true });
      const r: CandidateResult = { label: candidate.label, models: { gm: '', player: '' }, ready: { gm: null, player: null }, answers: [] };
      results.push(r);
      o.onProgress?.(results);
      await runOne({ dbFile, dataDir, worldId: spec.worldId, gmAccountId: spec.gmAccountId, playerAccountId: spec.playerAccountId, candidate, questions: spec.questions, questionMs: o.questionMs ?? 5 * 60_000, loadMs: o.loadMs ?? 10 * 60_000 }, o, (m) => {
        if (m.kind === 'models') r.models = m.models;
        else if (m.kind === 'ready') r.ready[m.who] = m.ready;
        else if (m.kind === 'answer') r.answers.push(m.answer);
        o.onProgress?.(results);
      });
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
    return { results, settingsUnchanged: jobsNow(o.db) === before };
  } finally {
    fs.rmSync(o.tmpDir, { recursive: true, force: true });
  }
}
