// The item database in the Compendium (features/compendium, part of the Base System): the GM's custom and imported
// items (not the copies of module items), GM only, and the item type of a module's item terms (weapon, armor ...).
// Registered by this addon, so the Compendium never imports the Shop.
import type { DB } from '../../core/db.ts';
import { all } from '../../core/db.ts';
import { clip } from '../modules/format.ts';
import { available } from '../modules/store.ts';
import { addEntryProvider, itemType, type Entry } from '../compendium/store.ts';
import { fromTerm, itemOut, type ItemRow } from './items.ts';

function itemRows(db: DB, worldId: string): ItemRow[] {
  const modules = new Set(available(db, worldId).map((m) => m.id));
  return all<ItemRow>(db, 'SELECT * FROM shop_items WHERE world_id = ? ORDER BY name COLLATE NOCASE', worldId).filter((r) => !modules.has(r.source));
}

addEntryProvider({
  prefix: 'item:',
  order: 20,
  entries(db, worldId, v) {
    if (!v.gm) return [];
    return itemRows(db, worldId).map((r): Entry => ({
      id: `item:${r.id}`, name: r.name, kind: 'item', type: itemType(r.type), summary: clip([r.properties, r.description].filter(Boolean).join('. ').replace(/\s+/g, ' '), 300),
      aliases: [], source: `items:${r.source}`, sourceName: r.source_label || 'Custom', sourceType: r.source === 'custom' ? 'homebrew' : 'import', editable: 'item',
    }));
  },
  detail(db, worldId, e) {
    const r = itemRows(db, worldId).find((x) => x.id === e.id.slice(5));
    if (!r) return null;
    const o = itemOut(r);
    const facts = [`*${[o.type, o.rarity !== 'mundane' ? o.rarity : '', o.attunement ? 'requires attunement' : ''].filter(Boolean).join(', ')}*`, o.costCp !== null ? `**Cost:** ${o.costCp % 100 === 0 ? `${o.costCp / 100} gp` : `${o.costCp} cp`}` : '', o.weight !== null ? `**Weight:** ${o.weight} lb.` : '', o.properties ? `**Properties:** ${o.properties}` : ''].filter(Boolean).join('  \n');
    return { text: `${facts}\n\n${o.description}`, data: { itemId: o.id, gmNotes: o.gmNotes, tags: o.tags }, attribution: o.attribution };
  },
  termType: (t) => (t.kind === 'item' ? (() => { try { return itemType(fromTerm(t).type); } catch { return 'item'; } })() : null),
});
