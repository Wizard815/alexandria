// Setup → Audit log: did tonight's session go well? Pick a session, read its health report (errors grouped, warnings,
// slow pages, model calls, app errors, moments you marked), then dig into every entry. Export a bug report (.md) to
// fix later or hand to whoever fixes it, or the whole log (.ndjson / .json).
import { useEffect, useState } from 'react';
import { Empty, ErrorBox, Loading, PageHead, useAction, useToast } from '../../ui/index.tsx';
import { useLoad, useWorld } from '../../lib/world.tsx';
import './auditlog.css';

interface Session { id: string; title: string; startedAt: string; endedAt: string | null; entries: number; errors: number; warnings: number }
interface Group { name: string; kind: string; count: number; firstAt: string; lastAt: string; sample: unknown; status: number | null }
interface Report {
  verdict: 'clean' | 'look' | 'problems' | 'empty'; lines: string[]; from: string | null; to: string | null; total: number;
  byKind: Record<string, number>; byLevel: Record<string, number>; errors: Group[]; warnings: Group[];
  slow: { name: string; ms: number; at: string; who: string | null }[];
  models: { job: string; calls: number; failed: number; avgMs: number; maxMs: number }[];
  events: { type: string; count: number }[];
  people: { accountId: string; who: string | null; requests: number; problems: number }[];
  notes: { at: string; text: string; who: string | null }[];
}
interface ProblemReport {
  id: string; at: string; who: string | null; role: string | null; category: string; summary: string; page: string | null; status: string; note: string;
  client: { recent?: { at?: string; kind?: string; message?: string; path?: string; method?: string; status?: number; ms?: number }[]; pages?: { path?: string }[]; screen?: string; app?: string; online?: boolean } | null;
  server: Entry[];
}
const CATEGORY: Record<string, string> = { bug: 'Something broke', slow: 'Slow or stuck', wrong: 'Wrong information', idea: 'Idea', other: 'Other' };
const STATUS: Record<string, [string, string]> = { open: ['red', 'Open'], fixed: ['green', 'Fixed'], wontfix: ['', 'Won’t fix'] };

interface Entry { id: number; at: string; kind: string; name: string; level: string; who: string | null; role: string | null; status: number | null; ms: number | null; detail: unknown; server: boolean }

const VERDICT: Record<Report['verdict'], [string, string, string]> = {
  clean: ['green', 'fa-circle-check', 'Went well'],
  look: ['gold', 'fa-triangle-exclamation', 'Worth a look'],
  problems: ['red', 'fa-circle-xmark', 'Something went wrong'],
  empty: ['', 'fa-circle-minus', 'Nothing logged'],
};
const FILTERS: [string, string, Record<string, string>][] = [
  ['problems', 'Problems', { level: 'warn' }], ['all', 'Everything', {}], ['request', 'Changes & pages', { kind: 'request' }],
  ['error', 'Crashes', { kind: 'error' }], ['client', 'App errors', { kind: 'client' }], ['model', 'Models', { kind: 'model' }],
  ['action', 'GM actions', { kind: 'action' }], ['report', 'Reports', { kind: 'report' }], ['event', 'Live events', { kind: 'event' }], ['note', 'Marked', { kind: 'note' }], ['server', 'Server', { kind: 'server' }],
];
const LEVEL_ICON: Record<string, string> = { info: 'fa-circle-info', warn: 'fa-triangle-exclamation', error: 'fa-circle-xmark' };

const when = (iso: string) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });

function save(name: string, text: string, type: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

function Detail({ value }: { value: unknown }) {
  if (value === null || value === undefined) return <p className="tiny muted">No detail kept.</p>;
  return <pre className="al-json">{JSON.stringify(value, null, 2)}</pre>;
}

function GroupList({ title, groups, tone }: { title: string; groups: Group[]; tone: 'red' | 'gold' }) {
  const [open, setOpen] = useState<string | null>(null);
  if (!groups.length) return null;
  return (
    <div className="stack tight">
      <h3 className="al-h">{title}</h3>
      {groups.map((g) => {
        const k = `${g.kind}|${g.name}|${g.status}`;
        return (
          <div key={k} className="al-group">
            <button type="button" className="al-row" aria-expanded={open === k} onClick={() => setOpen(open === k ? null : k)}>
              <span className={`chip ${tone}`}>{g.count}×</span>
              <span className="al-name">{g.name}</span>
              <span className="chip">{g.kind}{g.status ? ` ${g.status}` : ''}</span>
              <span className="tiny muted">{clock(g.firstAt)}{g.count > 1 ? ` – ${clock(g.lastAt)}` : ''}</span>
            </button>
            {open === k && <Detail value={g.sample} />}
          </div>
        );
      })}
    </div>
  );
}

function ReportCard({ r }: { r: Report }) {
  const [tone, icon, label] = VERDICT[r.verdict];
  return (
    <section className="card" data-testid="audit-report">
      <div className="card-head">
        <strong className={`al-verdict ${tone}`}><i className={`fa-solid ${icon}`} aria-hidden /> {label}</strong>
        <span className="tiny muted">{r.total} entr{r.total === 1 ? 'y' : 'ies'}{r.from && r.to ? `, ${when(r.from)} to ${clock(r.to)}` : ''}</span>
      </div>
      <ul className="al-lines">{r.lines.map((l) => <li key={l}>{l}</li>)}</ul>
      <GroupList title="Errors" groups={r.errors} tone="red" />
      <GroupList title="Warnings" groups={r.warnings} tone="gold" />
      {r.notes.length > 0 && (
        <div className="stack tight">
          <h3 className="al-h">Moments you marked</h3>
          {r.notes.map((n) => <div key={n.at} className="small"><span className="tiny muted">{clock(n.at)}</span> {n.text}</div>)}
        </div>
      )}
      <div className="al-grid">
        {r.models.length > 0 && (
          <div>
            <h3 className="al-h">Model calls</h3>
            <table className="al-table"><thead><tr><th>Job</th><th>Calls</th><th>Failed</th><th>Avg</th><th>Max</th></tr></thead>
              <tbody>{r.models.map((m) => <tr key={m.job} className={m.failed ? 'bad' : ''}><td>{m.job}</td><td>{m.calls}</td><td>{m.failed}</td><td>{(m.avgMs / 1000).toFixed(1)} s</td><td>{(m.maxMs / 1000).toFixed(1)} s</td></tr>)}</tbody>
            </table>
          </div>
        )}
        {r.slow.length > 0 && (
          <div>
            <h3 className="al-h">Slowest</h3>
            <table className="al-table"><tbody>{r.slow.map((s) => <tr key={s.at + s.name}><td>{s.name}</td><td>{(s.ms / 1000).toFixed(1)} s</td><td className="muted">{s.who ?? ''}</td></tr>)}</tbody></table>
          </div>
        )}
        {r.people.length > 0 && (
          <div>
            <h3 className="al-h">Who did what</h3>
            <table className="al-table"><thead><tr><th>Person</th><th>Logged</th><th>Problems</th></tr></thead>
              <tbody>{r.people.map((p) => <tr key={p.accountId} className={p.problems ? 'bad' : ''}><td>{p.who ?? p.accountId}</td><td>{p.requests}</td><td>{p.problems}</td></tr>)}</tbody>
            </table>
          </div>
        )}
        {r.events.length > 0 && (
          <div>
            <h3 className="al-h">Live events</h3>
            <div className="row tight wrap">{r.events.map((e) => <span key={e.type} className="chip">{e.type} {e.count}</span>)}</div>
          </div>
        )}
      </div>
    </section>
  );
}

function ReportItem({ r, onChanged }: { r: ProblemReport; onChanged: () => Promise<void> }) {
  const { w } = useWorld();
  const act = useAction();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState(r.note);
  const set = (status: string) => act.run(async () => { await w.call('PATCH', `/auditlog/reports/${r.id}`, { status, note }); await onChanged(); });
  const download = () => act.run(async () => { const f = await w.call<{ file: string; type: string; text: string }>('GET', `/auditlog/reports/${r.id}?format=md`); save(f.file, f.text, f.type); });
  const [tone, label] = STATUS[r.status] ?? ['', r.status];
  const recent = r.client?.recent ?? [];
  return (
    <div className={`al-prob ${r.status}`} data-testid="problem-report">
      <button type="button" className="al-row" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className={`chip tiny ${tone}`}>{label}</span>
        <span className="chip tiny">{CATEGORY[r.category] ?? r.category}</span>
        <span className="al-name al-prose">{r.summary}</span>
        <span className="tiny muted al-who">{r.who ?? 'someone'}</span>
        <span className="tiny muted">{when(r.at)}</span>
      </button>
      {open && (
        <div className="stack tight al-prob-body">
          <p className="al-said">{r.summary}</p>
          <div className="tiny muted">{[r.page && `On ${r.page}`, r.client?.pages?.length ? `before: ${r.client.pages.map((p) => p.path).join(' → ')}` : '', r.client?.screen, r.client?.app, r.client?.online === false ? 'offline' : ''].filter(Boolean).join(' · ')}</div>
          <h3 className="al-h">Their app</h3>
          {recent.length ? recent.map((x, i) => (
            <div key={i} className="small al-mini"><span className="tiny muted">{x.at ? clock(x.at) : ''}</span> <span className="chip tiny">{x.kind}</span> {x.kind === 'call' ? `${x.method} ${x.path} → ${x.status || 'no answer'}${x.ms ? ` (${x.ms} ms)` : ''}` : x.message}</div>
          )) : <p className="tiny muted">No errors in their app before the report.</p>}
          <h3 className="al-h">Server log for them (15 minutes before)</h3>
          {r.server.length ? r.server.map((e) => (
            <div key={e.id} className={`small al-mini ${e.level}`}><span className="tiny muted">{clock(e.at)}</span> <i className={`fa-solid ${LEVEL_ICON[e.level] ?? 'fa-circle'} al-lvl`} aria-label={e.level} /> {e.name}{e.status ? ` → ${e.status}` : ''}</div>
          )) : <p className="tiny muted">Nothing logged for them.</p>}
          <textarea className="input" rows={2} maxLength={2000} placeholder="Your note: cause, fix, version it was fixed in" aria-label="GM note" value={note} onChange={(e) => setNote(e.target.value)} style={{ padding: '6px 10px' }} />
          <ErrorBox error={act.error} />
          <div className="row tight wrap">
            {r.status !== 'fixed' && <button type="button" className="btn small primary" disabled={act.busy} onClick={() => void set('fixed')}><i className="fa-solid fa-check" aria-hidden /> Mark fixed</button>}
            {r.status === 'open' && <button type="button" className="btn small" disabled={act.busy} onClick={() => void set('wontfix')}>Won’t fix</button>}
            {r.status !== 'open' && <button type="button" className="btn small" disabled={act.busy} onClick={() => void set('open')}>Reopen</button>}
            {note !== r.note && <button type="button" className="btn small" disabled={act.busy} onClick={() => void set(r.status)}>Save note</button>}
            <button type="button" className="btn small ghost" disabled={act.busy} onClick={() => void download()} title="The report with both logs, as text to fix from or hand to whoever fixes it"><i className="fa-solid fa-file-arrow-down" aria-hidden /> Save for a fix</button>
          </div>
        </div>
      )}
    </div>
  );
}

function ProblemReports() {
  const { w } = useWorld();
  const [status, setStatus] = useState('open');
  const list = useLoad<{ reports: ProblemReport[]; open: number }>(() => w.call('GET', `/auditlog/reports${status ? `?status=${status}` : ''}`), [w, status], ['audit-report']);
  return (
    <section className="card" data-testid="problem-reports">
      <div className="card-head">
        <h2 className="al-h2"><i className="fa-solid fa-flag" aria-hidden /> Problem reports{list.data?.open ? <span className="chip red" style={{ marginLeft: 8 }}>{list.data.open} open</span> : null}</h2>
        <div className="tabs" role="tablist" aria-label="Which reports">
          {([['open', 'Open'], ['fixed', 'Fixed'], ['', 'All']] as const).map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={status === k} className={`btn small${status === k ? ' on' : ''}`} onClick={() => setStatus(k)}>{l}</button>)}
        </div>
      </div>
      <p className="tiny muted">Sent with the flag in the corner by you or a player: what they said, their app’s recent errors and the server’s log for them.</p>
      <ErrorBox error={list.error} />
      {list.loading && !list.data ? <Loading /> : !list.data?.reports.length ? <Empty>{status === 'open' ? 'No open reports.' : 'No reports here.'}</Empty> : (
        <div className="al-list">{list.data.reports.map((r) => <ReportItem key={r.id + r.status + r.note} r={r} onChanged={list.reload} />)}</div>
      )}
    </section>
  );
}

function Entries({ session }: { session: string }) {
  const { w } = useWorld();
  const [filter, setFilter] = useState('problems');
  const [q, setQ] = useState('');
  const [shown, setShown] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  const [more, setMore] = useState<Entry[]>([]);
  const [end, setEnd] = useState(false);
  const query = (extra: Record<string, string | number> = {}) => {
    const p = new URLSearchParams({ limit: '100', ...(FILTERS.find((f) => f[0] === filter)?.[2] ?? {}) });
    if (session) p.set('session', session);
    if (shown) p.set('q', shown);
    for (const [k, v] of Object.entries(extra)) p.set(k, String(v));
    return `/auditlog?${p}`;
  };
  const list = useLoad<{ entries: Entry[] }>(() => w.call('GET', query()), [w, session, filter, shown]);
  useEffect(() => { setMore([]); setEnd(false); }, [session, filter, shown]);
  const rows = [...(list.data?.entries ?? []), ...more];
  const loadMore = async () => {
    const last = rows.at(-1);
    if (!last) return;
    const r = await w.call<{ entries: Entry[] }>('GET', query({ before: last.id }));
    setMore((m) => [...m, ...r.entries]);
    if (r.entries.length < 100) setEnd(true);
  };
  return (
    <section className="card" data-testid="audit-entries">
      <div className="card-head">
        <h2 className="al-h2">Every entry</h2>
        <form className="row tight" onSubmit={(e) => { e.preventDefault(); setShown(q.trim()); }}>
          <input className="input" style={{ width: 220 }} placeholder="Find words, a page, an error" aria-label="Find in the log" value={q} onChange={(e) => setQ(e.target.value)} />
          <button className="btn small" type="submit">Find</button>
          <button className="btn small ghost" type="button" onClick={() => void list.reload()} title="Load again">↻</button>
        </form>
      </div>
      <div className="tabs al-filters" role="tablist" aria-label="Show">
        {FILTERS.map(([k, label]) => <button key={k} type="button" role="tab" aria-selected={filter === k} className={`btn small${filter === k ? ' on' : ''}`} onClick={() => setFilter(k)}>{label}</button>)}
      </div>
      <ErrorBox error={list.error} />
      {list.loading && !list.data ? <Loading /> : !rows.length ? <Empty>Nothing here{filter === 'problems' ? ': no warnings or errors.' : '.'}</Empty> : (
        <div className="al-list">
          {rows.map((e) => (
            <div key={e.id} className={`al-entry ${e.level}`}>
              <button type="button" className="al-row" aria-expanded={open === e.id} onClick={() => setOpen(open === e.id ? null : e.id)}>
                <i className={`fa-solid ${LEVEL_ICON[e.level] ?? 'fa-circle'} al-lvl`} role="img" aria-label={e.level} />
                <span className="tiny muted al-time">{clock(e.at)}</span>
                <span className="chip tiny">{e.server ? 'server' : e.kind}</span>
                <span className="al-name">{e.name}</span>
                {e.status !== null && <span className={`chip tiny${e.status >= 400 ? ' red' : ''}`}>{e.status}</span>}
                {e.ms !== null && <span className="tiny muted">{e.ms >= 1000 ? `${(e.ms / 1000).toFixed(1)} s` : `${e.ms} ms`}</span>}
                {e.who && <span className="tiny muted al-who">{e.who}</span>}
              </button>
              {open === e.id && <Detail value={e.detail} />}
            </div>
          ))}
          {!end && rows.length >= 100 && <button type="button" className="btn small ghost" onClick={() => void loadMore()}>Older</button>}
        </div>
      )}
    </section>
  );
}

export default function AuditLogPage() {
  const { w, info } = useWorld();
  const act = useAction();
  const { toast, toastNode } = useToast();
  const list = useLoad<{ sessions: Session[]; prefs: { on: boolean } }>(() => w.call('GET', '/auditlog/sessions'), [w], ['chat-session']);
  const [session, setSession] = useState<string | null>(null);
  // Opens on the newest session (the one running, or the one that just ended).
  const current = session ?? list.data?.sessions[0]?.id ?? '';
  const rep = useLoad<Report>(() => w.call('GET', `/auditlog/report${current ? `?session=${encodeURIComponent(current)}` : ''}`), [w, current]);
  const [note, setNote] = useState('');
  const mark = () => act.run(async () => {
    await w.call('POST', '/auditlog/note', { text: note.trim() || 'Something looked wrong here', page: location.pathname });
    setNote('');
    toast('Marked. It shows in the report with the time.');
    await rep.reload();
  });
  const exportAs = (format: 'md' | 'ndjson' | 'json') => act.run(async () => {
    const r = await w.call<{ file: string; type: string; text: string }>('GET', `/auditlog/export?format=${format}&wrap=1${current ? `&session=${encodeURIComponent(current)}` : ''}`);
    save(r.file, r.text, r.type);
  });
  const off = list.data && !list.data.prefs.on;
  return (
    <div className="stack" data-testid="audit-log-page">
      <PageHead title="Audit log" lead={`What Alexandria did in ${info.name}, session by session: check a night went well, or find what broke and when.`}>
        <button className="btn small" type="button" disabled={act.busy} onClick={() => void exportAs('md')} title="The report and every problem, as text to read or hand to whoever fixes it"><i className="fa-solid fa-bug" aria-hidden /> Bug report</button>
        <button className="btn small ghost" type="button" disabled={act.busy} onClick={() => void exportAs('ndjson')} title="Every entry, one per line">Full log</button>
      </PageHead>
      <ErrorBox error={act.error ?? list.error} />
      {off && <div className="error-box">The audit log is off for this world, so only moments you mark are kept. Turn it on in World settings → Session audit log.</div>}
      <section className="card al-top">
        <label className="row tight wrap">
          <span className="label">Session</span>
          <select className="input" style={{ width: 'auto', minWidth: 240 }} value={current} onChange={(e) => setSession(e.target.value)} aria-label="Session">
            {(list.data?.sessions ?? []).map((s) => (
              <option key={s.id} value={s.id}>{s.title} · {when(s.startedAt)}{s.endedAt ? '' : ' (running)'}{s.errors ? ` · ${s.errors} error${s.errors === 1 ? '' : 's'}` : s.warnings ? ` · ${s.warnings} warning${s.warnings === 1 ? '' : 's'}` : ''}</option>
            ))}
            <option value="">Everything kept (all sessions and between them)</option>
          </select>
        </label>
        <form className="row tight al-mark" onSubmit={(e) => { e.preventDefault(); void mark(); }}>
          <input className="input" placeholder="What just went wrong? (optional)" aria-label="What went wrong" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
          <button className="btn small" type="submit" disabled={act.busy}><i className="fa-solid fa-flag" aria-hidden /> Mark this moment</button>
        </form>
      </section>
      <ProblemReports />
      <ErrorBox error={rep.error} />
      {rep.loading && !rep.data ? <Loading what="the report" /> : rep.data && <ReportCard r={rep.data} />}
      <Entries session={current} />
      {toastNode}
    </div>
  );
}
