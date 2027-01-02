// The apps, hosted by this server: the Android APK and the desktop installers live in a
// folder of the server (ALX_APPS_DIR, default <data>/apps). Anyone signed in can download
// them from This device; the Android and desktop apps update themselves from here.
//
// GET    /api/apps                         public: {downloads, version, release, hosted}
// GET    /api/apps/builds                  signed in: the builds, newest per platform
// POST   /api/apps/builds/:file/ticket     signed-in session: a 15-minute download link
// GET    /api/apps/file/:file?t=<ticket>   the file itself (a link a browser or the app can open)
// GET    /api/admin/apps                   admins: the builds, the release source, the last fetch
// POST   /api/admin/apps/fetch             admins: fetch the latest GitHub release into the folder
// PUT    /api/admin/apps/:file?version=&replace=1  admins: upload a build (the raw file as the body)
// DELETE /api/admin/apps/:file             admins: remove a build
// POST   /api/apps/source/:platform/ticket signed-in session: a one-time link to build a missing app
// GET    /api/apps/source/build.sh?t=      the build script with that link filled in
// PUT    /api/apps/source/upload/:file?t=|k=  the script gives the finished build back
// POST   /api/apps/source/:platform/updater  signed-in session: a key for the double-click updater file
// GET    /api/apps/source/run.sh?k=        the updater's script, fresh each run
// GET    /api/apps/source/latest?k=        what the updater should install (NAME=value lines)
// DELETE /api/admin/apps/updaters/:id      admins: revoke an updater file
// POST   /api/admin/apps/pending/:file/approve  admins: offer a person's build to everyone
// DELETE /api/admin/apps/pending/:file     admins: throw a person's build away
//
// No build for a platform yet (the Mac case: nobody has a Mac to make one)? This device then
// offers a one-line command that downloads the source, builds the app on that computer, installs
// it there and uploads the finished build. A player's build waits in Admin, App builds until an
// admin approves it (Wizard's call, 2027-01-01), then every app on that platform is offered it.
// ALX_APPS_REVIEW_BUILDS=0 offers it at once; an admin's own build never waits.
//
// Builds are copied in by "Fetch the latest release" (Admin, or ALX_APPS_AUTO_FETCH=1 every
// 12 hours) or by hand: drop Alexandria-...-android.apk, -windows-x64-setup.exe, -macos-*.dmg
// or -linux-x86_64.tar.gz into the folder. A version in the name (…-0.2.0-…) or the fetched
// release's tag tells the apps whether it is newer than theirs.
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Express, Request, Response } from 'express';
import { Router } from 'express';
import type { Feature } from '../types.ts';
import type { Deps } from '../../app.ts';
import { authenticate, requireAdmin, type Auth } from '../../core/auth.ts';
import { one } from '../../core/db.ts';
import { HttpError, now } from '../../core/util.ts';
import { RELEASE, VERSION } from '../../version.ts';

/** The public downloads page /get-app links to when this server hosts no builds. */
export const DEFAULT_DOWNLOADS = 'https://github.com/Wizard815/alexandria/releases';
export const DEFAULT_REPO = 'Wizard815/alexandria';
const TICKET_MS = 15 * 60_000;
/** The largest build an admin can upload (ALX_APPS_MAX_MB, default 1536 MB). */
const maxUpload = (d: Deps) => Math.max(1, Number(d.env.ALX_APPS_MAX_MB) || 1536) * 1048576;
const VERSION_RE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,159}$/;

export type Platform = 'android' | 'windows' | 'macos' | 'linux';
export interface Build { file: string; platform: Platform; arch: string; version: string | null; release: string | null; size: number; sha256: string; at: string; by?: string | null }
interface Meta { version?: string | null; release?: string | null; sha256?: string; size?: number; mtimeMs?: number; by?: string | null }
/** Platforms the build script can make on the person's own computer. */
export const SOURCE_PLATFORMS: Platform[] = ['macos', 'linux'];

export function platformOf(file: string): { platform: Platform; arch: string } | null {
  const f = file.toLowerCase();
  if (f.endsWith('.apk')) return { platform: 'android', arch: /arm64|aarch64/.test(f) ? 'arm64' : 'universal' };
  if (f.endsWith('.exe') || f.endsWith('.msi')) return { platform: 'windows', arch: /arm64/.test(f) ? 'arm64' : 'x64' };
  if (f.endsWith('.dmg')) return { platform: 'macos', arch: /x64|x86_64|intel/.test(f) ? 'x64' : /aarch64|arm64/.test(f) ? 'arm64' : 'universal' };
  if (f.endsWith('.tar.gz') || f.endsWith('.appimage') || f.endsWith('.deb')) return { platform: 'linux', arch: /aarch64|arm64/.test(f) ? 'arm64' : 'x86_64' };
  return null;
}

/**
 * "0.2.0-alpha.1" from a file name, or null. A prerelease must be alpha, beta, rc, pre or dev, so "-android" is not one.
 * The version must start a part of the name ("-1.5.0", "_v1.5.0"): a release name such as "BetaV1.5.2" is not a version,
 * or a 1.5.0-beta.2 build named Alexandria-BetaV1.5.2-... would be read as 1.5.2 and the apps would be offered it forever.
 */
export const versionIn = (file: string): string | null => /(?:^|[-_])v?(\d+\.\d+\.\d+(?:-(?:alpha|beta|rc|pre|dev)(?:\.?\d+)?)?)(?=[-_.]|$)/i.exec(file.replace(/\.(apk|exe|msi|dmg|tar\.gz|appimage|deb)$/i, ''))?.[1] ?? null;

/** Semver order (prereleases before the release); -1, 0 or 1. Null sorts first. */
export function compareVersions(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (!a) return -1;
  if (!b) return 1;
  const [ma, pa = ''] = a.split('-', 2);
  const [mb, pb = ''] = b.split('-', 2);
  const na = ma.split('.').map(Number), nb = mb.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((na[i] ?? 0) !== (nb[i] ?? 0)) return (na[i] ?? 0) < (nb[i] ?? 0) ? -1 : 1;
  if (pa === pb) return 0;
  if (!pa) return 1;
  if (!pb) return -1;
  const xa = pa.split('.'), xb = pb.split('.');
  for (let i = 0; i < Math.max(xa.length, xb.length); i++) {
    const p = xa[i], q = xb[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const np = /^\d+$/.test(p), nq = /^\d+$/.test(q);
    if (np && nq) return Number(p) < Number(q) ? -1 : 1;
    if (np !== nq) return np ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

export function appsDir(d: Deps): string | null {
  const own = String(d.env.ALX_APPS_DIR ?? '').trim();
  if (own) return path.resolve(own);
  return d.dataDir ? path.join(d.dataDir, 'apps') : null;
}

const metaPath = (dir: string) => path.join(dir, 'builds.json');
function readMeta(dir: string): Record<string, Meta> {
  try { return JSON.parse(fs.readFileSync(metaPath(dir), 'utf8')) ?? {}; } catch { return {}; }
}
function writeMeta(dir: string, m: Record<string, Meta>) {
  fs.writeFileSync(metaPath(dir) + '.tmp', JSON.stringify(m, null, 2));
  fs.renameSync(metaPath(dir) + '.tmp', metaPath(dir));
}
async function sha256Of(file: string): Promise<string> {
  const h = createHash('sha256');
  await pipeline(fs.createReadStream(file), h);
  return h.digest('hex');
}

/** Every build in the folder, newest version first within a platform. Hashes are kept in builds.json. */
export async function listBuilds(dir: string | null): Promise<Build[]> {
  if (!dir || !fs.existsSync(dir)) return [];
  const meta = readMeta(dir);
  let changed = false;
  const out: Build[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!e.isFile() || !NAME.test(e.name) || e.name.endsWith('.part')) continue;
    const kind = platformOf(e.name);
    if (!kind) continue;
    const st = fs.statSync(path.join(dir, e.name));
    let m = meta[e.name] ?? {};
    if (!m.sha256 || m.size !== st.size || m.mtimeMs !== st.mtimeMs) {
      m = { ...m, sha256: await sha256Of(path.join(dir, e.name)), size: st.size, mtimeMs: st.mtimeMs };
      meta[e.name] = m;
      changed = true;
    }
    out.push({ file: e.name, ...kind, version: m.version ?? versionIn(e.name), release: m.release ?? null, size: st.size, sha256: m.sha256!, at: new Date(st.mtimeMs).toISOString(), ...(m.by ? { by: m.by } : {}) });
  }
  for (const k of Object.keys(meta)) if (!out.some((b) => b.file === k)) { delete meta[k]; changed = true; }
  if (changed) { try { writeMeta(dir, meta); } catch { /* read-only folder: hashes are worked out again next time */ } }
  return out.sort((a, b) => a.platform.localeCompare(b.platform) || compareVersions(b.version, a.version) || b.at.localeCompare(a.at));
}

// ---- download tickets: a link a browser or the app opens without the sign-in header ----

const tickets = new Map<string, { file: string; exp: number; account: string }>();
function makeTicket(file: string, account: string): { t: string; exp: number } {
  const t = randomBytes(18).toString('base64url');
  const exp = Date.now() + TICKET_MS;
  for (const [k, v] of tickets) if (v.exp < Date.now()) tickets.delete(k);
  tickets.set(t, { file, exp, account });
  return { t, exp };
}

// ---- fetching the latest release from GitHub ----

export interface FetchState { running: boolean; startedAt: string | null; finishedAt: string | null; release: string | null; version: string | null; files: string[]; error: string | null }
const state: FetchState = { running: false, startedAt: null, finishedAt: null, release: null, version: null, files: [], error: null };
export const fetchState = () => ({ ...state });

/** The newest published release with app files. Pre-releases count only for a server that runs one itself. */
export function newestRelease(list: unknown, pre: boolean): any {
  const ver = (x: any) => String(x.tag_name ?? '').replace(/^v/, '');
  return (Array.isArray(list) ? list : [])
    .filter((x: any) => x && !x.draft && (pre || !x.prerelease) && VERSION_RE.test(ver(x)) && (x.assets ?? []).some((a: any) => NAME.test(String(a?.name ?? '')) && platformOf(String(a.name))))
    .sort((a: any, b: any) => compareVersions(ver(b), ver(a)))[0] ?? null;
}

export async function fetchLatest(d: Deps, dir: string): Promise<FetchState> {
  if (state.running) return fetchState();
  Object.assign(state, { running: true, startedAt: now(), finishedAt: null, error: null, files: [] });
  try {
    const repo = String(d.env.ALX_APP_RELEASES_REPO ?? '').trim() || DEFAULT_REPO;
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('ALX_APP_RELEASES_REPO must look like owner/name');
    // GitHub's own "latest" skips pre-releases, so a beta server would never find the betas.
    const r = await d.fetch(`https://api.github.com/repos/${repo}/releases?per_page=30`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'alexandria-server' } });
    if (!r.ok) throw new Error(`GitHub answered ${r.status} for ${repo}'s releases`);
    const rel = newestRelease(await r.json(), VERSION.includes('-'));
    if (!rel) throw new Error(`${repo} has no release with app files yet. Run its Release workflow on GitHub (docs/HOSTING.md, "Who builds the apps")`);
    const version = String(rel.tag_name ?? '').replace(/^v/, '') || null;
    const release = String(rel.name ?? '').replace(/^Alexandria\s+/i, '') || null;
    fs.mkdirSync(dir, { recursive: true });
    const meta = readMeta(dir);
    const got: string[] = [];
    for (const a of Array.isArray(rel.assets) ? rel.assets : []) {
      const name = String(a?.name ?? '');
      const url = String(a?.browser_download_url ?? '');
      if (!NAME.test(name) || !platformOf(name) || !/^https:\/\//.test(url)) continue;
      const target = path.join(dir, name);
      if (fs.existsSync(target) && meta[name]?.version === version && fs.statSync(target).size === a.size) { got.push(name); continue; }
      const dl = await d.fetch(url, { headers: { 'User-Agent': 'alexandria-server' }, redirect: 'follow' } as any);
      if (!dl.ok || !dl.body) throw new Error(`Downloading ${name} failed (${dl.status})`);
      const part = target + '.part';
      await pipeline(Readable.fromWeb(dl.body as any), fs.createWriteStream(part));
      fs.renameSync(part, target);
      const st = fs.statSync(target);
      meta[name] = { version, release, sha256: await sha256Of(target), size: st.size, mtimeMs: st.mtimeMs };
      got.push(name);
    }
    if (!got.length) throw new Error(`The latest release of ${repo} (${rel.tag_name ?? '?'}) has no app files`);
    // Older builds of a platform this release brings are replaced; a newer one (uploaded, or built on someone's computer) stays.
    const fresh = new Set(got.map((n) => platformOf(n)!.platform));
    for (const e of fs.readdirSync(dir)) {
      const k = platformOf(e);
      if (k && fresh.has(k.platform) && !got.includes(e) && NAME.test(e) && compareVersions(meta[e]?.version ?? versionIn(e), version) <= 0) { fs.rmSync(path.join(dir, e), { force: true }); delete meta[e]; }
    }
    writeMeta(dir, meta);
    Object.assign(state, { release, version, files: got });
  } catch (e: any) {
    state.error = String(e?.message ?? e).slice(0, 300);
  } finally {
    Object.assign(state, { running: false, finishedAt: now() });
  }
  return fetchState();
}

function sendFile(dir: string, file: string, res: Response, head: boolean) {
  const full = path.join(dir, file);
  const st = fs.statSync(full);
  const type = file.endsWith('.apk') ? 'application/vnd.android.package-archive' : file.endsWith('.dmg') ? 'application/x-apple-diskimage' : file.endsWith('.tar.gz') ? 'application/gzip' : 'application/octet-stream';
  res.setHeader('Content-Type', type);
  res.setHeader('Content-Length', String(st.size));
  res.setHeader('Content-Disposition', `attachment; filename="${file}"`);
  res.setHeader('Cache-Control', 'no-store');
  if (head) return res.end();
  // pipeline, not pipe: a download that is cancelled closes the file too.
  pipeline(fs.createReadStream(full), res).catch(() => undefined);
}

/** Builds that people made from source and that wait for an admin's OK. Never offered to the apps. */
const pendingDir = (dir: string) => path.join(dir, 'pending');

/** Stream a request body to <dir>/<file>.part, then rename it in. Returns the hash and size. */
async function receive(req: Request, dir: string, file: string, max: number): Promise<{ sha256: string; size: number }> {
  if (Number(req.headers['content-length'] ?? 0) > max) throw new HttpError(413, `A build can be at most ${Math.round(max / 1048576)} MB`);
  fs.mkdirSync(dir, { recursive: true });
  const part = path.join(dir, `${file}.part`);
  const h = createHash('sha256');
  let size = 0;
  try {
    await pipeline(req, async function* (src) {
      for await (const chunk of src as AsyncIterable<Buffer>) {
        size += chunk.length;
        if (size > max) throw new HttpError(413, `A build can be at most ${Math.round(max / 1048576)} MB`);
        h.update(chunk);
        yield chunk;
      }
    }, fs.createWriteStream(part));
    if (!size) throw new HttpError(400, 'The file was empty');
    fs.renameSync(part, path.join(dir, file));
  } catch (e) {
    fs.rmSync(part, { force: true });
    throw e;
  }
  return { sha256: h.digest('hex'), size };
}

/**
 * Record a build in the folder's builds.json; with replace, older builds of its platform and arch go.
 * keep: that many of them stay (the newest first), so an app can go back if the new build is bad.
 */
function settle(root: string, file: string, m: Meta, replace: boolean, keep = 0): string[] {
  const kind = platformOf(file)!;
  const st = fs.statSync(path.join(root, file));
  const meta = readMeta(root);
  meta[file] = { ...m, size: st.size, mtimeMs: st.mtimeMs };
  const removed: string[] = [];
  if (replace) {
    const older = fs.readdirSync(root).filter((e) => {
      const k = platformOf(e);
      return e !== file && k && k.platform === kind.platform && k.arch === kind.arch && NAME.test(e) && !e.endsWith('.part');
    }).sort((a, b) => compareVersions(meta[b]?.version ?? versionIn(b), meta[a]?.version ?? versionIn(a)));
    for (const e of older.slice(keep)) { fs.rmSync(path.join(root, e), { force: true }); delete meta[e]; removed.push(e); }
  }
  writeMeta(root, meta);
  return removed;
}

function audit(d: Deps, account: string | null, action: string, detail: string) {
  try { d.db.prepare('INSERT INTO audit (world_id, account_id, action, detail, at) VALUES (?, ?, ?, ?, ?)').run(null, account, action, detail, now()); } catch { /* the audit is best effort */ }
}

// ---- building a missing app from source ----

const BUILD_MS = 6 * 3600_000;
const buildTickets = new Map<string, { platform: Platform; exp: number; account: string; by: string; admin: boolean; used: boolean }>();

/** Where the build script downloads the source: the server's own version's tag first, then main. */
export function sourceUrls(d: Deps): string[] {
  const own = String(d.env.ALX_APP_SOURCE_URL ?? '').trim();
  if (/^https:\/\/[^\s'"`$\\]+$/.test(own)) return [own];
  const r = String(d.env.ALX_APP_RELEASES_REPO ?? '').trim();
  const repo = /^[\w.-]+\/[\w.-]+$/.test(r) ? r : DEFAULT_REPO;
  return [`https://codeload.github.com/${repo}/tar.gz/refs/tags/v${VERSION}`, `https://codeload.github.com/${repo}/tar.gz/refs/heads/main`];
}

const SCRIPT = path.join(path.dirname(new URL(import.meta.url).pathname), 'build-from-source.sh');
const shellSafe = (s: string) => /^[A-Za-z0-9._:/+-]*$/.test(s);
/** auth: "t=<one-time ticket>" (the Terminal command) or "k=<updater key>" (the Mac updater file, every run). */
export function buildScript(d: Deps, auth: string, platform: Platform): string {
  const sources = sourceUrls(d);
  for (const v of [auth, VERSION, RELEASE, platform, ...sources]) if (!shellSafe(v.replace(/^[tk]=/, ''))) throw new HttpError(500, 'The server version or source address has characters the build script cannot carry');
  return fs.readFileSync(SCRIPT, 'utf8')
    .replace("'__AUTH__'", `'${auth}'`).replace("'__VERSION__'", `'${VERSION}'`).replace("'__RELEASE__'", `'${RELEASE}'`)
    .replace("'__PLATFORM__'", `'${platform}'`).replace('(__SOURCES__)', `(${sources.map((u) => `'${u}'`).join(' ')})`);
}

// ---- the updater file: a key that lives in a small file on the person's computer ----
// Each run (double-click) it asks the server what is newest, downloads that build or builds it from
// source when there is none, installs it over the old app and uploads what it built. The key can
// only do that, for one platform; it lasts UPDATER_DAYS and an admin can see and revoke it.

const UPDATER_DAYS = 365;
export interface Updater { id: string; hash: string; platform: Platform; account: string; by: string; admin: boolean; created: string; exp: string; lastUsed: string | null }
const updatersPath = (dir: string) => path.join(dir, 'updaters.json');
export function readUpdaters(dir: string): Updater[] {
  try { const j = JSON.parse(fs.readFileSync(updatersPath(dir), 'utf8')); return Array.isArray(j) ? j : []; } catch { return []; }
}
function writeUpdaters(dir: string, list: Updater[]) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(updatersPath(dir) + '.tmp', JSON.stringify(list, null, 2));
  fs.renameSync(updatersPath(dir) + '.tmp', updatersPath(dir));
}
const keyHash = (k: string) => createHash('sha256').update(k).digest('hex');
/** The rights of the person behind a build link, now: an account that is gone is null, and a past admin is no admin. */
const builderNow = (d: Deps, account: string): { admin: boolean } | null => {
  const a = one<{ is_admin: number }>(d.db, 'SELECT is_admin FROM accounts WHERE id = ?', account);
  // Everyone installs what comes in here, so someone who only watches (a guest everywhere, or in no world) can't send it.
  if (!a || !(a.is_admin || one(d.db, "SELECT 1 FROM members WHERE account_id = ? AND role IN ('gm', 'player')", account))) return null;
  return { admin: !!a.is_admin };
};
const mustBuild = (d: Deps, account: string) => { if (!builderNow(d, account)) throw new HttpError(403, 'Only players and Game Masters can build the app for this server'); };
/** Players' builds wait for an admin, since everyone installs what is offered here. Only an explicit 0 turns that off. */
const reviewBuilds = (d: Deps) => String(d.env.ALX_APPS_REVIEW_BUILDS ?? '').trim() !== '0';
function updaterFor(d: Deps, dir: string | null, key: string): Updater | null {
  if (!dir || !/^alx_upd_[A-Za-z0-9_-]{20,}$/.test(key)) return null;
  const h = keyHash(key);
  const u = readUpdaters(dir).find((x) => x.hash === h);
  return u && Date.parse(u.exp) > Date.now() && builderNow(d, u.account) ? u : null;
}
function touchUpdater(dir: string, id: string) {
  const list = readUpdaters(dir);
  const u = list.find((x) => x.id === id);
  if (u) { u.lastUsed = now(); try { writeUpdaters(dir, list); } catch { /* best effort */ } }
}

/** The updater file itself: a double-click .command (macOS opens it in Terminal) that runs run.sh. */
export function updaterFile(server: string, key: string): string {
  if (!/^https?:\/\/[A-Za-z0-9.:\[\]-]+(\/[A-Za-z0-9._~\/-]*)?$/.test(server) || !shellSafe(key)) throw new HttpError(400, 'That server address cannot go in the updater');
  return `#!/bin/bash
# Update Alexandria: double-click this file. It gets the newest Alexandria from ${server}
# (or builds it here when the server has none yet, then shares it), installs it over the old one
# and opens it. Keep it anywhere; run it whenever an update is out. Made on This device.
cd "$HOME" || exit 1
curl -fsSL '${server}/api/apps/source/run.sh?k=${key}' | bash -s -- '${server}'
status=\${PIPESTATUS[1]}
echo
read -n 1 -s -r -p "Press any key to close this window"
exit "$status"
`;
}

// A zip with one stored (uncompressed) file that keeps its run permission (Archive Utility honours it).
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
export function zipOne(name: string, data: Buffer, mode = 0o755): Buffer {
  const n = Buffer.from(name, 'utf8');
  const crc = crc32(data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(0, 8);
  local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(0x0314, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x0800, 8);
  central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(n.length, 28);
  central.writeUInt32LE(((0o100000 | mode) << 16) >>> 0, 38);
  const cdOffset = local.length + n.length + data.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + n.length, 12); end.writeUInt32LE(cdOffset, 16);
  return Buffer.concat([local, n, data, central, n, end]);
}

const feature: Feature = {
  id: 'appbuilds',
  appRoutes: (app: Express, d: Deps) => {
    const dir = () => appsDir(d);
    const auth = authenticate(d.db);

    app.get('/api/apps', async (_req, res, next) => {
      try {
        const url = String(d.env.ALX_APP_DOWNLOADS ?? '').trim();
        const builds = await listBuilds(dir());
        res.json({ downloads: /^https?:\/\//.test(url) ? url : DEFAULT_DOWNLOADS, version: VERSION, release: RELEASE, hosted: builds.length > 0 });
      } catch (e) { next(e); }
    });

    app.get('/api/apps/builds', auth, async (_req, res, next) => {
      try {
        const builds = await listBuilds(dir());
        const latest: Partial<Record<Platform, Build>> = {};
        for (const b of builds) if (!latest[b.platform]) latest[b.platform] = b;
        // Platforms with no build of this server's version that a person can build from source, and
        // which of them already have a person's build waiting for an admin (so nobody builds twice).
        const root = dir();
        const waiting = root ? (await listBuilds(pendingDir(root))).filter((b) => b.version === VERSION).map((b) => b.platform) : [];
        const missing = root ? SOURCE_PLATFORMS.filter((p) => compareVersions(latest[p]?.version ?? null, VERSION) < 0) : [];
        res.json({ builds, latest, source: { version: VERSION, release: RELEASE, platforms: missing, pending: [...new Set(waiting)], review: reviewBuilds(d) } });
      } catch (e) { next(e); }
    });

    app.post('/api/apps/builds/:file/ticket', auth, async (req, res, next) => {
      try {
        const a = res.locals.auth as Auth;
        if (a.via !== 'session') throw new HttpError(403, 'Download from a signed-in session');
        const file = String(req.params.file);
        const b = (await listBuilds(dir())).find((x) => x.file === file);
        if (!b) throw new HttpError(404, 'No such build on this server');
        const t = makeTicket(file, a.account.id);
        res.status(201).json({ url: `/api/apps/file/${encodeURIComponent(file)}?t=${t.t}`, ticket: t.t, file, sha256: b.sha256, size: b.size, version: b.version, expiresAt: new Date(t.exp).toISOString() });
      } catch (e) { next(e); }
    });

    const serve = (head: boolean) => (req: Request, res: Response) => {
      const file = String(req.params.file);
      const t = tickets.get(String(req.query.t ?? ''));
      if (!t || t.exp < Date.now() || t.file !== file) throw new HttpError(401, 'This download link has expired. Start the download again from This device.');
      const root = dir();
      if (!root || !NAME.test(file) || !platformOf(file) || !fs.existsSync(path.join(root, file))) throw new HttpError(404, 'No such build on this server');
      sendFile(root, file, res, head);
    };
    app.head('/api/apps/file/:file', serve(true));
    app.get('/api/apps/file/:file', serve(false));

    app.post('/api/apps/source/:platform/ticket', auth, async (req, res, next) => {
      try {
      const a = res.locals.auth as Auth;
      if (a.via !== 'session' && a.via !== 'admin_session') throw new HttpError(403, 'Start a build from a signed-in session');
      mustBuild(d, a.account.id);
      const platform = String(req.params.platform) as Platform;
      if (!SOURCE_PLATFORMS.includes(platform)) throw new HttpError(400, 'Only the macOS and Linux apps can be built this way');
      const root = dir();
      if (!root) throw new HttpError(409, 'This server has no data folder for app builds (set ALX_APPS_DIR)');
      // Once a build of this version is here, nobody replaces it this way (Update installs it instead).
      if ((await listBuilds(root)).some((b) => b.platform === platform && compareVersions(b.version, VERSION) >= 0)) throw new HttpError(409, `This server already has a ${platform} build of ${VERSION}: update from This device`);
      const t = randomBytes(24).toString('base64url');
      for (const [k, v] of buildTickets) if (v.exp < Date.now()) buildTickets.delete(k);
      const exp = Date.now() + BUILD_MS;
      buildTickets.set(t, { platform, exp, account: a.account.id, by: a.account.display_name || a.account.username, admin: !!a.account.is_admin, used: false });
      res.status(201).json({ script: `/api/apps/source/build.sh?t=${t}`, platform, version: VERSION, release: RELEASE, expiresAt: new Date(exp).toISOString() });
      } catch (e) { next(e); }
    });

    app.get('/api/apps/source/build.sh', (req, res) => {
      const t = buildTickets.get(String(req.query.t ?? ''));
      if (!t || t.exp < Date.now() || t.used) {
        res.status(401).type('text/plain').send('echo "This build link has expired or was used. Copy the command again from This device." >&2; exit 1\n');
        return;
      }
      res.setHeader('Cache-Control', 'no-store');
      res.type('text/x-shellscript').send(buildScript(d, `t=${String(req.query.t)}`, t.platform));
    });

    // The updater file: made on This device (signed in), then used by the file on its own.
    app.post('/api/apps/source/:platform/updater', auth, (req, res) => {
      const a = res.locals.auth as Auth;
      if (a.via !== 'session' && a.via !== 'admin_session') throw new HttpError(403, 'Make the updater from a signed-in session');
      mustBuild(d, a.account.id);
      const platform = String(req.params.platform) as Platform;
      if (!SOURCE_PLATFORMS.includes(platform)) throw new HttpError(400, 'The updater is for macOS and Linux');
      const root = dir();
      if (!root) throw new HttpError(409, 'This server has no data folder for app builds (set ALX_APPS_DIR)');
      const key = `alx_upd_${randomBytes(24).toString('base64url')}`;
      const by = a.account.display_name || a.account.username;
      // One updater per person and platform: a new one replaces the old (a lost file is just made again).
      const list = readUpdaters(root).filter((u) => !(u.account === a.account.id && u.platform === platform) && Date.parse(u.exp) > Date.now());
      const u: Updater = { id: randomBytes(6).toString('hex'), hash: keyHash(key), platform, account: a.account.id, by, admin: !!a.account.is_admin, created: now(), exp: new Date(Date.now() + UPDATER_DAYS * 86400_000).toISOString(), lastUsed: null };
      writeUpdaters(root, [...list, u]);
      audit(d, a.account.id, 'apps.updater', platform);
      res.status(201).json({ key, platform, run: `/api/apps/source/run.sh?k=${key}`, expiresAt: u.exp });
    });

    // The file for the updater, for `curl -o` (no quarantine, so it opens with a double-click) or as a zip from a browser.
    const fileRoute = (zip: boolean) => (req: Request, res: Response) => {
      const key = String(req.query.k ?? '');
      if (!updaterFor(d, dir(), key)) throw new HttpError(401, 'This updater no longer works on this server. Get a new one from This device.');
      const body = Buffer.from(updaterFile(String(req.query.s ?? ''), key));
      res.setHeader('Cache-Control', 'no-store');
      if (!zip) { res.type('text/plain').send(body); return; }
      res.setHeader('Content-Disposition', 'attachment; filename="Update Alexandria.zip"');
      res.type('application/zip').send(zipOne('Update Alexandria.command', body));
    };
    app.get('/api/apps/source/updater.command', fileRoute(false));
    app.get('/api/apps/source/updater.zip', fileRoute(true));

    app.get('/api/apps/source/run.sh', (req, res) => {
      const key = String(req.query.k ?? '');
      const u = updaterFor(d, dir(), key);
      if (!u) {
        res.status(401).type('text/plain').send('echo "This updater no longer works on this server (removed, or a year old). Get a new one from This device." >&2; exit 1\n');
        return;
      }
      touchUpdater(dir()!, u.id);
      res.setHeader('Cache-Control', 'no-store');
      res.type('text/x-shellscript').send(buildScript(d, `k=${key}`, u.platform));
    });

    // What the updater should do: lines of NAME=value the script reads (all values are plain
    // characters). FILE/SHA/URL are there when this server has a build of its version.
    app.get('/api/apps/source/latest', async (req, res) => {
      const u = updaterFor(d, dir(), String(req.query.k ?? ''));
      if (!u) throw new HttpError(401, 'This updater no longer works on this server');
      const b = (await listBuilds(dir())).find((x) => x.platform === u.platform && compareVersions(x.version, VERSION) >= 0);
      const lines = [`VERSION=${VERSION}`, `RELEASE=${RELEASE}`];
      if (b && shellSafe(b.file)) {
        const t = makeTicket(b.file, u.account);
        lines.push(`FILE=${b.file}`, `SHA=${b.sha256}`, `SIZE=${b.size}`, `URL=/api/apps/file/${encodeURIComponent(b.file)}?t=${t.t}`, `BUILT_VERSION=${b.version ?? ''}`);
      }
      res.setHeader('Cache-Control', 'no-store');
      res.type('text/plain').send(lines.join('\n') + '\n');
    });

    app.put('/api/apps/source/upload/:file', async (req, res, next) => {
      try {
        const root = dir();
        if (!root) throw new HttpError(409, 'This server has no data folder for app builds');
        const tk = String(req.query.t ?? '');
        const t = tk ? buildTickets.get(tk) : undefined;
        const u = !tk ? updaterFor(d, root, String(req.query.k ?? '')) : null;
        if (tk && (!t || t.exp < Date.now() || t.used)) throw new HttpError(401, 'This build link has expired or was used');
        if (!t && !u) throw new HttpError(401, 'This updater no longer works on this server');
        const who = (t ?? u)!;
        const rights = builderNow(d, who.account);
        if (!rights) throw new HttpError(401, 'This build link no longer works on this server');
        const file = String(req.params.file);
        const kind = NAME.test(file) ? platformOf(file) : null;
        if (!kind || kind.platform !== who.platform) throw new HttpError(400, `This link takes a ${who.platform} build`);
        if (versionIn(file) !== VERSION) throw new HttpError(400, `This server takes builds of ${VERSION} this way`);
        // The first build of a version wins: nobody replaces it this way.
        if ((await listBuilds(root)).some((b) => b.platform === kind.platform && compareVersions(b.version, VERSION) >= 0)) throw new HttpError(409, `This server already has a ${kind.platform} build of ${VERSION}`);
        if (t) t.used = true;
        const live = rights.admin || !reviewBuilds(d);
        // Nor does anyone swap the build an admin is looking at: what gets approved is what was there.
        if (!live && (await listBuilds(pendingDir(root))).some((b) => b.file === file && b.version === VERSION)) { if (t) t.used = false; throw new HttpError(409, `A ${kind.platform} build of ${VERSION} already waits for an admin`); }
        const into = live ? root : pendingDir(root);
        let got: { sha256: string; size: number };
        try { got = await receive(req, into, file, maxUpload(d)); } catch (e) { if (t) t.used = false; throw e; }
        settle(into, file, { version: VERSION, release: RELEASE, sha256: got.sha256, by: who.by }, live, 1);
        audit(d, who.account, live ? 'apps.upload' : 'apps.source_build', `${file} ${VERSION}`);
        if (t) buildTickets.delete(tk);
        res.status(201).json({ file, version: VERSION, sha256: got.sha256, pending: !live });
      } catch (e) { next(e); }
    });
  },

  adminMount: 'apps',
  adminRoutes: (d: Deps) => {
    const r = Router();
    r.get('/', async (_req, res, next) => {
      try {
        const root = appsDir(d);
        res.json({ dir: root, repo: String(d.env.ALX_APP_RELEASES_REPO ?? '').trim() || DEFAULT_REPO, auto: d.env.ALX_APPS_AUTO_FETCH === '1', review: reviewBuilds(d), builds: await listBuilds(root), pending: root ? await listBuilds(pendingDir(root)) : [], updaters: root ? readUpdaters(root).map(({ hash: _h, ...u }) => u) : [], fetch: fetchState() });
      } catch (e) { next(e); }
    });
    r.post('/fetch', requireAdmin, (_req, res) => {
      const root = appsDir(d);
      if (!root) throw new HttpError(409, 'This server has no data folder for app builds (set ALX_APPS_DIR)');
      void fetchLatest(d, root);
      res.status(202).json(fetchState());
    });
    // Upload a build: the file itself as the body (streamed to disk, never held in memory).
    // ?version= overrides the version in the name; ?replace=1 removes older builds of the same
    // platform and arch once the new one is in. Someone with a Mac can upload the macOS build.
    r.put('/:file', requireAdmin, async (req, res, next) => {
      try {
        const root = appsDir(d);
        const file = String(req.params.file);
        if (!root) throw new HttpError(409, 'This server has no data folder for app builds (set ALX_APPS_DIR)');
        // The apps install what is here, so only a person signed in as admin uploads: never a key.
        const via = (res.locals.auth as Auth | undefined)?.via;
        if (via !== 'session' && via !== 'admin_session') throw new HttpError(403, 'Upload builds from a signed-in admin session, not with a key');
        const kind = NAME.test(file) ? platformOf(file) : null;
        if (!kind) throw new HttpError(400, 'Name the file like a release build: Alexandria-<version>-android.apk, -windows-x64-setup.exe, -macos-universal.dmg or -linux-x64.tar.gz');
        const v = String(req.query.version ?? '').trim().replace(/^v/, '');
        if (v && !VERSION_RE.test(v)) throw new HttpError(400, 'The version must look like 1.2.3 or 1.2.3-beta.1');
        const version = v || versionIn(file);
        if (!version) throw new HttpError(400, 'Give the version (in the file name or as ?version=), so the apps can tell it is newer');
        const got = await receive(req, root, file, maxUpload(d));
        const removed = settle(root, file, { version, release: null, sha256: got.sha256 }, req.query.replace === '1');
        audit(d, (res.locals.auth as Auth)?.account?.id ?? null, 'apps.upload', `${file} ${version}`);
        res.status(201).json({ build: (await listBuilds(root)).find((b) => b.file === file), removed });
      } catch (e) { next(e); }
    });
    // A person's build from source: approve moves it in for everyone (replacing older builds of its
    // platform and arch); delete throws it away.
    r.post('/pending/:file/approve', requireAdmin, async (req, res) => {
      const root = appsDir(d);
      const file = String(req.params.file);
      const from = root ? pendingDir(root) : '';
      if (!root || !NAME.test(file) || !platformOf(file) || !fs.existsSync(path.join(from, file))) throw new HttpError(404, 'No such build waiting');
      const m = readMeta(from)[file] ?? {};
      fs.renameSync(path.join(from, file), path.join(root, file));
      const pm = readMeta(from); delete pm[file]; writeMeta(from, pm);
      const removed = settle(root, file, { version: m.version ?? versionIn(file), release: m.release ?? null, sha256: m.sha256, by: m.by ?? null }, true, 1);
      audit(d, (res.locals.auth as Auth)?.account?.id ?? null, 'apps.approve', `${file} ${m.version ?? ''}`);
      res.json({ build: (await listBuilds(root)).find((b) => b.file === file), removed });
    });
    r.delete('/updaters/:id', requireAdmin, (req, res) => {
      const root = appsDir(d);
      const list = root ? readUpdaters(root) : [];
      if (!root || !list.some((u) => u.id === req.params.id)) throw new HttpError(404, 'No such updater');
      writeUpdaters(root, list.filter((u) => u.id !== req.params.id));
      res.json({ ok: true });
    });
    r.delete('/pending/:file', requireAdmin, (req, res) => {
      const root = appsDir(d);
      const file = String(req.params.file);
      const from = root ? pendingDir(root) : '';
      if (!root || !NAME.test(file) || !platformOf(file) || !fs.existsSync(path.join(from, file))) throw new HttpError(404, 'No such build waiting');
      fs.rmSync(path.join(from, file));
      const pm = readMeta(from); delete pm[file]; writeMeta(from, pm);
      res.json({ ok: true });
    });
    r.delete('/:file', requireAdmin, (req, res) => {
      const root = appsDir(d);
      const file = String(req.params.file);
      if (!root || !NAME.test(file) || !platformOf(file) || !fs.existsSync(path.join(root, file))) throw new HttpError(404, 'No such build');
      fs.rmSync(path.join(root, file));
      res.json({ ok: true });
    });
    return r;
  },

  // ALX_APPS_AUTO_FETCH=1: the latest release is fetched at start and every 12 hours.
  start: (d: Deps) => {
    if (d.env.ALX_APPS_AUTO_FETCH !== '1') return;
    const root = appsDir(d);
    if (!root) return;
    const run = () => { void fetchLatest(d, root); };
    const first = setTimeout(run, 30_000);
    const every = setInterval(run, 12 * 3600_000);
    first.unref?.(); every.unref?.();
    return () => { clearTimeout(first); clearInterval(every); };
  },
};
export default feature;
