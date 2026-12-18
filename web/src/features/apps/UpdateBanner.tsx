// Inside the Android or desktop app: when this server has a newer build, a small banner
// offers it, or, with "Update automatically" on, the update starts by itself (once a session).
// A version skipped on This device is left alone, and nothing starts by itself while the table
// plays or the GM's Pre-flight readies a session: the app would close mid-game.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { appInfo, autoUpdateOn, skippedVersion, sourceBuildFor, startUpdate, updateFor } from '../../lib/nativeApp.ts';
import { useWorld } from '../../lib/world.tsx';
import { useBuilds, useUpdateEvents } from './useBuilds.ts';

const SEEN = 'alx.update.started';

export default function UpdateBanner() {
  const app = appInfo();
  if (!app) return null;
  return <Banner />;
}

function Banner() {
  const { w, info, isGM } = useWorld();
  const b = useBuilds();
  const ev = useUpdateEvents();
  const [hidden, setHidden] = useState(false);
  const found = updateFor(appInfo(), b.data);
  const next = found && found.version !== skippedVersion() ? found : null;

  useEffect(() => {
    if (!next || !autoUpdateOn()) return;
    let off = false;
    void (async () => {
      if (await atTheTable(w, isGM)) return; // the banner below still offers it
      if (off) return;
      try { if (sessionStorage.getItem(SEEN) === next.version) return; sessionStorage.setItem(SEEN, next.version ?? ''); } catch { return; }
      await b.ticket(next.file).then(startUpdate).catch(() => {});
    })();
    return () => { off = true; };
  }, [next?.file]); // eslint-disable-line react-hooks/exhaustive-deps

  if (ev && !hidden) {
    return (
      <div className="update-banner" role="status" data-testid="update-banner">
        <span className="grow">{ev.message}</span>
        <button type="button" className="icon-btn" aria-label="Hide" onClick={() => setHidden(true)}><i className="fa-solid fa-xmark" aria-hidden="true" /></button>
      </div>
    );
  }
  const src = sourceBuildFor(appInfo(), b.data);
  if (src && !hidden && b.data?.source && b.data.source.version !== skippedVersion()) {
    return (
      <div className="update-banner" role="status" data-testid="update-banner">
        <span className="grow">Alexandria {b.data.source.version} is out, but this server has no build for this computer yet. You can build it here.</span>
        <Link to={`/w/${info.slug}${isGM ? '/gm' : ''}/app`} className="btn small" onClick={() => setHidden(true)}>How</Link>
        <button type="button" className="icon-btn" aria-label="Not now" onClick={() => setHidden(true)}><i className="fa-solid fa-xmark" aria-hidden="true" /></button>
      </div>
    );
  }
  if (!next || hidden) return null;
  return (
    <div className="update-banner" role="status" data-testid="update-banner">
      <span className="grow">Alexandria {next.version} is ready on this server.</span>
      <Link to={`/w/${info.slug}${isGM ? '/gm' : ''}/app`} className="btn small" onClick={() => setHidden(true)}>Update</Link>
      <button type="button" className="icon-btn" aria-label="Not now" onClick={() => setHidden(true)}><i className="fa-solid fa-xmark" aria-hidden="true" /></button>
    </div>
  );
}

/** A session runs (table chat or recording), or the GM's Pre-flight is readying or holding one. */
async function atTheTable(w: { call: <T>(m: string, p: string) => Promise<T> }, isGM: boolean): Promise<boolean> {
  try {
    const c = await w.call<{ session: unknown }>('GET', '/sessionchat/current');
    if (c.session) return true;
    if (!isGM) return false;
    const pf = await w.call<{ run: { done: boolean; stopped: boolean; holdUntil: string | null } | null; sessionRunning: boolean; modelsHeld: boolean }>('GET', '/preflight');
    if (pf.sessionRunning || pf.modelsHeld) return true;
    const r = pf.run;
    return !!r && !r.stopped && (!r.done || (!!r.holdUntil && Date.parse(r.holdUntil) > Date.now()));
  } catch { return true; } // not sure: wait, the banner still offers it
}
