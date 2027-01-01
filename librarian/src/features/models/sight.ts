// Whether an attached model can see pictures, from the provider's own model list (Argos: capabilities.vision;
// OpenRouter and others: an "image" input modality). A model listed without image input is never sent one; a
// provider that does not describe its models answers 'unknown' (tried, and the answer says so). Used by map vision
// (fog/vision.ts) and pictures in the assistant chats (agent/pictures.ts).
import type { Deps } from '../../app.ts';
import { jobConfig, type JobConfig } from '../../core/ai.ts';
import { listModels, type DiscoveredModel } from './argos.ts';

export type Sight = 'yes' | 'no' | 'unknown';

const CACHE_MS = 10 * 60_000;
const seen = new Map<string, { at: number; sees: Sight }>();
// One model list per provider address, shared by every lookup (OpenRouter's list is large; two roles on the same
// provider fetch it once). A failed fetch is not kept, so the next look asks again.
const lists = new Map<string, Promise<DiscoveredModel[]>>();

/** Whether one attached model can see pictures (the provider's model list, cached ten minutes). Chat pictures use it too. */
export async function sightOf(d: Deps, c: JobConfig): Promise<Sight> {
  const key = `${c.baseUrl}|${c.model}`;
  const hit = seen.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.sees;
  const sees = await lookUp(d, c);
  if (sees) seen.set(key, { at: Date.now(), sees });
  return sees ?? 'unknown';
}

/** null: the list could not be read (not remembered). */
async function lookUp(d: Deps, c: JobConfig): Promise<Sight | null> {
  const lk = `${c.baseUrl}|${c.apiKey ?? ''}`;
  let p = lists.get(lk);
  if (!p) {
    p = listModels(d, { baseUrl: c.baseUrl, apiKey: c.apiKey });
    lists.set(lk, p);
    p.then(() => setTimeout(() => lists.delete(lk), CACHE_MS).unref?.(), () => lists.delete(lk));
  }
  let models: DiscoveredModel[];
  try { models = await p; } catch { return null; }
  const m = models.find((x) => x.id === c.model) ?? models.find((x) => x.id.toLowerCase() === c.model.toLowerCase());
  if (!m) return 'unknown';
  if (m.vision) return 'yes';
  // A model whose metadata says nothing about input is not proof it is blind.
  return m.inputModalities.length ? 'no' : 'unknown';
}

/** For tests: forget what was looked up. */
export const forgetSight = () => { seen.clear(); lists.clear(); };

export interface VisionCheck { model: string | null; sees: Sight; why: string }

/** Whether the model attached to map vision can see pictures, from the provider's model list. */
export async function visionCheck(d: Deps): Promise<VisionCheck> {
  const c = jobConfig(d, 'vision');
  if (!c) return { model: null, sees: 'no', why: 'No model is attached for map vision or the GM assistant (Admin → Models).' };
  const sees = await sightOf(d, c);
  const why = sees === 'yes' ? `${c.model} can see pictures.`
    : sees === 'no' ? `${c.model} cannot see pictures. Attach a model that can (for example Hy4 Flash, Gemma 3 or Qwen VL) to Oracle (Map vision) in Admin → Models.`
    : `The provider does not say whether ${c.model} can see pictures; it is tried, and a model that cannot will answer badly.`;
  return { model: c.model, sees, why };
}

