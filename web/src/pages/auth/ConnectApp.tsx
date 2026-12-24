// An outside AI app asked Alexandria for a connection: OAuth (the app sent the browser here with ?request=) or a device
// code (the app showed a code, the person opens /connect?code= or types it). The person picks a world and read or
// write, and approves or says no. The app only gets its key after that, when it redeems its code.
import { useEffect, useState, type FormEvent } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../../lib/auth.tsx';
import { ErrorBox, Field, useAction } from '../../ui/index.tsx';

const RADIO: React.CSSProperties = { display: 'flex', alignItems: 'flex-start', gap: 10 };

interface AppRequest { id: string; kind: 'code' | 'device'; clientName: string; scope: 'read' | 'write'; returnsTo: string | null; expiresAt: string }

function Shell({ title, lead, children }: { title: string; lead?: string; children: React.ReactNode }) {
  return (
    <div className="t-fantasy" style={{ display: 'flex', justifyContent: 'center', padding: '8vh 16px' }}>
      <div className="stack loose" style={{ width: 'min(480px, 100%)' }}>
        <div className="stack tight" style={{ textAlign: 'center' }}>
          <span style={{ fontFamily: 'var(--font-head)', fontSize: 30, fontWeight: 700, color: 'var(--accent)', letterSpacing: '0.08em' }}>Alexandria</span>
          <h1 style={{ fontSize: 22 }}>{title}</h1>
          {lead && <p className="muted">{lead}</p>}
        </div>
        <div className="card gold">{children}</div>
      </div>
    </div>
  );
}

export default function ConnectApp() {
  const { client, me, needsSetup } = useAuth();
  const params = new URLSearchParams(window.location.search);
  const [ref, setRef] = useState(params.get('request') ?? params.get('code') ?? '');
  const [typed, setTyped] = useState('');
  const [req, setReq] = useState<AppRequest | null>(null);
  const [worldId, setWorldId] = useState('');
  const [access, setAccess] = useState<'read' | 'write'>('read');
  const [done, setDone] = useState<'approved' | 'denied' | null>(null);
  const load = useAction();
  const act = useAction();
  const worlds = (me?.worlds ?? []).filter((w) => w.role === 'gm' || w.role === 'player');
  const world = worlds.find((w) => w.id === worldId);

  useEffect(() => {
    if (!me || !ref) return;
    void load.run(async () => {
      const r = await client.request<{ request: AppRequest }>('GET', `/api/connect/requests/${encodeURIComponent(ref)}`);
      setReq(r.request);
      if (worlds.length === 1) setWorldId(worlds[0].id);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me, ref]);
  useEffect(() => { setAccess(req?.scope === 'write' && world?.role === 'gm' ? 'write' : 'read'); }, [req, world]);

  if (needsSetup) return <Navigate to="/setup" replace />;
  if (!me) return <Navigate to={`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`} replace />;

  const decide = (approve: boolean) => void act.run(async () => {
    const r = await client.request<{ redirect: string | null }>('POST', `/api/connect/requests/${encodeURIComponent(ref)}/decide`, { approve, worldId, access });
    setDone(approve ? 'approved' : 'denied');
    if (r.redirect) window.location.assign(r.redirect);
  });

  if (done) {
    return (
      <Shell title={done === 'approved' ? 'Connected' : 'Not connected'}>
        <p>{done === 'approved'
          ? `${req?.clientName ?? 'The app'} can now use ${world?.name ?? 'your world'}${access === 'write' ? ', and make changes as the GM' : ', read-only'}. ${req?.kind === 'code' ? 'Taking you back to it…' : 'Go back to the app: it finishes by itself.'}`
          : 'The app was told no. Nothing was shared.'}</p>
        <p className="small muted">You can cut it off any time under Connect an AI in the world, where it shows as “{req?.clientName} (connected app)”.</p>
      </Shell>
    );
  }

  if (!ref || (!req && load.error)) {
    const submit = (e: FormEvent) => { e.preventDefault(); setRef(typed.trim()); };
    return (
      <Shell title="Connect an app" lead="An AI app or agent asked to connect to Alexandria and showed you a code.">
        <form className="stack" onSubmit={submit}>
          <Field label="The code the app showed you"><input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="ABCD-EFGH" autoCapitalize="characters" autoComplete="off" required /></Field>
          <ErrorBox error={load.error} />
          <button type="submit" className="btn primary">Continue</button>
        </form>
      </Shell>
    );
  }
  if (!req) return <Shell title="Connect an app"><p className="muted">Looking up the app…</p></Shell>;

  return (
    <Shell title={`${req.clientName} wants to connect`} lead="It would use Alexandria's tools with your access in one world. Only say yes to an app you started yourself.">
      <div className="stack">
        {req.returnsTo && <p className="small muted" style={{ margin: 0 }}>After you answer, you go back to <span className="mono">{req.returnsTo}</span>.</p>}
        {req.kind === 'device' && <p className="small muted" style={{ margin: 0 }}>Check that the app shows the same code: <span className="mono">{ref.toUpperCase()}</span></p>}
        <Field label="World">
          <select value={worldId} onChange={(e) => setWorldId(e.target.value)}>
            <option value="">Pick a world…</option>
            {worlds.map((w) => <option key={w.id} value={w.id}>{w.name} ({w.role === 'gm' ? 'GM' : w.character_name ?? 'player'})</option>)}
          </select>
        </Field>
        <fieldset className="stack tight" style={{ border: 0, padding: 0, margin: 0 }}>
          <label style={RADIO}><input type="radio" name="access" checked={access === 'read'} onChange={() => setAccess('read')} /> <span><strong>Read only</strong>: look things up; sees only what you can see</span></label>
          <label style={world?.role === 'gm' ? RADIO : { ...RADIO, opacity: 0.5 }}><input type="radio" name="access" disabled={world?.role !== 'gm'} checked={access === 'write'} onChange={() => setAccess('write')} /> <span><strong>Make changes</strong> as the GM{world && world.role !== 'gm' ? ' (GM only)' : ''}</span></label>
        </fieldset>
        <ErrorBox error={act.error} />
        <div className="row">
          <button type="button" className="btn primary" disabled={act.busy || !worldId} onClick={() => decide(true)}>Allow</button>
          <button type="button" className="btn" disabled={act.busy} onClick={() => decide(false)}>Don’t allow</button>
        </div>
      </div>
    </Shell>
  );
}
