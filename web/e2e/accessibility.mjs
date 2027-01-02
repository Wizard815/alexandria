// End-to-end test of the Accessibility and focus kit: a player picks a look and it is on every page, at once after a
// reload, and gone when put back; text stays readable in every palette (measured on real pages); the focus view on a
// phone shows the turn, HP and rolls; asking for more time reaches the GM and the countdown; nobody else is changed.
// Run from web/: npm run build && node e2e/accessibility.mjs   (A11Y_PORT, default 19871). A11Y_SHOTS=<dir> saves pictures.
import fs from 'node:fs';
import path from 'node:path';
import { AUDIT, chromium, quiet, root, signIn, startScript, tmpDir } from './lib.mjs';

const PORT = Number(process.env.A11Y_PORT || 19871);
const SHOTS = process.env.A11Y_SHOTS || '';
const base = `http://127.0.0.1:${PORT}`;
const W = `${base}/w/saltreach`;
const A = '/api/worlds/saltreach';
const problems = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok' : 'NOT OK'}  ${msg}`); if (!ok) problems.push(msg); return ok; };
const shot = async (page, name, fullPage = false) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage }); } };
const api = async (method, url, token, body) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${method} ${url} -> ${r.status} ${JSON.stringify(j)}`);
  return j;
};
const login = async (u, p) => api('POST', '/api/auth/login', undefined, { username: u, password: p });
const closeQuick = async (page) => { const c = page.locator('.modal[role=dialog]').getByRole('button', { name: 'Close' }); if (await c.first().waitFor({ timeout: 250 }).then(() => true, () => false)) await c.first().click(); };

/** Text on screen whose contrast with what is behind it is under `min` (large text: 3). Skips text over pictures and what is switched off. */
const CONTRAST = (min) => {
  const cv = document.createElement('canvas'); cv.width = cv.height = 1;
  const g = cv.getContext('2d', { willReadFrequently: true });
  const rgba = (c) => { g.clearRect(0, 0, 1, 1); g.fillStyle = c; g.fillRect(0, 0, 1, 1); const d = g.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const over = (a, b) => [0, 1, 2].map((i) => a[i] * a[3] + b[i] * (1 - a[3])).concat(1);
  const lum = (c) => { const [r, gr, b] = c.slice(0, 3).map((x) => { x /= 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * gr + 0.0722 * b; };
  const bad = new Map();
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const e = n.parentElement;
    if (!n.nodeValue.trim() || !e || e.closest('svg, .sr-only, [aria-hidden=true], :disabled, [aria-disabled=true], option, script, style')) continue;
    const r = e.getBoundingClientRect(), s = getComputedStyle(e);
    if (!r.width || !r.height || s.visibility === 'hidden' || s.display === 'none') continue;
    const back = []; let skip = false, fade = 1;
    for (let p = e; p; p = p.parentElement) {
      const ps = getComputedStyle(p);
      fade *= Number(ps.opacity);
      if (ps.backgroundImage !== 'none') { skip = true; break; }
      const c = rgba(ps.backgroundColor);
      if (c[3] > 0) back.push(c);
      if (c[3] === 1) break;
    }
    if (skip || fade === 0) continue;
    const bg = back.reverse().reduce((acc, c) => over(c, acc), [255, 255, 255, 1]);
    const f = rgba(s.color); f[3] *= fade;
    const fg = over(f, bg);
    const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
    const ratio = (a + 0.05) / (b + 0.05);
    const big = parseFloat(s.fontSize) >= 24 || (parseFloat(s.fontSize) >= 18.6 && Number(s.fontWeight) >= 700);
    if (ratio < (big ? 3 : min) - 0.05) { const k = `${e.tagName.toLowerCase()}.${String(e.className).split(' ').slice(0, 2).join('.')} "${n.nodeValue.trim().slice(0, 20)}" ${ratio.toFixed(1)}`; bad.set(k.replace(/"[^"]*"/, ''), k); }
  }
  return [...bad.values()];
};

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('a11y'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const browser = await chromium.launch();
try {
  const gm = (await login('gm', 'game master 123')).token;
  const jl = await login('jess', 'player pass 123'), jess = jl.token, jessId = jl.account.id;
  for (const q of await api('GET', `${A}/quick-events`, gm)) if (q.status === 'open') await api('POST', `${A}/quick-events/${q.id}/cancel`, gm);

  const { page, ctx } = await signIn(browser, base, 'jess', 'player pass 123', { width: 390, height: 844 }, true);
  for (const p of [page]) { p.on('pageerror', (e) => problems.push(`page error: ${e.message}`)); p.on('console', (m) => { if (m.type() === 'error' && !quiet(m.text())) problems.push(`console: ${m.text()}`); }); }

  // Nothing picked: no trace of the addon on the page.
  await page.goto(`${W}/accessibility`);
  await page.getByTestId('a11y-font').waitFor();
  const trace = () => page.evaluate(() => ({ attrs: Object.keys(document.documentElement.dataset).filter((k) => /^a11y|^still/.test(k)), style: !!document.getElementById('alx-a11y-colours'), font: getComputedStyle(document.querySelector('.t-fantasy')).fontFamily, bg: getComputedStyle(document.querySelector('.t-fantasy')).backgroundColor }));
  const plain = await trace();
  check(!plain.attrs.length && !plain.style, 'with everything off the page is untouched');
  await shot(page, '1-phone-settings');

  // Pick a look; it is there on another page right after a reload, before the server could answer.
  await page.getByTestId('a11y-font').selectOption('dyslexic');
  await page.getByTestId('a11y-contrast').selectOption('dark');
  await page.getByRole('switch', { name: 'Stop movement' }).click();
  await page.waitForFunction(() => document.documentElement.dataset.still === 'on');
  await page.waitForTimeout(400);
  const saved = (await api('GET', `${A}/accessibility`, jess)).prefs;
  check(saved.font === 'dyslexic' && saved.contrast === 'dark' && saved.still === true, 'the choices are saved on the account');
  await page.goto(`${W}/library`);
  await page.waitForSelector('main');
  const t2 = await trace();
  check(/OpenDyslexic/.test(t2.font) && t2.bg === 'rgb(0, 0, 0)', `another page opens in the chosen look (${t2.font.slice(0, 20)}, ${t2.bg})`);
  check(await page.evaluate(async () => { await document.fonts.ready; return [...document.fonts].some((f) => /OpenDyslexic/.test(f.family) && f.status === 'loaded'); }), 'the font file loads from the app itself');
  check((await api('GET', `${A}/accessibility`, gm)).prefs.font === 'off', 'the GM’s own look is not changed');

  // Readable on real pages in every palette, on a phone, with no sideways scroll.
  const put = async (body) => { await api('PUT', `${A}/accessibility/mine`, jess, { font: 'off', spacing: 'off', contrast: 'off', colours: 'off', marks: false, targets: false, outlines: false, hand: 'off', still: true, ...body }); };
  for (const [name, look, min] of [['on black', { contrast: 'dark' }, 7], ['on white', { contrast: 'light', colours: 'redgreen', marks: true }, 7], ['red-green', { colours: 'redgreen' }, 4.5], ['blue-yellow', { colours: 'blueyellow' }, 4.5], ['big and roomy', { font: 'dyslexic', spacing: 'lots', targets: true, outlines: true, marks: true, hand: 'left' }, 0]]) {
    await put(look);
    const bad = [], wide = [];
    for (const r of ['', 'live', 'library', 'sheet', 'inventory', 'chat', 'accessibility', 'focus']) {
      await page.goto(`${W}/${r}`);
      await page.waitForSelector('main');
      await page.waitForTimeout(450);
      await closeQuick(page);
      if (min) for (const b of await page.evaluate(CONTRAST, min)) bad.push(`/${r} ${b}`);
      const a = await page.evaluate(AUDIT);
      if (a.scrollW > a.vw + 1) wide.push(`/${r} ${a.scrollW} ${a.wide.slice(0, 2).join(' | ')}`);
      if (r === 'sheet' || r === 'live') await shot(page, `look-${name.replace(/\W+/g, '-')}-${r}`);
    }
    if (min) check(!bad.length, `${name}: text has at least ${min}:1 on eight pages${bad.length ? `: ${bad.slice(0, 12).join('; ')} (${bad.length})` : ''}`);
    check(!wide.length, `${name}: no sideways scroll${wide.length ? `: ${wide.join('; ')}` : ''}`);
  }

  // Put everything back.
  await page.goto(`${W}/accessibility`);
  await page.getByTestId('a11y-reset').click();
  await page.waitForFunction(() => !Object.keys(document.documentElement.dataset).some((k) => /^a11y|^still/.test(k)));
  const t3 = await trace();
  check(t3.font === plain.font && t3.bg === plain.bg && !t3.style, 'Put everything back leaves the app as it was');

  // Focus view in a fight.
  for (const [name, initiative, accountId] of [['Jessamine', 15, jessId], ['Harbour rat', 12], ['Harbour crab', 8]]) await api('POST', `${A}/live/combatants`, gm, { name, initiative, ...(accountId ? { accountId } : { monster: true }) });
  await api('PUT', `${A}/live/combat`, gm, { active: true });
  const nextUntil = async (want) => { for (let i = 0; i < 12; i++) { const c = await api('GET', `${A}/glance`, jess); if (c.combat.myTurn === want) return true; await api('POST', `${A}/live/combat/next`, gm); } return false; };
  await nextUntil(false);
  await page.getByTestId('a11y-open-focus').click();
  await page.getByTestId('focus-view').waitFor();
  check(await page.locator('.bottomnav').isHidden() && await page.locator('.topbar').isHidden(), 'focus view hides the menus');
  await shot(page, '2-phone-focus-waiting');
  check(await nextUntil(true), 'the fight reaches Jess');
  await page.getByText('It is your turn!').waitFor({ timeout: 5000 });
  check(true, 'focus view says it is her turn, live');
  const sheet = await api('GET', `${A}/sheet/me`, jess);
  if (sheet.hp !== null) check((await page.getByTestId('focus-hp').innerText()).includes(String(sheet.hp)), 'her HP is there');
  await shot(page, '3-phone-focus-turn');
  await page.getByTestId('focus-d20').click();
  await page.getByTestId('focus-roll-bonus').fill('3');
  await page.getByTestId('focus-roll-here').click();
  await page.getByText(/^You rolled \d+ \(\d+ on the die\)/).waitFor({ timeout: 5000 });
  const said = (await page.getByText(/^You rolled \d+ \(/).innerText()).match(/\d+/g).map(Number);
  check(said[0] === said[1] + 3, `a d20 roll with a bonus adds up (${said.join(', ')})`);
  const small = (await page.evaluate(AUDIT)).small.filter((x) => !/dock/.test(x));
  check(!small.filter((x) => !/-face-|Cancel|Roll d20|rolled at/.test(x)).length, `focus view has no small buttons${small.length ? `: ${small.slice(0, 4).join('; ')}` : ''}`);

  // Turns and rolls for a screen reader.
  await api('PUT', `${A}/accessibility/mine`, jess, { announce: 'reader' });
  await page.getByTestId('a11y-news').waitFor({ state: 'attached', timeout: 5000 });
  await page.waitForTimeout(600);
  await api('POST', `${A}/live/combat/next`, gm);
  check(await page.waitForFunction(() => /turn\.|fight/.test(document.querySelector('[data-testid=a11y-news]')?.textContent ?? ''), null, { timeout: 5000 }).then(() => true, () => false), 'a turn change is announced');
  const ana = (await login('ana', 'player pass 123')).token;
  const r = await api('POST', `${A}/glance/roll`, ana, { dice: 'd20' });
  if (r.posted) check(await page.waitForFunction((n) => (document.querySelector('[data-testid=a11y-news]')?.textContent ?? '').includes(`rolled ${n}`), r.roll.total, { timeout: 5000 }).then(() => true, () => false), 'another player’s table roll is announced');

  // More time: ask, allow, and the countdown is longer for her alone.
  await page.goto(`${W}/accessibility`);
  await page.getByTestId('a11y-time').selectOption('2');
  await page.getByText('Waiting for your GM').waitFor({ timeout: 5000 });
  const { page: g } = await signIn(browser, base, 'gm', 'game master 123', { width: 1366, height: 900 });
  g.on('pageerror', (e) => problems.push(`GM page error: ${e.message}`));
  await g.goto(`${W}/gm/accessibility`);
  await g.getByRole('button', { name: 'Allow' }).click();
  await page.getByText('You have 2 times as long').waitFor({ timeout: 5000 });
  check(true, 'the GM allows it and the player sees it, live');
  await g.getByRole('button', { name: 'Allow' }).waitFor({ state: 'detached' });
  await shot(g, '4-gm-more-time', true);
  await api('POST', `${A}/quick-events`, gm, { kind: 'choice', title: 'Falling beam', prompt: 'Which way?', options: ['Left', 'Right'], timerS: 60, audience: [jessId] });
  await page.getByRole('timer').waitFor({ timeout: 5000 });
  const left = Number((await page.getByRole('timer').getAttribute('aria-label')).match(/\d+/)[0]);
  check(left > 100 && left <= 120, `a 60 second prompt gives her about 120 (${left})`);
  await page.getByRole('button', { name: 'Left' }).click();

  // The GM's own pages in high contrast.
  const gbad = [];
  for (const c of ['dark', 'light']) {
    await api('PUT', `${A}/accessibility/mine`, gm, { contrast: c });
    for (const r2 of ['', 'combat', 'party', 'library', 'inbox', 'settings']) {
      await g.goto(`${W}/gm/${r2}`);
      await g.waitForTimeout(600);
      for (const b of await g.evaluate(CONTRAST, 7)) gbad.push(`${c} /${r2} ${b}`);
      if (r2 === 'combat') await shot(g, `gm-${c}-${r2}`);
    }
  }
  check(!gbad.length, `GM pages in high contrast: text has at least 7:1${gbad.length ? `: ${gbad.slice(0, 20).join('; ')} (${gbad.length})` : ''}`);
  await ctx.close();
} catch (e) { problems.push(e.stack ?? String(e)); } finally { await browser.close(); srv.kill('SIGINT'); }
if (problems.length) { console.log(`\n${problems.length} problem(s):\n- ${problems.join('\n- ')}`); process.exit(1); }
console.log('\naccessibility: all good');
process.exit(0);
