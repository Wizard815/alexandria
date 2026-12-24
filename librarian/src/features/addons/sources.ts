// Update sources: where new versions of addons (and news of a new Base System) come from. A source is the address of a
// catalog.json, written by the build (scripts/addons/build.mjs) next to the packages it lists:
//
// Sources are written as such an address, or as "github:owner/repo" / "forgejo:host/owner/repo" for the newest
// release there that has a catalog.json. The catalog looks like:
//   { "format": 1, "name": "Alexandria releases",
//     "base": { "version": "1.5.0-beta.5", "release": "BetaV1.5.5", "notes": "https://…" },
//     "addons": [ { "id": "crew", "name": "Crew", "kind": "addon", "version": "1.0.1", "base": ">=1.5", "needs": {},
//                   "gameSystem": "5e", "summary": "…", "url": "crew-1.0.1.alxaddon", "sha256": "…", "size": 1234 } ] }
//
// A package url is read relative to the catalog's own address, so a GitHub or Forgejo release ("…/releases/latest/
// download/catalog.json"), a plain web folder, or another Alexandria server sharing its addons (/api/addons/catalog)
// all work the same way. Every download is checked against the catalog's sha256 and then against the package's own.
import crypto from 'node:crypto';
import type { Deps } from '../../app.ts';
import { parseVer } from '../mods/semver.ts';

export interface CatalogAddon {
  id: string; name: string; kind: string; version: string; base: string; needs: Record<string, string>;
  gameSystem?: string; summary: string; url: string; sha256: string; size: number;
}
export interface Catalog { name: string; base: { version: string; release?: string; notes?: string } | null; addons: CatalogAddon[] }
/** url: the source as the admin wrote it; from: the catalog.json address it led to (packages are relative to it). */
export interface SourceResult { url: string; ok: boolean; error: string | null; catalog: Catalog | null; from: string | null }

const SLUG = /^[a-z0-9][a-z0-9-]{0,59}$/;
const MAX_CATALOG = 2 * 1024 * 1024;

export function cmpVersions(a: string, b: string): number {
  const x = parseVer(a) ?? [0, 0, 0];
  const y = parseVer(b) ?? [0, 0, 0];
  const d = x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
  if (d) return d;
  // Same release numbers: a pre-release (1.5.0-beta.4) comes before the release, and beta.10 after beta.9.
  const pa = String(a).split('-').slice(1).join('-');
  const pb = String(b).split('-').slice(1).join('-');
  if (!pa || !pb) return pa ? -1 : pb ? 1 : 0;
  const sa = pa.split('.');
  const sb = pb.split('.');
  for (let i = 0; i < Math.max(sa.length, sb.length); i++) {
    if (sa[i] === undefined) return -1;
    if (sb[i] === undefined) return 1;
    const na = /^\d+$/.test(sa[i]) ? Number(sa[i]) : NaN;
    const nb = /^\d+$/.test(sb[i]) ? Number(sb[i]) : NaN;
    const c = !Number.isNaN(na) && !Number.isNaN(nb) ? na - nb : sa[i].localeCompare(sb[i]);
    if (c) return c;
  }
  return 0;
}

/** Checks a catalog object; entries that do not check are dropped (one bad line never hides the rest). */
export function readCatalog(o: any): Catalog {
  if (!o || typeof o !== 'object' || o.format !== 1 || !Array.isArray(o.addons)) throw new Error('not an addon catalog (format 1)');
  const addons: CatalogAddon[] = [];
  for (const a of o.addons) {
    if (!a || typeof a !== 'object' || !SLUG.test(a.id ?? '') || !parseVer(a.version ?? '') || typeof a.url !== 'string' || !/^[0-9a-f]{64}$/.test(a.sha256 ?? '')) continue;
    addons.push({
      id: a.id, name: typeof a.name === 'string' ? a.name.slice(0, 80) : a.id, kind: ['addon', 'plugin', 'rules'].includes(a.kind) ? a.kind : 'addon',
      version: a.version, base: typeof a.base === 'string' ? a.base : '*', needs: a.needs && typeof a.needs === 'object' ? a.needs : {},
      ...(typeof a.gameSystem === 'string' ? { gameSystem: a.gameSystem } : {}),
      summary: typeof a.summary === 'string' ? a.summary.slice(0, 300) : '', url: a.url, sha256: a.sha256, size: Number(a.size) || 0,
    });
  }
  const base = o.base && typeof o.base === 'object' && parseVer(o.base.version ?? '')
    ? { version: String(o.base.version), ...(typeof o.base.release === 'string' ? { release: o.base.release } : {}), ...(typeof o.base.notes === 'string' ? { notes: o.base.notes } : {}) }
    : null;
  return { name: typeof o.name === 'string' ? o.name.slice(0, 80) : '', base, addons };
}

/**
 * Release shorthands: "github:owner/repo" and "forgejo:host/owner/repo" read the newest release that has a
 * catalog.json, pre-releases included (GitHub's "latest" link skips those, and every Alexandria beta is one).
 */
const RELEASES = /^(github):([\w.-]+)\/([\w.-]+)$|^(forgejo|gitea):([\w.-]+(?::\d+)?)\/([\w.-]+)\/([\w.-]+)$/;

export function checkSourceUrl(u: string): string {
  if (RELEASES.test(u.trim())) return u.trim();
  let url: URL;
  try { url = new URL(u.trim()); } catch { throw new Error(`${u} is not an address`); }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('a source must be an http or https address');
  if (url.username || url.password) throw new Error('put no password in a source address');
  return url.href;
}

async function readLimited(r: Response, max: number): Promise<Buffer> {
  const len = Number(r.headers.get('content-length') || 0);
  if (len > max) throw new Error(`over ${Math.round(max / 1048576)} MB`);
  const reader = r.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    got += value.length;
    if (got > max) { void reader.cancel(); throw new Error(`over ${Math.round(max / 1048576)} MB`); }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** The catalog.json address of the newest release of a github:/forgejo: source that has one. */
async function releaseCatalogUrl(d: Deps, src: string): Promise<string> {
  const m = RELEASES.exec(src)!;
  const api = m[1] ? `https://api.github.com/repos/${m[2]}/${m[3]}/releases?per_page=20` : `https://${m[5]}/api/v1/repos/${m[6]}/${m[7]}/releases?limit=20`;
  const r = await d.fetch(api, { headers: { Accept: 'application/json', 'User-Agent': 'alexandria-server' }, signal: AbortSignal.timeout(20_000) } as RequestInit);
  if (!r.ok) throw new Error(`the releases list answered ${r.status}`);
  const list = JSON.parse((await readLimited(r, MAX_CATALOG)).toString('utf8'));
  for (const rel of Array.isArray(list) ? list : []) {
    if (rel?.draft) continue;
    const a = (rel?.assets ?? []).find((x: any) => x?.name === 'catalog.json');
    if (typeof a?.browser_download_url === 'string') return a.browser_download_url;
  }
  throw new Error('no release there has a catalog.json yet');
}

export async function fetchCatalog(d: Deps, source: string): Promise<SourceResult> {
  try {
    const url = RELEASES.test(source) ? await releaseCatalogUrl(d, source) : source;
    const r = await d.fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'alexandria-server' }, redirect: 'follow', signal: AbortSignal.timeout(20_000) } as RequestInit);
    if (!r.ok) throw new Error(`the source answered ${r.status}`);
    const text = (await readLimited(r, MAX_CATALOG)).toString('utf8');
    let o: unknown;
    try { o = JSON.parse(text); } catch { throw new Error('the source did not send JSON'); }
    return { url: source, ok: true, error: null, catalog: readCatalog(o), from: url };
  } catch (e: any) {
    return { url: source, ok: false, error: e?.message ?? String(e), catalog: null, from: null };
  }
}

/** Downloads one package from a catalog entry and checks it against the catalog's sha256. */
export async function downloadPackage(d: Deps, catalogUrl: string, a: CatalogAddon, maxBytes: number): Promise<Buffer> {
  const url = new URL(a.url, catalogUrl).href;
  const r = await d.fetch(url, { headers: { 'User-Agent': 'alexandria-server' }, redirect: 'follow', signal: AbortSignal.timeout(120_000) } as RequestInit);
  if (!r.ok) throw new Error(`downloading ${a.id} ${a.version}: the source answered ${r.status}`);
  const buf = await readLimited(r, maxBytes);
  const got = crypto.createHash('sha256').update(buf).digest('hex');
  if (got !== a.sha256) throw new Error(`${a.id} ${a.version} does not match the catalog's sha256: not installed`);
  return buf;
}
