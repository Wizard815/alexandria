// A feature is a self-contained part of the librarian: its own tables,
// settings, routes, MCP tools and background jobs, in its own folder under
// src/features/<id>/index.ts. The registry finds every folder and wires it
// in, so adding a feature never means editing app.ts, db.ts, policy.ts or
// mcpServer.ts.
import type { Router } from 'express';
import type { Express } from 'express';
import type { Deps } from '../app.ts';
import type { DB } from '../core/db.ts';
import type { WorldSettings } from '../core/policy.ts';
import type { HookKit, HookRunner } from '../core/hooks.ts';
import type { PartManifest } from '../core/parts.ts';

/** One world setting a feature adds. Stored in the world's settings JSON. */
export type SettingSpec =
  | { type: 'boolean'; default: boolean }
  | { type: 'enum'; default: string; values: readonly string[] }
  | { type: 'int'; default: number | null; min?: number; max?: number; nullable?: boolean }
  | { type: 'string'; default: string; max?: number }
  /** Any JSON value; validate() must throw on a bad one. */
  | { type: 'json'; default: unknown; validate?: (v: unknown) => void };

/** An MCP tool: calls the librarian's own world API with the caller's key. */
export interface McpTool {
  name: string;
  description: string;
  /** Only listed for a GM's write key. */
  write?: boolean;
  /** Only listed for a player's key (never a GM's, read or write). */
  playerOnly?: boolean;
  /** Only listed for the GM (any key): a GM-only read players would only get 403 from. */
  gmOnly?: boolean;
  /**
   * A player's own action that the in-app helper may take for them (a request the GM still decides, like asking to
   * learn a spell). Never listed over MCP, where a player's key is read-only.
   */
  selfAction?: boolean;
  /** Listed for a player only when this is true for the world's settings (a feature the GM may open to players). */
  playerWhen?: (settings: WorldSettings) => boolean;
  props: Record<string, any>;
  required?: string[];
  /** The world API request to make; the path is relative to /api/worlds/:world. */
  call: (args: any) => { method: string; path: string; body?: unknown };
}

export interface Feature {
  /** Folder name; also used in logs. */
  id: string;
  /** SQL run on every start: CREATE TABLE IF NOT EXISTS / CREATE INDEX IF NOT EXISTS only. */
  schema?: string;
  /** Additive changes to tables (ALTER TABLE ... ADD COLUMN after a PRAGMA check). Must be safe to run again. */
  migrate?: (db: DB) => void;
  /** World settings this feature adds, with defaults. Keys must not clash with other features. */
  settings?: Record<string, SettingSpec>;
  /** Mounted at /api/worlds/:world/<worldMount>, after sign-in and world loading (ctx(res) works). */
  worldMount?: string;
  worldRoutes?: (d: Deps) => Router;
  /** Mounted at /api/admin/<adminMount>, admins only. */
  adminMount?: string;
  adminRoutes?: (d: Deps) => Router;
  /** Anything else on the app (e.g. public routes). Runs before the 404 handler. */
  appRoutes?: (app: Express, d: Deps) => void;
  /** MCP tools this feature adds. */
  mcpTools?: McpTool[];
  /** Background work (timers). Not started in tests (noScheduler). Return a stop function. */
  start?: (d: Deps) => (() => void) | void;
  /** Folders under ALX_DATA_DIR this feature keeps files in; included in backups. */
  dataDirs?: string[];
  /**
   * House rules (mods, see features/mods and docs/MODS.md) this feature ships: the id of a rule file in the repo's
   * mods/ folder, or a mod file object. A big system usually ships one whose `presets` switch its own settings on,
   * so the GM turns it on under House rules.
   */
  houseRules?: unknown[];
  /**
   * Steps in on rolls and combat damage (core/hooks.ts), in code. When the feature ships house rules, its hooks run
   * only in worlds where one of them is on, so the GM still switches it per world under Mods. Mostly for code mods.
   */
  hooks?: (d: Deps, kit: HookKit) => HookRunner;
  /** Is the part well (a code mod's sidecar service up)? Shown on Admin → Code mods; called with a few seconds to answer. */
  health?: (d: Deps) => Promise<{ ok: boolean; detail?: string }>;
  /**
   * What this part is, its version and what it needs. Filled by the registry from the folder's feature.json
   * (core/parts.ts, docs/PARTS.md); a feature never sets it in code.
   */
  part?: PartManifest;
}
