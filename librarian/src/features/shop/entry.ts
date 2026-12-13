// Getting into a shop: some shops ask something at the door. An entry fee (paid from the player's own coin, into the
// keeper's purse), a code word (the GM sets it; players type it, case and punctuation ignored), or a secret way in that
// only the GM can open for a player ("Let in"). Until a player is in, they see the shop's door (its name, keeper and the
// GM's public hint) but no stock, and cannot buy, sell or haggle. Each player gets in once; the GM can turn anyone out.
// The code word is GM-only and never leaves the server. See docs/SHOPS.md "Getting in".
import { type DB, all, one, run } from '../../core/db.ts';
import { HttpError, now, parseJson } from '../../core/util.ts';

export const ENTRY_KINDS = ['none', 'fee', 'password', 'secret'] as const;
export type EntryKind = (typeof ENTRY_KINDS)[number];
export interface Entry { kind: EntryKind; feeCp?: number; password?: string; hint?: string }

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS shop_entries (
  shop_id TEXT NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL,
  world_id TEXT NOT NULL,
  how TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (shop_id, account_id)
);
`;

const cols = (db: DB, t: string) => (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
export function migrate(db: DB) {
  if (!cols(db, 'shops').includes('entry')) db.exec(`ALTER TABLE shops ADD COLUMN entry TEXT NOT NULL DEFAULT '{}'`);
}

export const entryOf = (s: { entry?: string | null }): Entry => {
  const e = parseJson<Partial<Entry>>(s.entry ?? '{}', {});
  return (ENTRY_KINDS as readonly string[]).includes(String(e.kind)) ? (e as Entry) : { kind: 'none' };
};

/** Clean a GM's entry rule. */
export function cleanEntry(v: any): Entry {
  if (!v || typeof v !== 'object') return { kind: 'none' };
  const kind = (ENTRY_KINDS as readonly string[]).includes(String(v.kind)) ? (v.kind as EntryKind) : 'none';
  const hint = typeof v.hint === 'string' ? v.hint.trim().slice(0, 300) : '';
  if (kind === 'fee') {
    const fee = Math.round(Number(v.feeCp));
    if (!Number.isFinite(fee) || fee < 1 || fee > 10_000_000_000) throw new HttpError(400, 'An entry fee needs a price');
    return { kind, feeCp: fee, hint };
  }
  if (kind === 'password') {
    const pw = typeof v.password === 'string' ? v.password.trim().slice(0, 120) : '';
    if (!key(pw)) throw new HttpError(400, 'A code word needs the word');
    return { kind, password: pw, hint };
  }
  return kind === 'secret' ? { kind, hint } : { kind: 'none' };
}

/** Code words match ignoring case, spaces and punctuation. */
export const key = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '');

export const isIn = (db: DB, s: { id: string; entry?: string | null }, accountId: string) =>
  entryOf(s).kind === 'none' || !!one(db, 'SELECT 1 FROM shop_entries WHERE shop_id = ? AND account_id = ?', s.id, accountId);

export const letIn = (db: DB, worldId: string, shopId: string, accountId: string, how: string) =>
  run(db, 'INSERT INTO shop_entries (shop_id, account_id, world_id, how, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(shop_id, account_id) DO UPDATE SET how = excluded.how, at = excluded.at', shopId, accountId, worldId, how, now());
export const turnOut = (db: DB, shopId: string, accountId: string) => run(db, 'DELETE FROM shop_entries WHERE shop_id = ? AND account_id = ?', shopId, accountId);
export const entriesOf = (db: DB, shopId: string) => all<{ account_id: string; how: string; at: string }>(db, 'SELECT account_id, how, at FROM shop_entries WHERE shop_id = ? ORDER BY at', shopId);

/** What a player sees of the door: never the code word. */
export const playerDoor = (e: Entry, inside: boolean) => (e.kind === 'none' ? null : { kind: e.kind, feeCp: e.kind === 'fee' ? e.feeCp ?? null : null, hint: e.hint ?? '', inside });
