// What the GM calls each model job: the AI role names (labels only; job ids stay the same everywhere else).
export const ROLE_NAMES: Record<string, string> = {
  gm: 'Minerva', chat: 'Chat (default)', player: 'The Broker', helper: 'Squire', audit: 'Audit', bible: 'Story bible',
  extra: 'Historian', rerank: 'Arbiter', vision: 'Oracle', audio: 'Speech to text', voice: 'Voice', alt: 'ALT', listen: 'Bard', shield: 'Prompt Shield', pick: 'Tool picker', night: 'Quiet night',
};
export const ROLE_USES: Record<string, string> = {
  gm: 'Your assistant at the table.',
  chat: 'The default model: every role left on “same as Chat” uses it.',
  player: 'What players ask: the broker and their Squire chat.',
  night: 'Optional: a small model for the daily story bible batch when little changed. Not set: Story bible reads it all.',
  helper: 'The players’ quick helper: a small model, 4B or less.',
  audit: 'Quick yes/no checks: question routing and spoiler checks. A small model is fine.',
  bible: 'Reads pages into the story bible as facts. A chat model, run in the background.',
  extra: 'Embeddings for search and the story bible. Keep it on nomic-embed-text-v1.5.',
  rerank: 'Optional: reorders the top search results, and checks session recaps for GM secrets before players see them (a quick score, no thinking).',
  vision: 'Looks at maps and pictures.',
  listen: 'Optional: listens to your music library so the music tagger can tag it by its sound. A CLAP model in the bard service; model music-speech (default) or general.',
  shield: 'Optional: spots prompt injections and jailbreaks in what players type and in world text before an assistant reads it. A tiny classifier: CPU is enough, or the server runs it itself.',
  alt: 'Optional: a second model (often a fast frontier one). The ALT button in your chats and the quick chat sends one request to it, with the chat and its context. No button until it is set.',
};
export const roleName = (job: string) => ROLE_NAMES[job] ?? job;

export interface JobHealth { job: string; state: 'fallback' | 'down'; since: string; model: string; using?: string; provider?: string | null; usingProvider?: string | null; error: string }
/** "qwen3-8b on Spare box" */
export const onWhat = (model: string | undefined, provider: string | null | undefined) => `${model ?? '?'}${provider ? ` on ${provider}` : ''}`;
