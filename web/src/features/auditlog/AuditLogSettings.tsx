// World settings → Session audit log: keep it or not, how much, what counts as slow, how long to keep it.
import { useState, type ReactNode } from 'react';
import { ErrorBox, useAction, useToast } from '../../ui/index.tsx';
import { useWorld } from '../../lib/world.tsx';

type S = Record<string, unknown>;

function Choice({ value, items, label, busy, pick }: { value: string; items: [string, string][]; label: string; busy: boolean; pick: (v: string) => void }) {
  return (
    <div className="tabs" role="radiogroup" aria-label={label}>
      {items.map(([v, text]) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} disabled={busy} className={`btn small${value === v ? ' on' : ''}`} onClick={() => pick(v)}>{text}</button>
      ))}
    </div>
  );
}

function Row({ title, help, children }: { title: string; help: string; children: ReactNode }) {
  return (
    <div className="row between" style={{ padding: '12px 18px', borderTop: '1px solid var(--line)' }}>
      <div className="stack tight" style={{ flex: '1 1 300px' }}>
        <strong style={{ fontWeight: 500 }}>{title}</strong>
        <span className="small muted">{help}</span>
      </div>
      {children}
    </div>
  );
}

export default function AuditLogSettings() {
  const { w, info, reloadInfo } = useWorld();
  const act = useAction();
  const { toast, toastNode } = useToast();
  const s = info.settings as unknown as S;
  const on = s.auditLog !== false;
  const detail = (s.auditLogDetail as string) ?? 'full';
  const reads = (s.auditLogReads as string) ?? 'problems';
  const [slow, setSlow] = useState(String(s.auditLogSlowMs ?? 2000));
  const [days, setDays] = useState(String(s.auditLogDays ?? 30));
  const [reportDays, setReportDays] = useState(String(s.auditReportDays ?? 180));
  const save = (patch: S) => act.run(async () => { await w.updateSettings(patch); await reloadInfo(); toast('Saved'); });
  return (
    <section className="card flush" data-testid="auditlog-settings">
      <ErrorBox error={act.error} />
      <Row title="Keep an audit log" help="What the app did in this world: changes, errors, model calls and live events, by session. Only you can read it (Setup → Audit log).">
        <Choice value={on ? 'on' : 'off'} label="Audit log" busy={act.busy} pick={(v) => void save({ auditLog: v === 'on' })} items={[['on', 'On'], ['off', 'Off']]} />
      </Row>
      {on && <>
        <Row title="How much to keep" help="Full keeps what each change carried: fields, numbers and short values (written text only as its length, secrets never). Light keeps only what happened, who, and how it went.">
          <Choice value={detail} label="Detail" busy={act.busy} pick={(v) => void save({ auditLogDetail: v })} items={[['full', 'Full'], ['light', 'Light']]} />
        </Row>
        <Row title="Reads" help="Problems keeps a page load only when it failed or was slow. Every read logs each refresh too (many rows on a busy night).">
          <Choice value={reads} label="Reads" busy={act.busy} pick={(v) => void save({ auditLogReads: v })} items={[['problems', 'Problems only'], ['all', 'Every read']]} />
        </Row>
        <Row title="Slow means" help="A request that takes this long counts as a warning.">
          <span className="row tight">
            <input className="input" style={{ width: 90 }} type="number" min={100} max={120000} step={100} value={slow} aria-label="Slow after milliseconds" onChange={(e) => setSlow(e.target.value)} onBlur={() => { const n = Number(slow); if (n >= 100 && n !== s.auditLogSlowMs) void save({ auditLogSlowMs: Math.round(n) }); }} />
            <span className="small muted">ms</span>
          </span>
        </Row>
        <Row title="Report a problem flag" help="A flag in the corner of every screen: whoever presses it says what went wrong, and you get it with their recent error log (Audit log → Problem reports).">
          <Choice value={(s.auditReportButton as string) ?? 'everyone'} label="Report a problem flag" busy={act.busy} pick={(v) => void save({ auditReportButton: v })} items={[['everyone', 'Everyone'], ['gm', 'Only me'], ['off', 'Off']]} />
        </Row>
        <Row title="Keep for" help="Older entries are dropped once an hour.">
          <span className="row tight">
            <input className="input" style={{ width: 70 }} type="number" min={1} max={365} value={days} aria-label="Days to keep" onChange={(e) => setDays(e.target.value)} onBlur={() => { const n = Number(days); if (n >= 1 && n <= 365 && n !== s.auditLogDays) void save({ auditLogDays: Math.round(n) }); }} />
            <span className="small muted">days</span>
          </span>
        </Row>
      </>}
      <Row title="Keep closed reports for" help="Problem reports marked fixed or won’t fix are dropped this many days after. Open ones always stay. 0 keeps them all.">
        <span className="row tight">
          <input className="input" style={{ width: 70 }} type="number" min={0} max={3650} value={reportDays} aria-label="Days to keep closed reports" onChange={(e) => setReportDays(e.target.value)} onBlur={() => { const n = Number(reportDays); if (reportDays !== '' && n >= 0 && n <= 3650 && n !== s.auditReportDays) void save({ auditReportDays: Math.round(n) }); }} />
          <span className="small muted">days</span>
        </span>
      </Row>
      {toastNode}
    </section>
  );
}
