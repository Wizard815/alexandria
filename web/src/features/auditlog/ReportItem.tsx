// One problem report (sent with the flag in the corner) as a row that opens: what the person said, their app's recent
// errors, the server's log for them, and the GM's or admin's note and status. Used by the world's Audit log page (through
// /api/worlds/:world/auditlog) and the server admin's Problem reports page (through /api/admin/auditlog).
import { useState } from 'react';
import { ErrorBox, useAction } from '../../ui/index.tsx';

/** Calls the report API under its base (/api/worlds/:world/auditlog or /api/admin/auditlog). */
export type ReportCall = (method: string, path: string, body?: unknown) => Promise<unknown>;

export interface Entry { id: number; at: string; kind: string; name: string; level: string; who: string | null; role: string | null; status: number | null; ms: number | null; detail: unknown; server: boolean }
export interface ProblemReport {
  id: string; at: string; who: string | null; role: string | null; category: string; summary: string; page: string | null; status: string; note: string;
  client: { recent?: { at?: string; kind?: string; message?: string; path?: string; method?: string; status?: number; ms?: number }[]; pages?: { path?: string }[]; screen?: string; app?: string; online?: boolean } | null;
  server: Entry[];
  /** Admin view only: the summary or note quoted a secret page and was replaced. */
  hidden?: boolean; noteHidden?: boolean; world?: string; worldId?: string;
}

export const CATEGORY: Record<string, string> = { bug: 'Something broke', slow: 'Slow or stuck', wrong: 'Wrong information', idea: 'Idea', other: 'Other' };
export const STATUS: Record<string, [string, string]> = { open: ['red', 'Open'], fixed: ['green', 'Fixed'], wontfix: ['', 'Won’t fix'] };
export const LEVEL_ICON: Record<string, string> = { info: 'fa-circle-info', warn: 'fa-triangle-exclamation', error: 'fa-circle-xmark' };

export const when = (iso: string) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
export const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });

export function save(name: string, text: string, type: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export function ReportItem({ r, onChanged, call, world }: { r: ProblemReport; onChanged: () => Promise<void>; call: ReportCall; world?: string }) {
  const act = useAction();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState(r.note);
  const set = (status: string) => act.run(async () => { await call('PATCH', `/reports/${r.id}`, r.noteHidden ? { status } : { status, note }); await onChanged(); });
  const download = () => act.run(async () => { const f = (await call('GET', `/reports/${r.id}?format=md`)) as { file: string; type: string; text: string }; save(f.file, f.text, f.type); });
  const [tone, label] = STATUS[r.status] ?? ['', r.status];
  const recent = r.client?.recent ?? [];
  return (
    <div className={`al-prob ${r.status}`} data-testid="problem-report">
      <button type="button" className="al-row" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className={`chip tiny ${tone}`}>{label}</span>
        {world && <span className="chip tiny al-world" title="World">{world}</span>}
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
          {r.noteHidden ? <p className="tiny muted">{r.note}</p> : <textarea className="input" rows={2} maxLength={2000} placeholder="Your note: cause, fix, version it was fixed in" aria-label="GM note" value={note} onChange={(e) => setNote(e.target.value)} style={{ padding: '6px 10px' }} />}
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
