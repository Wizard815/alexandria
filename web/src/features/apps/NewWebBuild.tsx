// The web app comes from the server, so the apps and browsers get new code when the server is
// updated, but only once the page loads again. A page left open (the desktop app in the tray,
// a phone that keeps the app in memory, a browser tab) would go on running the old code against
// the new server. This looks at the server's index.html now and then (when the page comes back
// into view, and every 15 minutes while it is in view) and, when its main script is not the one
// this page runs, offers a reload. Nothing reloads by itself, so nothing typed is lost.
import { useEffect, useState } from 'react';
import { fetchAddonList, loadedAddonStamp } from '../../lib/addons.ts';

const EVERY = 15 * 60_000;
const ENTRY = /<script[^>]+type="module"[^>]+src="(\/assets\/[^"]+\.js)"/;

/** The built entry script this page runs, or null (dev server, tests). */
export function runningEntry(doc: Document = document): string | null {
  const s = doc.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/"]');
  if (!s) return null;
  try { return new URL(s.getAttribute('src') ?? '', location.origin).pathname; } catch { return null; }
}

/** The entry script the server's index.html names now, or null when it can't be read (offline). */
export async function serverEntry(): Promise<string | null> {
  try {
    const r = await fetch('/', { cache: 'no-store', headers: { Accept: 'text/html' } });
    if (!r.ok) return null;
    return ENTRY.exec(await r.text())?.[1] ?? null;
  } catch { return null; }
}

export default function NewWebBuild() {
  const [stale, setStale] = useState(false);
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    const mine = runningEntry();
    if (!mine) return;
    let last = 0;
    let off = false;
    const check = async () => {
      if (off || document.visibilityState !== 'visible' || Date.now() - last < 60_000) return;
      last = Date.now();
      const theirs = await serverEntry();
      if (!off && theirs && theirs !== mine) setStale(true);
      // An addon installed, updated, turned off or removed on the server (no new build): the same reload picks it up.
      const addons = await fetchAddonList();
      if (!off && addons && loadedAddonStamp !== null && addons.stamp !== loadedAddonStamp) setStale(true);
    };
    const t = setInterval(() => void check(), EVERY);
    const onShow = () => void check();
    document.addEventListener('visibilitychange', onShow);
    window.addEventListener('online', onShow);
    return () => { off = true; clearInterval(t); document.removeEventListener('visibilitychange', onShow); window.removeEventListener('online', onShow); };
  }, []);
  if (!stale || hidden) return null;
  return (
    <div className="update-banner" role="status" data-testid="new-web-build">
      <span className="grow">Alexandria or its addons were updated on the server. Reload to use the new version.</span>
      <button type="button" className="btn small" onClick={() => location.reload()}>Reload</button>
      <button type="button" className="icon-btn" aria-label="Later" onClick={() => setHidden(true)}><i className="fa-solid fa-xmark" aria-hidden="true" /></button>
    </div>
  );
}
