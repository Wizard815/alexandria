// Code mods (core/codemods.ts, docs/CODE_MODS.md).
// - Admin → Code mods: the server admin sees every code mod folder and approves or withdraws each one. An approval is
//   for the files as they are; Alexandria loads approved mods when it starts. It also shows each mod's health and
//   checks its source repo's version tags for a newer release.
// - In a world: the plugins (switches) each loaded code mod lists, flipped by the GM, and the pages it shows inside
//   Alexandria (its own HTML files, served sandboxed at /codemod-pages/<mod>/<page>; web/src/features/codemods).
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { HttpError, now } from '../../core/util.ts';
import { run } from '../../core/db.ts';
import { requireGM } from '../../core/auth.ts';
import { codeModsDir, loadedCodeMod, loadedCodeMods, pluginOn, readApprovals, scanCodeMods, writeApprovals } from '../../core/codemods.ts';
import { all } from '../../core/db.ts';
import { ctx, isGM } from '../../routes/_shared.ts';
import type { Deps } from '../../app.ts';
import type { Feature } from '../types.ts';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS codemod_plugins (
  world_id TEXT NOT NULL,
  mod TEXT NOT NULL,
  plugin TEXT NOT NULL,
  enabled INTEGER NOT NULL,
  by_id TEXT,
  at TEXT NOT NULL,
  PRIMARY KEY (world_id, mod, plugin)
);`;

const SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;

/** The page's file in its loaded mod folder, or a 404 sent. */
function pageFile(req: { params: Record<string, unknown> }, res: import('express').Response): string | null {
  const m = loadedCodeMod(String(req.params.mod));
  const pg = m?.manifest.pages.find((p) => p.id === String(req.params.page));
  if (!m || !pg) { res.status(404).type('text/plain').send('No such code mod page'); return null; }
  const file = path.resolve(m.folder, pg.file);
  if (!file.startsWith(path.resolve(m.folder) + path.sep) || !fs.existsSync(file)) { res.status(404).type('text/plain').send('The page file is missing'); return null; }
  return file;
}

const view = (m: ReturnType<typeof scanCodeMods>[number]) => ({
  id: m.id, name: m.manifest?.name ?? m.id, version: m.manifest?.version ?? null, author: m.manifest?.author ?? '', summary: m.manifest?.summary ?? '',
  approved: m.approved, changed: m.changed, loaded: m.loaded, error: m.error,
  source: m.manifest?.source ?? null, plugins: m.manifest?.plugins.map((p) => p.name) ?? [],
  // Approved now but not running yet (or the other way round): a restart applies it.
  restart: m.approved !== m.loaded,
});

async function codeFeatures(): Promise<Feature[]> {
  const { FEATURES } = await import('../registry.ts');
  return FEATURES.filter((f) => f.id.startsWith('code-'));
}
const ruleIds = (f: Feature): string[] => (f.houseRules ?? []).map((r: any) => (typeof r === 'string' ? r : r?.id)).filter((x): x is string => typeof x === 'string');

async function healthOf(d: Deps, f: Feature | undefined): Promise<{ ok: boolean; detail?: string } | null> {
  if (!f?.health) return null;
  try {
    return await Promise.race([f.health(d), new Promise<{ ok: boolean; detail: string }>((ok) => setTimeout(() => ok({ ok: false, detail: 'No answer in 4 s' }), 4000).unref?.())]);
  } catch (e: any) { return { ok: false, detail: String(e?.message ?? e).slice(0, 200) }; }
}

/** Compares two versions (1.2.3): above 0 when a is newer. */
const parseVer = (v: string): number[] | null => (/^\d+\.\d+\.\d+$/.test(v) ? v.split('.').map(Number) : null);
export function cmpVer(a: string, b: string): number {
  const x = parseVer(a), y = parseVer(b);
  if (!x || !y) return 0;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

/** The newest release tag of a source repo (GitHub, or Forgejo/Gitea at any other host). */
export function tagsUrl(repo: string): string {
  const u = new URL(repo);
  const [owner, name] = u.pathname.replace(/^\/|\/$/g, '').split('/');
  return u.hostname === 'github.com' ? `https://api.github.com/repos/${owner}/${name}/tags?per_page=100` : `${u.origin}/api/v1/repos/${owner}/${name}/tags?limit=50`;
}
export function newestTag(tags: string[], pattern: string): { tag: string; version: string } | null {
  const prefix = pattern.endsWith('*') ? pattern.slice(0, -1) : pattern;
  let best: { tag: string; version: string } | null = null;
  for (const t of tags) {
    if (!t.startsWith(prefix)) continue;
    const v = t.slice(prefix.length);
    if (!parseVer(v)) continue; // releases only (1.2.3): no pre-releases
    if (!best || cmpVer(v, best.version) > 0) best = { tag: t, version: v };
  }
  return best;
}

const feature: Feature = {
  id: 'codemods',
  schema: SCHEMA,
  adminMount: 'code-mods',
  adminRoutes: (d) => {
    const r = Router();
    r.get('/', async (_req, res) => {
      const code = await codeFeatures();
      const mods = await Promise.all(scanCodeMods().map(async (m) => ({ ...view(m), health: m.loaded ? await healthOf(d, code.find((f) => f.id === `code-${m.id}`)) : null })));
      res.json({ folder: codeModsDir(), mods });
    });
    r.put('/:id', (req, res) => {
      const m = scanCodeMods().find((x) => x.id === String(req.params.id));
      if (!m) throw new HttpError(404, 'No code mod with that id in the code mods folder');
      const a = readApprovals();
      if (req.body?.approved === true) {
        if (!m.manifest) throw new HttpError(400, m.error ?? 'This folder is not a code mod');
        a[m.id] = m.hash;
      } else delete a[m.id];
      writeApprovals(a);
      res.json(view(scanCodeMods().find((x) => x.id === m.id)!));
    });
    // Is there a newer release? Reads the source repo's tags; never downloads or changes anything.
    r.get('/:id/updates', async (req, res) => {
      const m = scanCodeMods().find((x) => x.id === String(req.params.id));
      if (!m?.manifest) throw new HttpError(404, 'No code mod with that id in the code mods folder');
      const src = m.manifest.source;
      if (!src) return res.json({ source: null, installed: m.manifest.version, newest: null, update: false, note: 'This code mod names no source repo (codemod.json "source")' });
      let tags: string[];
      try {
        const r2 = await d.fetch(tagsUrl(src.repo), { headers: { accept: 'application/json', 'user-agent': 'alexandria-codemods' }, signal: AbortSignal.timeout(8000) });
        if (!r2.ok) throw new Error(`the repo answered ${r2.status}`);
        const body = await r2.json() as any[];
        tags = Array.isArray(body) ? body.map((t) => String(t?.name ?? '')).filter(Boolean) : [];
      } catch (e: any) { throw new HttpError(502, `Could not read the tags of ${src.repo}: ${e?.message ?? e}`); }
      const newest = newestTag(tags, src.tags);
      const installed = m.manifest.version;
      res.json({ source: src, installed, newest, update: !!newest && !!parseVer(installed) && cmpVer(newest.version, installed) > 0 });
    });
    return r;
  },

  worldMount: 'codemod-parts',
  worldRoutes: (d) => {
    const r = Router();
    // Every loaded code mod: whether one of its house rules is on here, its plugins (GM) and the pages this viewer may open.
    r.get('/', async (_req, res) => {
      const c = ctx(res);
      const w = c.world.id;
      const gm = isGM(res);
      let on: string[] = [];
      // The house rules on in this world (features/mods keeps them; read here so this Base System part needs no addon).
      try { on = all<{ id: string }>(d.db, 'SELECT id FROM mods WHERE world_id = ? AND enabled = 1', w).map((m) => m.id); } catch { /* no mods table */ }
      const code = await codeFeatures();
      const out = loadedCodeMods().map(({ id, manifest }) => {
        const f = code.find((x) => x.id === `code-${id}`);
        const rules = f ? ruleIds(f) : [];
        const active = !rules.length || rules.some((x) => on.includes(x));
        return {
          id, name: manifest.name, version: manifest.version, rules, active,
          plugins: gm ? manifest.plugins.map((p) => ({ id: p.id, name: p.name, summary: p.summary, default: p.default, enabled: pluginOn(d.db, w, id, p.id) })) : [],
          pages: active ? manifest.pages.filter((p) => gm || p.audience === 'everyone').map((p) => ({ id: p.id, title: p.title, audience: p.audience })) : [],
        };
      });
      res.json({ mods: out });
    });
    r.put('/:mod/plugins/:plugin', requireGM, (req, res) => {
      const mod = String(req.params.mod), plugin = String(req.params.plugin);
      const m = loadedCodeMod(mod);
      if (!m?.manifest.plugins.some((p) => p.id === plugin)) throw new HttpError(404, 'No such plugin in a loaded code mod');
      if (typeof req.body?.enabled !== 'boolean') throw new HttpError(400, 'enabled must be true or false');
      const c = ctx(res);
      run(d.db, `INSERT INTO codemod_plugins (world_id, mod, plugin, enabled, by_id, at) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(world_id, mod, plugin) DO UPDATE SET enabled = excluded.enabled, by_id = excluded.by_id, at = excluded.at`,
      c.world.id, mod, plugin, req.body.enabled ? 1 : 0, c.viewer.accountId, now());
      run(d.db, 'INSERT INTO audit (world_id, account_id, action, detail, at) VALUES (?, ?, ?, ?, ?)', c.world.id, c.viewer.accountId, 'codemod.plugin', `${mod}/${plugin} ${req.body.enabled ? 'on' : 'off'}`, now());
      d.hub.emit(c.world.id, 'codemod-plugins', { mod, plugin, enabled: req.body.enabled }, (v) => v.role === 'gm');
      res.json({ mod, plugin, enabled: pluginOn(d.db, c.world.id, mod, plugin) });
    });
    return r;
  },

  // A code mod's page: its own HTML file, served as a sandbox (no cookies, no same-origin, no network). The page talks
  // to Alexandria only through the frame bridge (web/src/features/codemods/ModPage.tsx), which allows calls to that
  // mod's own routes in the open world with the viewer's own rights.
  appRoutes: (app) => {
    // A page opened on its own (a normal tab): sandboxed by its own CSP.
    app.get('/codemod-pages/:mod/:page', (req, res) => {
      const file = pageFile(req, res);
      if (!file) return;
      res.setHeader('Content-Security-Policy', "sandbox allow-scripts allow-forms; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; frame-ancestors 'self'");
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-cache');
      res.type('html').send(fs.readFileSync(file));
    });
    // Inside Alexandria the page is drawn from srcdoc, not loaded by URL: some browsers (the Claude app's own, ad
    // blockers) refuse every frame load. A srcdoc frame takes on the app's CSP (no inline scripts), so the page's inline
    // scripts move to script files here, and the app adds a stricter CSP of its own on top (web ModFrame).
    app.get('/codemod-pages/:mod/:page/frame', (req, res) => {
      const file = pageFile(req, res);
      if (!file) return;
      const base = `/codemod-pages/${req.params.mod}/${req.params.page}/script/`;
      let n = 0;
      const html = fs.readFileSync(file, 'utf8').replace(SCRIPT, (_all, attrs: string) => (/\bsrc\s*=/i.test(attrs) ? '' : `<script src="${base}${n++}.js"></script>`));
      res.setHeader('Cache-Control', 'no-cache');
      res.json({ html, scripts: n });
    });
    app.get('/codemod-pages/:mod/:page/script/:n.js', (req, res) => {
      const file = pageFile(req, res);
      if (!file) return;
      const want = Number(req.params.n);
      const code = [...fs.readFileSync(file, 'utf8').matchAll(SCRIPT)].filter((m) => !/\bsrc\s*=/i.test(m[1])).map((m) => m[2])[want];
      if (code === undefined) return res.status(404).type('text/plain').send('No such script');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-cache');
      res.type('application/javascript').send(code);
    });
  },
};
export default feature;

/** Tests: a code mod plugin row as the GM would set it. */
export const setPluginForTest = (d: Deps, world: string, mod: string, plugin: string, enabled: boolean) =>
  run(d.db, 'INSERT OR REPLACE INTO codemod_plugins (world_id, mod, plugin, enabled, by_id, at) VALUES (?, ?, ?, ?, NULL, ?)', world, mod, plugin, enabled ? 1 : 0, now());
