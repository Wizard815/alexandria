// UI audit: counts the visible controls on every Game Master and player page, at desktop and phone width,
// split into the app's frame (menus, bars) and the page itself. Prints a table and writes JSON.
// Run from web/: npm run build && node e2e/uicount.mjs   (UIC_PORT, UIC_OUT=<file.json>, UIC_SHOTS=<dir>)
import fs from 'node:fs';
import path from 'node:path';
import { chromium, root, startScript, tmpDir, signIn, INIT } from './lib.mjs';

const PORT = Number(process.env.UIC_PORT || 8297);
const base = `http://127.0.0.1:${PORT}`;
const W = `${base}/w/saltreach`;
const src = fs.readFileSync(path.join(root, 'web/src/lib/gmnames.ts'), 'utf8');
const GM = [...src.matchAll(/^\s{2}'?([a-z-]*)'?: \{ group: '(\w+)'/gm)].map((m) => ({ to: m[1], group: m[2] }));
const PL = ['', 'live', 'assistant', 'library', 'broker', 'inventory', 'people', 'me', 'map', 'messages', 'calendar', 'ask', 'whiteboard', 'sheet', 'codex', 'compendium', 'chat', 'sessionlog', 'log', 'bible', 'stage', 'journal', 'shop', 'house-rules', 'downtime', 'app', 'audio', 'recordings', 'connect', 'rules', 'encounters'].map((to) => ({ to }));

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('uic'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const browser = await chromium.launch();
const out = {};
const COUNT = () => {
  const SEL = 'button, a[href], select, input:not([type=hidden]), textarea, [role=button], [role=tab], [role=switch], [role=menuitem], summary';
  const vis = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const frame = (e) => !!e.closest('header, nav, .bottomnav, .dmx-rail, .dmx-tabs, .dmx-top, .topbar, [data-frame]');
  const all = [...document.querySelectorAll(SEL)].filter((e) => vis(e) && !e.closest('[inert]'));
  const inView = all.filter((e) => e.getBoundingClientRect().top < innerHeight);
  return { frame: all.filter(frame).length, page: all.filter((e) => !frame(e)).length, firstScreen: inView.length, height: document.documentElement.scrollHeight, title: document.querySelector('main h1, main h2, h1')?.textContent?.trim().slice(0, 40) ?? '' };
};
async function run(user, pass, tag, viewport, mobile, routes, prefix) {
  const { ctx, page } = await signIn(browser, base, user, pass, viewport, mobile);
  await ctx.addInitScript(INIT);
  const rows = [];
  for (const r of routes) {
    await page.goto(`${W}${prefix}${r.to ? '/' + r.to : ''}`);
    await page.waitForTimeout(900);
    const c = await page.evaluate(COUNT);
    rows.push({ to: r.to || '(home)', group: r.group, url: page.url().replace(base, ''), ...c });
    if (process.env.UIC_SHOTS && ['', 'combat', 'live', 'me', 'inventory', 'settings'].includes(r.to)) await page.screenshot({ path: path.join(process.env.UIC_SHOTS, `${tag}-${r.to || 'home'}.png`) });
  }
  await ctx.close();
  out[tag] = rows;
  console.log(`\n== ${tag}`);
  for (const x of rows) console.log(`${(x.group ?? '').padEnd(8)} ${x.to.padEnd(16)} frame ${String(x.frame).padStart(3)} page ${String(x.page).padStart(4)} first-screen ${String(x.firstScreen).padStart(3)}  ${x.url === `/w/saltreach${prefix}${x.to === '(home)' ? '' : '/' + x.to}` ? '' : '→ ' + x.url}`);
}
try {
  await run('gm', 'game master 123', 'gm-desktop', { width: 1440, height: 900 }, false, GM, '/gm');
  await run('gm', 'game master 123', 'gm-phone', { width: 412, height: 915 }, true, GM, '/gm');
  await run('jess', 'player pass 123', 'player-desktop', { width: 1440, height: 900 }, false, PL, '');
  await run('jess', 'player pass 123', 'player-phone', { width: 412, height: 915 }, true, PL, '');
} finally { await browser.close(); srv.kill(); }
if (process.env.UIC_OUT) fs.writeFileSync(process.env.UIC_OUT, JSON.stringify(out, null, 1));
