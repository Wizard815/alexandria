// Pre-flight: get a session ready without starting it (librarian features/preflight). The button sits next to Start
// session in the GM's top bar; the same list is a block on the Table. Running it takes the GM's pages to session mode:
// the Table in the Play area, with Start session lit up once everything checks out.
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ErrorBox, useAction } from '../../ui/index.tsx';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { TableCard } from '../../ui/TableCard.tsx';
import './preflight.css';

type State = 'wait' | 'run' | 'ok' | 'warn' | 'fail' | 'skip';
interface Line { text: string; state?: State; link?: string }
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
  const run = () => act.run(async () => { await w.call('POST', '/preflight'); await reload(); nav(`/w/${info.slug}/gm`); });
  const standDown = () => act.run(async () => { await w.call('POST', '/preflight/stand-down'); await reload(); });
  return { act, run, standDown };
}

export function PreflightList({ v }: { v: PreflightView }) {
  const { info } = useWorld();
  const base = `/w/${info.slug}/gm`;
  const r = v.run;
  if (!r) return null;
  return (
    <ul className="pf-list" data-testid="pf-list">
      {r.steps.map((s) => (
        <li key={s.id} className={`pf-step pf-${s.state}`} data-step={s.id} data-state={s.state}>
          <div className="pf-row">
            <Mark s={s.state} />
            <b>{s.label}</b>
            {s.link && s.state !== 'ok' && <Link to={`${base}/${s.link}`} className="small pf-fix">Fix →</Link>}
          </div>
          {s.note && <div className="small muted pf-note">{s.note}</div>}
          {s.state === 'run' && s.progress !== undefined && <progress className="pf-bar" max={1} value={s.progress} />}
          {!!s.lines?.length && (
            <ul className="pf-lines">
              {s.lines.map((l, i) => (
                <li key={i} className="small"><Mark s={l.state ?? 'ok'} /> <span>{l.text}</span>{l.link && l.state !== 'ok' && <> <Link to={`${base}/${l.link}`}>Open</Link></>}</li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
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
  const r = v.run;
  return (
    <>
      <ErrorBox error={act.error} />
      <div className="row">
        <button type="button" className="btn small primary" disabled={act.busy || (!!r && !r.done)} onClick={() => void run().then(onDone)} data-testid="pf-run">
          <i className="fa-solid fa-plane-departure" aria-hidden="true" /> {r && !r.stopped ? 'Run again' : 'Run pre-flight'}
        </button>
        {r && !r.stopped && <button type="button" className="btn small" disabled={act.busy} onClick={() => void standDown()} data-testid="pf-stand-down">Stand down</button>}
      </div>
    </>
  );
}

/** The top-bar button, beside Start session. Hidden while a session runs. */
export function PreflightButton() {
  const pf = usePreflight();
  const v = pf.data;
  useSessionMode(v);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const out = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', out); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', out); document.removeEventListener('keydown', esc); };
  }, [open]);
  if (!v || v.sessionRunning) return null;
  const r = v.run && !v.run.stopped ? v.run : null;
  const done = r ? r.steps.filter((s) => !['wait', 'run'].includes(s.state)).length : 0;
  const state: State = !r ? 'wait' : !r.done ? 'run' : r.ready ? (r.steps.some((s) => s.state === 'warn') ? 'warn' : 'ok') : 'fail';
  const label = !r ? 'Pre-flight' : !r.done ? `Pre-flight ${done}/${r.steps.length}` : r.ready ? 'Ready' : 'Pre-flight';
  return (
    <div className="dmx-pop-wrap" ref={box}>
      <button type="button" className={`btn small pf-btn pf-${state}`} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)} data-testid="pf-btn" title="Get the session ready without starting it">
        {r ? <Mark s={state} /> : <i className="fa-solid fa-plane-departure" aria-hidden="true" />} <span>{label}</span>
      </button>
      {open && (
        <div className="dmx-pop pf-panel" role="dialog" aria-label="Pre-flight">
          <h2>Pre-flight</h2>
          <p className="small muted">{r ? summary(v) : 'Gets the session ready without starting it: loads and tests the models, reads what changed in the library, refreshes the session cache and checks the table. The chat, the recording and the players’ “In session” sign wait for Start session.'}</p>
          {r && <PreflightList v={v} />}
          {r?.holdUntil && v.modelsHeld && <p className="tiny faint">Models stay loaded until {time(r.holdUntil)} if no session starts.</p>}
          <Actions v={v} reload={pf.reload} onDone={() => setOpen(false)} />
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
  if (v.sessionRunning || !r) {
    return (
      <TableCard id="preflight" title="Pre-flight" icon="fa-plane-departure"
        quiet={v.sessionRunning ? 'The session is running.' : <>Get ready without starting. <button type="button" className="btn small" disabled={act.busy} onClick={() => void run()} data-testid="pf-run-table">Run pre-flight</button></>} />
    );
  }
  return (
    <TableCard id="preflight" title="Pre-flight" icon="fa-plane-departure" tone={!r.done ? 'gold' : r.ready ? 'teal' : 'red'} badge={!r.done ? 'getting ready' : r.ready ? 'ready' : 'needs fixing'}>
      <p className="small">{summary(v)}</p>
      <PreflightList v={v} />
      <Actions v={v} reload={pf.reload} />
    </TableCard>
  );
}
