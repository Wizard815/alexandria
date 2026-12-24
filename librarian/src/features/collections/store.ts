// What a world has installed from collections: one row per collection, with a record of exactly what the install
// added, so Uninstall takes out that and nothing else.
import type { DB } from '../../core/db.ts';
import { all, one, run } from '../../core/db.ts';
import { parseJson } from '../../core/util.ts';

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS collections_installed (
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  version TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  installed_at TEXT NOT NULL,
  installed_by TEXT,
  added TEXT NOT NULL,
  PRIMARY KEY (world_id, id)
);
`;

/** What an install added. Versions and revisions let Uninstall keep what the GM has changed since. */
export interface Added {
  /** House rules saved to the world (they were not there). */
  mods: string[];
  /** Rules this install turned on (including ones that came with Alexandria or were already saved). */
  enabled: string[];
  templates: { id: string; name: string; version: number }[];
  pages: { id: string; title: string; rev: number }[];
  places: { id: string; name: string; updatedAt: string }[];
  encounters: { id: string; name: string; updatedAt: string }[];
}
export const emptyAdded = (): Added => ({ mods: [], enabled: [], templates: [], pages: [], places: [], encounters: [] });

export interface InstalledRow { id: string; name: string; version: string; author: string; summary: string; installedAt: string; installedBy: string | null; added: Added }
const shape = (r: any): InstalledRow => ({ id: r.id, name: r.name, version: r.version, author: r.author, summary: r.summary, installedAt: r.installed_at, installedBy: r.installed_by ?? null, added: { ...emptyAdded(), ...parseJson<Partial<Added>>(r.added, {}) } });

export const listInstalled = (db: DB, w: string): InstalledRow[] => all<any>(db, 'SELECT * FROM collections_installed WHERE world_id = ? ORDER BY installed_at DESC', w).map(shape);
export const getInstalled = (db: DB, w: string, cid: string): InstalledRow | null => { const r = one<any>(db, 'SELECT * FROM collections_installed WHERE world_id = ? AND id = ?', w, cid); return r ? shape(r) : null; };
export const saveInstalled = (db: DB, w: string, row: InstalledRow) =>
  run(db, `INSERT INTO collections_installed (world_id, id, name, version, author, summary, installed_at, installed_by, added) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (world_id, id) DO UPDATE SET name = excluded.name, version = excluded.version, author = excluded.author, summary = excluded.summary, installed_at = excluded.installed_at, installed_by = excluded.installed_by, added = excluded.added`,
    w, row.id, row.name, row.version, row.author, row.summary, row.installedAt, row.installedBy, JSON.stringify(row.added));
export const deleteInstalled = (db: DB, w: string, cid: string) => run(db, 'DELETE FROM collections_installed WHERE world_id = ? AND id = ?', w, cid);
