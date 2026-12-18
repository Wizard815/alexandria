// Addon packages' web parts (docs/ADDONS.md). The Base System build has none compiled in. Which addons a page gets
// depends on where it is: inside a world (/w/<slug>) only that world's addons (GET /api/worlds/<slug>/addons/web), on
// the admin pages every addon in use (GET /api/admin/addons/web), anywhere else none (the Base System alone). Each
// addon's built module and styles load from /addons/<id>/web/ and its feature joins the registry before the app first
// draws. Moving to a place with more addons loads the extra ones; moving into a world that lacks one reloads the page,
// so an addon a world does not have never shows there. An addon that fails to load is left out with a console warning. In
// development (Vite) every feature is compiled in, so a package for one of them is skipped by addFeatures.
import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { addFeatures, type WebFeature } from '../features/registry.ts';

export interface WebAddon { id: string; version: string; needs: string[]; entry: string; css: string[]; files?: string[] }
export interface WebAddonList { stamp: string; addons: WebAddon[] }

/** Where the page is, as far as addons go: a world, the admin pages, or neither. */
export function addonScope(pathname: string): string | null {
  const w = /^\/w\/([^/]+)/.exec(pathname);
  if (w) return `/api/worlds/${w[1]}/addons/web`;
  if (/^\/admin(\/|$)/.test(pathname)) return '/api/admin/addons/web';
  return null;
}

/** The stamp of the addon list this page loaded (NewWebBuild compares it with the server's); null: none loaded. */
export let loadedAddonStamp: string | null = null;
let loadedScope: string | null = null;
const loadedIds = new Set<string>();
const listeners = new Set<() => void>();

// The admin pages sign in on their own (features/adminauth/session.ts); the table's token is for worlds.
const token = (scope: string) => { try { return localStorage.getItem(scope.startsWith('/api/admin/') ? 'alx.admin.token' : 'alx.token'); } catch { return null; } };

export async function fetchAddonList(scope: string | null = loadedScope): Promise<WebAddonList | null> {
  if (!scope) return { stamp: '', addons: [] };
  const t = token(scope);
  // Not signed in yet: nothing to ask for (the page checks again once it moves).
  if (!t) return null;
  try {
    const r = await fetch(scope, { cache: 'no-store', headers: { Authorization: `Bearer ${t}` } });
    if (!r.ok) return null;
    return (await r.json()) as WebAddonList;
  } catch { return null; }
}

function addStyle(href: string) {
  if (document.querySelector(`link[data-addon-css="${CSS.escape(href)}"]`)) return;
  const l = document.createElement('link');
  l.rel = 'stylesheet';
  l.href = href;
  l.dataset.addonCss = href;
  document.head.appendChild(l);
}

/** Loads the addons of a list that are not loaded yet, needs first. */
async function loadList(list: WebAddonList): Promise<string[]> {
  const loaded: string[] = [];
  const left = list.addons.filter((a) => !loadedIds.has(a.id));
  for (let round = 0; left.length && round <= list.addons.length; round++) {
    const ready = left.filter((a) => a.needs.every((n) => loadedIds.has(n) || loaded.includes(n) || !list.addons.some((x) => x.id === n)));
    if (!ready.length) break;
    const got = await Promise.all(ready.map(async (a) => {
      try {
        for (const c of a.css) addStyle(c);
        // An addon's entry exports its features (one per web folder) and the first as the default.
        const mod = (await import(/* @vite-ignore */ a.entry)) as { default?: WebFeature; features?: WebFeature[] };
        const feats = (mod.features ?? [mod.default]).filter((f): f is WebFeature => !!f?.id);
        if (!feats.length) throw new Error('its entry has no feature');
        return feats;
      } catch (e) { console.warn(`[addons] ${a.id} ${a.version} did not load:`, e); return null; }
    }));
    addFeatures(got.flatMap((f) => f ?? []));
    for (const a of ready) { loaded.push(a.id); loadedIds.add(a.id); left.splice(left.indexOf(a), 1); }
  }
  // Keep every file of these addons on the device (the service worker saves what passes through it), for offline play.
  const files = list.addons.flatMap((a) => a.files ?? []);
  if (files.length) setTimeout(() => { for (const f of files) void fetch(f).catch(() => {}); }, 3000);
  return loaded;
}

/** Loads the addons of the place the page opened at. Resolves when done (also offline, or signed out: none). */
export async function loadAddons(pathname: string = location.pathname): Promise<string[]> {
  const scope = addonScope(pathname);
  const list = await fetchAddonList(scope);
  if (!list) return [];
  loadedScope = scope;
  loadedAddonStamp = list.stamp;
  return loadList(list);
}

/**
 * Brings the loaded addons in line with the page's place now (after moving to another world, signing in, or a GM
 * turning one on or off here). Extra addons load in place; an addon that should no longer be here reloads the page.
 */
export async function syncAddons(pathname: string = location.pathname): Promise<void> {
  const scope = addonScope(pathname);
  // Outside a world and the admin pages (the worlds list, sign-in) no addon page can open: keep what is loaded.
  if (!scope) return;
  const list = await fetchAddonList(scope);
  if (!list) return;
  const want = new Set(list.addons.map((a) => a.id));
  if ([...loadedIds].some((id) => !want.has(id))) { location.reload(); return; }
  loadedScope = scope;
  loadedAddonStamp = list.stamp;
  if ((await loadList(list)).length) for (const l of listeners) l();
}

/** Re-checks the addons when the page moves; returns a number that changes when new ones joined (to redraw). */
export function useAddonSync(): number {
  const { pathname } = useLocation();
  const [n, setN] = useState(0);
  useEffect(() => { const l = () => setN((x) => x + 1); listeners.add(l); return () => { listeners.delete(l); }; }, []);
  const scope = addonScope(pathname);
  useEffect(() => { if (scope && scope !== loadedScope) void syncAddons(pathname); }, [scope, pathname]);
  return n;
}
