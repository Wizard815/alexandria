// Addon packages' web parts (docs/ADDONS.md). The Base System build has none compiled in: at start the page asks the
// server which addons are in use (GET /api/addons/web), loads each one's built module and styles from
// /addons/<id>/web/, and adds its feature to the registry before the app first draws. An addon that fails to load is
// left out with a console warning; the rest of the app works. In development (Vite) every feature is compiled in, so
// a package for one of them is skipped by addFeatures.
import { addFeatures, type WebFeature } from '../features/registry.ts';

export interface WebAddon { id: string; version: string; needs: string[]; entry: string; css: string[] }
export interface WebAddonList { stamp: string; addons: WebAddon[] }

/** The stamp of the addon list this page loaded (NewWebBuild compares it with the server's). */
export let loadedAddonStamp: string | null = null;

export async function fetchAddonList(): Promise<WebAddonList | null> {
  try {
    const r = await fetch('/api/addons/web', { cache: 'no-store' });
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

/** Loads every addon in use, needs first. Resolves when done (also when the server can't be reached: offline). */
export async function loadAddons(): Promise<string[]> {
  const list = await fetchAddonList();
  if (!list) return [];
  loadedAddonStamp = list.stamp;
  const loaded: string[] = [];
  const left = [...list.addons];
  // Needs first: keep passing over the list while something loads.
  for (let round = 0; left.length && round <= list.addons.length; round++) {
    const ready = left.filter((a) => a.needs.every((n) => loaded.includes(n) || !list.addons.some((x) => x.id === n)));
    if (!ready.length) break;
    const got = await Promise.all(ready.map(async (a) => {
      try {
        for (const c of a.css) addStyle(c);
        // An addon's entry exports its features (one per web folder) and the first as the default.
        const mod = (await import(/* @vite-ignore */ a.entry)) as { default?: WebFeature; features?: WebFeature[] };
        const list = (mod.features ?? [mod.default]).filter((f): f is WebFeature => !!f?.id);
        if (!list.length) throw new Error('its entry has no feature');
        return list;
      } catch (e) { console.warn(`[addons] ${a.id} ${a.version} did not load:`, e); return null; }
    }));
    addFeatures(got.flatMap((f) => f ?? []));
    for (const a of ready) { loaded.push(a.id); left.splice(left.indexOf(a), 1); }
  }
  return loaded;
}
