// Admin → Problem reports: every report sent with the flag in the corner, from every world on this server, to fix bugs
// without opening each world. A summary or note that quotes a page marked secret is hidden here (the admin is not
// always that world's GM); the world's own Audit log shows it in full. Closed reports go after the days each world keeps them.
import { useEffect, useState } from 'react';
import { useAuth } from '../../lib/auth.tsx';
import { Empty, ErrorBox, Loading, PageHead } from '../../ui/index.tsx';
import { ReportItem, type ProblemReport } from './ReportItem.tsx';
import './auditlog.css';

interface WorldCount { id: string; name: string; open: number; total: number }
interface List { reports: ProblemReport[]; worlds: WorldCount[]; open: number }

export default function AdminReports() {
  const { client } = useAuth();
  const [status, setStatus] = useState('open');
  const [world, setWorld] = useState('');
  const [data, setData] = useState<List | null>(null);
  const [error, setError] = useState<string | null>(null);
  const call = (method: string, path: string, body?: unknown) => client.request(method as any, `/api/admin/auditlog${path}`, body);
  const load = async () => {
    const q = new URLSearchParams();
    if (status) q.set('status', status);
    if (world) q.set('world', world);
    try { setData(await call('GET', `/reports?${q}`) as List); setError(null); } catch (e: any) { setError(e.message ?? String(e)); }
  };
  useEffect(() => { void load(); }, [status, world]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="stack" data-testid="admin-reports">
      <PageHead title="Problem reports" lead="What people sent with the flag in the corner, from every world on this server: what they said, their app's recent errors and the server's log for them. Mark each fixed once it is. Closed reports are dropped after the days each world keeps them (World settings → Session audit log); open ones stay." />
      <section className="card">
        <div className="card-head">
          <h2 className="al-h2"><i className="fa-solid fa-flag" aria-hidden /> Reports{data?.open ? <span className="chip red" style={{ marginLeft: 8 }}>{data.open} open</span> : null}</h2>
          <div className="row tight wrap">
            <select className="input" aria-label="World" value={world} onChange={(e) => setWorld(e.target.value)} style={{ width: 'auto' }}>
              <option value="">Every world</option>
              {data?.worlds.map((w) => <option key={w.id} value={w.id}>{w.name}{w.open ? ` (${w.open} open)` : ''}</option>)}
            </select>
            <div className="tabs" role="tablist" aria-label="Which reports">
              {([['open', 'Open'], ['fixed', 'Fixed'], ['', 'All']] as const).map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={status === k} className={`btn small${status === k ? ' on' : ''}`} onClick={() => setStatus(k)}>{l}</button>)}
            </div>
          </div>
        </div>
        <ErrorBox error={error} />
        {!data && !error ? <Loading /> : !data?.reports.length ? <Empty>{status === 'open' ? 'No open reports in any world.' : 'No reports here.'}</Empty> : (
          <div className="al-list">{data.reports.map((r) => <ReportItem key={r.id + r.status + r.note} r={r} world={world ? undefined : r.world} onChanged={load} call={call} />)}</div>
        )}
      </section>
    </div>
  );
}
