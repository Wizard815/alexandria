// Works out which parts of Alexandria are the Base System and which addons can be packaged on their own.
//
// The server's parts are the folders in librarian/src/features (feature.json says kind, addon, version). The web app's
// parts are the folders in web/src/features, matched to a server part by name (WEB_PART below for the few that differ).
// An addon can leave the Base System build only when nothing in the base imports its code: the code outside
// features/ (core, routes, mcp, intake), the Base System parts, and anything those pull in, on the server and on the web.
// Addons that the base still reaches into stay compiled into the base for now and are listed as "held", with the
// imports that hold them, so each can be untangled in turn.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const SERVER_SRC = path.join(ROOT, 'librarian', 'src');
export const SERVER_FEATURES = path.join(SERVER_SRC, 'features');
export const WEB_SRC = path.join(ROOT, 'web', 'src');
export const WEB_FEATURES = path.join(WEB_SRC, 'features');
export const RULES_DIR = path.join(ROOT, 'mods');

/** Web folders whose server part has another name, or that have none (they are Base System). */
export const WEB_PART = { apps: 'appbuilds', gwstatus: 'gatewaystatus', screens: 'base', workspace: 'base' };

const IMPORT_RE = /(?:^|[^\w.$])(?:import|export)\s*(?:[\w*{}\s,$]+?\s*from\s*)?['"]([^'"\n]+)['"]|import\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g;
const EXTS = ['', '.ts', '.tsx', '.mjs', '.js', '/index.ts', '/index.tsx', '/index.js'];

/** The imports a source file names (static, re-exports, side-effect and literal dynamic imports). */
export function importsOfFile(file) {
  const text = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const out = [];
  for (const m of text.matchAll(IMPORT_RE)) out.push(m[1] ?? m[2]);
  return out;
}

/** A relative import resolved to a file on disk, or null (bare package names, node: modules, missing files). */
export function resolveImport(fromFile, spec) {
  if (!spec.startsWith('.')) return null;
  const base = path.resolve(path.dirname(fromFile), spec.split('?')[0]);
  for (const e of EXTS) { const p = base + e; if (fs.existsSync(p) && fs.statSync(p).isFile()) return p; }
  return null;
}

export function walkFiles(dir, keep = (f) => /\.(ts|tsx|mjs|js)$/.test(f)) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walkFiles(p, keep));
    else if (keep(p)) out.push(p);
  }
  return out;
}

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));

/** Every server part: { id, kind, addon, addonName, version, parent, requires }. */
export function serverParts() {
  const out = new Map();
  for (const e of fs.readdirSync(SERVER_FEATURES, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name.startsWith('_') || e.name.startsWith('.')) continue;
    const dir = path.join(SERVER_FEATURES, e.name);
    if (!fs.existsSync(path.join(dir, 'index.ts'))) continue;
    const j = readJson(path.join(dir, 'feature.json'));
    out.set(e.name, { id: e.name, kind: j.kind, addon: j.addon ?? e.name, addonName: j.addonName ?? j.name, name: j.name, version: j.version, parent: j.parent, requires: j.requires ?? {}, dir });
  }
  return out;
}

/** The part a file belongs to: a feature folder's name, or 'core' for everything else in that source tree. */
function partOfFile(featuresDir, file) {
  const rel = path.relative(featuresDir, file);
  if (rel.startsWith('..') || !rel.includes(path.sep)) return 'core';
  return rel.split(path.sep)[0];
}

/** Part-to-part import edges for one source tree, with one example import per edge (for the "held because" report). */
function edges(srcDir, featuresDir) {
  const out = new Map(); // from -> Map(to -> example)
  for (const f of walkFiles(srcDir)) {
    const from = partOfFile(featuresDir, f);
    for (const spec of importsOfFile(f)) {
      const r = resolveImport(f, spec);
      if (!r) continue;
      const to = partOfFile(featuresDir, r);
      if (to === from || to === 'core') continue;
      if (!out.has(from)) out.set(from, new Map());
      if (!out.get(from).has(to)) out.get(from).set(to, `${path.relative(ROOT, f)} imports ${spec}`);
    }
  }
  return out;
}

/** Which addon a web folder belongs to ('base' for the Base System). */
export function webAddonOf(folder, parts) {
  const mapped = WEB_PART[folder] ?? folder;
  if (mapped === 'base') return 'base';
  const p = parts.get(mapped);
  if (!p) return 'base';
  return p.kind === 'base' ? 'base' : p.addon;
}

/**
 * The split: which addons are packaged on their own and which are still held in the Base System (and why).
 * Units are addons (several parts can share one). The base is the closure of core + Base System parts over code imports,
 * on the server and on the web; an addon any of whose parts lands in it is held.
 */
export function planSplit() {
  const parts = serverParts();
  const unitOfServer = (id) => (id === 'core' ? 'base' : parts.get(id)?.kind === 'base' ? 'base' : parts.get(id)?.addon ?? 'base');
  const webFolders = fs.readdirSync(WEB_FEATURES, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  const unitOfWeb = (id) => (id === 'core' ? 'base' : webAddonOf(id, parts));

  // Unit graph: addon -> addon (or base), from both trees.
  const graph = new Map();
  const why = new Map();
  const add = (from, to, example) => {
    if (from === to) return;
    if (!graph.has(from)) graph.set(from, new Set());
    graph.get(from).add(to);
    const k = `${from}>${to}`;
    if (!why.has(k)) why.set(k, example);
  };
  for (const [from, tos] of edges(SERVER_SRC, SERVER_FEATURES)) for (const [to, ex] of tos) add(unitOfServer(from), unitOfServer(to), ex);
  for (const [from, tos] of edges(WEB_SRC, WEB_FEATURES)) for (const [to, ex] of tos) add(unitOfWeb(from), unitOfWeb(to), ex);
  // feature.json needs count too: a part that needs another at run time (hooks, shared tables) cannot load without it.
  for (const p of parts.values()) for (const r of Object.keys(p.requires)) if (parts.has(r)) add(unitOfServer(p.id), unitOfServer(r), `${p.id}/feature.json requires ${r}`);

  // Held: every addon reachable from the base.
  const held = new Map(); // addon -> path of reasons from base
  const queue = ['base'];
  const seen = new Set(['base']);
  while (queue.length) {
    const u = queue.shift();
    for (const v of graph.get(u) ?? []) {
      if (seen.has(v)) continue;
      seen.add(v);
      held.set(v, { via: u, because: why.get(`${u}>${v}`) });
      queue.push(v);
    }
  }

  const addons = new Map();
  for (const p of parts.values()) {
    if (p.kind === 'base') continue;
    const a = addons.get(p.addon) ?? { id: p.addon, name: p.addonName, parts: [], web: [], needs: new Set(), rules: [] };
    a.parts.push(p.id);
    addons.set(p.addon, a);
  }
  for (const w of webFolders) { const u = unitOfWeb(w); if (u !== 'base' && addons.has(u)) addons.get(u).web.push(w); }
  for (const a of addons.values()) for (const v of graph.get(a.id) ?? []) if (v !== 'base') a.needs.add(v);
  // An addon's version is its highest part version (parts move together inside one package).
  for (const a of addons.values()) a.version = a.parts.map((id) => parts.get(id).version).sort(cmpVer).at(-1);

  const packaged = [...addons.values()].filter((a) => !held.has(a.id)).sort((x, y) => x.id.localeCompare(y.id));
  const heldList = [...addons.values()].filter((a) => held.has(a.id)).map((a) => ({ ...a, ...held.get(a.id) })).sort((x, y) => x.id.localeCompare(y.id));
  return { parts, addons, packaged, held: heldList, graph };
}

export function cmpVer(a, b) {
  const pa = String(a).split(/[.-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : x));
  const pb = String(b).split(/[.-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : x));
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0; const y = pb[i] ?? 0;
    if (x === y) continue;
    if (typeof x === 'number' && typeof y === 'number') return x - y;
    return String(x).localeCompare(String(y));
  }
  return 0;
}

// `node scripts/addons/graph.mjs` prints the split.
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const { packaged, held } = planSplit();
  console.log(`Packaged on their own (${packaged.length}):`);
  for (const a of packaged) console.log(`  ${a.id} ${a.version}  parts: ${a.parts.join(', ')}  web: ${a.web.join(', ') || '-'}  needs: ${[...a.needs].join(', ') || '-'}`);
  console.log(`\nStill held in the Base System (${held.length}):`);
  for (const a of held) console.log(`  ${a.id}  via ${a.via}: ${a.because}`);
}
