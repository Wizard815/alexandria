// End-to-end check of the battle board and Table Link pages: an Owlbear room and a Table Link companion (Material
// Plane bases) send tokens; the GM sees the board, links an odd name, and sets the TV grid and base names.
// Run from web/: npm run build && node e2e/battlemap.mjs   (BOARD_PORT, default 19827; BOARD_SHOTS=<dir> saves screenshots)
import fs from 'node:fs';
import path from 'node:path';
import { chromium, root, startScript, tmpDir, quiet, signIn } from './lib.mjs';

const PORT = Number(process.env.BOARD_PORT || 19827);
const SHOTS = process.env.BOARD_SHOTS || '';
const base = `http://127.0.0.1:${PORT}`;
const problems = [];
const check = (ok, msg) => { if (!ok) problems.push(msg); return ok; };
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true }); } };

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('board'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const login = async (u, p) => (await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) })).json());
const gmLogin = await login('gm', 'game master 123');
const WID = (await (await fetch(base + '/api/worlds', { headers: { Authorization: 'Bearer ' + gmLogin.token } })).json())[0].id;
const call = async (method, url, token, body) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${method} ${url} -> ${r.status} ${JSON.stringify(j)}`);
  return j;
};
const api = (method, p, body) => call(method, `/api/worlds/${WID}${p}`, gmLogin.token, body);

const browser = await chromium.launch();
try {
  // A fight: two goblins, an ogre with an odd token name, and a player character.
  for (const c of [{ name: 'Goblin 1', initiative: 15 }, { name: 'Goblin 2', initiative: 12 }, { name: 'Ogre', initiative: 8, hp: 59 }, { name: 'Brindle', initiative: 14, hp: 24 }]) await api('POST', '/live/combatants', { hp: 7, maxHp: c.hp ?? 7, ac: 13, ...c });
  const obr = (await api('POST', '/owlbear/key', {})).key;
  await call('PUT', '/api/owlbear/tokens', obr, { name: 'Goblin Cave', feet: 5, tokens: [
    { id: 'g1', name: 'Goblin', x: 2.5, y: 2.5 }, { id: 'g2', name: 'Goblin', x: 4.5, y: 6.5 },
    { id: 'og', name: 'Big Grug', x: 9, y: 3, w: 2, h: 2 }, { id: 'br', name: 'Brindle', x: 6.5, y: 3.5 }, { id: 'tr', name: 'Treasure chest', x: 12.5, y: 8.5 },
  ] });
  const tl = (await api('POST', '/tablelink/key', {})).key;
  await call('POST', '/api/tablelink/hello', tl, { version: '1.0.0', sensor: 'ws://192.168.1.50 (connected)', screen: 'screen 2' });
  await call('PUT', '/api/tablelink/bases', tl, { bases: [{ id: 3, x: 400, y: 800 }, { id: 5, x: 1600, y: 1200 }] });
  // The board in use is Owlbear's (pinned), so the Table Link board stays out of the fight.
  await api('PATCH', '/settings', { battleBoard: 'owlbear:room' });

  const { page: gm } = await signIn(browser, base, 'gm', 'game master 123', { width: 1280, height: 900 });
  gm.on('pageerror', (e) => problems.push(`page error on ${gm.url()}: ${e.message}`));
  gm.on('console', (m) => { if (m.type() === 'error' && !quiet(m.text())) problems.push(`console on ${gm.url()}: ${m.text()}`); });
  await gm.goto(`${base}/w/saltreach/gm/board`);
  await gm.getByTestId('board-page').waitFor();
  await gm.getByText('What Minerva reads').waitFor();
  const text = await gm.locator('pre').textContent();
  check(/Goblin 1 at square \(2\.5, 2\.5\)/.test(text), `goblins matched by number: ${text}`);
  check(/Ogre/.test(await gm.getByText('Not on the board yet').locator('..').textContent()), 'the ogre is not matched yet');
  await gm.getByLabel('Ogre').selectOption({ label: 'Big Grug' });
  await gm.getByText(/Ogre at square \(9, 3\), 2 squares wide/).waitFor();
  await shot(gm, '1-battle-board');

  await gm.goto(`${base}/w/saltreach/gm/tablelink`);
  await gm.getByTestId('tablelink-page').waitFor();
  await gm.getByText('The companion is running').waitFor();
  await gm.getByLabel('Base 3').fill('Brindle');
  await gm.getByLabel('Base 5').fill('Goblin 2');
  await gm.getByLabel('Across').fill('20');
  await gm.getByRole('button', { name: 'Save grid and names' }).click();
  await gm.getByText(/Seen:|Now at square \(1\.95/).first().waitFor({ timeout: 5000 }).catch(() => {});
  const st = await api('GET', '/tablelink');
  check(st.names['3'] === 'Brindle' && st.grid.cols === 20, `grid and names saved: ${JSON.stringify(st.names)} ${st.grid.cols}`);
  await shot(gm, '2-table-link');
  await gm.setViewportSize({ width: 412, height: 915 });
  await gm.goto(`${base}/w/saltreach/gm/board`);
  await gm.getByText('What Minerva reads').waitFor();
  await shot(gm, '3-battle-board-phone');
} catch (e) {
  problems.push(String(e?.stack ?? e));
} finally {
  await browser.close();
  srv.kill();
}
if (problems.length) { console.error('Battle board e2e problems:\n' + problems.map((p) => `- ${p}`).join('\n')); process.exit(1); }
console.log('battle board e2e: ok');
