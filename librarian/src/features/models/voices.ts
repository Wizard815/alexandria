// The voices a text-to-speech model offers, from whatever provider runs it, for the Models page dropdown, the
// world's voice presets and each player's Squire voice.
//
// - ElevenLabs (api.elevenlabs.io): GET /v2/voices (its own API; xi-api-key), each voice an id and a name.
// - OpenRouter: GET /audio/speech/models/{model}: supported_parameters.voice.values.
// - Kokoro-FastAPI, Argos and other self-hosted OpenAI-style servers: GET /audio/voices.
// - OpenAI's own TTS models (direct, or through a server that lists nothing): their built-in voices.
// - Anything else: no list; any voice name can still be typed (`free`).
// Lists are cached ten minutes per address and model; a failure is not kept.
import type { Deps } from '../../app.ts';
import { defaultVoice, isElevenLabs, type JobConfig } from '../../core/ai.ts';
import { fetchVoices } from './argos.ts';

export interface VoiceOption { id: string; name: string }
export interface VoiceList {
  voices: VoiceOption[];
  /** Where the list came from. */
  from: 'server' | 'openrouter' | 'elevenlabs' | 'openai' | 'none';
  /** The voice used when nothing picks one. */
  current: string;
  /** Why there is no list (shown under the dropdown). */
  note?: string;
}

/** OpenAI's built-in voices (developers.openai.com, text to speech, 2026-12). tts-1 and tts-1-hd know the first 9. */
export const OPENAI_VOICES = ['alloy', 'ash', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer', 'ballad', 'verse', 'marin', 'cedar'];
const isOpenAiTts = (model: string) => /(^|\/)(gpt-[\w.-]*tts|tts-1)/i.test(model);
const isOpenRouter = (baseUrl: string) => /(^|\/\/|\.)openrouter\.ai(\/|:|$)/i.test(baseUrl);

const CACHE_MS = 10 * 60_000;
const cache = new Map<string, { at: number; list: VoiceList }>();
export const forgetVoices = () => cache.clear();

async function getJson(d: Deps, url: string, headers: Record<string, string>): Promise<any> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await d.fetch(url, { headers, signal: ctl.signal });
    const text = await r.text();
    if (!r.ok) throw new Error(`The server answered ${r.status}${text ? `: ${text.slice(0, 120)}` : ''}`);
    return JSON.parse(text);
  } finally { clearTimeout(t); }
}

const titled = (id: string) => ({ id, name: id });

export async function voicesFor(d: Deps, c: JobConfig | null): Promise<VoiceList> {
  if (!c) return { voices: [], from: 'none', current: '', note: 'No voice model is set (Models: Voice).' };
  const key = `${c.baseUrl}|${c.model}|${c.apiKey ? 'k' : ''}`;
  const hit = cache.get(key);
  const current = defaultVoice(c);
  if (hit && Date.now() - hit.at < CACHE_MS) return { ...hit.list, current };
  let list: VoiceList | null = null;
  let failed = '';
  try {
    if (isElevenLabs(c.baseUrl)) {
      const origin = c.baseUrl.replace(/\/v\d+\/?$/i, '').replace(/\/+$/, '');
      const out: VoiceOption[] = [];
      let token = '';
      for (let page = 0; page < 5; page++) {
        const j = await getJson(d, `${origin}/v2/voices?page_size=100${token ? `&next_page_token=${encodeURIComponent(token)}` : ''}`, c.apiKey ? { 'xi-api-key': c.apiKey } : {});
        for (const v of Array.isArray(j?.voices) ? j.voices : []) if (v?.voice_id) out.push({ id: String(v.voice_id), name: String(v.name || v.voice_id) });
        if (!j?.has_more || !j?.next_page_token) break;
        token = String(j.next_page_token);
      }
      list = { voices: out, from: 'elevenlabs', current };
    } else if (isOpenRouter(c.baseUrl)) {
      try {
        const j = await getJson(d, `${c.baseUrl.replace(/\/+$/, '')}/audio/speech/models/${c.model.split('/').map(encodeURIComponent).join('/')}`, c.apiKey ? { Authorization: `Bearer ${c.apiKey}` } : {});
        const pick = (mods: any[]): string[] => (Array.isArray(mods) ? mods : []).flatMap((m) => (m?.supported_parameters?.voice?.type === 'enum' && Array.isArray(m.supported_parameters.voice.values) ? m.supported_parameters.voice.values : []));
        // An endpoint's own list is the one it accepts; the model-level list merges them all.
        const ids = [...new Set([...(Array.isArray(j?.endpoints) ? j.endpoints.flatMap((e: any) => pick(e?.output_modalities)) : []), ...pick(j?.output_modalities)].map(String))];
        if (ids.length) list = { voices: ids.map(titled), from: 'openrouter', current };
      } catch (e: any) { failed = e.message; }
    } else {
      try {
        const ids = await fetchVoices(d, { baseUrl: c.baseUrl, apiKey: c.apiKey }, c.model || undefined);
        if (ids.length) list = { voices: ids.map(titled), from: 'server', current };
      } catch (e: any) { failed = e.message; }
    }
  } catch (e: any) {
    return { voices: [], from: 'none', current, note: `Could not read the voice list: ${String(e?.message ?? e).slice(0, 160)}. Type a voice name instead.` };
  }
  if (!list && isOpenAiTts(c.model)) list = { voices: OPENAI_VOICES.map(titled), from: 'openai', current };
  if (!list) list = { voices: [], from: 'none', current, note: `This server does not list its voices${failed ? ` (${failed.slice(0, 100)})` : ''}. Type the voice name its docs give.` };
  if (list.voices.length) cache.set(key, { at: Date.now(), list });
  return list;
}
