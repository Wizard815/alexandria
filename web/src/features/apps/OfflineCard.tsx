// On This device: what is kept for offline use, and "Download now" to save everything at once
// before going somewhere with no signal. The app saves as you go anyway (lib/prefetch.ts);
// this fetches every screen and library page again, and asks the device to keep the copy.
import { useEffect, useState } from 'react';
import { useWorld } from '../../lib/world.tsx';
import { accountStats, formatSize } from '../../lib/offline.ts';
import { lastFullSave, prefetchWorld } from '../../lib/prefetch.ts';
import { sinceText, useNet } from '../../lib/net.ts';
import { ErrorBox, useAction } from '../../ui/index.tsx';

/** The app shell opens with no connection only through the service worker, which needs https (or localhost). */
const opensOffline = () => typeof window !== 'undefined' && window.isSecureContext && 'serviceWorker' in navigator;

export default function OfflineCard() {
  const { w, info } = useWorld();
  const net = useNet();
  const act = useAction();
  const scope = w.client.cacheScope;
  const [stats, setStats] = useState<{ count: number; bytes: number } | null>(null);
  const [kept, setKept] = useState<boolean | null>(null);
  const [when, setWhen] = useState<string | null>(() => lastFullSave(scope, info.id));
  const [done, setDone] = useState(false);

  const refresh = async () => {
    if (scope) setStats(await accountStats(scope));
    setWhen(lastFullSave(scope, info.id));
    try { setKept((await navigator.storage?.persisted?.()) ?? null); } catch { setKept(null); }
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void refresh(); }, [scope, info.id]);

  const download = () => act.run(async () => {
    setDone(false);
    if (!net.online) throw new Error('No connection right now. Download while you are online.');
    // Ask the device not to clear the copy when storage runs low (Android and desktop say yes or no at once; Safari decides itself).
    try { if (navigator.storage?.persist) setKept(await navigator.storage.persist()); } catch { /* not offered */ }
    await prefetchWorld(w, info.role, new AbortController().signal, info.id, true);
    await refresh();
    setDone(true);
  });

  const p = net.prefetch;
  return (
    <section className="card stack tight" aria-labelledby="offline-h" data-testid="offline">
      <h2 id="offline-h">Offline</h2>
      <p className="small">
        Alexandria keeps a copy of {info.name} on this device as you use it: {info.role === 'gm' ? 'the screens you use' : 'your sheet, inventory and spells'}, every library page you can see, the calendar, people and the map pins.
        {' '}With no signal you can read all of it; changes wait until you are back online.
      </p>
      <ErrorBox error={act.error} />
      <p className="small" role="status" data-testid="offline-status">
        {stats ? <>Saved here: {stats.count} {stats.count === 1 ? 'item' : 'items'}, {formatSize(stats.bytes)}.</> : 'Checking what is saved…'}
        {when ? <> Last full download {sinceText(when)}.</> : null}
        {done && !act.busy ? <> <strong>Done.</strong></> : null}
      </p>
      {act.busy && p && p.total > 0 && <p className="small" aria-live="polite">Saving {p.done} of {p.total} {p.label}…</p>}
      <div className="row">
        <button type="button" className="btn" disabled={act.busy || !net.online} onClick={() => void download()} data-testid="offline-download">
          <i className="fa-solid fa-download" aria-hidden="true" /> {act.busy ? 'Downloading…' : 'Download everything now'}
        </button>
      </div>
      {kept === false && <p className="tiny faint">This device may clear the copy if it runs low on space. Installing Alexandria (or the app) makes that less likely.</p>}
      {!opensOffline() && (
        <p className="tiny faint" data-testid="offline-http">
          This server's address is not https, so Alexandria can't open from scratch with no signal here: the copy shows only while the app is already open. Ask your GM to put the server behind https (see Hosting) to open it offline too.
        </p>
      )}
    </section>
  );
}
