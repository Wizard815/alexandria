// Alexandria's service worker: keeps the app itself (HTML, scripts, styles,
// fonts) on the device so it opens with no connection. World data is not
// cached here; the app keeps that per account in IndexedDB.
const SHELL = 'alx-shell-v4';
// codemod-games: a code mod's game pages (big wasm files and their own index.html) are never cached as the app shell.
const NEVER = /^\/(api|mcp|v1|dav|health|owlbear|codemod-games|codemod-pages)(\/|$)/;

const BUILT = /^\/(assets|share)\//;
/** Every built script and style (web/vite.config.ts writes the list), or none from an older build. */
async function lazyFiles() {
  try { const r = await fetch('/offline-assets.json', { cache: 'no-store' }); return r.ok ? (await r.json()).filter((u) => typeof u === 'string' && BUILT.test(u)) : []; } catch { return []; }
}

/** A page's addon list: a world's (only its addons), or the admin pages' (lib/addons.ts). Kept for offline starts. */
const ADDON_LIST = /^\/api\/(worlds\/[^/]+|admin)\/addons\/web$/;
/** Every file of the addons in the lists this device has loaded (a device keeps only the worlds it opened). */
async function addonFiles(cache) {
  const out = [];
  for (const req of await cache.keys()) {
    if (!ADDON_LIST.test(new URL(req.url).pathname)) continue;
    try {
      const list = await (await cache.match(req)).json();
      for (const a of list.addons || []) for (const u of Array.isArray(a.files) ? a.files : []) if (typeof u === 'string' && u.startsWith('/addons/')) out.push(u);
    } catch { /* a broken copy: skipped */ }
  }
  return out;
}

async function cacheShell() {
  const cache = await caches.open(SHELL);
  const res = await fetch('/', { cache: 'no-store' });
  if (!res.ok) return;
  const html = await res.clone().text();
  await cache.put('/index.html', res);
  // The built scripts and styles index.html names, so the first visit works offline too.
  const urls = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
  await Promise.all(urls.map((u) => cache.add(u).catch(() => {})));
  // Pages load their code on first visit: keep every page's file too, so any page opens offline.
  const more = [...(await lazyFiles()), ...(await addonFiles(cache))];
  await Promise.all(more.map((u) => cache.add(u).catch(() => {})));
  // Fonts and images the stylesheets point at.
  for (const u of urls.filter((x) => x.endsWith('.css'))) {
    const css = await (await cache.match(u))?.text();
    const refs = [...(css || '').matchAll(/url\(["']?(\/assets\/[^"')?#]+)/g)].map((m) => m[1]);
    await Promise.all(refs.map((r) => cache.add(r).catch(() => {})));
  }
  return urls;
}

self.addEventListener('install', (e) => {
  e.waitUntil(cacheShell().catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== SHELL) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // The Base System's shared modules, the addons' files and the addon list: network first (an update must never mix
  // with old copies), the saved copy offline.
  if (ADDON_LIST.test(url.pathname) || url.pathname.startsWith('/share/') || url.pathname.startsWith('/addons/')) {
    e.respondWith((async () => {
      const cache = await caches.open(SHELL);
      try {
        const res = await fetch(req);
        if (res.ok) e.waitUntil(cache.put(req, res.clone()));
        return res;
      } catch {
        return (await cache.match(req)) || new Response('', { status: 504 });
      }
    })());
    return;
  }
  if (NEVER.test(url.pathname)) return;

  // Pages: network first, so a new build shows up at once; the saved shell offline.
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      try {
        const res = await fetch(req);
        if (res.ok && (res.headers.get('content-type') || '').includes('text/html')) {
          const copy = res.clone();
          e.waitUntil((async () => {
            const cache = await caches.open(SHELL);
            await cache.put('/index.html', copy);
            // Drop built files the new index.html no longer uses.
            const html = await (await cache.match('/index.html')).text();
            const keep = new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]));
            // Page files the new build still has (see lazyFiles): kept, and fetched if new.
            for (const u of await lazyFiles()) keep.add(u);
            for (const u of await addonFiles(cache)) keep.add(u);
            for (const r of await cache.keys()) {
              const p = new URL(r.url).pathname;
              if ((BUILT.test(p) || p.startsWith('/addons/')) && /\.(js|css)$/.test(p) && !keep.has(p)) await cache.delete(r);
            }
            await Promise.all([...keep].map((u) => cache.match(u).then((hit) => hit || cache.add(u).catch(() => {}))));
          })());
        }
        return res;
      } catch {
        return (await caches.match('/index.html')) || new Response('Alexandria is offline and has not been saved on this device yet.', { status: 503, headers: { 'Content-Type': 'text/plain' } });
      }
    })());
    return;
  }

  // Built files have content hashes: cache first. Other same-origin files: refresh in the background.
  e.respondWith((async () => {
    const cache = await caches.open(SHELL);
    const hit = await cache.match(req);
    const net = fetch(req).then((res) => {
      if (res.ok && res.type === 'basic') e.waitUntil(cache.put(req, res.clone()));
      return res;
    });
    if (hit) {
      if (!url.pathname.startsWith('/assets/')) e.waitUntil(net.catch(() => {}));
      return hit;
    }
    try { return await net; } catch { return new Response('', { status: 504 }); }
  })());
});

// ---- notifications (web push from this server: librarian/src/features/notify) ----
// The text arrives encrypted; the browser decrypts it before this runs.
self.addEventListener('push', (e) => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch { m = {}; }
  const title = String(m.title || 'Alexandria').slice(0, 80);
  e.waitUntil(self.registration.showNotification(title, {
    body: String(m.body || '').slice(0, 240),
    tag: String(m.id || 'alexandria'),
    icon: '/icons/icon-192.png',
    badge: '/icons/maskable-192.png',
    data: { path: typeof m.path === 'string' ? m.path : '' },
    // Your turn: buzz (Android browsers).
    ...(m.buzz ? { vibrate: [400, 150, 400], requireInteraction: true } : {}),
  }));
});

// A tap opens the page the alert is about, in an open Alexandria window if there is one.
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const p = String(e.notification.data?.path || '/');
  const path = p.startsWith('/') && !p.startsWith('//') ? p : '/';
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of wins) {
      if (new URL(c.url).origin === self.location.origin && 'focus' in c) {
        await c.focus();
        if ('navigate' in c) await c.navigate(path).catch(() => {});
        return;
      }
    }
    await self.clients.openWindow(path);
  })());
});
