// A game module's spells into the world spell list (the Codex), when the GM asks the module import to feed them.
import { tx } from '../../core/db.ts';
import { addFeeder } from '../modules/feed.ts';
import { readImport, saveImport } from './importers.ts';

addFeeder({
  key: 'spells',
  kind: 'spell',
  run(d, worldId, moduleId, { replace }) {
    const read = readImport(d, worldId, { type: 'module', moduleId });
    const r = tx(d.db, () => saveImport(d, worldId, read, replace));
    d.hub.emit(worldId, 'spells', {}, () => true);
    return { counts: { added: r.added.length, replaced: r.replaced.length, skipped: r.skipped.length }, warnings: read.warnings.slice(0, 10) };
  },
});
