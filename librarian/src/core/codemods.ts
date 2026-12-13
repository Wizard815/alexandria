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

export interface CodeModManifest { id: string; name: string; version: string; api: number; entry: string; author: string; summary: string }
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
  return { manifest: { id: o.id, name: o.name.trim().slice(0, 60), version: String(o.version ?? '1.0.0').slice(0, 20), api: o.api, entry, author: String(o.author ?? '').slice(0, 60), summary: String(o.summary ?? '').slice(0, 300) }, error: null };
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
export function codeModFailed(id: string, why: string) { LOADED.delete(id); LOAD_ERRORS.set(id, `Did not load: ${why}`); }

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
    } catch (e: any) {
      LOAD_ERRORS.set(m.id, `Did not load: ${e?.message ?? e}`);
    }
  }
  return out;
}
