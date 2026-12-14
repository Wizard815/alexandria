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
//
// Public: GET /api/addons/web (the web parts the browser loads), /addons/<id>/web/* (their files), and, when the admin
// shares this server's addons (ALX_ADDONS_SHARE=1), GET /api/addons/catalog and /api/addons/package/<id>/<version>.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { Router } from 'express';
import type { Deps } from '../../app.ts';
import { HttpError } from '../../core/util.ts';
import {
  AddonError, addonsDir, baseVersion, bundledDir, installedManifest, packageFile, readState, versionDir, writeState, type AddonManifest,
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

async function view() {
  const { ADDONS, ADDON_PROBLEMS, BUILT_IN_ADDONS } = await reg();
  const s = readState();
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
    };
  }));
  return {
    base: { version: baseVersion(), release: RELEASE },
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
async function installAndAttach(buf: Buffer, from: string) {
  const r = await reg();
  let m: AddonManifest;
  try { m = r.installPackage(buf, from); } catch (e: any) { throw new HttpError(400, e instanceof AddonError ? e.message : `could not install: ${e?.message ?? e}`); }
  await r.attachAddon(m.id);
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
  return installAndAttach(buf, pick.source);
}

function adminRoutes(d: Deps) {
  const r = Router();
  r.get('/', async (_req, res) => { res.json(await view()); });

  r.post('/upload', express.raw({ type: () => true, limit: MAX_BYTES() }), async (req, res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, 'Send the .alxaddon file as the body');
    const m = await installAndAttach(req.body, 'upload');
    res.json({ installed: { id: m.id, version: m.version }, ...(await view()) });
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

  r.get('/updates', async (_req, res) => {
    const { results, best, base } = await offers(d);
    const { missingNeeds } = await reg();
    const s = readState();
    const addons = [...best.values()].map(({ a, source }) => {
      const st = s.addons[a.id];
      const fake = { ...a, format: 1, parts: [], rules: [], web: null, files: {} } as unknown as AddonManifest;
      return {
        id: a.id, name: a.name, kind: a.kind, summary: a.summary, gameSystem: a.gameSystem ?? null, latest: a.version, source,
        installed: st?.version ?? null, newer: !!st && cmpVersions(a.version, st.version) > 0, missing: missingNeeds(fake), size: a.size,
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
      if (!o || cmpVersions(o.a.version, st.version) <= 0) continue;
      try {
        const buf = await downloadPackage(d, o.from, o.a, MAX_BYTES());
        const m = await installAndAttach(buf, o.source);
        done.push({ id, version: m.version });
      } catch (e: any) { failed.push({ id, error: e?.message ?? String(e) }); }
    }
    res.json({ updated: done, failed, ...(await view()) });
  });

  r.post('/:id/install', async (req, res) => {
    const m = await installFromSource(d, String(req.params.id), req.body?.source ? String(req.body.source) : undefined, req.body?.version ? String(req.body.version) : undefined);
    res.json({ installed: { id: m.id, version: m.version }, ...(await view()) });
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
    res.json(await view());
  });
  r.post('/:id/off', async (req, res) => {
    const id = String(req.params.id);
    known(id);
    await guardNeeded(id, req.body?.force);
    const s = readState();
    s.addons[id].on = false;
    writeState(s);
    (await reg()).detachAddon(id);
    res.json(await view());
  });
  r.post('/:id/back', async (req, res) => {
    const id = String(req.params.id);
    const st = known(id);
    if (!st.previous || !installedManifest(id, st.previous)) throw new HttpError(409, 'There is no earlier version to go back to');
    const s = readState();
    s.addons[id] = { ...st, version: st.previous, previous: st.version, at: new Date().toISOString() };
    writeState(s);
    await (await reg()).attachAddon(id);
    res.json(await view());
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
    res.json(await view());
  });
  return r;
}

/** What the browser loads: every addon in use that has a web part. The stamp changes when that list does. */
async function webList() {
  const { ADDONS } = await reg();
  const list = [...ADDONS.values()].filter((a) => a.manifest.web).map((a) => ({
    id: a.manifest.id, version: a.manifest.version, needs: Object.keys(a.manifest.needs),
    entry: `/addons/${a.manifest.id}/web/${a.manifest.web!.entry}`,
    css: a.manifest.web!.css.map((c) => `/addons/${a.manifest.id}/web/${c}`),
    // Every built file, for the service worker to keep on the device (offline play).
    files: Object.keys(a.manifest.files).filter((n) => n.startsWith('web/') && /\.(js|css|woff2?|png|svg|webp)$/.test(n)).map((n) => `/addons/${a.manifest.id}/${n}`),
  })).sort((x, y) => x.id.localeCompare(y.id));
  const stamp = crypto.createHash('sha256').update(list.map((a) => `${a.id}@${a.version}`).join(',')).digest('hex').slice(0, 16);
  return { stamp, addons: list };
}

function appRoutes(app: express.Express) {
  app.get('/api/addons/web', async (_req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.json(await webList()); });
  // An addon's built web files, from the version in use. Revalidated on every load, so an update shows on the next reload.
  app.get(/^\/addons\/([a-z0-9][a-z0-9-]{0,59})\/web\/(.+)$/, async (req, res, next) => {
    const { ADDONS } = await reg();
    const id = (req.params as any)[0] as string;
    const a = ADDONS.get(id);
    if (!a?.manifest.web) return next();
    const root = path.join(versionDir(id, a.manifest.version), 'web');
    const file = path.resolve(root, (req.params as any)[1] as string);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) return next();
    res.sendFile(file, { headers: { 'Cache-Control': 'no-cache' } });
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
  adminMount: 'addons',
  adminRoutes,
  appRoutes: (app) => appRoutes(app),
};
export default feature;
