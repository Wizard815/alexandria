// A real table, three mics: the GM's computer and two players, each transcribing its own mic on its own processor
// with the real speech model, while one conversation (with two people talking at once near the end) plays into all
// three. Each mic hears its own speaker loud and the others quietly, as in one room. Afterwards it scores the GM's
// and a player's transcript against the script: words right, names right, lines twice, lines missing.
//
// Not in CI: it downloads the real model and, with a gateway, calls real models. Run from web/ after npm run build:
//   TABLE_REAL=1 TABLE_WAVS=<dir with gm.wav p1.wav p2.wav script.json> \
//     [TABLE_AUDIO_URL=http://127.0.0.1:8890/v1] [TABLE_CHAT_URL=https://openrouter.ai/api/v1 TABLE_CHAT_MODEL=tencent/hy4-flash] \
//     NODE_USE_ENV_PROXY=1 node e2e/table-real.mjs
// With no TABLE_AUDIO_URL / TABLE_CHAT_URL the gateway has no speech or chat model at all (devices only).
// The audio URL is any OpenAI-style /audio/transcriptions server, such as whisper.cpp's whisper-server
// (--inference-path /v1/audio/transcriptions --convert).
import fs from 'node:fs';
import path from 'node:path';
import { chromium, root, startScript, tmpDir } from './lib.mjs';

if (process.env.TABLE_REAL !== '1') { console.log('table-real: skipped (set TABLE_REAL=1)'); process.exit(0); }
const WAVS = path.resolve(process.env.TABLE_WAVS || '');
const script = JSON.parse(fs.readFileSync(path.join(WAVS, 'script.json'), 'utf8'));
const PORT = Number(process.env.TABLE_PORT || 8883);
const base = `http://127.0.0.1:${PORT}`;
const OUT = process.env.TABLE_OUT || tmpDir('table-real');
fs.mkdirSync(OUT, { recursive: true });
const AUDIO_URL = process.env.TABLE_AUDIO_URL || '';
const CHAT_URL = process.env.TABLE_CHAT_URL || '';
const CHAT_MODEL = process.env.TABLE_CHAT_MODEL || 'tencent/hy4-flash';
const NAMES = ['Anselm', 'Saltmarsh', 'Odda Brightwater', 'Thessaly Vane', 'Gloomwood', 'Aldermere', 'Kethra', 'Sea Ghost', 'Ulric', 'Whispering Crypt'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

process.env.ALX_RECORDINGS_BUILD_DELAY_MS = '0';
process.env.ALX_AUDIO_REFINE_DELAY_MS = '0';
process.env.ALX_AUDIO_FINAL_WAIT_MS = '4000';
process.env.ALX_AUDIO_TEXT_WAIT_MS = '15000';
const data = path.join(tmpDir('table'), 'data');
if (process.env.TABLE_STT_CACHE) { fs.mkdirSync(data, { recursive: true }); fs.symlinkSync(path.resolve(process.env.TABLE_STT_CACHE), path.join(data, 'stt-cache')); }
const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', data, '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const call = async (tok, method, p, body) => { const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; };
const tok = async (u, p) => (await call('', 'POST', '/api/auth/login', { username: u, password: p })).body.token;
const gmTok = await tok('gm', 'game master 123');
const tomTok = await tok('tom', 'player pass 123');
const WID = (await call(gmTok, 'GET', '/api/worlds')).body[0].id;
const A = `/api/worlds/${WID}`;

// ---- the gateway: real models, or none ----
const admin = (await call('', 'POST', '/api/admin-auth/login', { username: 'admin', password: 'library admin 123' })).body.token;
// Every job off first (the demo points them all at its fake models), then the real ones on.
const jobs = Object.fromEntries(['chat', 'audit', 'audio', 'voice', 'extra', 'rerank', 'gm', 'player', 'bible', 'helper', 'vision'].map((j) => [j, { enabled: false }]));
if (AUDIO_URL) {
  const p = (await call(admin, 'POST', '/api/admin/models/providers', { name: 'whisper.cpp', kind: 'openai-compatible', baseUrl: AUDIO_URL })).body.provider;
  jobs.audio = { providerId: p.id, model: 'base.en', enabled: true };
}
if (CHAT_URL) {
  const p = (await call(admin, 'POST', '/api/admin/models/providers', { name: 'Chat', kind: 'openai-compatible', baseUrl: CHAT_URL, apiKey: process.env.TABLE_CHAT_KEY || 'sk-or-v1-proxy' })).body.provider;
  jobs.chat = { providerId: p.id, model: CHAT_MODEL, enabled: true };
  jobs.gm = { providerId: p.id, model: CHAT_MODEL, enabled: true };
}
const set = await call(admin, 'PUT', '/api/admin/models', { jobs });
console.log(`gateway: speech ${AUDIO_URL ? 'whisper.cpp base.en' : 'none'}, chat ${CHAT_URL ? CHAT_MODEL : 'none'} (${set.status})`);
await call(gmTok, 'PATCH', `${A}/settings`, { speechToText: 'device' });
// TABLE_VOICES=1: voice profiles on; the GM (whose mic is the table's) and Anselm's player (ana, no device in the
// session) teach their voices first, from <gm|p3>-teach.wav; Jess and Tom are learned from their own mics.
const VOICES = process.env.TABLE_VOICES === '1';
if (VOICES) {
  await call(gmTok, 'PATCH', `${A}/settings`, { transcriptVoices: 'on' });
  await call(await tok('ana', 'player pass 123'), 'POST', `${A}/audio/consent`, { agree: true });
}

// ---- three browsers, one per computer; each mic plays its track from one shared start time ----
const tap = (file) => () => {
  // Replaces the mic with this computer's track, silent until window.__startAt(epoch ms).
  let made = null;
  const make = async () => {
    const ctx = new AudioContext({ sampleRate: 48000 });
    const buf = await ctx.decodeAudioData(await (await fetch('/__table/' + window.__TRACK)).arrayBuffer());
    const dest = ctx.createMediaStreamDestination();
    window.__startAt = (at) => { const src = ctx.createBufferSource(); src.buffer = buf; src.connect(dest); src.start(ctx.currentTime + Math.max(0, (at - (window.__realNow ?? Date.now)()) / 1000)); };
    return dest.stream;
  };
  navigator.mediaDevices.getUserMedia = async () => { made ??= make(); return (await made).clone(); };
};
const browsers = [];
// TABLE_SKEW=gm,jess,tom (ms): sets each computer's clock wrong by that much (Date and performance.timeOrigin),
// to check the clock sync puts every device's words back on the server's timeline.
const SKEW = (process.env.TABLE_SKEW || '').split(',').map(Number);
const skewClock = (ms) => {
  if (!ms) return;
  const real = Date.now.bind(Date);
  window.__realNow = real;
  Date.now = () => real() + ms;
  const origin = performance.timeOrigin + ms;
  Object.defineProperty(performance, 'timeOrigin', { get: () => origin });
};
async function computer(user, pass, track, choice = 'cpu', skew = 0) {
  const b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  browsers.push(b);
  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 }, permissions: ['microphone'] });
  await ctx.route('**/__table/*', (r) => r.fulfill({ body: fs.readFileSync(path.join(WAVS, path.basename(new URL(r.request().url()).pathname))), contentType: 'audio/wav' }));
  await ctx.addInitScript(skewClock, skew);
  await ctx.addInitScript((t) => { window.__TRACK = t; }, track);
  await ctx.addInitScript(tap());
  await ctx.addInitScript((c) => { localStorage.setItem('alx.audio.sttLocal', c); localStorage.setItem('alx.audio.liveWords', '0'); }, choice);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log(`  [${user}] page error: ${e.message}`));
  await page.goto(base + '/login');
  await page.getByLabel(/username/i).fill(user);
  await page.getByLabel(/password/i).fill(pass);
  await page.getByRole('button', { name: /sign in|log in/i }).click();
  await page.waitForURL(/\/w\/saltreach/, { timeout: 15000 });
  return page;
}
const report = { voices: VOICES, skew: SKEW.filter(Number.isFinite), run: AUDIO_URL || CHAT_URL ? 'gateway' : 'devices-only', gateway: { speech: !!AUDIO_URL, chat: CHAT_URL ? CHAT_MODEL : null } };
try {
  if (VOICES) for (const [user, pass, file, page] of [['gm', 'game master 123', 'gm-teach.wav', 'gm/audio'], ['ana', 'player pass 123', 'p3-teach.wav', 'audio']]) {
    const p = await computer(user, pass, file);
    await p.goto(`${base}/w/saltreach/${page}`);
    const t0 = Date.now();
    await p.getByRole('button', { name: /Teach my voice/ }).click();
    await p.waitForFunction(() => typeof window.__startAt === 'function', null, { timeout: 30000 });
    await p.evaluate(() => window.__startAt(Date.now()));
    await p.getByText(/Known from your reading/).waitFor({ timeout: 300000 });
    console.log(`  ${user}: taught a voice (${((Date.now() - t0) / 1000).toFixed(0)} s, model download included)`);
    await p.context().browser().close();
  }
  const gm = await computer('gm', 'game master 123', 'gm.wav', 'cpu', SKEW[0] || 0);
  const jess = await computer('jess', 'player pass 123', 'p1.wav', 'cpu', SKEW[1] || 0);
  const tom = await computer('tom', 'player pass 123', 'p2.wav', 'cpu', SKEW[2] || 0);
  for (const p of [jess, tom]) {
    await p.goto(`${base}/w/saltreach/audio`);
    const allow = p.getByRole('button', { name: 'Allow the microphone' });
    if (await allow.isVisible().catch(() => false)) await allow.click();
    await p.waitForFunction(() => [...document.querySelectorAll('select option')].some((o) => o.value), null, { timeout: 15000 });
    const sel = p.getByRole('combobox').first();
    await sel.selectOption(await sel.evaluate((s) => [...s.options].find((o) => o.value)?.value));
    const use = p.getByRole('switch', { name: 'Use my microphone' });
    if ((await use.getAttribute('aria-checked')) !== 'true') await use.click();
  }
  await gm.goto(`${base}/w/saltreach/gm/audio`);
  await gm.getByRole('button', { name: /allow the microphone|refresh the list/i }).click();
  const sw = gm.getByRole('switch', { name: /^Use /i }).first();
  await sw.waitFor({ timeout: 10000 });
  if ((await sw.getAttribute('aria-checked')) !== 'true') await sw.click();
  await gm.getByPlaceholder(/Session 12/).fill('Three at the table');
  await gm.getByRole('button', { name: /start recording/i }).click();
  await gm.getByRole('button', { name: /stop recording/i }).waitFor({ timeout: 15000 });
  const t0 = Date.now();
  for (const [who, p] of [['gm', gm], ['jess', jess], ['tom', tom]]) {
    await p.locator('.au-stt-note.on').waitFor({ timeout: 300000 });
    console.log(`  ${who}: transcribing on this computer (${((Date.now() - t0) / 1000).toFixed(0)} s after start)`);
  }
  const at = Date.now() + 3000;
  for (const p of [gm, jess, tom]) await p.evaluate((x) => window.__startAt(x), at);
  console.log(`  the conversation plays (${script.length.toFixed(0)} s)...`);
  await sleep(at - Date.now() + script.length * 1000 + 8000);
  const sid = (await call(gmTok, 'GET', `${A}/audio/status`)).body.session?.id;
  report.data = data;
  report.session = sid;
  const live = (await call(gmTok, 'GET', `${A}/audio/sessions/${sid}/lines`)).body.lines;
  const mics = (await call(gmTok, 'GET', `${A}/audio/mics`)).body;
  report.mics = mics.filter((m) => m.stt?.chunks && (m.stt.chunks.device || m.stt.chunks.server)).map((m) => ({ mic: m.label, owner: m.owner ?? 'gm', engine: m.stt.device ? `${m.stt.device.model} (${m.stt.device.backend}), rtf ${m.stt.device.rtf}` : null, chunks: m.stt.chunks }));
  await gm.screenshot({ path: path.join(OUT, 'gm-live.png'), fullPage: true });
  await gm.getByRole('button', { name: /stop recording/i }).click();
  await gm.getByRole('button', { name: /start recording/i }).waitFor({ timeout: 60000 });
  const end = Date.now() + 180000;
  let fin = null;
  while (Date.now() < end) { const s = (await call(gmTok, 'GET', `${A}/audio/recordings`)).body.sessions.find((x) => x.id === sid || x.name === 'Three at the table'); if (s?.final?.status === 'done' || s?.final?.status === 'failed') { fin = s.final; break; } await sleep(1000); }
  report.final = fin ? { status: fin.status, stats: fin.stats } : 'not done in 3 min';
  const gmLines = (await call(gmTok, 'GET', `${A}/audio/sessions/${sid}/lines`)).body.lines;
  const tomLines = (await call(tomTok, 'GET', `${A}/audio/sessions/${sid}/lines`)).body.lines;
  report.live = score(live);
  report.gmView = score(gmLines);
  report.playerView = score(tomLines);
  report.text = { live: live.map(fmt), gm: gmLines.map(fmt), player: tomLines.map(fmt) };
  // With a gateway speech model: the GM's "listen again with the server model" on Recordings, then the same scores.
  if (AUDIO_URL) {
    const t1 = Date.now();
    await call(gmTok, 'POST', `${A}/audio/sessions/${sid}/final`, { retranscribe: true });
    let f2 = null;
    while (Date.now() - t1 < 600000) { const f = (await call(gmTok, 'GET', `${A}/audio/sessions/${sid}/final`)).body?.final; if (f && f.status !== 'running' && f.stats?.retranscribed) { f2 = f; break; } await sleep(2000); }
    const again = (await call(gmTok, 'GET', `${A}/audio/sessions/${sid}/lines`)).body.lines;
    report.gatewayAgain = { status: f2?.status ?? 'not done', seconds: Math.round((Date.now() - t1) / 1000), ...score(again) };
    report.text.gatewayAgain = again.map(fmt);
  }
  await gm.goto(`${base}/w/saltreach/gm/recordings`);
  await gm.getByRole('button', { name: /Three at the table/ }).click().catch(() => {});
  await sleep(1500);
  await gm.screenshot({ path: path.join(OUT, 'gm-recordings.png'), fullPage: true });
} catch (e) {
  report.crashed = String(e?.stack ?? e);
} finally {
  for (const b of browsers) await b.close().catch(() => {});
  srv.kill();
}
fs.writeFileSync(path.join(OUT, `report-${report.run}.json`), JSON.stringify(report, null, 1));
console.log(JSON.stringify({ ...report, text: undefined }, null, 1));
console.log(`report: ${path.join(OUT, `report-${report.run}.json`)}`);

function fmt(l) { return `${(l.start / 1000).toFixed(1)}-${(l.end / 1000).toFixed(1)} [${l.speaker ?? l.mic ?? ''}${l.audience === 'gm' ? ', GM only' : ''}] ${l.text}`; }
function words(s) { return s.toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/).filter(Boolean); }
function dist(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
/** Each script line against the best stretch of the transcript; a script line found in two lines counts as twice. */
function score(lines) {
  const ls = lines.map((l) => ({ ...l, w: words(l.text) }));
  const all = ls.flatMap((l) => l.w);
  let err = 0, total = 0, missing = 0, twice = 0;
  const names = { hit: 0, of: 0 };
  for (const s of script.lines) {
    const t = words(s.text);
    total += t.length;
    let best = t.length;
    for (let i = 0; i < all.length; i++) for (let n = Math.max(1, t.length - 3); n <= t.length + 3 && i + n <= all.length; n++) best = Math.min(best, dist(t, all.slice(i, i + n)));
    err += best;
    if (best / t.length > 0.6) missing++;
    const homes = ls.filter((l) => l.w.length >= 3 && dist(t, l.w) / Math.max(t.length, l.w.length) < 0.5).length;
    if (homes > 1) twice++;
    for (const nm of NAMES.filter((x) => s.text.includes(x))) { names.of++; if (all.join(' ').includes(nm.toLowerCase())) names.hit++; }
  }
  const spoken = script.lines.reduce((n, s) => n + words(s.text).length, 0);
  return { lines: lines.length, wordErrors: `${Math.round((err / total) * 1000) / 10}%`, namesRight: `${names.hit}/${names.of}`, scriptLinesMissing: missing, scriptLinesTwice: twice, extraWords: all.length - spoken, gmOnlyLines: lines.filter((l) => l.audience === 'gm').length };
}
