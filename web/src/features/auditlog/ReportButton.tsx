// The flag in the corner: anyone at the table (GM or player) tells the GM what went wrong, in their own words. The report
// carries this app's recent log (errors, failed calls, the last pages) and the server adds its log for them, so the GM can
// find and fix it later (Setup → Audit log → Problem reports).
import { useState } from 'react';
import { DockButton, useExclusivePanel } from '../../ui/Dock.tsx';
import { ErrorBox } from '../../ui/index.tsx';
import { recentLog } from './reporter.tsx';
import { useLoad, useWorld } from '../../lib/world.tsx';
import './report.css';

const CATEGORIES: [string, string][] = [['bug', 'Something broke'], ['slow', 'Slow or stuck'], ['wrong', 'Wrong information'], ['idea', 'Idea'], ['other', 'Other']];

export default function ReportButton() {
  const { w, info, isGM } = useWorld();
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState('bug');
  const [summary, setSummary] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  useExclusivePanel('report', open, () => setOpen(false));
  // The GM's flag shows how many reports are still open.
  const openReports = useLoad<{ open: number } | null>(() => (isGM ? w.call('GET', '/auditlog/reports?status=open&limit=1') : Promise.resolve(null)), [w, isGM], isGM ? ['audit-report'] : []);
  const who = ((info.settings as unknown as Record<string, unknown>).auditReportButton as string) ?? 'everyone';
  if (who === 'off' || (who === 'gm' && !isGM)) return null;
  const log = open ? recentLog() : null;
  const errors = log?.recent.length ?? 0;
  const send = async () => {
    setBusy(true); setError(null);
    try {
      const l = recentLog();
      await w.call('POST', '/auditlog/report', {
        category, summary: summary.trim(), page: location.pathname,
        client: { recent: l.recent, pages: l.pages, screen: `${window.innerWidth}x${window.innerHeight}`, app: navigator.userAgent.includes('wv') ? 'android-app' : 'web', online: navigator.onLine },
      });
      setSent(true); setSummary('');
      setTimeout(() => { setOpen(false); setSent(false); }, 2200);
    } catch (e: any) {
      setError(e?.message ?? String(e));
    } finally { setBusy(false); }
  };
  return (
    <>
      {open && (
        <div className="dock-panel card al-report" role="dialog" aria-label="Report a problem" data-testid="report-panel">
          <div className="row between"><strong><i className="fa-solid fa-flag" aria-hidden /> Report a problem</strong><button type="button" className="btn ghost small" onClick={() => setOpen(false)} aria-label="Close">✕</button></div>
          {sent ? <div className="ok-box" role="status">Sent{isGM ? '. It is in Setup → Audit log.' : ' to the GM. Thanks!'}</div> : (
            <form className="stack tight" onSubmit={(e) => { e.preventDefault(); if (summary.trim().length >= 3) void send(); }}>
              <div className="tabs al-cats" role="radiogroup" aria-label="What kind of problem">
                {CATEGORIES.map(([v, label]) => <button key={v} type="button" role="radio" aria-checked={category === v} className={`btn small${category === v ? ' on' : ''}`} onClick={() => setCategory(v)}>{label}</button>)}
              </div>
              <textarea className="input al-summary" rows={4} maxLength={2000} placeholder="What went wrong? What were you doing when it happened?" aria-label="What went wrong" value={summary} onChange={(e) => setSummary(e.target.value)} autoFocus />
              <span className="tiny muted">Sent with it: this page, the last pages you opened{errors ? `, and ${errors} recent error${errors === 1 ? '' : 's'} from this app` : ''}. Nothing you typed elsewhere.</span>
              <ErrorBox error={error} />
              <button type="submit" className="btn primary" disabled={busy || summary.trim().length < 3}>{busy ? 'Sending…' : isGM ? 'Save report' : 'Send to the GM'}</button>
            </form>
          )}
        </div>
      )}
      <DockButton order={95} icon="fa-flag" label={openReports.data?.open ? `Report a problem (${openReports.data.open} open)` : 'Report a problem'} badge={openReports.data?.open || undefined} active={open} onClick={() => setOpen((o) => !o)} testId="dock-report" />
    </>
  );
}
