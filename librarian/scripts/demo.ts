// A self-contained demo: fake models, the librarian, and a made-up world
// ("Saltreach") filled with data for every feature. Nothing leaves this
// machine and no GPU is needed.
//
//   cd web && npm run build && cd ..
//   node --experimental-strip-types librarian/scripts/demo.ts [--port 8400] [--data /tmp/alx-demo]
//
// Then open http://127.0.0.1:8400 and sign in with the accounts it prints.
// The data folder is wiped and refilled on every start.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFakeModels } from './fake-models.ts';

const arg = (name: string, def: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
};
const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(arg('port', '8400'));
const MODELS_PORT = Number(arg('models-port', String(PORT + 1)));
const DATA = path.resolve(arg('data', path.join(process.env.TMPDIR || '/tmp', 'alexandria-demo')));
const WEB = path.resolve(arg('web', path.join(here, '../../web/dist')));
const base = `http://127.0.0.1:${PORT}`;

// ---- fresh data folder with a few generated sounds -------------------------

fs.rmSync(DATA, { recursive: true, force: true });
fs.mkdirSync(DATA, { recursive: true });

/** A short WAV tone (mono, 8 kHz, 16-bit). Made-up audio, no copyrighted files. */
function tone(file: string, hz: number, seconds = 1.5, wobble = 0) {
  const rate = 8000;
  const n = Math.floor(rate * seconds);
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8); buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const f = hz + (wobble ? Math.sin(t * 6) * wobble : 0);
    const env = Math.min(1, t * 8, (seconds - t) * 8);
    buf.writeInt16LE(Math.round(Math.sin(2 * Math.PI * f * t) * 9000 * env), 44 + i * 2);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf);
}
const D = (...p: string[]) => path.join(DATA, ...p);
tone(D('music/village/market/morning-bustle.wav'), 330, 2);
tone(D('music/village/calm/hearthside.wav'), 262, 2);
tone(D('music/dungeon/tense/dripping-dark.wav'), 147, 2, 4);
tone(D('music/dungeon/sneaky/soft-steps.wav'), 196, 2);
tone(D('music/combat/battle-drums.wav'), 98, 2, 10);
tone(D('music/demon/combat/abyssal-choir.wav'), 73, 2, 20);
tone(D('ambience/rain/steady-rain.wav'), 880, 2, 200);
tone(D('ambience/tavern/chatter.wav'), 440, 2, 60);
tone(D('ambience/hearth/fire.wav'), 120, 2, 30);
tone(D('ambience/wind/gusts.wav'), 600, 2, 150);
tone(D('sfx/doors/creak.wav'), 520, 0.8, 80);
tone(D('sfx/combat/sword-clash.wav'), 1200, 0.4);

// ---- fake models, then the librarian --------------------------------------

const models = await startFakeModels(MODELS_PORT);
const m = `http://127.0.0.1:${MODELS_PORT}/v1`; // the fake server answers like Argos: one address for every job
Object.assign(process.env, {
  LIBRARIAN_PORT: String(PORT),
  ALX_DATA_DIR: DATA,
  ALX_WEB_DIR: WEB,
  ALX_PUBLIC_URL: base,
  ALX_RATE_LIMIT: '0',
  ALX_AUDIO_MERGE_MS: '1000',
  // The fake reranker counts shared words, so it can't tell "says the secret" from "same subject" the way a real
  // cross-encoder does: the recap leak judge here is the fake audit model (the word checks run as always).
  ALX_LEAK_JUDGE: process.env.ALX_LEAK_JUDGE ?? 'audit',
});
const { createApp } = await import('../src/app.ts');
const { app } = createApp({ dbFile: D('librarian.db'), dataDir: DATA, vaultsDir: null, webDir: fs.existsSync(WEB) ? WEB : null, env: process.env });
await new Promise<void>((r) => app.listen(PORT, '127.0.0.1', () => r()));

// ---- seed through the real API --------------------------------------------

async function call(method: string, p: string, token?: string, body?: unknown, raw?: { data: Uint8Array; type: string }) {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (raw) headers['Content-Type'] = raw.type; else if (body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch(base + p, { method, headers, body: raw ? raw.data : body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let j: any = null;
  try { j = text ? JSON.parse(text) : null; } catch { j = text; }
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status} ${typeof j === 'string' ? j.slice(0, 200) : JSON.stringify(j).slice(0, 300)}`);
  return j;
}
/** Seed steps keep going if one feature isn't there; the demo shows what works. */
async function step(label: string, fn: () => Promise<unknown>) {
  try { await fn(); console.log(`  ✓ ${label}`); } catch (e: any) { console.log(`  ✗ ${label}: ${String(e.message).slice(0, 200)}`); }
}

const PASS = { admin: 'library admin 123', gm: 'game master 123', player: 'player pass 123' };
console.log('Seeding the demo world…');
await call('POST', '/api/setup', undefined, { username: 'admin', password: PASS.admin });
// The gateway admin signs in separately from the table (/admin/login).
const admin = (await call('POST', '/api/admin-auth/login', undefined, { username: 'admin', password: PASS.admin })).token as string;
let providerId = '';
// One Argos provider for every job: add it, press Discover, and give each job the model it suggests.
await step('Argos provider and Discover assign the model jobs', async () => {
  const found = await call('POST', '/api/admin/models/discover', admin, { kind: 'argos', baseUrl: m.replace(/\/v1$/, '') });
  const made = await call('POST', '/api/admin/models/providers', admin, { name: 'Fake Argos', kind: 'argos', baseUrl: m.replace(/\/v1$/, '') });
  providerId = made.provider.id;
  const jobs: Record<string, unknown> = {};
  for (const [job, s] of Object.entries<any>(found.suggestions)) if (s.model) jobs[job] = { providerId: made.provider.id, model: s.model, enabled: true, ...(job === 'voice' && found.voices?.[0] ? { options: { voice: found.voices[0] } } : {}) };
  await call('PUT', '/api/admin/models', admin, { jobs });
  console.log(`    jobs set: ${Object.keys(jobs).join(', ')}`);
});
const gmAcc = await call('POST', '/api/admin/accounts', admin, { username: 'gm', password: PASS.gm, displayName: 'The GM' });
const gm = (await call('POST', '/api/auth/login', undefined, { username: 'gm', password: PASS.gm })).token as string;
const world = await call('POST', '/api/admin/worlds', admin, { name: 'Saltreach', gmAccountId: gmAcc.account.id });
const W = `/api/worlds/${world.slug}`;
// The gateway sends every addon package on this server to the demo world (a new world starts with the Base System).
await step('Every addon sent to Saltreach', async () => {
  const list = (await call('GET', '/api/admin/addons', admin)).addons.filter((a: any) => a.kind !== 'rules');
  for (const a of list) await call('PUT', `/api/admin/addons/${a.id}/worlds`, admin, { worlds: [world.id], on: true });
  console.log(`    ${list.length} addons on`);
});

const players: Record<string, { token: string; id: string; name: string }> = {};
for (const [user, character] of [['jess', 'Jessamine'], ['tom', 'Tomas'], ['ana', 'Anselm']]) {
  const inv = await call('POST', `${W}/invites`, gm, { role: 'player' });
  const j = await call('POST', '/api/join', undefined, { code: inv.code, username: user, password: PASS.player, characterName: character });
  players[user] = { token: j.token, id: j.account.id, name: character };
}
const { jess, tom, ana } = players;

// Library: shared pages with GM secrets inside, and GM-only pages.
const page = async (p: string, visibility: 'party' | 'gm', markdown: string) => (await call('PUT', `${W}/library/pages`, gm, { path: p, visibility, markdown })).id as string;
const ids: Record<string, string> = {};
let audioSession = '';
await step('library pages', async () => {
  ids.saltmarsh = await page('Places/Saltmarsh', 'party', `---
knowledge: local
aliases: [Salt Marsh]
tags: [town, coast]
---
# Saltmarsh
A fishing town on the Azure coast, ruled by a harbour council of seven captains. Its lighthouse has been dark for a month.

## The harbour
Fishing boats leave before dawn. The [[Greywater Ferry]] crosses to the far bank twice a day.

> [!secret] GM
> The harbour council secretly answers to [[Velmira]], the smuggler queen. Three of the seven captains are on her payroll.
`);
  ids.ferry = await page('Places/Greywater Ferry', 'party', `---
knowledge: common
---
# Greywater Ferry
A flat-bottomed ferry across the Greywater. Two silver a head, double after dark.
`);
  ids.council = await page('Factions/Harbour Council', 'party', `---
knowledge: local
---
# Harbour Council
Seven captains who set the harbour fees and settle disputes. They meet each new moon in the Lantern Hall.
`);
  ids.lantern = await page('Items/Lantern of the Deep', 'party', `---
knowledge: deep
---
# Lantern of the Deep
A brass lantern that hums near water. When lit underwater, it burns blue and does not go out.

> [!secret] GM
> It was made by the Drowned King to find his lost crown. Whoever carries it is slowly drawn toward the sea.
`);
  ids.velmira = await page('People/Velmira', 'gm', `# Velmira
The smuggler queen of the Azure coast. She keeps her treasury beneath the dark lighthouse and wants the Lantern of the Deep.
`);
  ids.king = await page('Secrets/The Drowned King', 'gm', `# The Drowned King
The campaign's villain: a drowned sorcerer-king waiting beneath the bay for his crown. The party doesn't know he exists yet.
`);
});

// Coin and items; the lantern links to its library page.
await step('coin and items', async () => {
  await call('POST', `${W}/live/ledger`, gm, { owner: jess.id, amountCp: 4250, note: 'Reward from the harbour council' });
  await call('POST', `${W}/live/ledger`, gm, { owner: tom.id, amountCp: 380, note: 'Wages' });
  await call('POST', `${W}/live/ledger`, gm, { owner: ana.id, amountCp: 1200, note: 'Wages' });
  await call('POST', `${W}/live/ledger`, gm, { owner: 'party', amountCp: 2000, note: 'Shared loot' });
  const lantern = await call('POST', `${W}/inventory`, gm, { owner: jess.id, name: 'Brass lantern', qty: 1, note: 'Hums near water', reason: 'Found in the lighthouse', pageId: ids.lantern });
  await call('PUT', `${W}/itemcards/${lantern.id ?? lantern.item?.id}/page`, gm, { pageId: ids.lantern }).catch(() => null);
  await call('POST', `${W}/inventory`, gm, { owner: jess.id, name: 'Arrows', qty: 20, reason: 'Bought in the market' });
  await call('POST', `${W}/inventory`, gm, { owner: tom.id, name: 'Healing potion', qty: 2, reason: 'From the temple' });
  await call('POST', `${W}/inventory`, gm, { owner: 'party', name: 'Rope (50 ft)', qty: 2, reason: 'Bought' });
});

// World clock and events.
await step('world clock and events', async () => {
  const now = (await call('GET', `${W}/clock`, gm)).minutes as number;
  await call('POST', `${W}/clock/events`, gm, { title: 'Harbour Festival', description: 'Boat races and a lantern parade.', start: now + 3 * 1440, kind: 'holiday', visibility: 'party' });
  await call('POST', `${W}/clock/events`, gm, { title: 'Council meeting', description: 'New moon, Lantern Hall.', start: now + 1440 + 600, kind: 'custom', visibility: 'party' });
  await call('POST', `${W}/clock/events`, gm, { title: "Velmira's shipment lands", description: 'At the dark lighthouse, after midnight.', start: now + 2 * 1440, kind: 'deadline', visibility: 'gm' });
  await call('POST', `${W}/clock/advance`, gm, { preset: 'long-rest', reason: 'Rested at the Salty Dog inn' });
});

// Broker: a normal question, a question about a secret, and a GM offer.
await step('information broker', async () => {
  for (const [who, q] of [[jess, 'Who rules Saltmarsh?'], [tom, 'Who does the harbour council secretly answer to?'], [ana, 'How much is the Greywater Ferry?']] as const) {
    const quote = await call('POST', `${W}/broker/quote`, who.token, { question: q });
    await call('POST', `${W}/broker/ask`, who.token, { quoteId: quote.quoteId }).catch(() => null);
  }
  await call('POST', `${W}/broker/notes`, gm, { topic: 'Lighthouse keeper', text: 'The old keeper drinks at the Salty Dog and talks for a pint.', knowledge: 'local' });
  await call('POST', `${W}/broker/offers`, gm, { title: 'The dark lighthouse', teaser: 'I know why the light went out. Interested?', info: 'Someone paid the keeper to let it go dark. The coin was council silver.', priceCp: 1500, targets: 'party', fallbackHours: 72 });
});

// Audio: consent, mics, a recording with overlapping mics and a GM aside.
await step('recording and live transcript', async () => {
  for (const p of [jess, tom, ana]) await call('POST', `${W}/audio/consent`, p.token, { agree: true });
  const table = await call('POST', `${W}/audio/mics`, gm, { deviceId: 'demo-table', label: 'Table', mode: 'always', playersTranscript: true });
  const headset = await call('POST', `${W}/audio/mics`, gm, { deviceId: 'demo-headset', label: 'GM headset', mode: 'hold-to-talk', playersTranscript: false, aside: true });
  const tomMic = await call('POST', `${W}/audio/mics`, tom.token, { deviceId: 'demo-tom-phone', label: "Tomas's phone", mode: 'always' });
  const sess = await call('POST', `${W}/audio/sessions`, gm, { name: 'Session 21' });
  const sid = sess.id ?? sess.session?.id;
  audioSession = sid;
  const WEBM = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01]);
  // With ffmpeg the chunks are real (a quiet tone per mic, the fake model's words carried in the file's title), so the
  // recording can be built and played; without it they are the bare stand-ins and the build says ffmpeg is missing.
  const haveFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
  const pitch = new Map<string, number>();
  const chunk = (text: string, mic: any, ms: number) => {
    if (!haveFfmpeg) return { data: Buffer.concat([WEBM, Buffer.from('FAKE:' + text)]), type: 'audio/webm' };
    const key = String(mic.id ?? mic.mic?.id);
    if (!pitch.has(key)) pitch.set(key, 220 * (1 + pitch.size * 0.5));
    const f = path.join(DATA, `.demo-chunk-${pitch.size}-${ms}-${Math.abs([...text].reduce((a, c) => (a * 31 + c.charCodeAt(0)) | 0, 7))}.webm`);
    const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${pitch.get(key)}:duration=${ms / 1000}`, '-af', 'volume=0.15', '-c:a', 'libopus', '-b:a', '24k', '-metadata', `title=FAKE:${text} ;;END`, f]);
    if (r.status !== 0) return { data: Buffer.concat([WEBM, Buffer.from('FAKE:' + text)]), type: 'audio/webm' };
    const data = fs.readFileSync(f);
    fs.rmSync(f, { force: true });
    return { data, type: 'audio/webm' };
  };
  const up = (mic: any, token: string, seq: number, start: number, end: number, level: number, text: string) =>
    call('POST', `${W}/audio/sessions/${sid}/chunks?mic=${mic.id ?? mic.mic?.id}&seq=${seq}&start=${start}&end=${end}&level=${level}`, token, undefined, chunk(text, mic, end - start));
  // The table mic and Tomas's phone both hear Tomas: one merged line.
  await up(table, gm, 0, 0, 5000, 0.4, 'We should ask the harbour council about the lighthouse.');
  await up(tomMic, tom.token, 0, 0, 5000, 0.9, 'We should ask the harbour council about the lighthouse.');
  await up(table, gm, 1, 5000, 10000, 0.6, 'The ferry costs two silver. The lantern hums near water.');
  // A GM aside on the headset: the table mic hears it too, but it stays GM-only.
  await call('POST', `${W}/audio/sessions/${sid}/holds`, gm, { micId: headset.id ?? headset.mic?.id, kind: 'aside', start: 10000, end: 15000 });
  await up(headset, gm, 0, 10000, 15000, 0.9, 'Remember Velmira owns three of the captains.');
  await up(table, gm, 2, 10000, 15000, 0.3, 'Remember Velmira owns three of the captains.');
  await up(table, gm, 3, 16000, 21000, 0.6, 'Jessamine casts Fireball at the smugglers on the pier.');
  await new Promise((r) => setTimeout(r, 2500));
});

// Sound: library, music by mood, an ambience scene, a pad, players' switches, a voice preset.
await step('sound board and read-aloud', async () => {
  await call('POST', `${W}/sound/rescan`, gm, {});
  await call('POST', `${W}/sound/scenes`, gm, { name: 'Stormy night at the tavern', layers: [{ kind: 'rain', volume: 0.4 }, { kind: 'tavern', volume: 0.7 }, { kind: 'hearth', volume: 0.3 }] }).catch(() => null);
  await call('POST', `${W}/sound/music/mood`, gm, { x: 0.8, y: 0.2, area: 'village' }).catch(() => null);
  await call('PUT', `${W}/sound/me/switches`, tom.token, { deviceId: 'demo-tom-phone', music: true, ambience: true, sfx: false }).catch(() => null);
  await call('POST', `${W}/voice/presets`, gm, { name: 'Narrator', voice: 'af_heart', speed: 1, effect: 'none', target: 'table' });
  await call('POST', `${W}/voice/presets`, gm, { name: 'Old sailor', voice: 'am_michael', speed: 0.9, effect: 'radio', target: 'both' });
});

// Minerva is switched on before the session log is published, so publishing files the session and drafts its review.
await step('Minerva: on, a first arc', async () => {
  await call('POST', `${W}/minerva/enable`, gm, {});
  await call('POST', `${W}/minerva/arcs`, gm, { title: 'The Dark Lighthouse' });
});

// Second-round features, if they are present.
await step('session log: draft, date, publish', async () => {
  await call('POST', `${W}/audio/sessions/${audioSession}/stop`, gm, {});
  const d = await call('POST', `${W}/sessionlog/drafts`, gm, { audioSessionId: audioSession, title: 'Session 21: The dark lighthouse' });
  const did = d.id ?? d.draft?.id;
  await call('POST', `${W}/sessionlog/drafts/${did}/date`, gm, { accept: true, minutes: 2 * 1440, reason: 'Two days on the coast road' }).catch(() => null);
  await call('POST', `${W}/sessionlog/drafts/${did}/publish`, gm, {});
  // A second draft stays unpublished, so the GM sees a review in progress.
  await call('POST', `${W}/sessionlog/drafts`, gm, { audioSessionId: audioSession, title: 'Session 22 (draft)' });
});
await step('Minerva: status, hooks, codex, a mystery, journals and goals', async () => {
  const M = `${W}/minerva`;
  const put = (rel: string, body: string, extra: Record<string, unknown> = {}) => call('PUT', `${M}/page`, gm, { rel, body, ...extra });
  // Two earlier sessions in the same arc, so a recurring face is worth a page.
  const arc = (await call('GET', M, gm)).arc.slug as string;
  for (const [n, extra] of [[19, 'The party took the Greywater Ferry.'], [20, 'The party reached the harbour at dusk.']] as const) {
    await put(`chronicle/arcs/${arc}/sessions/session-${n}.md`, `# Session ${n}\n\n## Recap\n- ${extra}\n\n## People met\n- Mara Quill: the ferrywoman, who knows every crossing\n`, { level: 'party' });
  }
  await put('gm/state/Campaign Status.md', `# Campaign Status

## Now
The party is in Saltmarsh, two days after the coast road. The lighthouse has been dark for a month and the harbour council is nervous.

## Active threads
- [on] [[The darkened lamp]]: who paid the keeper to put the light out
- [simmering] [[Velmira's payroll]]: three captains owe her
- [sleeping] [[The drowned bell]]: heard once, in the fog

## NPC agendas
- Odo Fennick: wants the party out of the ledger room before the council meets
- Old Hennet: wants his lamp lit again, and is afraid to say why

## What changed last session
- The party learned the lamp was darkened on purpose.

## Next session
- Strong start: the council bell rings at the new moon.
- Drop the second ledger page if they search the cellar.

## Open questions
- Does Jessamine's past with the keeper come up before the new moon?
`);
  await put('gm/hooks/The darkened lamp.md', '# The darkened lamp\nSomeone paid the keeper to put the light out. Aimed at Jessamine.\n', { heat: 'on' });
  await put("gm/hooks/Velmira's payroll.md", "# Velmira's payroll\nThree of the seven captains answer to the smuggler queen.\n", { heat: 'simmering' });
  await put('gm/hooks/The drowned bell.md', '# The drowned bell\nA bell heard under the water at the new moon.\n', { heat: 'sleeping' });
  await call('POST', `${M}/codex`, gm, { name: 'Odo Fennick', kind: 'npc', section: 'appearances', text: 'Gave the party directions to the lighthouse.', session: 20 });
  await call('POST', `${M}/codex`, gm, { name: 'Odo Fennick', section: 'secret', text: 'He is paid by Velmira every new moon to read the council ledger.' });
  await call('POST', `${M}/codex`, gm, { name: 'Old Hennet', kind: 'npc', section: 'appearances', text: 'Kept the lighthouse lamp for thirty years.', session: 21 });
  const mystery = await call('POST', `${M}/revelations`, gm, { title: 'Who darkened the lighthouse?', conclusion: 'Old Hennet, under threat from Velmira, who wants the harbour blind at the new moon.', clues: ['A ledger page in the cellar lists the darkened nights', 'The keeper washed oil from his hands before dawn', 'A smuggler boat moored near the rocks on every dark night'] });
  await call('POST', `${M}/revelations/mark`, gm, { mystery: mystery.slug, clue: 1, player: 'Jessamine', session: 21 });
  await call('POST', `${M}/revelations/mark`, gm, { mystery: mystery.slug, clue: 2, player: 'Tomas', session: 21 });
  await call('POST', `${M}/revelations/mark`, gm, { mystery: mystery.slug, clue: 2, player: 'Jessamine', session: 21 });
  await call('POST', `${M}/revelations/mark`, gm, { mystery: mystery.slug, player: 'Anselm', kind: 'theory', text: 'The keeper is being blackmailed' });
  await call('POST', `${M}/goal`, gm, { player: 'Jessamine', goal: 'Find out why the keeper lied', heat: 'on', text: 'He taught her to swim as a child.' });
  await call('POST', `${M}/goal`, gm, { player: 'Tomas', goal: 'Take the old sword to a smith', heat: 'ongoing' });
  await call('POST', `${M}/goal`, gm, { player: 'Anselm', goal: 'Repay the debt to the ferry guild', heat: 'simmering' });
  await put(`players/${jess.id}/journal/session-21.md`, '# Session 21\n\n## Notes\n- The keeper would not look me in the eye. He knew my name before I gave it.\n- Odo Fennick wanted us out of the ledger room. Why?\n');
  await put(`players/${jess.id}/bonds.md`, '# Bonds\n\n- Old Hennet, who taught me to swim\n- Mara Quill, the ferrywoman\n');
  await put(`players/${tom.id}/journal/session-21.md`, '# Session 21\n\n## Notes\n- The sword hummed again on the quay. Goblins, or something worse.\n');
  await put(`players/${jess.id}/shared.md`, '# Shared with the party\n\n## Shared\n- Jessamine grew up on this coast and knows the lighthouse keeper.\n');
  // A player's own write waits for the GM.
  await call('POST', `${M}/me/journal`, jess.token, { text: 'Ask Mara Quill who she ferried at night during the dark weeks.' });
  await call('POST', `${M}/me/share`, tom.token, { text: 'My sword hums when goblins are near.' });
  // The published session was filed in the background: wait for its review to be drafted.
  for (let i = 0; i < 100; i++) { const r = await call('GET', `${M}/review`, gm); if (r.drafts.some((d: any) => d.review.startsWith('session-'))) break; await new Promise((r) => setTimeout(r, 100)); }
});
await step('GM agent chat', async () => {
  const c = await call('POST', `${W}/agent/chats`, gm, { title: 'Prep' });
  await call('POST', `${W}/agent/chats/${c.id ?? c.chat?.id}/messages`, gm, { text: 'Summarise Saltmarsh for me.' });
});

// ---- newer features --------------------------------------------------------

await step('pages with broker and classified callouts', async () => {
  ids.harbourbook = await page('Places/Harbour Ledger', 'party', `---
knowledge: local
---
# Harbour Ledger
The council clerk keeps a ledger of every cargo that crosses the quay.

> [!broker] Broker
> Ask the clerk after dark: three cargoes a month are never written down. A captain can be paid to remember.

> [!classified] Classified
> Velmira's own ships are the unlisted cargoes. Not even the Information broker may say so until the GM decides.
`);
  ids.broker = await page('Places/Dockside Rumours', 'broker', `# Dockside Rumours
Sailors on the quay talk about a ship that never docks and a blue light under the bay. The broker knows who to ask, and for how many silver.
`);
});

await step('people, a request and a message thread', async () => {
  await call('POST', `${W}/people`, gm, { name: 'Odo Fennick', role: 'Harbour clerk', kind: 'neutral', attitude: 'Nervous', met: 'Session 21', visibility: 'party', pageId: ids.council });
  await call('POST', `${W}/people`, gm, { name: 'Captain Brask', role: 'Harbour council', kind: 'rival', attitude: 'Suspicious', met: 'Session 21', visibility: 'party' });
  await call('POST', `${W}/people`, gm, { name: 'Old Hennet', role: 'Lighthouse keeper', kind: 'ally', attitude: 'Chatty after a pint', visibility: 'party' });
  await call('POST', `${W}/people`, gm, { name: 'Velmira', role: 'Smuggler queen', kind: 'rival', visibility: 'gm' });
  await call('POST', `${W}/requests`, jess.token, { kind: 'question', title: 'Can I recall the keeper from my past?', body: 'Jessamine grew up on this coast. Would she know Old Hennet?' });
  const t = await call('POST', `${W}/messages`, tom.token, { members: [gmAcc.account.id], title: 'A question about the lighthouse' });
  await call('POST', `${W}/messages/${t.id}`, tom.token, { body: 'Can my character slip away to the dark lighthouse tonight?' });
});

await step('stage: a card shown, one staged', async () => {
  const shown = await call('POST', `${W}/stage/cards`, gm, { kind: 'text', title: 'The lighthouse', text: 'A tall white tower on the headland. Its lamp has been dark for a month.', caption: 'Saltmarsh, dusk', show: true });
  await call('POST', `${W}/stage/cards`, gm, { kind: 'text', title: 'A note under the door', text: 'Come to the Salty Dog at midnight. Tell no one. - a friend', caption: 'For later' });
  await call('POST', `${W}/stage/cards`, gm, { kind: 'place', ref: ids.saltmarsh, title: 'Saltmarsh' });
  return shown;
});

await step('session chat and party chat', async () => {
  await call('POST', `${W}/sessionchat/sessions/start`, gm, { title: 'Session 23' }).catch(() => null);
  await call('POST', `${W}/sessionchat/chat/table`, gm, { body: 'Welcome back. Last time you reached the harbour; tonight the lighthouse.' });
  await call('POST', `${W}/sessionchat/chat/table`, jess.token, { body: 'We take the ferry first, right?' });
  await call('POST', `${W}/sessionchat/chat/party`, tom.token, { body: 'Keep your voices down, the clerk is listening.' });
  await call('POST', `${W}/sessionchat/chat/party`, ana.token, { body: 'I have the rope. Who has the lantern?' });
});

await step('a trade offer between players', async () => {
  const inv = await call('GET', `${W}/inventory`, tom.token);
  const list = Array.isArray(inv) ? inv : inv.items ?? [];
  const potion = list.find((i: any) => /potion/i.test(i.name));
  await call('POST', `${W}/sessionchat/trades`, tom.token, { to: jess.id, offerItemId: potion?.id, offerQty: 1, wantItem: 'Arrows', wantQty: 5, note: 'A potion for five arrows?' });
});

await step('WorldLore workspace (library) and a broker-level page', async () => {
  await call('PUT', `${W}/worldlore/config`, gm, { kind: 'library', root: 'WorldLore', defaultLevel: 'broker' });
  await call('POST', `${W}/worldlore/pages`, gm, { path: 'Saltmarsh/The Lantern Hall', title: 'The Lantern Hall', markdown: '# The Lantern Hall\nWhere the harbour council meets each new moon. Rumour says the cellar connects to the smugglers\' tunnels.\n', level: 'broker', by: 'the GM' });
  await call('POST', `${W}/worldlore/pages`, gm, { path: 'Saltmarsh/Council secrets', title: 'Council secrets', markdown: '# Council secrets\nWho owes Velmira what. GM only.\n', level: 'gm', by: 'the GM' });
});

await step('Sculpting history', async () => {
  await call('POST', `${W}/sculpt/run`, gm, { template: 'NPC for quick RP', values: { name: 'Odo Fennick', role: 'harbour clerk' } });
  await call('POST', `${W}/sculpt/run`, gm, { template: 'Tavern', values: { name: 'The Salty Dog' } });
});

await step('handwriting: the Game Master\'s notebook (some lines shown to players) and a player\'s own diary', async () => {
  // Oracle reads pictures: give the vision job a model the fake server says can see.
  if (providerId) await call('PUT', '/api/admin/models', admin, { jobs: { vision: { providerId, model: 'fake-vision', enabled: true } } });
  await call('PUT', `${W}/mods/handwriting-intake/enabled`, gm, { on: true });
  const { makePdf } = await import('../src/features/handwriting/pdf.ts');
  const notebook = makePdf([
    { text: 'Session 23, the harbour\nMet Odo Fennick at the quay\nThe lighthouse went dark a month ago\n(a tower on a cliff, an arrow to a cave)\nVelmira pays the clerk ...' },
    { text: 'Loot\n- 40 gp from the crates\n- a brass key with a gull\nCaptain Brask wants a word\nAsk Old Hennet about the blue light' },
  ], { font: 'Times-Italic' });
  const raw = (data: Uint8Array) => ({ data, type: 'application/octet-stream' });
  const doc = await call('POST', `${W}/handwriting/docs?name=${encodeURIComponent('Session 23 notebook.pdf')}&wait=1`, gm, undefined, raw(notebook));
  // Without pdftoppm (or a vision model) the pages wait with a notice: nothing to show or save yet.
  if (doc.status === 'review' || doc.status === 'done') {
    await call('PUT', `${W}/handwriting/docs/${doc.id}/pages/1`, gm, { visible: [0, 1, 2] });
    await call('POST', `${W}/handwriting/docs/${doc.id}/save`, gm);
  } else console.log(`    handwriting pages are ${doc.status}: ${doc.error ?? 'not read'}`);
  const diary = makePdf([{ text: 'Things to remember\nThe ferry leaves at dawn\nJessamine owes Tomas 5 sp\nThe password is salt and ...' }], { font: 'Times-Italic' });
  await call('POST', `${W}/handwriting/docs?name=${encodeURIComponent('My diary.pdf')}&wait=1`, jess.token, undefined, raw(diary));
});

await step('Tavern games: the house rule, regulars and two tables', async () => {
  await call('PUT', `${W}/mods/tavern-games/enabled`, gm, { on: true });
  await call('POST', `${W}/tavern/npcs`, gm, { name: 'Brann Duskwind', blurb: 'A dwarf caravan guard who never leaves the corner table.', tier: 'merchant', purse: '80 gp', temperament: 'cheat', sleight: 5, tell: 'keeps glancing at their sleeve between rolls' });
  await call('POST', `${W}/tavern/npcs/generate`, gm, { count: 5 });
  await call('POST', `${W}/tavern/tables?wait=1`, gm, { game: 'dragons-hoard', name: 'The Salty Dog', players: [jess.id, ana.id], fill: 3, onScreen: true, start: true, pace: 0, changes: { buyInCp: 200 } });
  await call('POST', `${W}/tavern/tables`, gm, { game: 'kings-gambit', name: 'The back room', fill: 4, open: true, changes: { buyInCp: 300 } });
});

console.log(`
Alexandria demo is running: ${base}

  Gateway admin   ${base}/admin/login   admin / ${PASS.admin}
  Game Master  ${base}/login         gm / ${PASS.gm}
  Players         ${base}/login         jess, tom, ana / ${PASS.player}

Fake models: ${m} as one Argos provider (chat, audit, audio, voice, embeddings, rerank)
Data folder: ${DATA}
Press Ctrl+C to stop.`);
process.on('SIGINT', () => { void models.close?.(); process.exit(0); });
