// Admin → Addons: the addon packages on this server (core/addons.ts, docs/ADDONS.md). The admin installs a package
// (upload, or from an update source), turns it on or off, updates one or all, goes back a version, or removes it, all
// while the server runs: nothing is rebuilt and nothing restarts. A world's data stays when its addon goes.
//
// GET    /api/admin/addons                    the Base System version, every installed addon, the ones compiled in
// POST   /api/admin/addons/upload             a .alxaddon file as the body: install it (and turn it on)
// POST   /api/admin/addons/:id/on | /off      turn one on or off (off: hidden everywhere, files and data kept)
// POST   /api/admin/addons/:id/back           go back to the version before
// DELETE /api/admin/addons/:id                remove it (its files go; worlds keep their data)
// GET    /api/admin/addons/sources            PUT { sources: [url] }: where updates come from
// GET    /api/admin/addons/updates            what the sources offer: newer versions, new addons, a newer Base System
// POST   /api/admin/addons/:id/install        { source, version? }: install or update one from a source
// POST   /api/admin/addons/update-all         update every installed addon a source has newer
// PUT    /api/admin/addons/:id/worlds         { worlds: [id] | 'all', on }: send it to worlds (or take it out of them)
// GET    /api/admin/addons/web                the web parts the admin pages load (every addon in use)
//
// Per world (docs/ADDONS.md, "Addons per world"): everyone gets the Base System; a world's addons come on top.
// GET    /api/worlds/:w/addons                this world's addons: the ones the server has, on here or not
// PUT    /api/worlds/:w/addons/:id            { on } (GMs): turn one on in this world (its needs come too) or off
// GET    /api/worlds/:w/addons/web            the web parts a person in this world loads: only this world's addons
//
// Public: /addons/<id>/web/* (the addons' built web files), and, when the admin shares this server's addons
// (ALX_ADDONS_SHARE=1), GET /api/addons/catalog and /api/addons/package/<id>/<version>.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { Router } from 'express';
import type { Deps } from '../../app.ts';
import { HttpError } from '../../core/util.ts';
import { all, type DB } from '../../core/db.ts';
import { requireGM, type WorldCtx } from '../../core/auth.ts';
import { WORLD_ADDONS_SCHEMA, addonWorlds, seedNewAddons, setWorldAddon, worldAddons } from '../../core/worldaddons.ts';
import { sendPacked } from '../../core/compress.ts';
import {
  AddonError, addonsDir, baseVersion, bundledDir, installedManifest, packageFile, packageSha, readState, versionDir, writeState, type AddonManifest,
} from '../../core/addons.ts';
import { RELEASE } from '../../version.ts';
import type { Feature } from '../types.ts';
import { checkSourceUrl, cmpVersions, downloadPackage, fetchCatalog, type CatalogAddon, type SourceResult } from './sources.ts';

const MAX_BYTES = () => Math.max(1, Number(process.env.ALX_ADDONS_MAX_MB) || 50) * 1024 * 1024;
/** The sources a new server starts with: ALX_ADDON_SOURCES (space or comma separated). */
const defaultSources = () => (process.env.ALX_ADDON_SOURCES || '').split(/[\s,]+/).filter(Boolean);
const sharing = () => process.env.ALX_ADDONS_SHARE === '1';

const reg = () => import('../registry.ts');

/** Installed addons that are on and need this one. */
async function neededBy(id: string): Promise<string[]> {
  const { ADDONS } = await reg();
  return [...ADDONS.values()].filter((a) => a.manifest.id !== id && (a.manifest.needs[id] || a.manifest.parent === id)).map((a) => a.manifest.id);
}

async function view(db?: DB) {
  const { ADDONS, ADDON_PROBLEMS, BUILT_IN_ADDONS } = await reg();
  const s = readState();
  const inWorlds = db ? addonWorlds(db) : new Map<string, string[]>();
  const worldCount = db ? (all<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM worlds')[0]?.n ?? 0) : 0;
  const addons = await Promise.all(Object.entries(s.addons).map(async ([id, st]) => {
    const m = installedManifest(id, st.version);
    const loaded = ADDONS.get(id);
    return {
      id, name: m?.name ?? id, kind: m?.kind ?? 'addon', parent: m?.parent ?? null, summary: m?.summary ?? '', gameSystem: m?.gameSystem ?? null,
      version: st.version, previous: st.previous, on: st.on, from: st.from, installedAt: st.at,
      needs: m?.needs ?? {}, base: m?.base ?? '*', parts: m?.parts ?? [], rules: m?.rules ?? [], web: !!m?.web,
      running: !!loaded && loaded.manifest.version === st.version,
      // Running from source, or a build that still compiles these parts in: the package's server code is not used.
      compiledIn: loaded?.skippedParts ?? [],
      problem: ADDON_PROBLEMS.get(id) ?? null,
      neededBy: await neededBy(id),
      // Rules packages are house rules: each world's GM turns them on under House rules, so they are in every world.
      worlds: m?.kind === 'rules' ? worldCount : (inWorlds.get(id)?.length ?? 0),
      inWorlds: m?.kind === 'rules' ? [] : (inWorlds.get(id) ?? []),
    };
  }));
  return {
    base: { version: baseVersion(), release: RELEASE },
    worldCount,
    folder: addonsDir(), bundled: bundledDir() || null, sharing: sharing(),
    // Addons, then their plugins, then rules; by name inside each.
    addons: addons.sort((a, b) => ['addon', 'plugin', 'rules'].indexOf(a.kind) - ['addon', 'plugin', 'rules'].indexOf(b.kind) || a.name.localeCompare(b.name)),
    builtIn: [...BUILT_IN_ADDONS.entries()].map(([id, version]) => ({ id, version })).sort((a, b) => a.id.localeCompare(b.id)),
    removed: s.removed,
    sources: sources(),
  };
}

const sources = () => { const s = readState(); return s.sources.length ? s.sources : defaultSources(); };

/** Installs package bytes and brings the addon into use (or back out of use when it was off). */
async function installAndAttach(d: Deps, buf: Buffer, from: string) {
  const r = await reg();
  let m: AddonManifest;
  try { m = r.installPackage(buf, from); } catch (e: any) { throw new HttpError(400, e instanceof AddonError ? e.message : `could not install: ${e?.message ?? e}`); }
  await r.attachAddon(m.id);
  // First time on this server: off in every world until the admin sends it out or a GM turns it on.
  seedNewAddons(d.db, [{ id: m.id, from }]);
  return m;
}

async function offers(d: Deps): Promise<{ results: SourceResult[]; best: Map<string, { a: CatalogAddon; source: string; from: string }>; base: { version: string; release?: string; notes?: string; source: string } | null }> {
  const results = await Promise.all(sources().map((u) => fetchCatalog(d, u)));
  const best = new Map<string, { a: CatalogAddon; source: string; from: string }>();
  let base: { version: string; release?: string; notes?: string; source: string } | null = null;
  for (const r of results) {
    if (!r.catalog) continue;
    for (const a of r.catalog.addons) {
      const cur = best.get(a.id);
      if (!cur || cmpVersions(a.version, cur.a.version) > 0) best.set(a.id, { a, source: r.url, from: r.from! });
    }
    if (r.catalog.base && (!base || cmpVersions(r.catalog.base.version, base.version) > 0)) base = { ...r.catalog.base, source: r.url };
  }
  return { results, best, base };
}

async function installFromSource(d: Deps, id: string, source?: string, version?: string) {
  const list = source ? [checkSourceUrl(source)] : sources();
  let pick: { a: CatalogAddon; source: string; from: string } | null = null;
  for (const u of list) {
    const r = await fetchCatalog(d, u);
    if (!r.catalog) { if (source) throw new HttpError(502, `${u}: ${r.error}`); continue; }
    for (const a of r.catalog.addons) {
      if (a.id !== id || (version && a.version !== version)) continue;
      if (!pick || cmpVersions(a.version, pick.a.version) > 0) pick = { a, source: u, from: r.from! };
    }
  }
  if (!pick) throw new HttpError(404, `no source offers ${id}${version ? ` ${version}` : ''}`);
  let buf: Buffer;
  try { buf = await downloadPackage(d, pick.from, pick.a, MAX_BYTES()); } catch (e: any) { throw new HttpError(502, e.message); }
  return installAndAttach(d, buf, pick.source);
}

function adminRoutes(d: Deps) {
  const r = Router();
  r.get('/', async (_req, res) => { res.json(await view(d.db)); });

  r.post('/upload', express.raw({ type: () => true, limit: MAX_BYTES() }), async (req, res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, 'Send the .alxaddon file as the body');
    const m = await installAndAttach(d, req.body, 'upload');
    res.json({ installed: { id: m.id, version: m.version }, ...(await view(d.db)) });
  });

  r.get('/sources', (_req, res) => { res.json({ sources: sources() }); });
  r.put('/sources', (req, res) => {
    const list = Array.isArray(req.body?.sources) ? req.body.sources : null;
    if (!list || list.length > 20) throw new HttpError(400, 'sources: a list of up to 20 addresses');
    let clean: string[];
    try { clean = [...new Set(list.map((u: unknown) => checkSourceUrl(String(u))))] as string[]; } catch (e: any) { throw new HttpError(400, e.message); }
    const s = readState();
    s.sources = clean;
    writeState(s);
    res.json({ sources: clean });
  });

  /** The same version number, but the source's package is not the one installed (its code changed without a bump). */
  const rebuilt = (a: CatalogAddon, installed: string) => {
    if (cmpVersions(a.version, installed) !== 0) return false;
    const have = packageSha(a.id, installed);
    return !!have && have !== a.sha256;
  };

  r.get('/updates', async (_req, res) => {
    const { results, best, base } = await offers(d);
    const { missingNeeds } = await reg();
    const s = readState();
    const addons = [...best.values()].map(({ a, source }) => {
      const st = s.addons[a.id];
      const fake = { ...a, format: 1, parts: [], rules: [], web: null, files: {} } as unknown as AddonManifest;
      return {
        id: a.id, name: a.name, kind: a.kind, summary: a.summary, gameSystem: a.gameSystem ?? null, latest: a.version, source,
        installed: st?.version ?? null, newer: !!st && (cmpVersions(a.version, st.version) > 0 || rebuilt(a, st.version)), rebuilt: !!st && rebuilt(a, st.version),
        missing: missingNeeds(fake), size: a.size,
      };
    }).sort((x, y) => Number(y.newer) - Number(x.newer) || x.name.localeCompare(y.name));
    res.json({
      sources: results.map((x) => ({ url: x.url, ok: x.ok, error: x.error, name: x.catalog?.name ?? null, count: x.catalog?.addons.length ?? 0 })),
      base: { current: baseVersion(), latest: base?.version ?? null, release: base?.release ?? null, notes: base?.notes ?? null, newer: !!base && cmpVersions(base.version, baseVersion()) > 0, source: base?.source ?? null },
      addons,
    });
  });

  r.post('/update-all', async (_req, res) => {
    const { best } = await offers(d);
    const s = readState();
    const done: { id: string; version: string }[] = [];
    const failed: { id: string; error: string }[] = [];
    for (const [id, st] of Object.entries(s.addons)) {
      const o = best.get(id);
      if (!o || (cmpVersions(o.a.version, st.version) <= 0 && !rebuilt(o.a, st.version))) continue;
      try {
        const buf = await downloadPackage(d, o.from, o.a, MAX_BYTES());
        const m = await installAndAttach(d, buf, o.source);
        done.push({ id, version: m.version });
      } catch (e: any) { failed.push({ id, error: e?.message ?? String(e) }); }
    }
    res.json({ updated: done, failed, ...(await view(d.db)) });
  });

  r.post('/:id/install', async (req, res) => {
    const m = await installFromSource(d, String(req.params.id), req.body?.source ? String(req.body.source) : undefined, req.body?.version ? String(req.body.version) : undefined);
    res.json({ installed: { id: m.id, version: m.version }, ...(await view(d.db)) });
  });

  const known = (id: string) => { const st = readState().addons[id]; if (!st) throw new HttpError(404, 'No addon with that id is installed'); return st; };
  const guardNeeded = async (id: string, force: unknown) => {
    const by = await neededBy(id);
    if (by.length && force !== true) throw new HttpError(409, `${by.join(', ')} ${by.length === 1 ? 'needs' : 'need'} it. Turn ${by.length === 1 ? 'that' : 'those'} off first.`, 'needed');
  };

  r.post('/:id/on', async (req, res) => {
    const id = String(req.params.id);
    known(id);
    const s = readState();
    s.addons[id].on = true;
    writeState(s);
    await (await reg()).attachAddon(id);
    res.json(await view(d.db));
  });
  r.post('/:id/off', async (req, res) => {
    const id = String(req.params.id);
    known(id);
    await guardNeeded(id, req.body?.force);
    const s = readState();
    s.addons[id].on = false;
    writeState(s);
    (await reg()).detachAddon(id);
    res.json(await view(d.db));
  });
  r.post('/:id/back', async (req, res) => {
    const id = String(req.params.id);
    const st = known(id);
    if (!st.previous || !installedManifest(id, st.previous)) throw new HttpError(409, 'There is no earlier version to go back to');
    const s = readState();
    s.addons[id] = { ...st, version: st.previous, previous: st.version, at: new Date().toISOString() };
    writeState(s);
    await (await reg()).attachAddon(id);
    res.json(await view(d.db));
  });
  r.delete('/:id', async (req, res) => {
    const id = String(req.params.id);
    known(id);
    await guardNeeded(id, req.body?.force);
    (await reg()).detachAddon(id);
    const s = readState();
    delete s.addons[id];
    if (!s.removed.includes(id)) s.removed.push(id);
    writeState(s);
    fs.rmSync(path.join(addonsDir(), id), { recursive: true, force: true });
    res.json(await view(d.db));
  });

  // The admin pages load every addon in use (an addon's admin page lives in its web part).
  r.get('/web', async (_req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.json(await webList()); });

  // The gateway sends an addon to worlds (with what it needs), or takes it out of them.
  r.put('/:id/worlds', async (req, res) => {
    const id = String(req.params.id);
    const a = worldKinds().find((x) => x.id === id);
    if (!a) throw new HttpError(404, 'No addon or plugin with that id is installed');
    const list = req.body?.worlds;
    const ids = list === 'all' ? all<{ id: string }>(d.db, 'SELECT id FROM worlds').map((w) => w.id)
      : Array.isArray(list) && list.length <= 500 ? list.map(String) : null;
    if (!ids) throw new HttpError(400, 'worlds: "all" or a list of world ids');
    const known = new Set(all<{ id: string }>(d.db, 'SELECT id FROM worlds').map((w) => w.id));
    const bad = ids.filter((w) => !known.has(w));
    if (bad.length) throw new HttpError(400, `No world ${bad[0]}`);
    const skipped: { world: string; why: string }[] = [];
    for (const w of ids) {
      if (req.body?.on === false) {
        const by = await neededIn(d.db, w, id);
        if (by.length && req.body?.force !== true) { skipped.push({ world: w, why: `${by.join(', ')} needs it there` }); continue; }
        setWorldAddon(d.db, w, id, false);
      } else await turnOnIn(d.db, w, id);
    }
    res.json({ skipped, ...(await view(d.db)) });
  });
  return r;
}

/** What the browser loads: the addons in use that have a web part (only `ids`, when given). The stamp changes with the list and its web files. */
async function webList(ids?: Set<string>) {
  const { ADDONS } = await reg();
  const list = [...ADDONS.values()].filter((a) => a.manifest.web && (!ids || ids.has(a.manifest.id))).map((a) => ({
    id: a.manifest.id, version: a.manifest.version, needs: Object.keys(a.manifest.needs),
    entry: `/addons/${a.manifest.id}/web/${a.manifest.web!.entry}`,
    css: a.manifest.web!.css.map((c) => `/addons/${a.manifest.id}/web/${c}`),
    // Every built file, for the page to keep on the device (offline play).
    files: Object.keys(a.manifest.files).filter((n) => n.startsWith('web/') && /\.(js|css|woff2?|png|svg|webp)$/.test(n)).map((n) => `/addons/${a.manifest.id}/${n}`),
  })).sort((x, y) => x.id.localeCompare(y.id));
  // The web files' sha256s are in it too: a rebuild of the same version with new code is new to the browsers.
  const webSig = (id: string) => { const m = ADDONS.get(id)?.manifest; return m ? Object.entries(m.files).filter(([n]) => n.startsWith('web/')).sort(([a], [b]) => (a < b ? -1 : 1)).map(([, h]) => h).join('') : ''; };
  const stamp = crypto.createHash('sha256').update(list.map((a) => `${a.id}@${a.version}:${webSig(a.id)}`).join(',')).digest('hex').slice(0, 16);
  return { stamp, addons: list };
}

// ---- addons per world ------------------------------------------------------------------------------------------------

/** Installed addon and plugin packages (rules packages are house rules, switched under House rules). */
function worldKinds() {
  const s = readState();
  return Object.entries(s.addons).flatMap(([id, st]) => {
    const m = installedManifest(id, st.version);
    return m && m.kind !== 'rules' ? [{ id, st, m }] : [];
  });
}

/** What a package needs that is another installed package (needs and its parent addon); compiled-in ones need nothing. */
async function packageNeeds(m: AddonManifest): Promise<string[]> {
  const { BUILT_IN_ADDONS } = await reg();
  return [...new Set([...Object.keys(m.needs), ...(m.kind === 'plugin' && m.parent ? [m.parent] : [])])].filter((n) => !BUILT_IN_ADDONS.has(n));
}

/** Turns an addon on in a world with everything it needs. Returns the ids turned on. */
async function turnOnIn(db: DB, worldId: string, id: string): Promise<string[]> {
  const byId = new Map(worldKinds().map((x) => [x.id, x]));
  const want: string[] = [];
  const walk = async (x: string, path: string[]) => {
    if (want.includes(x) || path.includes(x)) return;
    const a = byId.get(x);
    if (!a) throw new HttpError(409, `${path.length ? `${path[path.length - 1]} needs ${x}, which` : `${x}`} is not installed on this server`, 'missing');
    for (const n of await packageNeeds(a.m)) await walk(n, [...path, x]);
    want.push(x);
  };
  await walk(id, []);
  const have = worldAddons(db, worldId);
  const added = want.filter((x) => !have.has(x));
  for (const x of added) setWorldAddon(db, worldId, x, true);
  return added;
}

/** Addons on in this world that need this one. */
async function neededIn(db: DB, worldId: string, id: string): Promise<string[]> {
  const have = worldAddons(db, worldId);
  const out: string[] = [];
  for (const a of worldKinds()) if (a.id !== id && have.has(a.id) && (await packageNeeds(a.m)).includes(id)) out.push(a.id);
  return out;
}

async function worldView(db: DB, worldId: string) {
  const { ADDONS, ADDON_PROBLEMS, BUILT_IN_ADDONS } = await reg();
  const have = worldAddons(db, worldId);
  const addons = await Promise.all(worldKinds().map(async ({ id, st, m }) => ({
    id, name: m.name, kind: m.kind, parent: m.parent ?? null, summary: m.summary ?? '', gameSystem: m.gameSystem ?? null, version: st.version,
    on: have.has(id),
    // Off on the server (the admin's switch) or not running there: nothing here can turn it on until the admin does.
    available: st.on && ADDONS.has(id),
    problem: st.on ? (ADDON_PROBLEMS.get(id) ?? null) : 'turned off on this server',
    needs: await packageNeeds(m),
    neededBy: await neededIn(db, worldId, id),
  })));
  return {
    addons: addons.sort((a, b) => ['addon', 'plugin'].indexOf(a.kind) - ['addon', 'plugin'].indexOf(b.kind) || a.name.localeCompare(b.name)),
    // Parts the Base System still has compiled in: in every world.
    builtIn: [...BUILT_IN_ADDONS.entries()].map(([id, version]) => ({ id, version })).sort((a, b) => a.id.localeCompare(b.id)),
  };
}

function worldRoutes(d: Deps) {
  const r = Router();
  const wid = (res: express.Response) => (res.locals.w as WorldCtx).world.id;
  r.get('/', async (_req, res) => { res.json(await worldView(d.db, wid(res))); });
  r.get('/web', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.json(await webList(worldAddons(d.db, wid(res))));
  });
  r.put('/:id', requireGM, async (req, res) => {
    const id = String(req.params.id);
    const a = worldKinds().find((x) => x.id === id);
    if (!a) throw new HttpError(404, 'No addon with that id is installed on this server');
    if (req.body?.on === true) {
      if (!a.st.on) throw new HttpError(409, 'The server admin has this addon turned off', 'server-off');
      await turnOnIn(d.db, wid(res), id);
    } else if (req.body?.on === false) {
      const by = await neededIn(d.db, wid(res), id);
      if (by.length && req.body?.force !== true) throw new HttpError(409, `${by.join(', ')} ${by.length === 1 ? 'needs' : 'need'} it. Turn ${by.length === 1 ? 'that' : 'those'} off first.`, 'needed');
      setWorldAddon(d.db, wid(res), id, false);
    } else throw new HttpError(400, 'Send { "on": true } or { "on": false }');
    res.json(await worldView(d.db, wid(res)));
  });
  return r;
}

function appRoutes(app: express.Express) {
  // An addon's built web files, from the version in use. Revalidated on every load, so an update shows on the next reload.
  app.get(/^\/addons\/([a-z0-9][a-z0-9-]{0,59})\/web\/(.+)$/, async (req, res, next) => {
    const { ADDONS } = await reg();
    const id = (req.params as any)[0] as string;
    const a = ADDONS.get(id);
    if (!a?.manifest.web) return next();
    const root = path.join(versionDir(id, a.manifest.version), 'web');
    const file = path.resolve(root, (req.params as any)[1] as string);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) return next();
    res.setHeader('Cache-Control', 'no-cache');
    if (await sendPacked(req, res, file)) return;
    res.sendFile(file, { cacheControl: false });
  });
  // Another Alexandria server can use this one as an update source (only when the admin shares).
  app.get('/api/addons/catalog', async (req, res) => {
    if (!sharing()) throw new HttpError(404, 'This server does not share its addons (ALX_ADDONS_SHARE=1)');
    const s = readState();
    const addons = Object.entries(s.addons).flatMap(([id, st]) => {
      const m = installedManifest(id, st.version);
      const f = packageFile(id, st.version);
      if (!m || !fs.existsSync(f)) return [];
      const buf = fs.readFileSync(f);
      return [{
        id, name: m.name, kind: m.kind, version: m.version, base: m.base, needs: m.needs, ...(m.gameSystem ? { gameSystem: m.gameSystem } : {}),
        summary: m.summary, url: `package/${id}/${m.version}`, sha256: crypto.createHash('sha256').update(buf).digest('hex'), size: buf.length,
      }];
    });
    res.json({ format: 1, name: `Alexandria at ${req.get('host') ?? 'this server'}`, base: { version: baseVersion(), release: RELEASE }, addons });
  });
  app.get('/api/addons/package/:id/:version', (req, res) => {
    if (!sharing()) throw new HttpError(404, 'This server does not share its addons');
    const id = String(req.params.id);
    const v = String(req.params.version);
    if (!/^[a-z0-9][a-z0-9-]{0,59}$/.test(id) || !/^[0-9A-Za-z.+-]{1,30}$/.test(v)) throw new HttpError(400, 'Bad id or version');
    const f = packageFile(id, v);
    if (!fs.existsSync(f)) throw new HttpError(404, 'No such package here');
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${id}-${v}.alxaddon"`);
    res.sendFile(f);
  });
}

const feature: Feature = {
  id: 'addons',
  schema: WORLD_ADDONS_SCHEMA,
  // Packages installed before this server kept a list per world (or that came with the image): seen once each.
  migrate: (db) => { seedNewAddons(db, Object.entries(readState().addons).map(([id, st]) => ({ id, from: st.from }))); },
  adminMount: 'addons',
  adminRoutes,
  worldMount: 'addons',
  worldRoutes,
  appRoutes: (app) => appRoutes(app),
};
export default feature;
