// A game module's items into the world's item database, when the GM asks the module import to feed them.
import { addFeeder } from '../modules/feed.ts';
import { enabledIds } from '../modules/store.ts';
import { ensureSeeded, importItems, moduleItems } from './items.ts';

addFeeder({
  key: 'items',
  kind: 'item',
  run(d, worldId, moduleId, { replace, by }) {
    // The world's SRD baseline goes in first (once), so a book's copy of a basic item does not shadow it.
    ensureSeeded(d.db, worldId, enabledIds(d.db, worldId));
    const r = importItems(d.db, worldId, moduleItems(d.db, worldId, moduleId), { onDuplicate: replace ? 'update' : 'skip', by });
    d.hub.emit(worldId, 'shop-items', {}, (v) => v.role === 'gm');
    return { counts: { added: r.added, updated: r.updated, skipped: r.skipped } };
  },
});
