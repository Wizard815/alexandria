// Code mods: whole new parts of Alexandria written in code, installed by whoever runs the server (never by a GM from a
// world). A code mod is a folder in the code mods folder (ALX_CODE_MODS_DIR, default the repo's code-mods/) with a
// codemod.json manifest and an entry file whose default export is a Feature, the same contract every built-in part
// uses (features/types.ts): its own tables, world settings, routes, assistant tools, background work, house rules and
// hooks. Because it is code it can do anything the server can, so it only loads once the server admin approves it
// (Admin → Code mods), and an approval is for the exact files: change one and it waits for approval again.
//
// Approvals live in <folder>/approved.json ({ id: sha256 of the mod's files }). Changes take effect on restart.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Feature } from '../features/types.ts';

export const CODEMOD_API = 1;
const here = path.dirname(fileURLToPath(import.meta.url));
/** ALX_CODE_MODS_DIR, else <data dir>/code-mods (the Docker image keeps them on the /data volume), else the repo's code-mods/. */
export const codeModsDir = () => process.env.ALX_CODE_MODS_DIR || (process.env.ALX_DATA_DIR ? path.join(process.env.ALX_DATA_DIR, 'code-mods') : path.resolve(here, '../../../code-mods'));

/** A switch inside a code mod the GM flips per world (its own part: kind plugin, parent the mod). */
export interface CodeModPlugin { id: string; name: string; summary: string; default: boolean }
/** A page a code mod shows inside Alexandria: one of its own HTML files, in a sandboxed frame (docs/CODE_MODS.md). */
export interface CodeModPage { id: string; title: string; file: string; audience: 'gm' | 'everyone' }
/** Where newer versions of a code mod come from: a GitHub or Forgejo repo whose version tags are its releases. */
export interface CodeModSource { repo: string; tags: string }
export interface CodeModManifest {
  id: string; name: string; version: string; api: number; entry: string; author: string; summary: string;
  plugins: CodeModPlugin[]; pages: CodeModPage[]; source: CodeModSource | null;
  /** Part id → version range, like feature.json (docs/PARTS.md): parts it needs, and parts it uses when present. */
  requires: Record<string, string>; worksWith: Record<string, string>;
}
export interface CodeModInfo {
  id: string; folder: string; manifest: CodeModManifest | null; hash: string;
  approved: boolean; changed: boolean; loaded: boolean; error: string | null;
}

const SLUG = /^[a-z0-9][a-z0-9-]{1,39}$/;
const SKIP = new Set(['node_modules', '.git']);

/** sha256 over every file of a mod folder (names and bytes, sorted), so an approval is for these exact files. */
export function folderHash(dir: string): string {
  const h = crypto.createHash('sha256');
  const walk = (d: string, rel: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (SKIP.has(e.name)) continue;
      const p = path.join(d, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(p, r);
      else if (e.isFile()) { h.update(r); h.update('\0'); h.update(fs.readFileSync(p)); h.update('\0'); }
    }
  };
  walk(dir, '');
  return h.digest('hex');
}

function readManifest(dir: string): { manifest: CodeModManifest | null; error: string | null } {
  const p = path.join(dir, 'codemod.json');
  if (!fs.existsSync(p)) return { manifest: null, error: 'No codemod.json in the folder' };
  let o: any;
  try { o = JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e: any) { return { manifest: null, error: `codemod.json is not valid JSON: ${e.message}` }; }
  if (typeof o?.id !== 'string' || !SLUG.test(o.id)) return { manifest: null, error: 'codemod.json needs an id: lowercase letters, digits and dashes' };
  if (typeof o.name !== 'string' || !o.name.trim()) return { manifest: null, error: 'codemod.json needs a name' };
  if (o.api !== CODEMOD_API) return { manifest: null, error: `codemod.json api must be ${CODEMOD_API} (this Alexandria's code mod API)` };
  const entry = typeof o.entry === 'string' ? o.entry : 'index.mjs';
  if (entry.includes('..') || path.isAbsolute(entry)) return { manifest: null, error: 'entry must be a file inside the mod folder' };
  const errs: string[] = [];
  const plugins = extras<CodeModPlugin>(o.plugins, 'plugins', errs, (x, i) => {
    if (typeof x?.id !== 'string' || !PLUGIN.test(x.id)) { errs.push(`plugins[${i}].id: lowercase letters, digits and dashes`); return null; }
    if (typeof x.name !== 'string' || !x.name.trim()) { errs.push(`plugins[${i}] needs a name`); return null; }
    return { id: x.id, name: x.name.trim().slice(0, 60), summary: String(x.summary ?? '').slice(0, 300), default: x.default !== false };
  });
  const pages = extras<CodeModPage>(o.pages, 'pages', errs, (x, i) => {
    if (typeof x?.id !== 'string' || !PLUGIN.test(x.id)) { errs.push(`pages[${i}].id: lowercase letters, digits and dashes`); return null; }
    const file = typeof x.file === 'string' ? x.file : '';
    if (!/\.html?$/i.test(file) || file.includes('..') || path.isAbsolute(file)) { errs.push(`pages[${i}].file must be an .html file inside the mod folder`); return null; }
    if (x.audience !== undefined && x.audience !== 'gm' && x.audience !== 'everyone') { errs.push(`pages[${i}].audience is gm or everyone`); return null; }
    return { id: x.id, title: String(x.title ?? x.id).trim().slice(0, 40) || x.id, file, audience: x.audience === 'everyone' ? 'everyone' : 'gm' };
  });
  let source: CodeModSource | null = null;
  if (o.source !== undefined) {
    const repo = typeof o.source?.repo === 'string' ? o.source.repo.trim() : '';
    if (!/^https:\/\/[a-z0-9.-]+(:\d+)?\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?(\.git)?\/?$/.test(repo)) errs.push('source.repo must be an https link to a repo, like https://github.com/owner/name');
    else source = { repo: repo.replace(/\.git$|\/$/g, ''), tags: typeof o.source.tags === 'string' && o.source.tags.trim() ? o.source.tags.trim().slice(0, 20) : 'v*' };
  }
  const requires = partRanges(o.requires, 'requires', errs);
  const worksWith = partRanges(o.worksWith, 'worksWith', errs);
  if (errs.length) return { manifest: null, error: `codemod.json: ${errs.join('; ')}` };
  return { manifest: { id: o.id, name: o.name.trim().slice(0, 60), version: String(o.version ?? '1.0.0').slice(0, 20), api: o.api, entry, author: String(o.author ?? '').slice(0, 60), summary: String(o.summary ?? '').slice(0, 300), plugins, pages, source, requires, worksWith }, error: null };
}

const PLUGIN = /^[a-z0-9][a-z0-9-]{0,29}$/;
function extras<T>(v: unknown, what: string, errs: string[], one: (x: any, i: number) => T | null): T[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > 30) { errs.push(`${what} must be a list (at most 30)`); return []; }
  const out: T[] = [];
  const seen = new Set<string>();
  v.forEach((x, i) => { const t = one(x, i) as any; if (!t) return; if (seen.has(t.id)) { errs.push(`${what}: "${t.id}" twice`); return; } seen.add(t.id); out.push(t); });
  return out;
}
function partRanges(v: unknown, what: string, errs: string[]): Record<string, string> {
  if (v === undefined) return {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) { errs.push(`${what} must be an object of part id: version range`); return {}; }
  return Object.fromEntries(Object.entries(v).filter(([k, r]) => (typeof r === 'string' && /^[a-z0-9][a-z0-9-]{0,59}$/.test(k)) || (errs.push(`${what}.${k} must be a version range`), false)).map(([k, r]) => [k, String(r)]));
}

/** The approved, loaded code mods' manifests, by mod id (filled at start). */
const MANIFESTS = new Map<string, { manifest: CodeModManifest; folder: string }>();
export const loadedCodeMod = (id: string) => MANIFESTS.get(id) ?? null;
export const loadedCodeMods = () => [...MANIFESTS.entries()].map(([id, v]) => ({ id, ...v }));

/** A page's <script> tags: [attributes, inline code]. */
export const PAGE_SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
const hasSrc = (attrs: string) => /\bsrc\s*=/i.test(attrs);
const sha = (code: string) => `'sha256-${crypto.createHash('sha256').update(code, 'utf8').digest('base64')}'`;

/** A page as Alexandria draws it (srcdoc): outside <script src> dropped, inline scripts kept, and their CSP hashes. */
export function pageForFrame(file: string): { html: string; hashes: string[] } {
  const hashes: string[] = [];
  const html = fs.readFileSync(file, 'utf8').replace(PAGE_SCRIPT, (all, attrs: string, code: string) => {
    if (hasSrc(attrs)) return '';
    hashes.push(sha(code));
    return all;
  });
  return { html, hashes };
}

let hashMemo: string[] | null = null;
/** The CSP hashes of every loaded mod page's inline scripts. A srcdoc frame takes on the app page's CSP, so the app's
 *  script-src lists exactly these (and nothing else inline): some browsers load no script by URL into such a frame. */
export function codeModPageHashes(): string[] {
  if (hashMemo) return hashMemo;
  const out = new Set<string>();
  for (const { manifest, folder } of MANIFESTS.values()) {
    for (const pg of manifest.pages) {
      const file = path.resolve(folder, pg.file);
      if (!file.startsWith(path.resolve(folder) + path.sep)) continue;
      try { for (const h of pageForFrame(file).hashes) out.add(h); } catch { /* a missing file serves a 404 anyway */ }
    }
  }
  return (hashMemo = [...out]);
}

export function readApprovals(dir = codeModsDir()): Record<string, string> {
  try { const o = JSON.parse(fs.readFileSync(path.join(dir, 'approved.json'), 'utf8')); return o && typeof o === 'object' ? o : {}; } catch { return {}; }
}
export function writeApprovals(a: Record<string, string>, dir = codeModsDir()) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'approved.json'), JSON.stringify(a, null, 2) + '\n');
}

/** Every code mod folder there is, with whether it is approved for its files as they are now. */
export function scanCodeMods(dir = codeModsDir()): CodeModInfo[] {
  if (!fs.existsSync(dir)) return [];
  const approved = readApprovals(dir);
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !e.name.startsWith('_') && e.name !== 'examples')
    .map((e) => {
      const folder = path.join(dir, e.name);
      const { manifest, error } = readManifest(folder);
      const id = manifest?.id ?? e.name;
      const hash = folderHash(folder);
      const ok = !!approved[id] && approved[id] === hash;
      return { id, folder, manifest, hash, approved: ok, changed: !!approved[id] && approved[id] !== hash, loaded: LOADED.has(id), error: error ?? LOAD_ERRORS.get(id) ?? null };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

const LOADED = new Set<string>();
const LOAD_ERRORS = new Map<string, string>();
/** A code mod that loaded but could not join (a setting that clashes, a house rule that does not check). */
export function codeModFailed(id: string, why: string) { LOADED.delete(id); MANIFESTS.delete(id); hashMemo = null; LOAD_ERRORS.set(id, `Did not load: ${why}`); }

// --- Plugins: per-world switches inside a code mod ----------------------------------------------------------------
// Kept in codemod_plugins (features/codemods makes the table); a world with no row has the plugin's default. A code mod
// reads its own with SELECT enabled FROM codemod_plugins WHERE world_id = ? AND mod = ? AND plugin = ? (or this helper).
export function pluginOn(db: { prepare: (sql: string) => { get: (...a: any[]) => any } }, worldId: string, mod: string, plugin: string): boolean {
  const p = MANIFESTS.get(mod)?.manifest.plugins.find((x) => x.id === plugin);
  if (!p) return false;
  try { const r = db.prepare('SELECT enabled FROM codemod_plugins WHERE world_id = ? AND mod = ? AND plugin = ?').get(worldId, mod, plugin); return r ? r.enabled === 1 : p.default; } catch { return p.default; }
}

/**
 * Load the approved code mods as features (called once by features/registry.ts at start). A mod that fails to load is
 * skipped with its error shown on the admin page; it never stops the server.
 */
export async function loadCodeMods(builtInIds: Set<string>): Promise<Feature[]> {
  const out: Feature[] = [];
  for (const m of scanCodeMods()) {
    if (!m.approved || !m.manifest) continue;
    try {
      const mod = await import(pathToFileURL(path.join(m.folder, m.manifest.entry)).href);
      const f: Feature = mod.default;
      if (!f || typeof f !== 'object') throw new Error(`${m.manifest.entry} must default-export a feature object`);
      const fid = `code-${m.manifest.id}`;
      if (builtInIds.has(fid)) throw new Error(`${fid} is already a part of Alexandria`);
      out.push({ ...f, id: fid, worldMount: f.worldMount ?? `codemods/${m.manifest.id}`, adminMount: f.adminMount ?? `codemods/${m.manifest.id}` });
      LOADED.add(m.manifest.id);
      MANIFESTS.set(m.manifest.id, { manifest: m.manifest, folder: m.folder });
      hashMemo = null;
    } catch (e: any) {
      LOAD_ERRORS.set(m.id, `Did not load: ${e?.message ?? e}`);
    }
  }
  return out;
}
