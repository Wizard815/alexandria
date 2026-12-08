// The see-through transcript: the island as a ghost (clicks on its empty space reach the page), outlined words that
// pin their card under the still-streaming transcript, and the overlay page the desktop app shows over other programs.
// Run from web/: npm run build && node e2e/overlay.mjs   (OVERLAY_PORT, OVERLAY_SHOTS=<dir>)
import fs from 'node:fs';
import path from 'node:path';
import { chromium, root, startScript, tmpDir } from './lib.mjs';

const PORT = Number(process.env.OVERLAY_PORT || 8861);
const base = `http://127.0.0.1:${PORT}`;
const SHOTS = process.env.OVERLAY_SHOTS || '';
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const problems = [];
const check = (ok, msg) => { if (!ok) problems.push(msg); else console.log('  ok  ' + msg); return ok; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = tmpDir('overlay');
const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--models-port', String(PORT + 1), '--data', path.join(tmp, 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const api = async (method, p, token, body, raw) => {
  const r = await fetch(base + p, { method, headers: { ...(raw ? { 'Content-Type': 'audio/webm' } : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const browser = await chromium.launch();
try {
  const tok = (await api('POST', '/api/auth/login', null, { username: 'gm', password: 'game master 123' })).body.token;
  const world = (await api('GET', '/api/me', tok)).body.worlds.find((w) => w.slug === 'saltreach').id;
  const A = `/api/worlds/${world}/audio`;
  const sid = (await api('POST', `${A}/sessions`, tok, { name: 'Overlay test' })).body.id;
  const mic = (await api('POST', `${A}/mics`, tok, { deviceId: 'e2e-overlay', label: 'Table mic', mode: 'always' })).body.id;
  const say = async (seq, start, text) => {
    const bytes = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from('FAKE: ' + text)]);
    const r = await api('POST', `${A}/sessions/${sid}/chunks?mic=${mic}&seq=${seq}&start=${start}&end=${start + 5000}&level=0.5`, tok, undefined, bytes);
    check(r.status === 201, `chunk ${seq} stored (${r.status})`);
  };
  await say(0, 0, 'Everyone roll initiative, the ogre charges out of the fog.');
  await say(1, 6000, 'I cast fireball at the ogre and then I dodge.');

  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  await page.goto(base + '/login');
  await page.getByLabel(/username/i).fill('gm');
  await page.getByLabel(/password/i).fill('game master 123');
  await page.getByRole('button', { name: /sign in|log in/i }).click();
  await page.waitForURL('**/gm', { timeout: 15000 });
  // See-through island, open, bottom-right.
  await page.evaluate(() => localStorage.setItem('alx.island.prefs', JSON.stringify({ min: false, opacity: 10, corner: 'br', w: 380, h: 420 })));
  await page.reload();
  await page.waitForSelector('.au-island .au-bubble', { timeout: 30000 });
  check(await page.locator('.au-island.au-ghost').count() === 1, 'a see-through island is a ghost');
  const kw = page.locator('.au-island mark.au-kw').first();
  // The terms list loads after the lines: give it a moment.
  await kw.waitFor({ timeout: 8000 }).catch(() => {});
  if (check(await kw.count() === 1, 'a said term is outlined')) {
    const outline = await kw.evaluate((el) => getComputedStyle(el).outlineStyle);
    check(outline === 'solid', `outlined, not underlined (${outline})`);
    await kw.click();
    await page.waitForSelector('.au-spoken', { timeout: 5000 });
    check(/Picked/.test(await page.locator('.au-spoken').innerText()), 'a click pins its card under the transcript');
    check(await page.locator('.au-island .au-bubble').count() >= 2, 'the transcript stays in view beside the card');
  }
  // The empty space at the top of the island's body lets the click through to what is under it.
  const box = await page.locator('.au-island .au-body').boundingBox();
  const hit = await page.evaluate(([x, y]) => { const el = document.elementFromPoint(x, y); return el?.closest('.au-island') ? 'island' : 'page'; }, [box.x + box.width - 12, box.y + 8]);
  check(hit === 'page', `a click on empty island space reaches the page (${hit})`);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, '1-ghost-island-picked-card.png') });
  await say(2, 12000, 'The ogre stumbles back toward the docks.');
  await sleep(1500);
  check(await page.locator('.au-island .au-spoken').count() === 1, 'the pinned card stays while new lines stream in');
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, '2-still-streaming.png') });

  // The overlay page for the desktop app: nothing but bubbles and cards has a background.
  await page.goto(`${base}/w/saltreach/transcript-window`);
  await page.waitForSelector('.au-overlay .au-bubble', { timeout: 15000 });
  const bg = await page.evaluate(() => [document.documentElement, document.body, document.querySelector('.au-overlay')].map((el) => getComputedStyle(el).backgroundColor));
  check(bg.every((c) => c === 'rgba(0, 0, 0, 0)' || c === 'transparent'), `the overlay page is see-through (${bg.join(', ')})`);
  check(await page.locator('.au-island').count() === 0, 'the overlay page has no island of its own');
  await page.setViewportSize({ width: 380, height: 520 });
  const ow = page.locator('.au-overlay mark.au-kw').first();
  if (await ow.count()) { await ow.click(); await page.waitForSelector('.au-overlay .au-spoken', { timeout: 5000 }); }
  if (SHOTS) {
    // Over a busy picture, as the overlay sits over another program.
    await page.evaluate(() => { document.documentElement.style.setProperty('background', 'repeating-linear-gradient(45deg,#2b4a6f 0 40px,#6f4a2b 40px 80px)', 'important'); });
    await page.screenshot({ path: path.join(SHOTS, '3-overlay-window-over-another-app.png') });
  }
  await ctx.close();
} finally {
  await browser.close();
  srv.kill();
}
if (problems.length) { console.log('PROBLEMS:\n' + problems.map((p) => ' - ' + p).join('\n')); process.exit(1); }
console.log('overlay e2e: all good');
