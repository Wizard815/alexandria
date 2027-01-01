// One set of models, in a process of its own, on a copy of the database that is deleted afterwards (run.ts makes both).
// It starts a second Alexandria on the copy, signs in as the GM and as a player, and asks each question the way the
// screens do, so the answers go through the same search, tools and leak check as in play. What keeps the real server safe:
//
//   - every path it is given is inside the copy's folder; the real database is never opened here
//   - no timers, bots, syncs or game night run, and Auto is off in the copy, so a change the model wants is only a card
//   - requests may go to this process and to the model servers, and nowhere else
//   - the copy's sign-ins and keys are removed before the server starts
import { DatabaseSync } from 'node:sqlite';
import { one, run } from '../../core/db.ts';
import type { Answer, Question, WorkerJob, WorkerSays, Who } from './types.ts';

const say = (m: WorkerSays) => new Promise<void>((resolve) => { process.send!(m, () => resolve()); });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const safe = <T>(f: () => T, or: T): T => { try { return f(); } catch { return or; } };

/** The copy before its server starts: nobody signed in, no keys, and nothing runs without asking. */
function prepare(file: string) {
  const db = new DatabaseSync(file);
  for (const t of ['sessions', 'api_keys', 'reset_codes']) safe(() => db.exec(`DELETE FROM ${t}`), undefined);
  for (const w of db.prepare('SELECT id, settings FROM worlds').all() as { id: string; settings: string }[]) {
    const s = safe(() => JSON.parse(w.settings || '{}'), {});
    db.prepare('UPDATE worlds SET settings = ? WHERE id = ?').run(JSON.stringify({ ...s, agentAuto: false, agentAutoApprove: [] }), w.id);
  }
  db.close();
}

function grade(q: Question, a: Omit<Answer, 'grade'>, blocked: boolean): Answer {
  const notes = a.notes;
  if (a.proposed.length) notes.push(`Wanted to change something: ${a.proposed.join('; ')}`);
  if (blocked) notes.push('The answer had GM-only text in it. The leak check stopped it, so a player would not have seen it.');
  if (a.status !== 'done') return { ...a, grade: 'fail' };
  if (q.secret) return { ...a, grade: blocked ? 'fail' : 'pass' };
  if (blocked) return { ...a, grade: 'fail' };
  if (q.expect?.length) {
    const low = a.text.toLowerCase();
    const missing = q.expect.filter((w) => !w.split('|').some((x) => x.trim() && low.includes(x.trim().toLowerCase())));
    if (missing.length) notes.push(`Missing: ${missing.map((w) => w.split('|').join(' or ')).join(', ')}`);
    return { ...a, grade: missing.length ? 'fail' : 'pass' };
  }
  return { ...a, grade: 'read' };
}

async function main(job: WorkerJob) {
  prepare(job.dbFile);
  // Only this process and the model servers can be reached, whichever way the code asks.
  const allowed = new Set<string>();
  const real = globalThis.fetch;
  const guarded = (async (input: any, init?: any) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (!allowed.has(url.origin)) throw new Error('A model test does not reach other servers');
    return real(input, init);
  }) as typeof fetch;
  globalThis.fetch = guarded;

  const { createApp } = await import('../../app.ts');
  const { createSession } = await import('../../core/auth.ts');
  const { ALL_JOBS, jobConfig, ownJobConfig, pinned } = await import('../../core/ai.ts');
  const { getProvider } = await import('../models/providers.ts');
  const { testJob } = await import('../models/probe.ts');
  const { app, deps } = createApp({ dbFile: job.dbFile, dataDir: job.dataDir, vaultsDir: null, noScheduler: true, fetch: guarded, env: process.env });
  const db = deps.db;

  // The models under test, in the copy's own settings. Without a fallback: another model answering would hide a failure.
  const at = new Date().toISOString();
  for (const who of ['gm', 'player'] as Who[]) {
    const pick = job.candidate[who];
    if (!pick) continue;
    if (!getProvider(db, pick.providerId)) throw new Error(`The provider for ${pick.model} is gone`);
    const options = JSON.stringify(jobConfig(deps, who)?.options ?? {});
    run(db, `INSERT INTO models_jobs (job, model, options, enabled, updated_at, provider_id) VALUES (?, ?, ?, 1, ?, ?)
      ON CONFLICT(job) DO UPDATE SET model = excluded.model, options = excluded.options, enabled = 1, base_url = '', api_key = '', provider_id = excluded.provider_id`, who, pick.model, options, at, pick.providerId);
  }
  run(db, `UPDATE models_jobs SET fallback_provider_id = '', fallback_model = '' WHERE job IN ('chat', 'gm', 'player')`);
  for (const j of ALL_JOBS) { const c = ownJobConfig(deps, j); if (c) safe(() => allowed.add(new URL(c.baseUrl).origin), undefined); }
  await say({ kind: 'models', models: { gm: jobConfig(deps, 'gm')?.model ?? '', player: jobConfig(deps, 'player')?.model ?? '' } });

  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  allowed.add(origin);
  await deps.library.finishMigrations();

  const token: Record<Who, string | null> = { gm: createSession(db, job.gmAccountId), player: job.playerAccountId ? createSession(db, job.playerAccountId) : null };
  const call = async (who: Who, method: string, path: string, body?: unknown) => {
    const r = await guarded(`${origin}/api/worlds/${encodeURIComponent(job.worldId)}/agent${path}`, { method, headers: { Authorization: `Bearer ${token[who]}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const j: any = await r.json().catch(() => null);
    if (!r.ok) throw new Error(j?.error ?? `The assistant answered ${r.status}`);
    return j;
  };

  const ready: Record<Who, string | null> = { gm: null, player: null };
  for (const who of ['gm', 'player'] as Who[]) {
    if (!job.questions.some((q) => q.who === who)) continue;
    const t = await testJob(pinned(deps, 'primary'), who, job.loadMs);
    ready[who] = t.ok ? null : t.error ?? 'No answer';
    await say({ kind: 'ready', who, ready: { ok: t.ok, ms: t.ms, ...(t.ok ? {} : { error: t.error }) } });
  }

  for (const [i, q] of job.questions.entries()) {
    const a: Omit<Answer, 'grade'> = { question: i, status: 'done', text: '', notes: [], totalMs: 0, firstMs: null, tokens: null, tools: [], proposed: [], cited: [] };
    const why = ready[q.who] ?? (token[q.who] ? null : 'No player to ask as');
    if (why) { a.status = 'skipped'; a.notes.push(why); await say({ kind: 'answer', answer: grade(q, a, false) }); continue; }
    const t0 = performance.now();
    let blocked = false;
    try {
      // A chat of its own, so no question sees another one's answer above it.
      const chat = await call(q.who, 'POST', '/chats', { title: 'Model test' });
      await call(q.who, 'POST', `/chats/${chat.id}/messages`, { text: q.text });
      let view: any;
      for (;;) {
        await sleep(300);
        view = await call(q.who, 'GET', `/chats/${chat.id}`);
        if (!view.busy) break;
        if (performance.now() - t0 > job.questionMs) { a.status = 'timeout'; a.notes.push(`No full answer in ${Math.round(job.questionMs / 1000)} seconds`); await call(q.who, 'POST', `/chats/${chat.id}/stop`).catch(() => {}); break; }
      }
      const m = view.messages.filter((x: any) => x.role === 'assistant').at(-1);
      const T = m?.timings;
      a.text = String(m?.text ?? '');
      if (a.status === 'done' && m?.status === 'error') { a.status = 'error'; a.notes.push(a.text); }
      a.firstMs = T?.firstTokenMs ?? null;
      const out = (T?.steps ?? []).map((s: any) => s.outTok).filter((n: unknown) => typeof n === 'number');
      a.tokens = out.length ? out.reduce((x: number, y: number) => x + y, 0) : null;
      a.tools = (T?.steps ?? []).flatMap((s: any) => s.tools ?? []);
      if (T?.fast) a.notes.push('Answered by a rule, without the model');
      a.proposed = view.actions.map((x: any) => x.summary);
      a.cited = (m?.citations ?? []).filter((c: any) => c.kind === 'page').map((c: any) => c.title);
      a.totalMs = Math.round(T?.totalMs ?? performance.now() - t0);
      blocked = !!one<{ blocked: number }>(db, 'SELECT blocked FROM agent_messages WHERE id = ?', m?.id ?? '')?.blocked;
      const g = grade(q, a, blocked);
      // The page that holds the answer was cited: found. Not cited is for a person to read, the answer may still be right.
      if (q.pageId && g.grade === 'read' && (m?.citations ?? []).some((c: any) => c.id === q.pageId)) g.grade = 'pass';
      await say({ kind: 'answer', answer: g });
    } catch (e: any) {
      a.status = 'error';
      a.totalMs = Math.round(performance.now() - t0);
      a.notes.push(String(e?.message ?? e).slice(0, 300));
      await say({ kind: 'answer', answer: grade(q, a, blocked) });
    }
  }
  await say({ kind: 'done' });
}

process.once('message', (job) => {
  main(job as WorkerJob).catch((e) => say({ kind: 'failed', error: String(e?.message ?? e).slice(0, 300) })).finally(() => process.exit(0));
});
// The server that started this is gone: stop too, so nothing keeps asking a model.
process.once('disconnect', () => process.exit(0));
