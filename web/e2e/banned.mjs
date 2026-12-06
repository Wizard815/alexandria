// The banned list: the GM revokes a line a player's mic picked up, asks for words to ban, keeps Minerva's suggestion
// (the demo has no chat model, so the GM-only name in the line is suggested), and players never read it again.
// Run from web/: npm run build && node e2e/banned.mjs   (BANNED_PORT, BANNED_SHOTS=<dir>)
import fs from 'node:fs';
import path from 'node:path';
import { chromium, root, startScript, tmpDir } from './lib.mjs';

const PORT = Number(process.env.BANNED_PORT || 8871);
const base = `http://127.0.0.1:${PORT}`;
const SHOTS = process.env.BANNED_SHOTS || '';
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const problems = [];
const check = (ok, msg) => { if (!ok) problems.push(msg); else console.log('  ok  ' + msg); return ok; };
const tmp = tmpDir('banned');
const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--models-port', String(PORT + 1), '--data', path.join(tmp, 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const api = async (method, p, token, body, raw) => {
  const r = await fetch(base + p, { method, headers: { ...(raw ? { 'Content-Type': 'audio/webm' } : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const browser = await chromium.launch();
try {
  const gm = (await api('POST', '/api/auth/login', null, { username: 'gm', password: 'game master 123' })).body.token;
  const jess = (await api('POST', '/api/auth/login', null, { username: 'jess', password: 'player pass 123' })).body.token;
  const world = (await api('GET', '/api/me', gm)).body.worlds.find((w) => w.slug === 'saltreach').id;
  const A = `/api/worlds/${world}/audio`;
  // A GM-only page whose name will slip out at the table.
  await api('PUT', `/api/worlds/${world}/library/pages`, gm, { path: 'gm/Lady Corvina.md', visibility: 'gm', markdown: '# Lady Corvina\nShe poisoned the mayor.\n' });
  await api('POST', `${A}/consent`, jess, { agree: true });
  const sid = (await api('POST', `${A}/sessions`, gm, { name: 'Banned test' })).body.id;
  const mic = (await api('POST', `${A}/mics`, gm, { deviceId: 'e2e-ban-a', label: 'Table mic', mode: 'always', playersTranscript: true })).body.id;
  const mic2 = (await api('POST', `${A}/mics`, jess, { deviceId: 'e2e-ban-b', label: 'Jess phone', mode: 'always' })).body.id;
  const say = async (m, token, seq, start, text) => {
    const bytes = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from('FAKE: ' + text)]);
    const r = await api('POST', `${A}/sessions/${sid}/chunks?mic=${m}&seq=${seq}&start=${start}&end=${start + 5000}&level=0.5`, token, undefined, bytes);
    check(r.status === 201, `chunk ${seq} stored (${r.status})`);
  };
  // Two mics heard it, so it really was said: the rules let players read it.
  await say(mic, gm, 0, 0, 'Wait, so Lady Corvina poisoned the mayor?');
  await say(mic2, jess, 0, 0, 'Wait, so Lady Corvina poisoned the mayor?');
  await say(mic, gm, 1, 8000, 'We should rest at the inn tonight.');
  const playerSees = async () => JSON.stringify((await api('GET', `${A}/sessions/${sid}/lines`, jess)).body.lines);
  const gmHas = async (re) => { for (let i = 0; i < 60; i++) { if (re.test(JSON.stringify((await api('GET', `${A}/sessions/${sid}/lines`, gm)).body.lines))) return true; await new Promise((r) => setTimeout(r, 250)); } return false; };
  check(await gmHas(/Corvina[^"]*mayor/) && await gmHas(/rest at the inn/), 'the lines reach the transcript');
  check(/Corvina/.test(await playerSees()), 'before: the player can read the slip');

  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  await page.goto(base + '/login');
  await page.getByLabel(/username/i).fill('gm');
  await page.getByLabel(/password/i).fill('game master 123');
  await page.getByRole('button', { name: /sign in|log in/i }).click();
  await page.waitForURL('**/gm', { timeout: 15000 });
  await page.evaluate(() => localStorage.setItem('alx.island.prefs', JSON.stringify({ min: false, opacity: 100, corner: 'br', w: 420, h: 480 })));
  await page.reload();
  const line = page.locator('.au-island .au-bubble', { hasText: 'Corvina' }).first();
  await line.waitFor({ timeout: 15000 });
  await line.getByRole('button', { name: 'Revoke' }).click();
  await line.getByTestId('au-ban-words').waitFor({ timeout: 5000 });
  check(!/Corvina/.test(await playerSees()), 'Revoke takes the line back from the players at once');
  await line.getByTestId('au-ban-words').click();
  const sug = line.getByTestId('au-ban-suggestion').first();
  await sug.waitFor({ timeout: 10000 });
  const val = await sug.locator('input').inputValue();
  check(/corvina/i.test(val), `Minerva's suggestion is the secret, not the whole line ("${val}")`);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, '1-revoked-line.png') });
  await sug.getByRole('button', { name: 'Ban it' }).click();
  await page.waitForFunction(() => ![...document.querySelectorAll('[data-testid="au-ban-suggestion"]')].length, null, { timeout: 5000 });
  const list = (await api('GET', `${A}/banned`, gm)).body.banned;
  check(list.some((b) => b.status === 'on' && /corvina/i.test(b.text)), 'the word is on the banned list');
  // Said again later, by two mics: players never read it.
  await say(mic, gm, 2, 20000, 'Lady Corvina is coming to the inn.');
  await say(mic2, jess, 1, 20000, 'Lady Corvina is coming to the inn.');
  check(await gmHas(/coming to the inn/), 'the new line reaches the GM');
  const after = await playerSees();
  check(!/Corvina/.test(after) && /rest at the inn/.test(after), 'said again, it never reaches the players; other lines do');
  // The GM's audio page lists it.
  await page.goto(`${base}/w/saltreach/gm/audio`);
  const card = page.getByTestId('au-banned');
  await card.waitFor({ timeout: 20000 });
  await card.getByText(/Corvina/).first().waitFor({ timeout: 10000 }).catch(() => null);
  check(/Corvina/.test(await card.innerText()), 'the GM audio page shows the banned list');
  if (SHOTS) await card.screenshot({ path: path.join(SHOTS, '2-banned-list.png') });
  check((await api('GET', `${A}/banned`, jess)).status === 403, 'players cannot read the banned list');
} catch (e) {
  problems.push(`stopped: ${String(e?.message ?? e).split('\n')[0]}`);
} finally {
  await browser.close();
  srv.kill();
}
if (problems.length) { console.log(`banned e2e: ${problems.length} problem(s)`); for (const p of problems) console.log('- ' + p); process.exit(1); }
console.log('banned e2e: all good');
