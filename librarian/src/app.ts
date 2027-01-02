import { codeModPageHashes } from './core/codemods.ts';
import { RELEASE, VERSION } from './version.ts';
import { gmRequest, gmValue } from './core/gmcompat.ts';
import express, { type Express, type Request, type Response, type NextFunction } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { type DB, openDb, run } from './core/db.ts';
import { EventHub } from './core/events.ts';
import { keepPresenceAlive } from './core/presence.ts';
import { Jobs, jobsOf } from './core/jobs.ts';
import { Library } from './core/library.ts';
import { authenticate, loadWorld, requireAdmin, Throttle } from './core/auth.ts';
import { HttpError, now } from './core/util.ts';
import { GM_PRIORITY, ModelUnavailable, chat, chatJson, withAsker, withPriority, type ChatMessage, type ChatRequest, type TextJob } from './core/ai.ts';
import type { WorldCtx } from './core/auth.ts';
import authRoutes from './routes/auth.ts';
import adminRoutes from './routes/admin.ts';
import sourceRoutes from './routes/sources.ts';
import jobRoutes from './routes/jobs.ts';
import { accessRoutes, activityRoutes, modelCallsRoutes } from './routes/modelaccess.ts';
import { ensureModelSchema, pruneCalls, setModelCalls } from './core/modelcalls.ts';
import { startScheduler } from './intake/sync.ts';
import type { McpClient } from './core/mcp.ts';
import worldRoutes, { listMyWorlds } from './routes/world.ts';
import libraryRoutes from './routes/library.ts';
import requestRoutes from './routes/requests.ts';
import messageRoutes, { purgeExpiredThreads } from './routes/messages.ts';
import quickRoutes from './routes/quick.ts';
import calendarRoutes, { icsFeed } from './routes/calendar.ts';
import liveRoutes from './routes/live.ts';
import inventoryRoutes from './routes/inventory.ts';
import mapRoutes from './routes/map.ts';
import peopleRoutes from './routes/people.ts';
import whiteboardRoutes from './routes/whiteboard.ts';
import brokerRoutes from './routes/broker.ts';
import approvalsRoutes from './routes/approvals.ts';
import modelRoutes from './routes/models.ts';
import mcpServerRoutes from './routes/mcpServer.ts';
import { FEATURES, applyFeatureSchema, applyFeatureSchemas, setAddonHost } from './features/registry.ts';
import { partInUse } from './core/liveparts.ts';
import { partOffIn } from './core/worldaddons.ts';
import type { Feature } from './features/types.ts';
import { registerFeatureHooks } from './features/mods/codehooks.ts';
import { hasTrail, trail } from './core/trail.ts';
import { compressReplies, packedFiles } from './core/compress.ts';

export interface Deps {
  db: DB;
  hub: EventHub;
  library: Library;
  throttle: Throttle;
  dataDir: string | null;
  vaultsDir: string | null;
  fetch: typeof fetch;
  env: Record<string, string | undefined>;
  /** Tests only: an MCP client used instead of connecting to real servers. */
  testMcp?: McpClient;
  /** The heavy background work that is running (crawls, syncs, rebuilds), for the admin page and /health. */
  jobs: Jobs;
  /** What the server is doing after it started listening (src/server.ts). `warming`: it answers, but is still getting ready. */
  startup: { warming: boolean; phase: string; since: number };
  /** Express's Router, for code mods (core/codemods.ts) that live outside the app's node_modules. */
  Router: typeof express.Router;
  /**
   * One JSON answer from the world's model for a job (core/ai.ts chatJson), for code mods that cannot import Alexandria's
   * own files: null when no model answers or the answer is not JSON. Model calls count and log like any other.
   */
  askJson?: (job: TextJob, messages: ChatMessage[], opts?: { schema?: ChatRequest['jsonSchema']; maxTokens?: number; noThink?: boolean }) => Promise<any | null>;
  /** Model calls for code mods, which can't import the app's code: the same model jobs, queue, fallbacks and screening
   *  as the app's own features (core/ai.ts). json gives the parsed object, or null when the answer wasn't JSON; a job
   *  with no model, or a model that refused, throws (ModelUnavailable) with the reason. */
  ai: {
    json: <T = any>(job: TextJob, messages: ChatMessage[], opts?: { schema?: ChatRequest['jsonSchema']; maxTokens?: number; noThink?: boolean }) => Promise<T | null>;
    text: (job: TextJob, messages: ChatMessage[], opts?: { maxTokens?: number; temperature?: number }) => Promise<string>;
  };
}

export interface AppOptions {
  testMcp?: McpClient;
  /** Tests turn off scheduled syncs. */
  noScheduler?: boolean;
  /** Built web app (web/dist). Served at / with a fallback to index.html. */
  webDir?: string | null;
  dbFile?: string;
  /** The server rebuilds old copies after it listens (src/server.ts) instead of before. */
  deferMigration?: boolean;
  dataDir?: string | null;
  vaultsDir?: string | null;
  fetch?: typeof fetch;
  env?: Record<string, string | undefined>;
}

export function audit(db: DB, worldId: string | null, accountId: string | null, action: string, detail = '') {
  run(db, 'INSERT INTO audit (world_id, account_id, action, detail, at) VALUES (?, ?, ?, ?, ?)', worldId, accountId, action, detail.slice(0, 500), now());
  trail(db, { worldId, kind: 'action', name: action, accountId, detail: detail ? { detail: detail.slice(0, 500) } : undefined });
}

export function createApp(opts: AppOptions = {}) {
  const db = openDb(opts.dbFile ?? ':memory:');
  applyFeatureSchemas(db);
  ensureModelSchema(db);
  const deps: Deps = {
    db,
    hub: new EventHub(),
    library: new Library(db, opts.dataDir ?? null, { deferMigration: opts.deferMigration }),
    throttle: new Throttle(),
    dataDir: opts.dataDir ?? null,
    vaultsDir: opts.vaultsDir ?? null,
    fetch: opts.fetch ?? fetch,
    env: opts.env ?? process.env,
    testMcp: opts.testMcp,
    jobs: jobsOf(db),
    startup: { warming: false, phase: '', since: Date.now() },
    Router: express.Router,
    ai: null as unknown as Deps['ai'],
  };
  deps.ai = {
    // A model that isn't set up or refused (ModelUnavailable) is thrown with its reason, so a mod can tell the GM why;
    // only an answer that isn't JSON gives null.
    json: (job, messages, o) => chatJson(deps, job, messages, undefined, { ...o, throwUnavailable: true }),
    text: async (job, messages, o) => (await chat(deps, job, { messages, maxTokens: o?.maxTokens, temperature: o?.temperature })).content,
  };
  // A check-in on /live stays fresh while its person keeps an event stream open.
  keepPresenceAlive(db, deps.hub);
  deps.askJson = (job, messages, o = {}) => chatJson(deps, job, messages, undefined, o);
  // ALX_MODEL_CALLS=off starts with model calls switched off (and saves that); Admin → Models turns them back on.
  if (/^off$/i.test(deps.env.ALX_MODEL_CALLS ?? '')) setModelCalls(db, false);

  const app = express();
  app.disable('x-powered-by');
  // Behind Caddy/nginx, set ALX_TRUST_PROXY (e.g. "1" or "loopback, uniquelocal") so IPs and https are read right.
  const tp = deps.env.ALX_TRUST_PROXY;
  app.set('trust proxy', tp === undefined || tp === '' ? 'loopback' : /^\d+$/.test(tp) ? Number(tp) : tp === 'true' ? true : tp);
  const started = Date.now();
  // A simple per-IP limit for the API and MCP: protects a small server from runaway clients.
  const limit = Number(deps.env.ALX_RATE_LIMIT ?? 900);
  const hits = new Map<string, { n: number; at: number }>();
  const sweep = setInterval(() => { const cut = Date.now() - 60_000; for (const [k, v] of hits) if (v.at < cut) hits.delete(k); }, 60_000);
  sweep.unref();
  app.use(['/api', '/mcp', '/v1', '/oauth'], (req, res, next) => {
    if (!limit) return next();
    const k = req.ip ?? 'unknown';
    const h = hits.get(k);
    const t = Date.now();
    if (!h || t - h.at > 60_000) hits.set(k, { n: 1, at: t });
    else if (++h.n > limit) { res.setHeader('Retry-After', '60'); return res.status(429).json({ error: 'Too many requests. Wait a minute.' }); }
    next();
  });
  app.use(express.json({ limit: '4mb' }));
  // Old callers may still say dm for the GM (role, level, audience): read it as gm.
  app.use((req, _res, next) => { if (req.body && typeof req.body === 'object') gmRequest(req.body); if (req.query) for (const k of Object.keys(req.query)) { const v = (req.query as any)[k]; if (typeof v === 'string') { const g = gmValue(v); if (g !== v && /^(role|level|visibility|audience|kind|scope|perspective|whose|place|view|mode)$/.test(k)) { try { (req.query as any)[k] = g; } catch { /* read-only query */ } } } } next(); });
  // Browser apps on other origins (the scribe desktop app in dev, a phone
  // build) must be listed in ALX_CORS_ORIGINS, comma separated.
  const origins = (deps.env.ALX_CORS_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  app.use((req, res, next) => {
    const o = req.headers.origin;
    if (o && origins.includes(o)) {
      res.setHeader('Access-Control-Allow-Origin', o);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE');
      if (req.method === 'OPTIONS') return res.status(204).end();
    }
    next();
  });
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // A code mod's page (features/codemods) is shown in a frame inside Alexandria itself; nothing else may be framed.
    res.setHeader('X-Frame-Options', req.path.startsWith('/codemod-pages/') ? 'SAMEORIGIN' : 'DENY');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });
  app.use(compressReplies());

  // Answers at once whatever the server is doing: a server that is busy (a crawl, a re-index) or still warming up is alive.
  // 200 unless the database does not answer; `status` says "warming" while the start-up work runs, `busyJobs` how much heavy work is running.
  app.get('/health', (_req, res) => {
    let dbOk = true;
    try { db.prepare('SELECT 1').get(); } catch { dbOk = false; }
    const warming = deps.startup.warming;
    res.status(dbOk ? 200 : 503).json({
      status: !dbOk ? 'db-error' : warming ? 'warming' : 'ok', warming, phase: deps.startup.phase, busyJobs: deps.jobs.busy(),
      time: now(), uptimeSeconds: Math.round((Date.now() - started) / 1000), version: VERSION, release: RELEASE,
    });
  });

  // Calendar feed: calendar apps send Basic auth (username + scribe key).
  app.get('/dav/worlds/:world/sessions.ics', authenticate(db), loadWorld(db), icsFeed(deps));

  app.use('/api', authRoutes(deps));
  app.use('/api/admin', authenticate(db), adminRoutes(deps));
  app.use('/api/admin', authenticate(db), requireAdmin, sourceRoutes(deps));
  app.use('/api/admin/jobs', authenticate(db), requireAdmin, jobRoutes(deps));
  app.use('/api/admin/models/activity', authenticate(db), requireAdmin, activityRoutes(deps));
  app.use('/api/admin/model-calls', authenticate(db), requireAdmin, modelCallsRoutes(deps));
  app.use('/api/admin/models/access', authenticate(db), requireAdmin, accessRoutes(deps));
  // Parts mount into these slots, each behind a check that it is still the part in use (core/liveparts.ts): an addon
  // package turned off, removed or replaced while the server runs stops answering, and a new one mounts here later.
  const adminSlot = express.Router();
  app.use('/api/admin', adminSlot);

  const w = express.Router({ mergeParams: true });
  w.use(authenticate(db), loadWorld(db), trailRequests(db), gmGoesFirst);
  w.use(worldRoutes(deps));
  w.use('/library', libraryRoutes(deps));
  w.use('/requests', requestRoutes(deps));
  w.use('/messages', messageRoutes(deps));
  w.use('/quick-events', quickRoutes(deps));
  w.use('/calendar', calendarRoutes(deps));
  w.use('/live', liveRoutes(deps));
  w.use('/inventory', inventoryRoutes(deps));
  w.use('/map', mapRoutes(deps));
  w.use('/', peopleRoutes(deps));
  w.use('/whiteboard', whiteboardRoutes(deps));
  w.use('/broker', brokerRoutes(deps));
  w.use('/approvals', approvalsRoutes(deps));
  // Hooks written in code (features and code mods): run where the feature's house rule is on (features/mods/codehooks.ts).
  const worldSlot = express.Router({ mergeParams: true });
  w.use(worldSlot);
  app.use('/api/worlds/:world', w);
  app.get('/api/worlds', authenticate(db), listMyWorlds(deps));

  app.use('/v1', authenticate(db), modelRoutes(deps));
  app.use('/mcp', mcpServerRoutes(deps));
  const appSlot = express.Router();
  app.use(appSlot);
  const builtIn = new Set(FEATURES.map((f) => f.id));
  const stops = new Map<Feature, () => void>();
  const only = (f: Feature, r: express.Router) => {
    const gate = (req: Request, res: Response, next: NextFunction) => (partInUse(f.id, f) ? r(req, res, next) : next());
    // The router's routes stay visible to whoever walks the app (the security tests list every route this way).
    return Object.assign(gate, { stack: r.stack });
  };
  // A part from an addon package answers in a world only when that world has the addon on (core/worldaddons.ts).
  const onlyInWorld = (f: Feature, r: express.Router) => {
    const gate = (req: Request, res: Response, next: NextFunction) => {
      const w = res.locals.w as WorldCtx | undefined;
      return partInUse(f.id, f) && !(w && partOffIn(db, w.world.id, f.id)) ? r(req, res, next) : next();
    };
    return Object.assign(gate, { stack: r.stack });
  };
  const mounted = new WeakSet<Feature>();
  const mount = (f: Feature, live: boolean) => {
    // The same feature object turned back on: its routes are still registered (they answer again by themselves).
    if (mounted.has(f)) { if (live && !opts.noScheduler) { const stop = f.start?.(deps); if (typeof stop === 'function') stops.set(f, stop); } return; }
    mounted.add(f);
    if (f.adminRoutes) {
      const r = express.Router();
      r.use(authenticate(db), requireAdmin, f.adminRoutes(deps));
      adminSlot.use(`/${f.adminMount ?? f.id}`, only(f, r));
    }
    if (f.worldRoutes) worldSlot.use(`/${f.worldMount ?? f.id}`, onlyInWorld(f, f.worldRoutes(deps)));
    if (f.appRoutes) {
      // Parts compiled in get the app itself (some add listeners, not routes); addon packages get a router of their own.
      if (!live && builtIn.has(f.id)) f.appRoutes(app, deps);
      else { const r = express.Router(); f.appRoutes(r as unknown as Express, deps); appSlot.use(only(f, r)); }
    }
    if (live) {
      applyFeatureSchema(db, f);
      registerFeatureHooks(deps, [f]);
      if (!opts.noScheduler) { const stop = f.start?.(deps); if (typeof stop === 'function') stops.set(f, stop); }
    }
  };
  registerFeatureHooks(deps, FEATURES);
  for (const f of FEATURES) mount(f, false);
  setAddonHost({
    mount: (f) => mount(f, true),
    unmount: (f) => { const stop = stops.get(f); stops.delete(f); try { stop?.(); } catch (e) { console.warn(`[addons] stopping ${f.id}:`, e); } },
  });

  if (opts.webDir && fs.existsSync(path.join(opts.webDir, 'index.html'))) {
    const webDir = opts.webDir;
    // 'wasm-unsafe-eval' lets a recording device run its own speech model (WebAssembly from this origin, audio/sttassets.ts); no eval.
    const csp = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; img-src 'self' https: data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";
    // The players' screen alone may embed YouTube (privacy-enhanced domain, nothing else) and load YouTube's IFrame Player API script
    // (so it can start and unmute each queued video after the one click that unlocks sound); every other page stays frame-free and script-free of it.
    const screenCsp = csp.replace("script-src 'self' 'wasm-unsafe-eval'", "script-src 'self' https://www.youtube.com").replace("frame-ancestors 'none'", "frame-src https://www.youtube-nocookie.com; frame-ancestors 'none'");
    // Code mod pages are drawn in srcdoc frames, which take on this CSP: their inline scripts are allowed by hash only.
    const withMods = (c: string) => { const h = codeModPageHashes(); return h.length ? c.replace("script-src 'self' 'wasm-unsafe-eval'", `script-src 'self' 'wasm-unsafe-eval' ${h.join(' ')}`) : c; };
    const cspFor = (p: string) => (/^\/w\/[^/]+\/screen\/players\/?$/.test(p) ? screenCsp : withMods(csp));
    // Built files in /assets have their content in their name: kept for good. The rest is checked again sooner.
    const fileHeaders = (res: Response, f: string) => {
      if (path.relative(webDir, f).startsWith(`assets${path.sep}`)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      else if (f.includes(`${path.sep}share${path.sep}`)) res.setHeader('Cache-Control', 'no-cache');
      else if (f.endsWith('index.html')) { res.setHeader('Cache-Control', 'no-cache'); res.setHeader('Content-Security-Policy', cspFor('/')); }
      else if (!res.getHeader('Cache-Control')) res.setHeader('Cache-Control', 'public, max-age=3600');
    };
    app.use(packedFiles(webDir, fileHeaders));
    app.use(express.static(webDir, { index: false, maxAge: '1h', setHeaders: fileHeaders }));
    // Any other GET that is not an API path is a page of the app.
    app.get(/^\/(?!api\/|mcp|v1\/|dav\/|health|addons\/|share\/).*/, (req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Content-Security-Policy', cspFor(req.path));
      res.sendFile('index.html', { root: webDir }); // root: so a dot folder in webDir's own path is fine
    });
  }

  app.use((_req, _res, next) => next(new HttpError(404, 'Not found')));
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
    // Requests Express could not read (a broken % escape in the address, an unknown body encoding, a cut-off upload): the caller's mistake. Two have their own words below.
    if (err?.status >= 400 && err.status < 500 && (err.expose || err instanceof URIError) && !/^entity\.(parse\.failed|too\.large)$/.test(err.type ?? '')) return res.status(err.status).json({ error: 'That request could not be read' });
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Body is not valid JSON' });
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'Body too large' });
    if (err instanceof ModelUnavailable) {
      // A code mod that let the reason through (d.ai throws it): the GM reads why, players only that it is not there.
      const gm = (res.locals.w as WorldCtx | undefined)?.viewer.role === 'gm';
      return res.status(503).json({ error: gm ? err.message : 'The assistant is not available right now' });
    }
    console.error(err);
    const wc = res.locals.w as WorldCtx | undefined;
    trail(db, { worldId: wc?.world.id ?? null, kind: 'error', name: `${_req.method} ${worldPath(_req)}`, level: 'error', accountId: wc?.viewer.accountId ?? null, role: wc?.viewer.role ?? null, status: 500, detail: { message: String(err?.message ?? err).slice(0, 500), stack: String(err?.stack ?? '').split('\n').slice(0, 8).join('\n') } });
    res.status(500).json({ error: 'Something went wrong on the librarian' });
  });

  if (!opts.noScheduler) for (const f of FEATURES) { const stop = f.start?.(deps); if (typeof stop === 'function') stops.set(f, stop); }
  if (!opts.noScheduler) startScheduler({ db, library: deps.library, dataDir: deps.dataDir, vaultsDir: deps.vaultsDir, fetch: deps.fetch, env: deps.env });
  const timer = setInterval(() => { purgeExpiredThreads(db); pruneCalls(db); }, 60 * 60 * 1000);
  timer.unref();

  return { app, deps };
}

/** The path of a world request without /api/worlds/:world, so the same page reads the same in every world. */
function worldPath(req: Request): string {
  return (req.originalUrl.split('?')[0] ?? '').replace(/^\/api\/worlds\/[^/]+/, '') || '/';
}

/** A parsed JSON body worth keeping: not an upload (a Buffer of a file is never copied into the log), not empty. */
const isPlainBody = (b: unknown): b is object => !!b && typeof b === 'object' && !ArrayBuffer.isView(b) && !(b instanceof ArrayBuffer) && Object.getPrototypeOf(b) === Object.prototype && Object.keys(b).length > 0;

/**
 * Every world request, once it is answered, for the trail (core/trail.ts, the session audit log): who, what, how it went
 * and how long it took. A live event stream is not a request that finishes, so it is left out. Costs nothing with no listener.
 */
function trailRequests(db: DB) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!hasTrail(db) || /^\/events\/?$/.test(req.path)) return next();
    const t0 = performance.now();
    res.on('finish', () => {
      const w = res.locals.w as WorldCtx | undefined;
      if (!w) return;
      const ms = Math.round(performance.now() - t0);
      const status = res.statusCode;
      const write = req.method !== 'GET' && req.method !== 'HEAD';
      trail(db, {
        worldId: w.world.id, kind: 'request', name: `${req.method} ${worldPath(req)}`,
        level: status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info',
        accountId: w.viewer.accountId, role: w.viewer.role, status, ms,
        detail: { write, ...(Object.keys(req.query ?? {}).length ? { query: req.query } : {}), ...(write && isPlainBody(req.body) ? { body: req.body } : {}) },
      });
    });
    next();
  };
}

/**
 * Model calls made while answering the GM of a world (a generator, a statblock, the assistant's tools) go before the
 * players' (core/ai.ts, the queue). Work that sets its own priority (background passes, tracked jobs) keeps it.
 */
function gmGoesFirst(_req: Request, res: Response, next: NextFunction) {
  const w = res.locals.w as WorldCtx | undefined;
  if (!w) return next();
  // Who the model calls are for (the GM's Models popup lists who is asking which model).
  const who = { worldId: w.world.id, accountId: w.viewer.accountId, role: w.viewer.role };
  if (w.viewer.role !== 'gm') return void withAsker(who, () => next());
  void withPriority(GM_PRIORITY, async () => withAsker(who, () => next()));
}
