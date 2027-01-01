// Admin, Addons: the addon packages on this server (docs/ADDONS.md). The build compiles only the Base System; addons,
// plugins and rules are packages the admin installs, turns off, updates (one, or all) and removes here while
// Alexandria runs. Updates come from sources: a release's catalog.json, a Forgejo or GitHub release, or another
// Alexandria server that shares its addons.
import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../../lib/auth.tsx';
import { ErrorBox, Modal, PageHead, Switch, Tabs, useAction } from '../../ui/index.tsx';
import { MoreMenu } from '../../ui/MoreMenu.tsx';

interface Installed {
  id: string; name: string; kind: 'addon' | 'plugin' | 'rules'; parent: string | null; summary: string; gameSystem: string | null;
  version: string; previous: string | null; on: boolean; from: string; installedAt: string; needs: Record<string, string>;
  running: boolean; compiledIn: string[]; problem: string | null; neededBy: string[]; web: boolean;
  /** Worlds that have it on (rules packages: every world, switched under House rules). */
  worlds: number; inWorlds: string[];
}
interface View {
  base: { version: string; release: string }; worldCount: number; folder: string; bundled: string | null; sharing: boolean;
  addons: Installed[]; builtIn: { id: string; version: string }[]; removed: string[]; sources: string[];
}
interface Offer { id: string; name: string; kind: string; summary: string; gameSystem: string | null; latest: string; source: string; installed: string | null; newer: boolean; rebuilt?: boolean; missing: string[]; size: number }
interface Updates {
  sources: { url: string; ok: boolean; error: string | null; name: string | null; count: number }[];
  base: { current: string; latest: string | null; release: string | null; notes: string | null; newer: boolean };
  addons: Offer[];
}

const KIND: Record<string, string> = { addon: 'Addon', plugin: 'Plugin', rules: 'Rules' };
const fromText = (f: string) => (f === 'bundled' ? 'came with this build' : f === 'upload' ? 'uploaded' : `from ${f.replace(/^https?:\/\//, '').split('/')[0]}`);

export default function AdminAddons() {
  const { client } = useAuth();
  const [data, setData] = useState<View | null>(null);
  const [updates, setUpdates] = useState<Updates | null>(null);
  const [tab, setTab] = useState<'installed' | 'get' | 'sources'>('installed');
  const [sourcesText, setSourcesText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [sending, setSending] = useState<Installed | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const act = useAction();

  const show = (v: View) => { setData(v); setSourcesText(v.sources.join('\n')); };
  const load = async () => { try { show(await client.request('GET', '/api/admin/addons')); setError(null); } catch (e: any) { setError(e.message ?? String(e)); } };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, []);

  const check = () => act.run(async () => { setUpdates(await client.request('GET', '/api/admin/addons/updates')); });
  const post = (path: string, body?: unknown, done?: string) => act.run(async () => {
    show(await client.request('POST', `/api/admin/addons${path}`, body));
    if (done) setNote(done);
    if (updates) setUpdates(await client.request('GET', '/api/admin/addons/updates'));
  });
  const remove = (a: Installed) => act.run(async () => {
    if (!window.confirm(`Remove ${a.name}? Its files leave this server. Worlds keep their data, and installing it again brings it back.`)) return;
    show(await client.request('DELETE', `/api/admin/addons/${encodeURIComponent(a.id)}`));
    setNote(`${a.name} removed. Players get the change when their page reloads.`);
  });
  const upload = (f: File) => act.run(async () => {
    const r = await fetch(`${client.baseUrl}/api/admin/addons/upload`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', ...(client.token ? { Authorization: `Bearer ${client.token}` } : {}) }, body: f });
    const j = await r.json().catch(() => null);
    if (!r.ok) throw new Error(j?.error ?? `Upload failed (${r.status})`);
    show(j);
    setNote(`${j.installed.id} ${j.installed.version} installed and running. A new addon starts off in every world: send it to worlds (⋯ → Send to worlds…), or a GM turns it on under World settings → Addons. An update reaches the worlds that already have it when their page reloads.`);
    if (file.current) file.current.value = '';
  });
  const saveSources = () => act.run(async () => {
    const list = sourcesText.split(/\s+/).filter(Boolean);
    await client.request('PUT', '/api/admin/addons/sources', { sources: list });
    await load();
    setNote('Sources saved.');
  });

  const offer = (id: string) => updates?.addons.find((o) => o.id === id);
  const newerCount = updates?.addons.filter((o) => o.newer).length ?? 0;
  const notInstalled = updates?.addons.filter((o) => !o.installed) ?? [];

  return (
    <div className="stack" data-testid="admin-addons">
      <PageHead title="Addons" lead="This server's build is the Base System, and every world gets it. Addons, plugins and rules are packages: install, update, turn off or remove them here while Alexandria runs, with no rebuild and no restart, and send each one to the worlds that should have it." />
      <ErrorBox error={act.error ?? error} />
      {note && <div className="card small" role="status">{note}</div>}

      <section className="card stack tight" data-testid="addons-base">
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <span><strong>Base System</strong> <span className="tiny muted">v{data?.base.version ?? '…'} · {data?.base.release}</span></span>
          <span className="row" style={{ gap: 6 }}>
            <button type="button" className="btn small" disabled={act.busy} onClick={() => void check()} data-testid="addons-check">Check for updates</button>
            {newerCount > 0 && <button type="button" className="btn small primary" disabled={act.busy} onClick={() => void post('/update-all', undefined, 'Every addon with a newer version was updated.')} data-testid="addons-update-all">Update all ({newerCount})</button>}
          </span>
        </div>
        {updates && (updates.base.newer
          ? <div className="small" data-testid="addons-base-newer">Base System {updates.base.latest}{updates.base.release ? ` (${updates.base.release})` : ''} is out. Update the server itself (Docker: <code>docker compose pull &amp;&amp; docker compose up -d</code>); the desktop and phone apps follow it on their own, and addons stay as they are.{updates.base.notes && <> <a href={updates.base.notes} target="_blank" rel="noreferrer">What changed</a></>}</div>
          : <div className="tiny muted">The Base System is up to date{updates.sources.some((s) => !s.ok) ? ' (some sources did not answer, see Sources)' : ''}.</div>)}
      </section>

      <Tabs label="Addons" value={tab} onChange={setTab} items={[['installed', `Installed${data ? ` (${data.addons.length})` : ''}`], ['get', 'Get more'], ['sources', 'Sources']]} />

      {tab === 'installed' && (
        <div className="stack tight">
          {data && !data.addons.length && <p className="small">No addon packages yet. Get some from a source, or upload a <code>.alxaddon</code> file under Get more.</p>}
          {data?.addons.map((a) => {
            const o = offer(a.id);
            return (
              <section key={a.id} className="card stack tight" data-testid={`addon-${a.id}`}>
                <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
                  <span>
                    <strong>{a.name}</strong>{' '}
                    <span className="tiny muted">{KIND[a.kind]}{a.parent ? ` of ${a.parent}` : ''} · v{a.version}{a.gameSystem ? ` · ${a.gameSystem}` : ''} · {fromText(a.from)}</span>
                  </span>
                  <span className="row" style={{ gap: 6 }}>
                    <Switch checked={a.on} label={`${a.name} on`} onChange={(v) => { if (!act.busy) void post(`/${encodeURIComponent(a.id)}/${v ? 'on' : 'off'}`); }} />
                    <MoreMenu label={a.name} testid={`addon-more-${a.id}`} items={[
                      { label: o?.rebuilt ? `Update to the new build of ${o?.latest}` : `Update to ${o?.latest}`, short: 'Update', outside: true, tone: 'primary', hidden: !o?.newer, run: () => void post(`/${encodeURIComponent(a.id)}/install`, { source: o!.source }, `${a.name} updated to ${o?.latest}.`) },
                      { label: 'Send to worlds…', hidden: a.kind === 'rules', run: () => setSending(a) },
                      { label: `Go back to ${a.previous}`, hidden: !a.previous, run: () => void post(`/${encodeURIComponent(a.id)}/back`, undefined, `${a.name} is back on ${a.previous}.`) },
                      { label: 'Remove', danger: true, run: () => void remove(a) },
                    ]} />
                  </span>
                </div>
                {a.summary && <div className="small">{a.summary}</div>}
                <div className="tiny muted">
                  {!a.on ? 'Off: hidden in every world. Its data is kept.' : a.running ? 'Running.' : 'Not running.'}
                  {a.kind !== 'rules' && <span data-testid={`addon-worlds-${a.id}`}>{` In ${a.worlds} of ${data.worldCount} world${data.worldCount === 1 ? '' : 's'}.`}</span>}
                  {Object.keys(a.needs).length ? ` Needs ${Object.entries(a.needs).map(([k, r]) => `${k} ${r}`).join(', ')}.` : ''}
                  {a.neededBy.length ? ` Needed by ${a.neededBy.join(', ')}.` : ''}
                  {a.compiledIn.length ? ` Its server part is compiled into this build, so that copy runs.` : ''}
                </div>
                {a.problem && <div className="tiny" role="alert" style={{ color: 'var(--red, #c55)' }}>{a.problem}</div>}
              </section>
            );
          })}
          {!!data?.builtIn.length && (
            <details className="card">
              <summary className="small">Compiled into this build ({data.builtIn.length})</summary>
              <p className="tiny muted">The Base System still reaches into these, so they are part of the build for now and update with it. They become packages as they are untangled (docs/PARTS.md).</p>
              <div className="tiny">{data.builtIn.map((b) => `${b.id} ${b.version}`).join(' · ')}</div>
            </details>
          )}
        </div>
      )}

      {tab === 'get' && (
        <div className="stack tight">
          <section className="card stack tight">
            <strong className="small">Upload a package</strong>
            <input ref={file} type="file" accept=".alxaddon,application/gzip,application/octet-stream" data-testid="addons-upload" disabled={act.busy}
              onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); }} />
            <span className="tiny muted">Each file inside is checked against the package's own list before anything is installed.</span>
          </section>
          {!updates && <button type="button" className="btn small" disabled={act.busy} onClick={() => void check()}>See what the sources offer</button>}
          {updates && !notInstalled.length && <p className="small muted">Nothing new from the sources.</p>}
          {notInstalled.map((o) => (
            <section key={o.id} className="card stack tight" data-testid={`offer-${o.id}`}>
              <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
                <span><strong>{o.name}</strong> <span className="tiny muted">{KIND[o.kind] ?? o.kind} · v{o.latest}{o.gameSystem ? ` · ${o.gameSystem}` : ''}</span></span>
                <button type="button" className="btn small primary" disabled={act.busy || o.missing.length > 0} onClick={() => void post(`/${encodeURIComponent(o.id)}/install`, { source: o.source }, `${o.name} installed and running.`)}>Install</button>
              </div>
              {o.summary && <div className="small">{o.summary}</div>}
              {o.missing.length > 0 && <div className="tiny muted">Needs {o.missing.join(', ')} first.</div>}
            </section>
          ))}
        </div>
      )}

      {tab === 'sources' && (
        <section className="card stack tight">
          <label className="small" htmlFor="addon-sources"><strong>Update sources</strong>, one address per line</label>
          <textarea id="addon-sources" rows={4} value={sourcesText} onChange={(e) => setSourcesText(e.target.value)} placeholder="https://github.com/Wizard815/alexandria/releases/latest/download/catalog.json" />
          <span className="tiny muted">A release's <code>catalog.json</code> (GitHub or Forgejo), a web folder with one, or another Alexandria server that shares its addons (<code>https://its-address/api/addons/catalog</code>). When two sources have the same addon, the newest version wins.</span>
          <div><button type="button" className="btn small primary" disabled={act.busy} onClick={() => void saveSources()}>Save sources</button></div>
          {updates?.sources.map((s) => <div key={s.url} className="tiny">{s.ok ? '✓' : '✗'} {s.name ?? s.url}{s.ok ? ` (${s.count})` : `: ${s.error}`}</div>)}
          <div className="tiny muted">Folder: <code>{data?.folder}</code>{data?.sharing ? '. This server shares its addons with other servers.' : ''}</div>
        </section>
      )}
      {sending && data && <SendToWorlds addon={sending} onClose={() => setSending(null)} onDone={(v, text) => { show(v); setNote(text); setSending(null); }} />}
    </div>
  );
}

/** The gateway sends an addon to the worlds it picks (what the addon needs comes too), or takes it out of them. */
function SendToWorlds({ addon, onClose, onDone }: { addon: Installed; onClose: () => void; onDone: (v: View, note: string) => void }) {
  const { client } = useAuth();
  const [worlds, setWorlds] = useState<{ id: string; name: string }[] | null>(null);
  const [picked, setPicked] = useState(() => new Set(addon.inWorlds));
  const act = useAction();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void act.run(async () => { setWorlds(await client.request('GET', '/api/admin/worlds')); }); }, []);
  const save = () => act.run(async () => {
    const add = [...picked].filter((w) => !addon.inWorlds.includes(w));
    const drop = addon.inWorlds.filter((w) => !picked.has(w));
    let v: (View & { skipped?: { world: string; why: string }[] }) | null = null;
    if (add.length) v = await client.request('PUT', `/api/admin/addons/${encodeURIComponent(addon.id)}/worlds`, { worlds: add, on: true });
    if (drop.length) v = await client.request('PUT', `/api/admin/addons/${encodeURIComponent(addon.id)}/worlds`, { worlds: drop, on: false });
    if (!v) { onClose(); return; }
    const kept = v.skipped?.length ? ` Kept in ${v.skipped.length} world${v.skipped.length === 1 ? '' : 's'} where another addon needs it.` : '';
    onDone(v, `${addon.name} is in ${v.addons.find((a) => a.id === addon.id)?.worlds ?? 0} world(s) now. People there get it when their page reloads.${kept}`);
  });
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  return (
    <Modal title={`Send ${addon.name} to worlds`} onClose={onClose}>
      <div className="stack tight" data-testid="addon-send">
        <ErrorBox error={act.error} />
        <p className="small muted">Everyone gets the Base System. The worlds you tick also get {addon.name}{Object.keys(addon.needs).length ? ' and what it needs' : ''}. A world's GM can change this under World settings → Addons.</p>
        {!worlds ? <p className="small muted">Loading worlds…</p> : !worlds.length ? <p className="small">No worlds yet.</p> : (
          <>
            <div className="row" style={{ gap: 6 }}>
              <button type="button" className="btn small" onClick={() => setPicked(new Set(worlds.map((w) => w.id)))}>All</button>
              <button type="button" className="btn small" onClick={() => setPicked(new Set())}>None</button>
            </div>
            {worlds.map((w) => (
              <label key={w.id} className="row" style={{ gap: 8 }}>
                <input type="checkbox" checked={picked.has(w.id)} onChange={() => toggle(w.id)} /> {w.name}
              </label>
            ))}
          </>
        )}
        <div className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
          <button type="button" className="btn small" onClick={onClose}>Cancel</button>
          <button type="button" className="btn small primary" disabled={act.busy || !worlds} onClick={() => void save()} data-testid="addon-send-save">Save</button>
        </div>
      </div>
    </Modal>
  );
}
