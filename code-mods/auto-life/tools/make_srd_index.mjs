// Builds alexandria/data/srd51-index.json: the names, CR and costs the 5e layer needs from the SRD 5.1, and no rules
// text. Every id is the Compendium's own (monster-goblin, item-longsword), so the GM opens the full card in Alexandria.
//
//   node tools/make_srd_index.mjs <alexandria>/librarian/src/features/modules/data/srd-2014.json
//
// The source is Alexandria's built-in SRD 5.1 module (CC BY 4.0). The index keeps its licence and attribution.
import { readFileSync, writeFileSync } from 'node:fs';

const src = process.argv[2];
if (!src) { console.error('usage: node tools/make_srd_index.mjs <path to srd-2014.json>'); process.exit(2); }
const doc = JSON.parse(readFileSync(src, 'utf8'));
if (doc.license !== 'CC-BY-4.0' || !/SRD 5\.1/.test(doc.attribution)) { console.error('not the SRD 5.1 module'); process.exit(1); }

const TO_GP = { cp: 0.01, sp: 0.1, ep: 0.5, gp: 1, pp: 10 };
const monsters = [];
const items = [];
for (const t of doc.terms) {
  const x = t.data ?? {};
  if (t.kind === 'monster' && typeof x.cr === 'number') {
    monsters.push({ id: t.id, name: t.term, size: x.size ?? '', type: x.type ?? '', subtype: x.subtype ?? '', cr: x.cr, xp: x.xp ?? 0, ac: x.ac ?? 0, hp: x.hp ?? 0 });
  } else if (t.kind === 'item' && x.cost && TO_GP[x.cost.unit] !== undefined) {
    items.push({ id: t.id, name: t.term, category: x.category ?? '', gp: Math.round(x.cost.quantity * TO_GP[x.cost.unit] * 100) / 100 });
  }
}
monsters.sort((a, b) => a.cr - b.cr || a.name.localeCompare(b.name));
items.sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
const out = {
  _read_me: 'Made by tools/make_srd_index.mjs from Alexandria\'s built-in SRD 5.1 module. Names, sizes, types, CR, XP, AC, HP and costs only; the cards themselves are in the Compendium under the same ids.',
  source: doc.name, version: doc.version, license: doc.license, attribution: doc.attribution,
  monsters, items,
};
writeFileSync(new URL('../alexandria/data/srd51-index.json', import.meta.url), JSON.stringify(out, null, '\t') + '\n');
console.log(`${monsters.length} monsters, ${items.length} priced items`);
