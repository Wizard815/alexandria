// Tag packs: a world's tag list and what its tags learned, as one JSON file, so a GM can move a trained tagger to
// another world or server, or share it. The learned heads only mean something to the model that heard the music, so
// a pack from another model brings its tag list and leaves the heads out. The GM's fixes go along only when asked
// (they name files by their content key, not by name).
import type { Deps } from '../../app.ts';
import { all, run, tx } from '../../core/db.ts';
import { HttpError, now } from '../../core/util.ts';
import { headFromBlob, headToBlob } from './learn.ts';
import { checkGroup, modelOf, retag, slug, vocab } from './tags.ts';

export const PACK_FORMAT = 'alexandria-music-tags';

export function exportPack(d: Deps, worldId: string, o: { labels: boolean }) {
  const model = modelOf(d);
  const tags = vocab(d, worldId);
  const heads = model ? all<any>(d.db, 'SELECT tag_id, head, yes_n, no_n, accuracy FROM sound_heads WHERE world_id = ? AND model = ?', worldId, model) : [];
  return {
    format: PACK_FORMAT, version: 1, model, exportedAt: now(),
    tags: tags.map((t) => ({ id: t.id, group: t.group, name: t.name, prompt: t.prompt, ...(t.parent ? { parent: t.parent } : {}), ...(t.x !== null && t.y !== null ? { x: t.x, y: t.y } : {}) })),
    heads: heads.filter((h) => tags.some((t) => t.id === h.tag_id)).map((h) => {
      const x = headFromBlob(h.head);
      return { tag: h.tag_id, b: x.b, a: x.a, w: Array.from(x.w, (n) => Math.round(n * 1e6) / 1e6), yes: h.yes_n, no: h.no_n, accuracy: h.accuracy };
    }),
    ...(o.labels ? { labels: all<any>(d.db, 'SELECT file_key, tag_id, yes FROM sound_labels WHERE world_id = ?', worldId).map((l) => ({ key: l.file_key, tag: l.tag_id, yes: !!l.yes })) } : {}),
  };
}

/** Bring a pack in: its tags join the world's (same id: the pack's words win), its heads replace the world's. */
export async function importPack(d: Deps, worldId: string, p: any) {
  if (!p || p.format !== PACK_FORMAT || p.version !== 1) throw new HttpError(400, `Not a music tag pack (format ${PACK_FORMAT}, version 1)`);
  if (!Array.isArray(p.tags) || p.tags.length > 500) throw new HttpError(400, 'tags must be a list of up to 500');
  const tags = p.tags.map((t: any, i: number) => {
    const name = typeof t?.name === 'string' ? t.name.trim().slice(0, 40) : '';
    const prompt = typeof t?.prompt === 'string' ? t.prompt.trim().slice(0, 200) : '';
    if (!name || !prompt) throw new HttpError(400, `tags[${i}] needs a name and a prompt`);
    const num = (v: unknown) => (typeof v === 'number' && v >= 0 && v <= 1 ? v : null);
    return { id: slug(typeof t.id === 'string' ? t.id : name), group: checkGroup(t.group), name, prompt, parent: typeof t.parent === 'string' ? slug(t.parent) : null, x: num(t.x), y: num(t.y) };
  });
  const model = modelOf(d);
  const sameModel = !!model && p.model === model;
  const heads = sameModel && Array.isArray(p.heads) ? p.heads : [];
  const dims = heads[0]?.w?.length ?? 0;
  for (const h of heads) {
    if (typeof h?.tag !== 'string' || !Array.isArray(h.w) || h.w.length !== dims || h.w.length > 4096 || ![h.b, h.a, ...h.w].every((n) => typeof n === 'number' && Number.isFinite(n))) throw new HttpError(400, 'A head in the pack is broken');
  }
  const labels = Array.isArray(p.labels) ? p.labels.filter((l: any) => typeof l?.key === 'string' && /^[0-9a-f]{8,64}$/.test(l.key) && typeof l.tag === 'string' && typeof l.yes === 'boolean').slice(0, 100_000) : [];
  vocab(d, worldId, false);
  tx(d.db, () => {
    let pos = (all<{ p: number }>(d.db, 'SELECT MAX(pos) AS p FROM sound_vocab WHERE world_id = ?', worldId)[0]?.p ?? 0) + 1;
    for (const t of tags) {
      run(d.db, `INSERT INTO sound_vocab (world_id, id, grp, name, prompt, parent, x, y, shipped, on_, pos) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?)
        ON CONFLICT(world_id, id) DO UPDATE SET grp = excluded.grp, name = excluded.name, prompt = excluded.prompt, parent = excluded.parent, x = excluded.x, y = excluded.y, on_ = 1`,
        worldId, t.id, t.group, t.name, t.prompt, t.parent, t.x, t.y, pos++);
    }
    for (const h of heads) {
      if (!tags.some((t: any) => t.id === h.tag)) continue;
      run(d.db, 'INSERT OR REPLACE INTO sound_heads (world_id, model, tag_id, head, yes_n, no_n, accuracy, trained_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        worldId, model, h.tag, headToBlob({ b: h.b, a: h.a, w: Float32Array.from(h.w) }), Number(h.yes) || 0, Number(h.no) || 0, Number(h.accuracy) || 0, now());
    }
    for (const l of labels) run(d.db, 'INSERT OR REPLACE INTO sound_labels (world_id, file_key, tag_id, yes, at) VALUES (?, ?, ?, ?, ?)', worldId, l.key, slug(l.tag), l.yes ? 1 : 0, now());
  });
  // Tag the library with what came in (the imported heads, not retrained). Bard may be needed for new words.
  let note: string | null = sameModel || !model ? null : `This pack was trained with ${p.model ?? 'another model'}, and this server heard its music with ${model}, so only the tag list came in.`;
  if (model) {
    try { await retag(d, worldId); } catch (e: any) { note = [note, `Tag the library again once Bard is up: ${String(e?.message ?? e)}`].filter(Boolean).join(' '); }
  }
  return { tags: tags.length, heads: heads.length, labels: labels.length, ...(note ? { note } : {}) };
}
