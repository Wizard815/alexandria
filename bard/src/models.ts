// The CLAP models Bard may load (ONNX ports that Transformers.js runs), and how a request's audio is checked.

/** Short names Alexandria uses, and the model each one loads. Only these are ever downloaded. */
export const MODELS: Record<string, string> = {
  // Music and speech: the music folders (the default).
  'music-speech': 'Xenova/larger_clap_music_and_speech',
  // Music, speech and sound effects: ambience and sound effect folders.
  general: 'Xenova/larger_clap_general',
  // Music only.
  music: 'Xenova/larger_clap_music',
  // The older, smaller CLAP.
  'htsat-unfused': 'Xenova/clap-htsat-unfused',
};

/** A short name or a full id from the list above, or null. */
export function resolveModel(name: string | undefined | null): string | null {
  if (!name) return null;
  const n = name.trim();
  if (MODELS[n]) return MODELS[n];
  return Object.values(MODELS).find((id) => id.toLowerCase() === n.toLowerCase()) ?? null;
}

/** CLAP hears 48 kHz mono and looks at 10 seconds at a time. */
export const SAMPLE_RATE = 48_000;
export const MAX_CLIP_SECONDS = 30;
export const MAX_CLIPS = 8;

/** Raw float32 PCM cut into `count` clips of equal length. Throws a 400-style error on a bad body. */
export function splitClips(body: Uint8Array, count: number): Float32Array[] {
  const bad = (m: string) => Object.assign(new Error(m), { status: 400 });
  if (!Number.isInteger(count) || count < 1 || count > MAX_CLIPS) throw bad(`clips must be 1 to ${MAX_CLIPS}`);
  if (!body.byteLength || body.byteLength % 4) throw bad('The body must be float32 samples (a multiple of 4 bytes)');
  const samples = body.byteLength / 4;
  if (samples % count) throw bad('The clips must all be the same length');
  const per = samples / count;
  if (per < SAMPLE_RATE / 2) throw bad('Each clip must be at least half a second');
  if (per > MAX_CLIP_SECONDS * SAMPLE_RATE) throw bad(`Each clip must be at most ${MAX_CLIP_SECONDS} seconds`);
  // Copy into an aligned buffer: a Buffer from the network may start at an odd offset.
  const all = new Float32Array(samples);
  new Uint8Array(all.buffer).set(body);
  for (let i = 0; i < all.length; i++) if (!Number.isFinite(all[i])) throw bad('The audio has a sample that is not a number');
  return Array.from({ length: count }, (_, i) => all.subarray(i * per, (i + 1) * per));
}
