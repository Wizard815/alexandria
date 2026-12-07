// Admin, Code mods: whole new parts of Alexandria written in code (docs/CODE_MODS.md). The admin approves each one for
// its files as they are; it loads when Alexandria restarts, and each world's GM still turns its house rule on.
import { useEffect, useState } from 'react';
import { useAuth } from '../../lib/auth.tsx';
import { ErrorBox, PageHead, Switch, useAction } from '../../ui/index.tsx';

interface CodeMod { id: string; name: string; version: string | null; author: string; summary: string; approved: boolean; changed: boolean; loaded: boolean; error: string | null; restart: boolean }

export default function AdminCodeMods() {
  const { client } = useAuth();
  const [data, setData] = useState<{ folder: string; mods: CodeMod[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const act = useAction();
  const load = async () => { try { setData(await client.request('GET', '/api/admin/code-mods')); setError(null); } catch (e: any) { setError(e.message ?? String(e)); } };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, []);
  const approve = (m: CodeMod, on: boolean) => act.run(async () => {
    if (on && !window.confirm(`Approve ${m.name}? A code mod runs with the full power of this server: it can read and change every world. Only approve code you trust.`)) return;
    await client.request('PUT', `/api/admin/code-mods/${encodeURIComponent(m.id)}`, { approved: on });
    await load();
  });
  return (
    <div className="stack" data-testid="admin-code-mods">
      <PageHead title="Code mods" lead="Whole new parts of Alexandria written in code. Approve one here, restart Alexandria, then each Game Master turns it on for their world under Mods." />
      <ErrorBox error={act.error ?? error} />
      <p className="small muted">Folder: <code>{data?.folder ?? '…'}</code>. Put each code mod in its own folder there. An approval is for the files as they are now: change a file and it waits for approval again.</p>
      {data && !data.mods.length && <p className="small">No code mods in the folder yet. The repo's <code>code-mods/examples</code> has one to copy.</p>}
      {data?.mods.map((m) => (
        <section key={m.id} className="card stack tight">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span><strong>{m.name}</strong> <span className="tiny muted">{m.version ? `v${m.version}` : ''}{m.author ? ` · ${m.author}` : ''}</span></span>
            <Switch checked={m.approved} label={`Approve ${m.name}`} onChange={(v) => { if (!act.busy) void approve(m, v); }} />
          </div>
          {m.summary && <div className="small">{m.summary}</div>}
          <div className="tiny muted">
            {m.loaded ? 'Running.' : 'Not running.'}
            {m.changed ? ' Its files changed since you approved it: check them and approve again.' : ''}
            {m.restart ? ' Restart Alexandria to apply.' : ''}
          </div>
          {m.error && <div className="tiny" role="alert" style={{ color: 'var(--red, #c55)' }}>{m.error}</div>}
        </section>
      ))}
    </div>
  );
}
