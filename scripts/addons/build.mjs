#!/usr/bin/env node
// Builds Alexandria as a Base System plus one package per addon, plugin and rule (docs/ADDONS.md).
//
//   node scripts/addons/build.mjs [out]          (default out: dist-split)
//
// Writes:
//   <out>/server/    librarian/src without the addons that ship as packages (the image runs this)
//   <out>/mods/      the rule files the Base System itself still uses
//   <out>/web/       the Base System web app, with /share/ entries for addons to load against
//   <out>/addons/    <id>-<version>.alxaddon for every packaged addon and rule, and catalog.json listing them
//   <out>/split.json what went where, and why each held addon is still compiled in
//
// Which addons can leave the base is worked out from the code (graph.mjs): an addon the base still imports stays
// compiled in until that link is untangled. Nothing here changes the repo; running from source keeps every part.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { planSplit, ROOT, RULES_DIR, SERVER_SRC, WEB_FEATURES, importsOfFile, resolveImport, walkFiles } from './graph.mjs';

const OUT = path.resolve(process.argv[2] || path.join(ROOT, 'dist-split'));
const WEB = path.join(ROOT, 'web');
const VERSION = fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim();
const RELEASE = fs.existsSync(path.join(ROOT, 'RELEASE_NAME')) ? fs.readFileSync(path.join(ROOT, 'RELEASE_NAME'), 'utf8').trim() : '';
const [MAJ, MIN] = VERSION.split(/[.-]/).map(Number);
// Packages run on this Base System and anything newer in the same major line.
const BASE_RANGE = `>=${MAJ}.${MIN} <${MAJ + 1}`;
const { makePackage } = await import(pathToFileURL(path.join(SERVER_SRC, 'core', 'addons.ts')).href);

const log = (...a) => console.log('[split]', ...a);
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const filesUnder = (dir, prefix) => walkFiles(dir, () => true).map((f) => ({ name: `${prefix}/${path.relative(dir, f).split(path.sep).join('/')}`, data: fs.readFileSync(f) }));

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, 'addons'), { recursive: true });
const work = path.join(OUT, '.work');
fs.mkdirSync(work, { recursive: true });

const plan = planSplit();
log(`${plan.packaged.length} addons ship as packages, ${plan.held.length} stay compiled into the Base System`);

// ---- rules: which rule file belongs to which part ----------------------------------------------------------------
const ruleFiles = new Map(); // rule id -> { file, version, name, summary }
for (const f of fs.readdirSync(RULES_DIR).filter((n) => n.endsWith('.alxmod.json')).sort()) {
  const o = readJson(path.join(RULES_DIR, f));
  for (const m of Array.isArray(o.mods) ? o.mods : [o]) ruleFiles.set(m.id, { file: f, version: m.version ?? '1.0.0', name: m.name ?? m.id, summary: m.summary ?? '' });
}
const claimedBy = new Map(); // rule id -> part id
for (const p of plan.parts.values()) {
  const src = fs.readFileSync(path.join(p.dir, 'index.ts'), 'utf8');
  const m = /houseRules:\s*\[([^\]]*)\]/.exec(src);
  // A rule named by a constant (houseRules: [RULE]) is read from the constant.
  const consts = Object.fromEntries([...src.matchAll(/const\s+([A-Z_][A-Z0-9_]*)\s*=\s*'([a-z0-9-]+)'/g)].map((x) => [x[1], x[2]]));
  const named = (m?.[1] ?? '').split(',').map((x) => x.trim()).map((x) => /^'([a-z0-9-]+)'$/.exec(x)?.[1] ?? consts[x]).filter(Boolean);
  for (const id of named) if (ruleFiles.has(id)) claimedBy.set(id, p.id);
}

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const catalog = { format: 1, name: `Alexandria ${RELEASE || VERSION}`, base: { version: VERSION, ...(RELEASE ? { release: RELEASE } : {}) }, addons: [] };
const writePackage = ({ files, ...m }) => {
  const buf = makePackage(m, files);
  const name = `${m.id}-${m.version}.alxaddon`;
  fs.writeFileSync(path.join(OUT, 'addons', name), buf);
  catalog.addons.push({ id: m.id, name: m.name, kind: m.kind, version: m.version, base: m.base, needs: m.needs, ...(m.gameSystem ? { gameSystem: m.gameSystem } : {}), summary: m.summary, url: name, sha256: sha(buf), size: buf.length });
  log(`  ${name} (${Math.round(buf.length / 1024)} KB)`);
};

// ---- addon web parts: one Vite build each; they tell us what they need from the base ---------------------------------
const packagedWeb = new Map(); // web folder abs -> addon id
for (const a of plan.packaged) for (const w of a.web) packagedWeb.set(path.join(WEB_FEATURES, w), a.id);
const shared = { files: new Set(), npm: new Set() };
const webOut = new Map(); // addon id -> { dir, css }
for (const a of plan.packaged) {
  if (!a.web.length) continue;
  const folders = a.web.map((w) => path.join(WEB_FEATURES, w));
  const job = {
    id: a.id, folders, outDir: path.join(work, 'web', a.id), needs: path.join(work, `${a.id}.needs.json`),
    others: Object.fromEntries([...packagedWeb].filter(([, id]) => id !== a.id)),
  };
  const jobFile = path.join(work, `${a.id}.job.json`);
  fs.writeFileSync(jobFile, JSON.stringify(job));
  const r = spawnSync('npx', ['vite', 'build', '--config', 'vite.addon.config.ts'], { cwd: WEB, stdio: 'inherit', env: { ...process.env, ALX_ADDON_BUILD: jobFile } });
  if (r.status !== 0) throw new Error(`web build of ${a.id} failed`);
  const needs = readJson(job.needs);
  for (const f of needs.files) shared.files.add(f);
  for (const n of needs.npm) shared.npm.add(n);
  webOut.set(a.id, { dir: job.outDir, css: needs.css });
}

// ---- server parts, rules and the packages --------------------------------------------------------------------------
const versionOf = (id) => plan.addons.get(id)?.version ?? '1.0.0';
for (const a of plan.packaged) {
  const files = [];
  for (const p of a.parts) files.push(...filesUnder(plan.parts.get(p).dir, `server/features/${p}`));
  const rules = [...claimedBy].filter(([, p]) => a.parts.includes(p)).map(([id]) => id);
  for (const r of rules) files.push({ name: `rules/${r}.alxmod.json`, data: fs.readFileSync(path.join(RULES_DIR, ruleFiles.get(r).file)) });
  const w = webOut.get(a.id);
  if (w) files.push(...filesUnder(w.dir, 'web'));
  // A package is a plugin only when all its parts are plugins of one other package. A plugin of a Base System part has
  // no parent package to wait for (the base is always there), and a plugin whose parent ships in the same package
  // (the battle board in maps) is just part of it: both ship as an addon.
  const parents = new Set(a.parts.map((id) => {
    const p = plan.parts.get(id);
    if (p.kind !== 'plugin' || !p.parent || plan.parts.get(p.parent)?.kind === 'base') return null;
    return plan.parts.get(p.parent)?.addon ?? p.parent;
  }));
  const only = parents.size === 1 ? [...parents][0] : null;
  const parent = only && only !== a.id ? only : null;
  writePackage({
    id: a.id, name: a.name, version: a.version, kind: parent ? 'plugin' : 'addon', ...(parent ? { parent } : {}),
    summary: `${a.name}: ${a.parts.length} part${a.parts.length === 1 ? '' : 's'} (${a.parts.join(', ')})`,
    base: BASE_RANGE, needs: Object.fromEntries([...a.needs].sort().map((n) => [n, `^${versionOf(n).split('.')[0]}`])),
    ...(a.parts.includes('open5e') || rules.length ? { gameSystem: '5e' } : {}),
    parts: a.parts, web: w ? { entry: 'index.js', css: w.css } : null, rules, files,
  });
}

// Rule files no part claims are rules packages of their own (house rules for 5e worlds), one per file, so each one
// can be updated alone.
const looseRules = [...ruleFiles].filter(([id]) => !claimedBy.has(id));
for (const [id, r] of looseRules) {
  writePackage({
    id, name: r.name, version: r.version, kind: 'rules', summary: r.summary, base: BASE_RANGE, needs: {}, gameSystem: '5e',
    parts: [], web: null, rules: [id], files: [{ name: `rules/${id}.alxmod.json`, data: fs.readFileSync(path.join(RULES_DIR, r.file)) }],
  });
}

// ---- the Base System -----------------------------------------------------------------------------------------------
// Server: librarian/src without the packaged parts.
const leave = new Set(plan.packaged.flatMap((a) => a.parts));
fs.cpSync(SERVER_SRC, path.join(OUT, 'server'), { recursive: true, filter: (src) => {
  const r = path.relative(path.join(SERVER_SRC, 'features'), src).split(path.sep);
  return !(r.length >= 1 && r[0] !== '..' && leave.has(r[0]));
} });
// Nothing left in the base may import what left (the plan should make this impossible; checked anyway).
const broken = [];
for (const f of walkFiles(path.join(OUT, 'server'))) for (const s of importsOfFile(f)) if (s.startsWith('.') && !resolveImport(f, s)) broken.push(`${rel(f)} imports ${s}`);
if (broken.length) throw new Error(`the Base System server would import parts that left:\n${broken.join('\n')}`);
// Rule files the base keeps: the ones its compiled-in parts claim. The rest arrive as packages.
fs.mkdirSync(path.join(OUT, 'mods'), { recursive: true });
for (const n of ['README.md', 'LICENSE']) if (fs.existsSync(path.join(RULES_DIR, n))) fs.copyFileSync(path.join(RULES_DIR, n), path.join(OUT, 'mods', n));
const packagedRules = new Set([...looseRules.map(([id]) => id), ...[...claimedBy].filter(([, p]) => leave.has(p)).map(([id]) => id)]);
for (const [id, r] of ruleFiles) if (!packagedRules.has(id)) fs.copyFileSync(path.join(RULES_DIR, r.file), path.join(OUT, 'mods', r.file));

// Web: the names each shared package exports, read from the package itself.
const req = createRequire(path.join(WEB, 'package.json'));
const npm = {};
for (const n of [...shared.npm].sort()) {
  let names;
  try { names = Object.keys(await import(pathToFileURL(req.resolve(n)).href)); } catch (e) { throw new Error(`cannot read the exports of ${n}: ${e.message}`); }
  npm[n] = names.filter((k) => k === 'default' || (/^[A-Za-z_$][\w$]*$/.test(k) && k !== '__esModule'));
}
const splitPlan = { exclude: plan.packaged.flatMap((a) => a.web), files: [...shared.files].sort(), npm };
const planFile = path.join(work, 'base-plan.json');
fs.writeFileSync(planFile, JSON.stringify(splitPlan, null, 2));
const r = spawnSync('npx', ['vite', 'build', '--outDir', path.join(OUT, 'web'), '--emptyOutDir'], { cwd: WEB, stdio: 'inherit', env: { ...process.env, ALX_SPLIT_PLAN: planFile } });
if (r.status !== 0) throw new Error('the Base System web build failed');
// Every address an addon imports must be in the base build.
const missing = [...splitPlan.files.map((f) => `share/${rel(f).replace(/\.(tsx?|m?js)$/, '')}.js`), ...Object.keys(npm).map((n) => `share/npm/${n}.js`)]
  .filter((f) => !fs.existsSync(path.join(OUT, 'web', f)));
if (missing.length) throw new Error(`the Base System web build lacks shared files addons need:\n${missing.join('\n')}`);

fs.writeFileSync(path.join(OUT, 'addons', 'catalog.json'), JSON.stringify(catalog, null, 2) + '\n');
fs.writeFileSync(path.join(OUT, 'split.json'), JSON.stringify({
  base: { version: VERSION, release: RELEASE, range: BASE_RANGE },
  packaged: plan.packaged.map((a) => ({ id: a.id, version: a.version, parts: a.parts, web: a.web, needs: [...a.needs] })),
  rules: looseRules.map(([id]) => id),
  held: plan.held.map((a) => ({ id: a.id, via: a.via, because: a.because })),
  shared: { files: splitPlan.files.map(rel), npm: Object.keys(npm) },
}, null, 2) + '\n');
fs.rmSync(work, { recursive: true, force: true });
log(`done: ${catalog.addons.length} packages in ${rel(path.join(OUT, 'addons'))}, Base System in ${rel(OUT)}/server, /mods, /web`);
