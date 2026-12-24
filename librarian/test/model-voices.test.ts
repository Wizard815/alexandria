// Voice lists from each kind of text-to-speech provider (features/models/voices.ts) and ElevenLabs speech (core/ai.ts):
// Kokoro/Argos list their own voices, OpenRouter lists a model's voices, ElevenLabs uses its own API and key header,
// OpenAI's TTS models fall back to the built-in names, and a server that lists nothing leaves a typed name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { voicesFor, forgetVoices, OPENAI_VOICES } from '../src/features/models/voices.ts';
import { speakWith, defaultVoice } from '../src/core/ai.ts';

function deps(handler: (url: string, init: any) => Response | Promise<Response>) {
  const seen: { url: string; init: any }[] = [];
  const fetch = (async (url: any, init?: any) => { seen.push({ url: String(url), init: init ?? {} }); return handler(String(url), init ?? {}); }) as typeof globalThis.fetch;
  return { d: { fetch, env: {} } as any, seen };
}
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
const hdr = (init: any, k: string) => new Headers(init.headers).get(k);

test('TestModelVoices_ElevenLabsListsPagesWithItsOwnKeyHeader', async () => {
  forgetVoices();
  const { d, seen } = deps((url) => url.includes('next_page_token=p2')
    ? json({ voices: [{ voice_id: 'v3', name: 'Mira' }], has_more: false })
    : json({ voices: [{ voice_id: 'v1', name: 'Rachel' }, { voice_id: 'v2', name: 'Adam' }], has_more: true, next_page_token: 'p2' }));
  const l = await voicesFor(d, { baseUrl: 'https://api.elevenlabs.io/v1', apiKey: 'sk_el', model: 'eleven_flash_v2_5' });
  assert.equal(l.from, 'elevenlabs');
  assert.deepEqual(l.voices, [{ id: 'v1', name: 'Rachel' }, { id: 'v2', name: 'Adam' }, { id: 'v3', name: 'Mira' }]);
  assert.equal(l.current, '');
  assert.equal(seen.length, 2);
  assert.ok(seen[0].url.startsWith('https://api.elevenlabs.io/v2/voices?page_size=100'));
  assert.equal(hdr(seen[0].init, 'xi-api-key'), 'sk_el');
  assert.equal(hdr(seen[0].init, 'authorization'), null);
});

test('TestModelVoices_ElevenLabsSpeaksByVoiceIdAndNeedsAVoice', async () => {
  const { d, seen } = deps(() => new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'audio/mpeg' } }));
  const c = { baseUrl: 'https://api.elevenlabs.io/v1', apiKey: 'sk_el', model: 'eleven_flash_v2_5', options: { voice: 'v2' } };
  const out = await speakWith(d, c, 'Roll for initiative.', { format: 'mp3' });
  assert.equal(out.audio.length, 3);
  assert.equal(seen[0].url, 'https://api.elevenlabs.io/v1/text-to-speech/v2?output_format=mp3_44100_128');
  assert.equal(hdr(seen[0].init, 'xi-api-key'), 'sk_el');
  assert.deepEqual(JSON.parse(seen[0].init.body), { text: 'Roll for initiative.', model_id: 'eleven_flash_v2_5' });
  // A Squire's own voice wins over the default.
  await speakWith(d, c, 'Hi', { voice: 'v3' });
  assert.ok(seen[1].url.includes('/text-to-speech/v3?'));
  await assert.rejects(speakWith(d, { ...c, options: {} }, 'Hi'), /Pick a voice for ElevenLabs/);
});

test('TestModelVoices_OpenRouterListsTheModelsVoices', async () => {
  forgetVoices();
  const { d, seen } = deps(() => json({ id: 'openai/gpt-4o-mini-tts', output_modalities: [], endpoints: [{ output_modalities: [{ supported_parameters: { voice: { type: 'enum', values: ['alloy', 'coral', 'marin'] } } }] }] }));
  const l = await voicesFor(d, { baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'sk-or', model: 'openai/gpt-4o-mini-tts' });
  assert.equal(l.from, 'openrouter');
  assert.deepEqual(l.voices.map((v) => v.id), ['alloy', 'coral', 'marin']);
  assert.equal(seen[0].url, 'https://openrouter.ai/api/v1/audio/speech/models/openai/gpt-4o-mini-tts');
  assert.equal(hdr(seen[0].init, 'authorization'), 'Bearer sk-or');
  assert.equal(l.current, 'marin');
});

test('TestModelVoices_OpenAiFallsBackToBuiltInVoicesAndOthersAskForAName', async () => {
  forgetVoices();
  const { d } = deps(() => json({ error: 'not found' }, 404));
  const o = await voicesFor(d, { baseUrl: 'https://api.openai.com/v1', apiKey: 'sk', model: 'gpt-4o-mini-tts' });
  assert.equal(o.from, 'openai');
  assert.deepEqual(o.voices.map((v) => v.id), OPENAI_VOICES);
  const n = await voicesFor(d, { baseUrl: 'http://piper.lan:5000/v1', model: 'piper' });
  assert.equal(n.from, 'none');
  assert.equal(n.voices.length, 0);
  assert.match(n.note ?? '', /Type the voice name/);
  assert.equal(defaultVoice({ baseUrl: 'http://k', model: 'kokoro' }), 'af_heart');
  assert.equal((await voicesFor(d, null)).from, 'none');
});

test('TestModelVoices_SelfHostedServerListIsCachedButFailuresAreNot', async () => {
  forgetVoices();
  let up = false;
  const { d, seen } = deps(() => (up ? json({ voices: ['af_heart', 'am_adam'] }) : json({}, 500)));
  const c = { baseUrl: 'http://kokoro.lan:8880/v1', model: 'kokoro' };
  assert.equal((await voicesFor(d, c)).from, 'none');
  up = true;
  assert.equal((await voicesFor(d, c)).from, 'server');
  const n = seen.length;
  assert.equal((await voicesFor(d, c)).voices.length, 2);
  assert.equal(seen.length, n, 'the second list came from the cache');
});

test('TestModelVoices_OpenRouterLeavesTheVoiceToTheProviderAndAsksAgainInAFormatItTakes', async () => {
  const bodies: any[] = [];
  const { d } = deps((_url, init) => {
    const b = JSON.parse(init.body); bodies.push(b);
    if (b.response_format === 'mp3') return json({ error: { message: 'response_format "mp3" is not supported by this provider. Supported: pcm.' } }, 400);
    return new Response(new Uint8Array(4800), { headers: { 'content-type': 'application/octet-stream' } });
  });
  const c = { baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'k', model: 'heygen/heygen-voice-1-turbo:free' };
  assert.equal(defaultVoice(c), '');
  const out = await speakWith(d, c, 'Greetings.', { format: 'mp3' });
  assert.equal(bodies.length, 2);
  assert.ok(!('voice' in bodies[0]), 'no voice is sent when none was picked');
  assert.equal(bodies[1].response_format, 'pcm');
  assert.equal(out.mime, 'audio/wav');
  assert.equal(out.audio.length, 44 + 4800);
  assert.equal(String.fromCharCode(...out.audio.slice(0, 4)), 'RIFF');
  assert.equal(new DataView(out.audio.buffer).getUint32(24, true), 24000);
  // Any other error is not retried.
  const { d: d2, seen } = deps(() => json({ error: { message: 'Reference not found' } }, 400));
  await assert.rejects(speakWith(d2, c, 'Hi', { voice: 'x' }));
  assert.equal(seen.length, 1);
});
