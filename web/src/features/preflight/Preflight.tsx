// Pre-flight: get a session ready without starting it (librarian features/preflight). The button sits next to Start
// session in the GM's top bar; the same list is a block on the Table. Running it takes the GM's pages to session mode:
// the Table in the Play area, with Start session lit up once everything checks out.
import { useEffect, useRef, useState } from 'react';
import { MinervaBlock } from '../active/MinervaBlock.tsx';
import { Link, useNavigate } from 'react-router-dom';
import { ErrorBox, useAction } from '../../ui/index.tsx';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { TableCard } from '../../ui/TableCard.tsx';
import './preflight.css';

type State = 'wait' | 'run' | 'ok' | 'warn' | 'fail' | 'skip';
interface Line { text: string; state?: State; link?: string; key?: string }
interface Step { id: string; label: string; state: State; note?: string; lines?: Line[]; link?: string; progress?: number }
interface Run { id: number; startedAt: string; finishedAt: string | null; steps: Step[]; ready: boolean; done: boolean; stopped: boolean; holdUntil: string | null }
export interface PreflightView { run: Run | null; sessionRunning: boolean; modelsHeld: boolean }

const MARK: Record<State, [string, string]> = {
  wait: ['fa-circle', 'Waiting'], run: ['fa-spinner fa-spin', 'Working'], ok: ['fa-circle-check', 'Ready'],
  warn: ['fa-triangle-exclamation', 'Worth a look'], fail: ['fa-circle-xmark', 'Needs fixing'], skip: ['fa-circle-minus', 'Skipped'],
};
const Mark = ({ s }: { s: State }) => <i className={`fa-solid ${MARK[s][0]} pf-mark pf-${s}`} role="img" aria-label={MARK[s][1]} />;
const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** The last pre-flight. Each 'preflight' event carries the whole list, so it is used as it comes (no reload race). */
export function usePreflight() {
  const { w, on } = useWorld();
  const pf = useLoad<PreflightView>(() => w.call('GET', '/preflight'), [w], ['chat-session', 'recording']);
  const { setData } = pf;
  useEffect(() => on(['preflight'], (e) => { if (e.data && 'run' in e.data) setData(e.data as PreflightView); }), [on, setData]);
  return pf;
}

/** Session mode: the GM's pages know a pre-flight is on (Start session lights up), until the session starts. */
function useSessionMode(v: PreflightView | null) {
  const on = !!v?.run && !v.run.stopped && !v.sessionRunning;
  const ready = on && !!v?.run?.done && !!v?.run?.ready;
  useEffect(() => {
    const el = document.documentElement;
    if (on) el.dataset.gmMode = ready ? 'ready' : 'preflight'; else delete el.dataset.gmMode;
    return () => { delete el.dataset.gmMode; };
  }, [on, ready]);
}

/** Run (again) and go to the Table, the Play area's front page. */
function useRun(reload: () => Promise<void>) {
  const { w, info } = useWorld();
  const nav = useNavigate();
  const act = useAction();
  /** body: {} runs every step; { redo: 'failed' } only what did not pass; { step, line? } one step or one line of it. */
  const run = (body: Record<string, string> = {}) => act.run(async () => { await w.call('POST', '/preflight', body); await reload(); if (!body.step) nav(`/w/${info.slug}/gm`); });
  const standDown = () => act.run(async () => { await w.call('POST', '/preflight/stand-down'); await reload(); });
  return { act, run, standDown };
}

/** Check one step (or one line of it) again. Only while nothing else runs. */
function Refresh({ body, label, busy, onRun }: { body: Record<string, string>; label: string; busy: boolean; onRun: (b: Record<string, string>) => void }) {
  return (
    <button type="button" className="icon-btn pf-refresh" disabled={busy} onClick={() => onRun(body)} aria-label={label} title={label} data-testid={`pf-refresh-${body.step}${body.line ? '-line' : ''}`}>
      <i className="fa-solid fa-rotate-right" aria-hidden="true" />
    </button>
  );
}

export function PreflightList({ v, reload }: { v: PreflightView; reload?: () => Promise<void> }) {
  const { info } = useWorld();
  const base = `/w/${info.slug}/gm`;
  const { act, run } = useRun(reload ?? (async () => {}));
  const r = v.run;
  if (!r) return null;
  const busy = act.busy || !r.done || r.stopped;
  const onRun = (b: Record<string, string>) => void run(b);
  return (
    <>
    {act.error && <ErrorBox error={act.error} />}
    <ul className="pf-list" data-testid="pf-list">
      {r.steps.map((s) => (
        <li key={s.id} className={`pf-step pf-${s.state}`} data-step={s.id} data-state={s.state}>
          <div className="pf-row">
            <Mark s={s.state} />
            <b>{s.label}</b>
            {s.link && s.state !== 'ok' && <Link to={`${base}/${s.link}`} className="small pf-fix">Fix →</Link>}
            {reload && <Refresh body={{ step: s.id }} label={`Check ${s.label.toLowerCase()} again`} busy={busy} onRun={onRun} />}
          </div>
          {s.note && <div className="small muted pf-note">{s.note}</div>}
          {s.state === 'run' && s.progress !== undefined && <progress className="pf-bar" max={1} value={s.progress} />}
          {!!s.lines?.length && (
            <ul className="pf-lines">
              {s.lines.map((l, i) => (
                <li key={l.key ?? i} className="small"><Mark s={l.state ?? 'ok'} /> <span className="grow">{l.text}</span>{l.link && l.state !== 'ok' && <Link to={`${base}/${l.link}`}>Open</Link>}{reload && l.key && l.state !== 'ok' && <Refresh body={{ step: s.id, line: l.key }} label="Check this one again" busy={busy} onRun={onRun} />}</li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
    </>
  );
}

function summary(v: PreflightView): string {
  const r = v.run!;
  if (r.stopped) return 'Stood down.';
  if (!r.done) return `Getting ready, started ${time(r.startedAt)}.`;
  const bad = r.steps.filter((s) => s.state === 'fail').length;
  const look = r.steps.filter((s) => s.state === 'warn').length;
  if (bad) return `${bad} thing${bad === 1 ? '' : 's'} to fix before you start.`;
  return look ? `Ready, with ${look} thing${look === 1 ? '' : 's'} worth a look.` : 'Everything is ready. Start the session when the table is.';
}

function Actions({ v, reload, onDone }: { v: PreflightView; reload: () => Promise<void>; onDone?: () => void }) {
  const { act, run, standDown } = useRun(reload);
  const r = v.run && !v.run.stopped ? v.run : null;
  // Run again redoes only what did not pass; when everything passed it is a fresh check of everything.
  const left = r ? r.steps.filter((s) => s.state !== 'ok' && s.state !== 'skip').length : 0;
  const label = !r ? 'Run pre-flight' : left ? `Redo ${left} not ready` : 'Check everything again';
  return (
    <>
      <ErrorBox error={act.error} />
      <div className="row">
        <button type="button" className="btn small primary" disabled={act.busy || (!!r && !r.done)} onClick={() => void run(r && left ? { redo: 'failed' } : {}).then(onDone)} data-testid="pf-run" title={r && left ? 'Only the steps that failed or need a look; the ones that passed keep their result' : undefined}>
          <i className="fa-solid fa-plane-departure" aria-hidden="true" /> {label}
        </button>
        {r && !r.stopped && <button type="button" className="btn small" disabled={act.busy} onClick={() => void standDown()} data-testid="pf-stand-down">Stand down</button>}
      </div>
    </>
  );
}

/** The model glance: which models are loaded, what is using them, this world's background work. */
interface Glance {
  phase: 'off' | 'warming' | 'ready' | 'releasing'; live: boolean; waitingFor: string[]; graceUntil: string | null;
  jobs: Record<string, { state: 'idle' | 'loading' | 'ready' | 'failed'; ms?: number; error?: string }>;
  loaded: { model: string; jobs: string[]; state: string; held: boolean }[];
  busy: { model: string; running: number; waiting: number; local: boolean }[];
  work: { title: string; kind: string; progress: { done: number; total: number; message: string }; startedAt: string }[];
  asking: { name: string; role: string; job: string; model: string; state: 'waiting' | 'answering'; seconds: number }[];
  canLoad: boolean;
}
const JOB_NAMES: Record<string, string> = { chat: 'Minerva (chat)', audit: 'Arbiter (audit)', audio: 'Whisper (speech)', voice: 'Voice', extra: 'Historian (embeddings)', rerank: 'Rerank', vision: 'Oracle (vision)' };
const LOAD_MARK: Record<string, State> = { ready: 'ok', loading: 'run', failed: 'fail', idle: 'wait' };

function useGlance(open: boolean) {
  const { w } = useWorld();
  const g = useLoad<Glance | null>(() => w.call<Glance>('GET', '/models/glance').catch(() => null), [w], ['models-warm', 'chat-session', 'recording', 'preflight']);
  useEffect(() => {
    const t = setInterval(() => void g.reload(), open ? 4000 : 20000);
    return () => clearInterval(t);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  return g;
}

/** One light for all the models: failed beats loading beats ready. */
function modelLight(g: Glance | null | undefined): State | null {
  const s = Object.values(g?.jobs ?? {}).map((j) => j.state);
  if (!s.length) return g?.loaded.length ? 'ok' : null;
  if (s.includes('failed')) return 'fail';
  if (s.includes('loading')) return 'run';
  if (s.includes('ready')) return 'ok';
  return 'wait';
}

function phaseText(g: Glance): string {
  if (g.live) return g.phase === 'warming' ? 'A session is on: the models are loading.' : 'A session is on: the models stay loaded while it runs.';
  if (g.phase === 'releasing' || g.waitingFor.length) return `After the session: finishing up${g.waitingFor.length ? ` (${g.waitingFor.join(', ')})` : ''}, then the models unload.`;
  if (g.phase === 'warming') return 'Loading the models.';
  return g.loaded.length ? 'Between sessions: these models were loaded for a question and unload once idle.' : 'Between sessions: no model is loaded. One loads when something needs it.';
}

/** The models half of the popup. */
export function ModelGlance({ g, reload }: { g: Glance; reload: () => Promise<void> }) {
  const { w, info } = useWorld();
  const act = useAction();
  const [said, setSaid] = useState('');
  const load = () => act.run(async () => { await w.call('POST', '/models/switch/load-now'); setSaid('Loading the models. They stay loaded for 3 hours unless a session starts.'); await reload(); });
  const unload = () => act.run(async () => {
    const r = await w.call<{ results: { model: string; ok: boolean }[] }>('POST', '/models/switch/unload-now');
    const bad = r.results.filter((x) => !x.ok).length;
    setSaid(r.results.length ? `Unloaded ${r.results.length - bad} model${r.results.length - bad === 1 ? '' : 's'}${bad ? `; ${bad} did not answer` : ''}.` : 'Nothing was loaded.');
    await reload();
  });
  const jobs = Object.entries(g.jobs);
  return (
    <div className="stack tight" data-testid="model-glance">
      <h3 className="pf-h">Models</h3>
      <p className="small muted">{phaseText(g)}</p>
      {jobs.length > 0 && (
        <ul className="pf-lines pf-models">
          {jobs.map(([j, e]) => <li key={j} className="small" data-job={j} data-state={e.state}><Mark s={LOAD_MARK[e.state] ?? 'wait'} /> <span>{JOB_NAMES[j] ?? j}: {e.state === 'ready' ? `loaded${e.ms ? `, answered in ${(e.ms / 1000).toFixed(1)} s` : ''}` : e.state === 'loading' ? 'loading…' : e.state === 'failed' ? `did not load${e.error ? ` (${e.error.slice(0, 80)})` : ''}` : 'not loaded'}</span></li>)}
        </ul>
      )}
      {g.loaded.filter((l) => !l.held).map((l) => <div key={l.model} className="small"><Mark s="ok" /> {l.model} <span className="muted">({l.jobs.map((j) => JOB_NAMES[j] ?? j).join(', ')}, loaded for a question)</span></div>)}
      {g.canLoad && (
        <div className="row" style={{ gap: 6 }}>
          <button type="button" className="btn small" disabled={act.busy} onClick={() => void load()} data-testid="models-load-now"><i className="fa-solid fa-upload" aria-hidden="true" /> Load now</button>
          <button type="button" className="btn small" disabled={act.busy || g.live} onClick={() => void unload()} data-testid="models-unload-now" title={g.live ? 'A session is running: the models stay loaded until it ends' : 'Unload every model that is not Always loaded'}><i className="fa-solid fa-power-off" aria-hidden="true" /> Unload now</button>
        </div>
      )}
      {said && <span className="tiny" role="status">{said}</span>}
      <ErrorBox error={act.error} />
      <h3 className="pf-h">Asking now</h3>
      {g.asking.length ? (
        <ul className="pf-lines" data-testid="models-asking">
          {g.asking.map((a, i) => <li key={i} className="small"><Mark s={a.state === 'answering' ? 'run' : 'wait'} /> <span><b>{a.name}</b>{a.role === 'gm' ? ' (GM)' : ''}: {JOB_NAMES[a.job] ?? a.job} on {a.model}, {a.state === 'answering' ? 'answering' : 'waiting in line'} · {a.seconds} s</span></li>)}
        </ul>
      ) : <p className="small muted">Nobody is waiting on a model.</p>}
      <h3 className="pf-h">Working now</h3>
      {g.busy.length || g.work.length ? (
        <ul className="pf-lines">
          {g.busy.map((b) => <li key={b.model} className="small"><Mark s="run" /> <span>{b.model}: {b.running} answering{b.waiting ? `, ${b.waiting} waiting` : ''}</span></li>)}
          {g.work.map((x, i) => <li key={i} className="small"><Mark s="run" /> <span>{x.title}{x.progress?.total ? ` · ${Math.round((x.progress.done / x.progress.total) * 100)}%` : ''}{x.progress?.message ? ` · ${x.progress.message}` : ''}</span></li>)}
        </ul>
      ) : <p className="small muted">Nothing is running.</p>}
      <div className="row" style={{ gap: 8 }}>
        <Link className="small" to={`/w/${info.slug}/gm/models`}>Switch models →</Link>
      </div>
    </div>
  );
}

/** The top-bar button, beside Start session: Pre-flight before a session, a model light always. Opens a popup at the bottom. */
export function PreflightButton() {
  const pf = usePreflight();
  const v = pf.data;
  useSessionMode(v);
  const [open, setOpen] = useState(false);
  const g = useGlance(open);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const out = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', out); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', out); document.removeEventListener('keydown', esc); };
  }, [open]);
  if (!v) return null;
  const inSession = v.sessionRunning;
  const r = !inSession && v.run && !v.run.stopped ? v.run : null;
  const done = r ? r.steps.filter((s) => !['wait', 'run'].includes(s.state)).length : 0;
  const state: State = !r ? 'wait' : !r.done ? 'run' : r.ready ? (r.steps.some((s) => s.state === 'warn') ? 'warn' : 'ok') : 'fail';
  const label = inSession ? 'Models' : !r ? 'Pre-flight' : !r.done ? `Pre-flight ${done}/${r.steps.length}` : r.ready ? 'Ready' : 'Pre-flight';
  const light = modelLight(g.data);
  const btnState = r ? state : light ?? 'wait';
  return (
    <div className="dmx-pop-wrap" ref={box}>
      <button type="button" className={`btn small pf-btn pf-${btnState}`} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)} data-testid="pf-btn" data-models={light ?? 'none'}
        title={inSession ? 'The models and what they are doing' : 'Get the session ready without starting it; the light shows the models'}>
        {r ? <Mark s={state} /> : <i className={`fa-solid ${inSession ? 'fa-microchip' : 'fa-plane-departure'}`} aria-hidden="true" />} <span>{label}</span>
        {light && <span className={`pf-llm pf-llm-${light}`} role="img" aria-label={`Models: ${MARK[light][1]}`} data-testid="pf-llm" />}
      </button>
      {open && (
        <div className="pf-sheet" role="dialog" aria-label={inSession ? 'Models' : 'Pre-flight and models'} data-testid="pf-sheet">
          <div className="pf-sheet-head">
            <h2>{inSession ? 'Models' : 'Pre-flight'}</h2>
            <button type="button" className="btn ghost small" aria-label="Close" onClick={() => setOpen(false)}><i className="fa-solid fa-xmark" aria-hidden="true" /></button>
          </div>
          {!inSession && (
            <>
              <p className="small muted">{r ? summary(v) : 'Gets the session ready without starting it: loads and tests the models, reads what changed in the library, refreshes the session cache and checks the table. The chat, the recording and the players’ “In session” sign wait for Start session.'}</p>
              {r && <PreflightList v={v} reload={pf.reload} />}
              {r?.holdUntil && v.modelsHeld && <p className="tiny faint">Models stay loaded until {time(r.holdUntil)} if no session starts.</p>}
              <Actions v={v} reload={pf.reload} onDone={() => setOpen(false)} />
            </>
          )}
          {g.data ? <ModelGlance g={g.data} reload={g.reload} /> : <p className="small muted">Model status is not available.</p>}
        </div>
      )}
    </div>
  );
}

/** For the Start session panel: get ready first instead. */
export function PreflightInstead({ onDone }: { onDone: () => void }) {
  const pf = usePreflight();
  const { act, run } = useRun(pf.reload);
  if (pf.data?.run && !pf.data.run.stopped) return null;
  return (
    <button type="button" className="btn small" disabled={act.busy} onClick={() => void run().then(onDone)} data-testid="pf-instead" title="Load and test the models, read the library and check the table, without starting">
      <i className="fa-solid fa-plane-departure" aria-hidden="true" /> Pre-flight first
    </button>
  );
}

/** The Table block: the same list while a pre-flight is on, one line with Run otherwise. */
export function PreflightBlock() {
  const pf = usePreflight();
  const { act, run } = useRun(pf.reload);
  const v = pf.data;
  if (!v) return null;
  const r = v.run && !v.run.stopped ? v.run : null;
  // Once the session runs, pre-flight is done with: the block becomes Minerva's (her thoughts, actions and quick help).
  if (v.sessionRunning) return <MinervaBlock />;
  if (!r) {
    return (
      <TableCard id="preflight" title="Pre-flight" icon="fa-plane-departure"
        quiet={<>Get ready without starting. <button type="button" className="btn small" disabled={act.busy} onClick={() => void run()} data-testid="pf-run-table">Run pre-flight</button></>} />
    );
  }
  return (
    <TableCard id="preflight" title="Pre-flight" icon="fa-plane-departure" tone={!r.done ? 'gold' : r.ready ? 'teal' : 'red'} badge={!r.done ? 'getting ready' : r.ready ? 'ready' : 'needs fixing'}>
      <p className="small">{summary(v)}</p>
      <PreflightList v={v} reload={pf.reload} />
      <Actions v={v} reload={pf.reload} />
    </TableCard>
  );
}
