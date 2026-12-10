// Source keys for each player and each world (PLAN §17), and escalation.
//
//   GET    /api/worlds/:w/source-keys                      the keys (GM: all; player: their own) and the sources keys work with
//   POST   /api/worlds/:w/source-keys                      add a key (verified against this world before it is saved)
//   PATCH  /api/worlds/:w/source-keys/:id                  GM: label, trust, users, uses
//   DELETE /api/worlds/:w/source-keys/:id                  revoke (GM: any; player: their own)
//   POST   /api/worlds/:w/source-keys/:id/refresh          read what the key can see ("Refresh my view")
//   POST   /api/worlds/:w/source-keys/:id/probe            GM: compare what the key sees with the GM connection
//   GET    /api/worlds/:w/source-keys/lookup?q=            live lookup through the caller's own keys (MCP: source_lookup)
//   GET    /api/worlds/:w/source-keys/escalations          GM: the queue with hidden context; player: their own questions
//   POST   /api/worlds/:w/source-keys/escalations          a player asks for more than their own view
//   POST   /api/worlds/:w/source-keys/escalations/:eid/{answer,price,refuse}   GM
//   GET/POST/DELETE /api/worlds/:w/library/pages/:id/share  share a page (routes/library.ts mounts share.ts)
//
// World settings: escalation (gm-question | broker-deal), escalationSessions, sourceKeysPlayers.
// See docs/CONNECTORS.md.
import { Router } from 'express';
import type { Feature } from '../types.ts';
import type { DB } from '../../core/db.ts';
import { all } from '../../core/db.ts';
import { names } from '../../routes/_shared.ts';
import { addWaitingCount } from '../gateway/overview.ts';
import { effectiveStatus, type EscRow } from './escalation.ts';
import { keyView, worldKeys } from './store.ts';
import { refreshAccess, canFeedLibrary, REFRESH_EVERY_MS } from './access.ts';
import { routes } from './routes.ts';
import { SCHEMA, type KeyRow } from './store.ts';

const enc = encodeURIComponent;

const rows = <T>(db: DB, sql: string, ...args: unknown[]): T[] => { try { return all<T>(db, sql, ...args); } catch { return []; } };

// Admin → Gateway's overview counts players' questions waiting on the GM.
addWaitingCount('questions', (d) => rows<EscRow>(d.db, `SELECT * FROM sourcekeys_escalations WHERE status = 'open'`)
  .filter((e) => effectiveStatus(d, e) === 'open' && !e.broker_request_id).length);

const feature: Feature = {
  id: 'sourcekeys',
  schema: SCHEMA,
  settings: {
    escalation: { type: 'enum', values: ['gm-question', 'broker-deal'], default: 'broker-deal' },
    escalationSessions: { type: 'int', default: 2, min: 0, max: 50 },
    sourceKeysPlayers: { type: 'boolean', default: true },
  },
  worldMount: 'source-keys',
  worldRoutes: (d) => routes(d),
  // Admin → Gateway → Source keys (GET /api/admin/gateway/source-keys): every world's keys and escalated questions,
  // as metadata only. Mounted under the gateway's path; the gateway itself never reads this addon's tables.
  adminMount: 'gateway/source-keys',
  adminRoutes: (d) => {
    const r = Router();
    const { db } = d;
    r.get('/', (_req, res) => {
      const worlds = all<{ id: string; name: string; slug: string }>(db, 'SELECT id, name, slug FROM worlds ORDER BY name');
      res.json({
        worlds: worlds.map((w) => {
          const nm = names(db, w.id);
          const keys = worldKeys(db, w.id).filter((k) => !k.revoked).map((k) => {
            const v = keyView(db, k, nm, { gm: false }) as Record<string, any>;
            return { ...v, userNames: (v.users as string[]).map((u) => nm[u] ?? 'Someone') };
          });
          const escalations = rows<EscRow>(db, 'SELECT * FROM sourcekeys_escalations WHERE world_id = ? ORDER BY created_at DESC LIMIT 100', w.id).map((e) => ({
            id: e.id, asker: nm[e.account_id] ?? 'Someone', question: e.question, origin: e.origin, mode: e.mode, status: effectiveStatus(d, e),
            costCp: e.cost_cp, sessions: e.sessions, createdAt: e.created_at, resolvedAt: e.resolved_at,
          }));
          return { ...w, keys, escalations };
        }),
      });
    });
    return r;
  },
  mcpTools: [
    {
      name: 'source_lookup',
      description: 'Search the world\'s live source (Kanka, LegendKeeper, an API) through YOUR OWN source key. Only pages your key can see are returned, as the copy you may read. If the answer needs more than your view, it is passed to the GM and the reply says so: never guess at it.',
      props: { q: { type: 'string', description: 'What to look for' }, question: { type: 'string', description: 'The full question being answered, for the GM if it has to be escalated' } },
      required: ['q'],
      call: (a) => ({ method: 'GET', path: `/source-keys/lookup?q=${enc(String(a.q ?? ''))}${a.question ? `&question=${enc(String(a.question))}` : ''}` }),
    },
  ],
  // Keys that feed a library view are read again now and then (a refresh is rate limited per key).
  start: (d) => {
    const t = setInterval(() => {
      void (async () => {
        for (const k of all<KeyRow>(d.db, 'SELECT * FROM sourcekeys_keys WHERE revoked = 0 AND verified = 1')) {
          if (!canFeedLibrary(k) || (k.refreshed_at && Date.now() - Date.parse(k.refreshed_at) < 6 * 3600_000 + REFRESH_EVERY_MS)) continue;
          try { await refreshAccess(d, k, 'system'); } catch { /* next time */ }
        }
      })();
    }, 30 * 60_000);
    t.unref();
    return () => clearInterval(t);
  },
};
export default feature;
