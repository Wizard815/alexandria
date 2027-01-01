// On This device: download any app build this server hosts (signed in), and, inside the
// Android or desktop app, update this app from here, by hand or automatically.
import { useState } from 'react';
import { appInfo, autoUpdateOn, compareVersions, inApp, otherBuilds, setAutoUpdate, skippedVersion, skipVersion, sourceBuildFor, startUpdate, updateFor, type Build } from '../../lib/nativeApp.ts';
import { BuildFromSource, browserPlatform } from './BuildFromSource.tsx';
import { isIOS } from '../../lib/install.tsx';
import { ErrorBox, useAction } from '../../ui/index.tsx';
import { PLATFORM_NAMES, sizeText, useBuilds, useUpdateEvents } from './useBuilds.ts';

export function UpdateCard() {
  const app = appInfo();
  const b = useBuilds();
  const ev = useUpdateEvents();
  const act = useAction();
  const [auto, setAuto] = useState(autoUpdateOn());
  const [skipped, setSkipped] = useState(skippedVersion());
  if (!app) return null;
  const next = updateFor(app, b.data);
  const latest = b.data?.latest[app.platform];
  const src = sourceBuildFor(app, b.data);
  const update = () => act.run(async () => { const t = await b.ticket(next!.file); startUpdate(t); });
  const install = (x: Build) => act.run(async () => {
    if (!window.confirm(`Install Alexandria ${x.version} instead of ${app.version}? The app closes and opens again.`)) return;
    startUpdate(await b.ticket(x.file));
  });
  const skip = (v: string | null) => { skipVersion(v); setSkipped(v); };
  const others = otherBuilds(app, b.data);
  return (
    <section className="card" aria-labelledby="upd-h" data-testid="update-card">
      <h2 id="upd-h">Updates</h2>
      <p className="small">This app: <strong>{app.version}</strong> ({PLATFORM_NAMES[app.platform] ?? app.platform}). {latest ? <>On this server: <strong>{latest.version ?? 'a build with no version'}</strong>.</> : b.data ? 'This server has no build for it yet.' : 'Checking this server…'}</p>
      <ErrorBox error={act.error ?? b.error} />
      {next ? (
        <div className="row">
          <button type="button" className="btn" disabled={act.busy} onClick={() => void update()} data-testid="update-now"><i className="fa-solid fa-download" aria-hidden="true" /> Update to {next.version}</button>
          <span className="tiny faint">{sizeText(next.size)}</span>
          {skipped === next.version
            ? <span className="small muted">Skipped: no banner and no automatic update for it. <button type="button" className="btn small ghost" onClick={() => skip(null)} data-testid="unskip">Undo</button></span>
            : <button type="button" className="btn small ghost" onClick={() => skip(next.version)} data-testid="skip-version">Skip this version</button>}
        </div>
      ) : src && b.data?.source ? (
        <BuildFromSource platform={src} version={b.data.source.version} pending={b.data.source.pending.includes(src)} review={b.data.source.review} buildTicket={b.buildTicket} />
      ) : latest ? <p className="small muted">You have the newest version.</p> : null}
      {ev && <p className="small" role="status" data-testid="update-status">{ev.message}</p>}
      {!!others.length && (
        <details className="small" data-testid="go-back">
          <summary>Go back to another version</summary>
          <p className="tiny faint">If an update misbehaves, install the one before it. The server keeps the previous build of each platform. Skip the newer one too, or it is offered again.</p>
          <ul className="dl-list">
            {others.map((x) => (
              <li key={x.file}>
                <span className="grow"><strong>{x.version}</strong>{x.by && <span className="muted"> · built by {x.by}</span>}<br /><span className="tiny faint">{x.file} · {sizeText(x.size)}</span></span>
                <button type="button" className="btn small" disabled={act.busy} onClick={() => void install(x)} aria-label={`Install ${x.version}`}><i className="fa-solid fa-clock-rotate-left" aria-hidden="true" /> Install</button>
              </li>
            ))}
          </ul>
        </details>
      )}
      <label className="row small" style={{ gap: 8, flexWrap: 'nowrap' }}>
        <input type="checkbox" checked={auto} onChange={(e) => { setAuto(e.target.checked); setAutoUpdate(e.target.checked); }} data-testid="auto-update" />
        <span>Update automatically when this server has a newer version (never during a session or Pre-flight)</span>
      </label>
      <p className="tiny faint">
        {app.platform === 'android' ? 'Android asks you to confirm each install, and once to allow Alexandria to install apps.'
          : app.platform === 'windows' ? 'The installer runs with a progress bar; Alexandria closes for it, then open it again.'
          : app.platform === 'macos' ? 'The new version replaces this one where it is and opens again (if it cannot, it opens in Finder to drag into Applications).'
          : 'The new version installs to ~/.local and restarts.'}
        {' '}Downloads are checked against the server's checksum before anything installs.
      </p>
    </section>
  );
}

export function Downloads() {
  const b = useBuilds();
  const act = useAction();
  const app = appInfo();
  const list = b.data?.builds ?? [];
  // The newest build per platform first; older ones stay available below it.
  const download = (x: Build) => act.run(async () => {
    const t = await b.ticket(x.file);
    if (inApp()) { window.open(t.url, '_blank'); return; } // the system browser downloads it
    const a = document.createElement('a');
    a.href = t.url; a.download = x.file; a.rel = 'noopener';
    document.body.appendChild(a); a.click(); a.remove();
  });
  // A Mac or Linux browser with no app, when the server has no build of its own version for it.
  const here = !inApp() ? browserPlatform() : null;
  const s = b.data?.source;
  const buildHere = here && s?.platforms.includes(here) && compareVersions(b.data?.latest[here]?.version ?? null, s.version) < 0 ? here : null;
  if (b.data && !list.length && !buildHere) return null;
  return (
    <section className="card" aria-labelledby="dl-h" data-testid="downloads">
      <h2 id="dl-h">Download from this server</h2>
      <p className="small muted">The apps, straight from your GM's server. {isIOS() ? 'On iPhone, install from Safari instead (above).' : ''}</p>
      <ErrorBox error={act.error ?? b.error} />
      <ul className="dl-list">
        {list.map((x) => (
          <li key={x.file}>
            <span className="grow">
              <strong>{PLATFORM_NAMES[x.platform]}</strong>{x.arch !== 'universal' && <span className="muted"> · {x.arch}</span>}
              {' '}<span className="muted">{x.version ?? x.release ?? ''}</span>
              {b.data?.latest[x.platform]?.file !== x.file && <span className="chip">older</span>}
              {app?.platform === x.platform && b.data?.latest[x.platform]?.file === x.file && <span className="chip gold">this app</span>}
              <br /><span className="tiny faint">{x.file} · {sizeText(x.size)}</span>
            </span>
            <button type="button" className="btn small" disabled={act.busy} onClick={() => void download(x)} aria-label={`Download ${x.file}`}><i className="fa-solid fa-download" aria-hidden="true" /> Download</button>
          </li>
        ))}
      </ul>
      {buildHere && s && <BuildFromSource platform={buildHere} version={s.version} pending={s.pending.includes(buildHere)} review={s.review} buildTicket={b.buildTicket} />}
    </section>
  );
}
