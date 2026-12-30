// Addon packages: the Base System is what a build compiles; addons, plugins and rules arrive as packages that the
// server installs, turns on and off, updates and removes while it runs (docs/ADDONS.md).
//
// A package (.alxaddon, a tar.gz, core/tarball.ts) holds:
//   addon.json                   the manifest (below), with a sha256 for every other file
//   server/features/<part>/...   server parts, the same folders as librarian/src/features (TypeScript, run as is)
//   web/...                      the web part, already built: an ES module entry and its chunks and styles
//   rules/<id>.alxmod.json       rule files (house rules) it brings
//
// Installed packages live in the addons folder (ALX_ADDONS_DIR, else <data dir>/addons): <id>/<version>/ with the
// unpacked files, and state.json saying which version of each is in use, whether it is on, and the one before (Go back).
// Packages the image ships (ALX_BUNDLED_ADDONS_DIR, /app/addons in Docker) are installed on start unless the admin
// removed them, and a newer bundled version replaces an older bundled one; one the admin installed from elsewhere stays.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseRange, parseVer, satisfies } from '../features/mods/semver.ts';
import { packTarGz, safeName, unpackTarGz, type TarFile } from './tarball.ts';
import { VERSION } from '../version.ts';

export const ADDON_FORMAT = 1;
export const SERVER_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SLUG = /^[a-z0-9][a-z0-9-]{0,59}$/;
export type AddonKind = 'addon' | 'plugin' | 'rules';

export interface AddonManifest {
  format: number;
  id: string;
  name: string;
  version: string;
  kind: AddonKind;
  /** A plugin's parent addon. */
  parent?: string;
  summary: string;
  /** The Base System versions it runs on (a range, like ">=1.5"). */
  base: string;
  /** Other addons it needs: id → version range. */
  needs: Record<string, string>;
  /** The game system it is written for ("5e"), when it is about one. */
  gameSystem?: string;
  /** Server part folders under server/features/. */
  parts: string[];
  /** The web part: its entry module and the styles to load with it (paths inside web/). */
  web: { entry: string; css: string[] } | null;
  /** Rule ids it brings (files under rules/). */
  rules: string[];
  /** Every other file in the package → its sha256. */
  files: Record<string, string>;
}

export interface AddonState {
  version: string;
  on: boolean;
  previous: string | null;
  /** Where it came from: "bundled", "upload" or the source's catalog URL. */
  from: string;
  at: string;
}
interface StateFile { addons: Record<string, AddonState>; removed: string[]; sources: string[] }

export const addonsDir = () => path.resolve(process.env.ALX_ADDONS_DIR || path.join(process.env.ALX_DATA_DIR || 'data', 'addons'));
export const bundledDir = () => process.env.ALX_BUNDLED_ADDONS_DIR || '';
const MAX_MB = () => Math.max(1, Number(process.env.ALX_ADDONS_MAX_MB) || 50);

const sha256 = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex');

// ---- reading a package ------------------------------------------------------------------------------------------

export class AddonError extends Error {}

function str(v: unknown, what: string, max: number, errs: string[]): string {
  if (typeof v === 'string' && v.trim() && v.length <= max) return v.trim();
  errs.push(`${what} must be text (1 to ${max} characters)`);
  return '';
}

/** Checks a manifest object and returns it clean. Throws an AddonError naming every problem. */
export function checkManifest(o: any): AddonManifest {
  const errs: string[] = [];
  if (!o || typeof o !== 'object') throw new AddonError('addon.json must be an object');
  if (o.format !== ADDON_FORMAT) errs.push(`format must be ${ADDON_FORMAT}`);
  const id = str(o.id, 'id', 60, errs);
  if (id && !SLUG.test(id)) errs.push('id: lowercase letters, digits and dashes');
  const version = str(o.version, 'version', 30, errs);
  if (version && !parseVer(version)) errs.push('version must look like 1.0.0');
  const kind = o.kind;
  if (!['addon', 'plugin', 'rules'].includes(kind)) errs.push('kind must be addon, plugin or rules');
  if (kind === 'plugin' && (typeof o.parent !== 'string' || !SLUG.test(o.parent))) errs.push('a plugin names its parent addon');
  const base = typeof o.base === 'string' && o.base.trim() ? o.base.trim() : '*';
  if (!parseRange(base)) errs.push(`base: "${base}" is not a version range`);
  const needs: Record<string, string> = {};
  for (const [k, r] of Object.entries(o.needs ?? {})) {
    if (!SLUG.test(k) || typeof r !== 'string' || !parseRange(r)) errs.push(`needs.${k}: needs an addon id and a version range`);
    else needs[k] = r;
  }
  const list = (v: unknown, what: string) => (Array.isArray(v) && v.every((x) => typeof x === 'string' && SLUG.test(x)) ? v as string[] : (v === undefined ? [] : (errs.push(`${what} must be a list of ids`), [])));
  const parts = list(o.parts, 'parts');
  const rules = list(o.rules, 'rules');
  let web: AddonManifest['web'] = null;
  if (o.web) {
    if (typeof o.web.entry !== 'string' || !safeName(o.web.entry)) errs.push('web.entry must be a file inside web/');
    else web = { entry: o.web.entry, css: Array.isArray(o.web.css) ? o.web.css.filter((c: unknown) => typeof c === 'string' && safeName(c)) : [] };
  }
  const files: Record<string, string> = {};
  if (!o.files || typeof o.files !== 'object') errs.push('files must list every file with its sha256');
  else for (const [k, h] of Object.entries(o.files)) {
    if (!safeName(k) || !/^(server|web|rules)\//.test(k) && k !== 'README.md') errs.push(`files: "${k}" is not allowed (server/, web/, rules/ or README.md)`);
    else if (typeof h !== 'string' || !/^[0-9a-f]{64}$/.test(h)) errs.push(`files.${k}: not a sha256`);
    else files[k] = h;
  }
  for (const p of parts) if (!Object.keys(files).some((f) => f.startsWith(`server/features/${p}/`))) errs.push(`part ${p} has no files under server/features/${p}/`);
  for (const r of rules) if (!files[`rules/${r}.alxmod.json`]) errs.push(`rule ${r} has no rules/${r}.alxmod.json`);
  if (web && !files[`web/${web.entry}`]) errs.push(`web entry web/${web.entry} is missing`);
  if (errs.length) throw new AddonError(`addon.json: ${errs.join('; ')}`);
  return {
    format: ADDON_FORMAT, id, name: str(o.name, 'name', 80, []) || id, version, kind, ...(kind === 'plugin' ? { parent: o.parent } : {}),
    summary: typeof o.summary === 'string' ? o.summary.slice(0, 300) : '', base, needs,
    ...(typeof o.gameSystem === 'string' && SLUG.test(o.gameSystem) ? { gameSystem: o.gameSystem } : {}),
    parts, web, rules, files,
  };
}

/** A package buffer → its manifest and files, every file checked against its sha256. */
export function readPackage(buf: Buffer): { manifest: AddonManifest; files: TarFile[] } {
  if (buf.length > MAX_MB() * 1024 * 1024) throw new AddonError(`package is over ${MAX_MB()} MB (ALX_ADDONS_MAX_MB)`);
  let files: TarFile[];
  try { files = unpackTarGz(buf); } catch (e: any) { throw new AddonError(e.message); }
  const mf = files.find((f) => f.name === 'addon.json');
  if (!mf) throw new AddonError('no addon.json in the package');
  let o: any;
  try { o = JSON.parse(mf.data.toString('utf8')); } catch (e: any) { throw new AddonError(`addon.json is not valid JSON: ${e.message}`); }
  const manifest = checkManifest(o);
  const rest = files.filter((f) => f.name !== 'addon.json');
  const listed = new Set(Object.keys(manifest.files));
  for (const f of rest) {
    if (!listed.has(f.name)) throw new AddonError(`${f.name} is in the package but not in addon.json`);
    if (sha256(f.data) !== manifest.files[f.name]) throw new AddonError(`${f.name} does not match its sha256: the package is damaged or was changed`);
    listed.delete(f.name);
  }
  if (listed.size) throw new AddonError(`missing from the package: ${[...listed].slice(0, 5).join(', ')}`);
  return { manifest, files: rest };
}

/** Makes a package from files (build script and tests): fills in files{} and returns the .alxaddon bytes. */
export function makePackage(m: Omit<AddonManifest, 'files' | 'format'>, files: TarFile[]): Buffer {
  const manifest = { format: ADDON_FORMAT, ...m, files: Object.fromEntries([...files].sort((a, b) => a.name.localeCompare(b.name)).map((f) => [f.name, sha256(f.data)])) };
  checkManifest(manifest);
  return packTarGz([{ name: 'addon.json', data: Buffer.from(JSON.stringify(manifest, null, 2) + '\n') }, ...files]);
}

// ---- the addons folder ------------------------------------------------------------------------------------------

export function readState(dir = addonsDir()): StateFile {
  try {
    const o = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
    return { addons: o.addons && typeof o.addons === 'object' ? o.addons : {}, removed: Array.isArray(o.removed) ? o.removed : [], sources: Array.isArray(o.sources) ? o.sources : [] };
  } catch { return { addons: {}, removed: [], sources: [] }; }
}
export function writeState(s: StateFile, dir = addonsDir()) {
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `state.json.${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2) + '\n');
  fs.renameSync(tmp, path.join(dir, 'state.json'));
}

export const versionDir = (id: string, version: string, dir = addonsDir()) => path.join(dir, id, version);
/** The package file as it was installed (kept so this server can hand it on, docs/ADDONS.md "Sharing"). */
export const packageFile = (id: string, version: string, dir = addonsDir()) => path.join(dir, id, `${version}.alxaddon`);

export function installedManifest(id: string, version: string, dir = addonsDir()): AddonManifest | null {
  try { return checkManifest(JSON.parse(fs.readFileSync(path.join(versionDir(id, version, dir), 'addon.json'), 'utf8'))); } catch { return null; }
}

/** Same files with the same contents: two builds of one addon version that differ in nothing (manifest.files is a
 *  sha256 per file). A rebuild that changed code under an unchanged version number is not the same. */
export function sameContent(a: Pick<AddonManifest, 'files'> | null, b: Pick<AddonManifest, 'files'>): boolean {
  if (!a) return false;
  const x = Object.entries(a.files).sort(([p], [q]) => (p < q ? -1 : 1));
  const y = Object.entries(b.files).sort(([p], [q]) => (p < q ? -1 : 1));
  return x.length === y.length && x.every(([k, h], i) => y[i][0] === k && y[i][1] === h);
}

/** sha256 of the package file an installed version came from, or null when it is not kept. */
export function packageSha(id: string, version: string, dir = addonsDir()): string | null {
  try { return crypto.createHash('sha256').update(fs.readFileSync(packageFile(id, version, dir))).digest('hex'); } catch { return null; }
}

/** Unpacks a checked package into <id>/<version>/ (written beside, then renamed, so a half-written folder never shows). */
export function unpackTo(manifest: AddonManifest, files: TarFile[], dir = addonsDir()) {
  const target = versionDir(manifest.id, manifest.version, dir);
  const tmp = `${target}.part-${process.pid}`;
  fs.rmSync(tmp, { recursive: true, force: true });
  for (const f of files) {
    const p = path.join(tmp, f.name);
    if (!p.startsWith(tmp + path.sep)) throw new AddonError(`unsafe path ${f.name}`);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, f.data);
  }
  fs.writeFileSync(path.join(tmp, 'addon.json'), JSON.stringify(manifest, null, 2) + '\n');
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.renameSync(tmp, target);
}

/** Keeps the version in use and the one before it; older folders go. */
export function prune(id: string, keep: (string | null)[], dir = addonsDir()) {
  const d = path.join(dir, id);
  if (!fs.existsSync(d)) return;
  const names = new Set(keep.filter(Boolean).flatMap((v) => [v!, `${v}.alxaddon`]));
  for (const v of fs.readdirSync(d)) if (!names.has(v)) fs.rmSync(path.join(d, v), { recursive: true, force: true });
}

/** The Base System version this server runs, and whether a package fits it. */
export const baseVersion = () => VERSION;
export const fitsBase = (m: AddonManifest) => satisfies(baseVersion(), m.base);

/** Bundled packages: file name → bytes, for the start-up install. */
export function bundledPackages(dir = bundledDir()): { file: string; buf: Buffer }[] {
  if (!dir || !fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((n) => n.endsWith('.alxaddon')).sort().map((n) => ({ file: n, buf: fs.readFileSync(path.join(dir, n)) }));
}

// ---- loading server code from the addons folder -------------------------------------------------------------------
//
// An addon's server parts are the same files as in librarian/src/features/<part>/, so they import the Base System the
// same way: '../../core/db.ts', '../sessionchat/hooks.ts', 'express'. Unpacked under the addons folder those paths
// point nowhere, so a resolve hook maps them: a relative import that leaves the addon's server/ folder is read as a
// path inside librarian/src (or inside another installed addon that has that part), and a package name resolves from
// librarian/src, where the server's node_modules are.

const partHome = new Map<string, string>(); // part id → its server/ root when it comes from an installed addon
let hooked = false;

export function addonPartRoot(part: string, serverRoot: string) { partHome.set(part, serverRoot); }

// Node keeps a module once imported, by its URL. A package installed again under the same version (a rebuild whose
// code changed) unpacks into the same folder, so its files get a ?load=<n> on their URLs to be read afresh. n only
// moves when the files differ from the last load of that folder: turning an addon off and on reuses its modules.
const loads = new Map<string, { n: number; sig: string }>(); // <addons>/<id>/<version> → load count, files
const sigOf = (m: Pick<AddonManifest, 'files'>) => Object.entries(m.files).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, h]) => `${k}:${h}`).join('|');

/** Call before importing an addon version's files; returns the query its URLs carry ('' the first time). */
export function addonLoadQuery(m: Pick<AddonManifest, 'id' | 'version' | 'files'>): string {
  const k = versionDir(m.id, m.version);
  const sig = sigOf(m);
  const cur = loads.get(k);
  if (!cur) loads.set(k, { n: 1, sig });
  else if (cur.sig !== sig) loads.set(k, { n: cur.n + 1, sig });
  const n = loads.get(k)!.n;
  return n > 1 ? `?load=${n}` : '';
}

function queryFor(url: string): string {
  if (!url.startsWith('file:') || url.includes('?')) return '';
  const file = fileURLToPath(url);
  const dir = addonsDir() + path.sep;
  if (!file.startsWith(dir)) return '';
  const rest = file.slice(dir.length).split(path.sep);
  if (rest.length < 3) return '';
  const n = loads.get(path.join(addonsDir(), rest[0], rest[1]))?.n ?? 1;
  return n > 1 ? `?load=${n}` : '';
}
export function forgetPartRoot(part: string) { partHome.delete(part); }

function rootOf(file: string): string | null {
  const dir = addonsDir() + path.sep;
  if (!file.startsWith(dir)) return null;
  const rest = file.slice(dir.length).split(path.sep); // <id>/<version>/server/...
  if (rest.length < 4 || rest[2] !== 'server') return null;
  return path.join(addonsDir(), rest[0], rest[1], 'server');
}

/** Where an import from an addon file goes (exported for tests). Null: leave it to Node. */
export function mapAddonImport(spec: string, parentFile: string): { file?: string; bareFrom?: string } | null {
  const root = rootOf(parentFile);
  if (!root) return null;
  if (spec.startsWith('node:')) return null;
  if (spec.startsWith('./') || spec.startsWith('../')) {
    const target = path.resolve(path.dirname(parentFile), spec);
    if (target.startsWith(root + path.sep) && fs.existsSync(target)) return null;
    const rel = path.relative(root, target);
    const m = /^features[\\/]([^\\/]+)[\\/]/.exec(rel);
    if (m && partHome.has(m[1])) return { file: path.join(partHome.get(m[1])!, rel) };
    return { file: path.join(SERVER_SRC, rel) };
  }
  if (/^[a-z@]/i.test(spec)) return { bareFrom: path.join(SERVER_SRC, 'index.ts') };
  return null;
}

export function hookAddonImports() {
  if (hooked) return;
  hooked = true;
  registerHooks({
    resolve(spec, context, next) {
      const parent = context.parentURL?.startsWith('file:') ? fileURLToPath(context.parentURL) : null;
      const m = parent ? mapAddonImport(spec, parent) : null;
      const r = m?.file ? next(pathToFileURL(m.file).href, context)
        : m?.bareFrom ? next(spec, { ...context, parentURL: pathToFileURL(m.bareFrom).href })
          : next(spec, context);
      const q = queryFor(r.url);
      return q ? { ...r, url: r.url + q } : r;
    },
  });
}
