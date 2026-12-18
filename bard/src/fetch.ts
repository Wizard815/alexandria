// Download a model ahead of time (npm run fetch [name]), so the first tagging run does not wait for it.
import { MODELS, resolveModel } from './models.ts';

const name = process.argv[2] ?? process.env.BARD_MODEL ?? 'music-speech';
const id = resolveModel(name);
if (!id) { console.error(`Unknown model "${name}". Known: ${Object.keys(MODELS).join(', ')}`); process.exit(1); }
const tf = await import('@huggingface/transformers');
if (process.env.BARD_CACHE_DIR) tf.env.cacheDir = process.env.BARD_CACHE_DIR;
const t0 = Date.now();
await Promise.all([
  tf.AutoProcessor.from_pretrained(id), tf.AutoTokenizer.from_pretrained(id),
  tf.ClapAudioModelWithProjection.from_pretrained(id, { device: 'cpu', dtype: 'fp32' }),
  tf.ClapTextModelWithProjection.from_pretrained(id, { device: 'cpu', dtype: 'fp32' }),
]);
console.log(`[bard] ${id} is ready (${Math.round((Date.now() - t0) / 1000)} s)`);
