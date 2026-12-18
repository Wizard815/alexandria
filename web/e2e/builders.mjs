// End-to-end test of the two views every custom builder has (demo world, fake models): Blocks and Tree.
// A template guide's steps, a macro's steps and a quick event each show as blocks and as a node graph; dragging a
// wire in the tree reorders a guide's or macro's steps, + adds one, and the quick event built in either view sends.
// Phone width has no sideways scroll.
// Run from web/: npm run build && node e2e/builders.mjs
import path from 'node:path';
import { chromium, root, startScript, tmpDir, signIn, quiet } from './lib.mjs';

const PORT = Number(process.env.BUILDERS_E2E_PORT || 19651);
const base = `http://127.0.0.1:${PORT}`;
const W = `${base}/w/saltreach`;
const problems = [];
const note = (m) => console.log('  ' + m);
const check = (ok, msg) => { if (!ok) problems.push(msg); return ok; };

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--models-port', String(PORT + 1), '--data', path.join(tmpDir('builders'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const tok = (await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'gm', password: 'game master 123' }) })).json()).token;
const WID = (await (await fetch(base + '/api/worlds', { headers: { Authorization: 'Bearer ' + tok } })).json())[0].id;
const api = async (m, p, b) => { const r = await fetch(`${base}/api/worlds/${WID}${p}`, { method: m, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok }, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, body: await r.json().catch(() => ({})) }; };

/** Drag from one element's centre onto another's. */
async function drag(page, from, to) {
  const a = await from.boundingBox(), b = await to.boundingBox();
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 5 });
  await page.mouse.move(b.x + 20, b.y + b.height / 2, { steps: 5 });
  await page.mouse.up();
}
const node = (scope, id) => scope.locator(`[data-testid=ng-node][data-name="${id}"]`);

const browser = await chromium.launch();
try {
  const { page } = await signIn(browser, base, 'gm', 'game master 123', { width: 1400, height: 1000 });
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !quiet(m.text())) problems.push(`console: ${m.text()}`); });

  // ---- a template guide: steps as blocks, then as a tree ----
  await api('POST', '/templates', { kind: 'guide', name: 'Ports', triggers: ['port'], spec: { task: 'Make a port town', sections: ['Docks', 'People'], steps: [{ kind: 'library', text: 'Search for ports' }, { kind: 'neighbours', text: 'Read nearby places' }, { kind: 'instruction', text: 'Keep it short' }] } });
  await page.goto(`${W}/gm/templates`);
  await page.locator('[data-testid=tpl-item][data-name="Ports"]').getByRole('button', { name: 'Edit' }).click();
  await page.getByTestId('tpl-editor').waitFor();
  check(await page.getByTestId('tpl-step').count() === 3, 'the guide does not show its 3 steps as blocks');
  await page.getByTestId('view-tree').first().click();
  const g = page.getByRole('group', { name: 'Guide steps' });
  check(await g.getByTestId('ng-node').count() === 5, 'the guide tree is not request + 3 steps + page');
  // Wire "request → step 3": step 3 now runs first.
  await drag(page, node(g, 'in').getByTestId('ng-out'), node(g, 's2').locator('.ng-head'));
  await page.getByTestId('view-blocks').first().click();
  check(await page.getByTestId('tpl-step').first().getByLabel('Step 1 kind').inputValue() === 'instruction', 'dragging a wire did not move the step first');
  await page.getByTestId('view-tree').first().click();
  await page.getByTestId('tpl-add-step').click();
  await page.getByRole('group', { name: 'Add Step' }).getByRole('button', { name: 'Web research' }).click();
  check(await g.getByTestId('ng-node').count() === 6, '+ Step did not add a guide step to the tree');
  await page.screenshot({ path: path.join(tmpDir('builders'), 'guide-tree.png') }).catch(() => {});
  await page.getByTestId('view-blocks').first().click();
  note('guide: blocks, tree, rewired by drag, + Step adds one');

  // ---- a macro ----
  const acts = (await api('GET', '/actions')).body;
  const ids = (Array.isArray(acts) ? acts : acts.actions ?? []).filter((a) => !a.args?.some((x) => x.required)).slice(0, 2).map((a) => a.id);
  check(ids.length === 2, 'no actions without required arguments to build a macro from');
  await api('POST', '/actions/macros', { name: 'Two things', steps: ids.map((action) => ({ action, args: {}, delayMs: 0, continueOnError: false })) });
  await page.goto(`${W}/gm/macros`);
  await page.locator('.card', { hasText: 'Two things' }).getByRole('button', { name: 'Edit' }).click();
  await page.getByTestId('macro-steps').waitFor();
  check(await page.getByTestId('macro-step').count() === 2, 'the macro does not show its 2 steps as blocks');
  await page.getByTestId('macro-steps').getByTestId('view-tree').click();
  const m = page.getByRole('group', { name: 'Macro steps' });
  check(await m.getByTestId('ng-node').count() === 4, 'the macro tree is not run + 2 steps + done');
  await drag(page, node(m, 'run').getByTestId('ng-out'), node(m, 'm1').locator('.ng-head'));
  await page.getByTestId('macro-steps').getByTestId('view-blocks').click();
  check(await page.getByTestId('macro-step').first().getByLabel('Step 1 action').inputValue() === ids[1], 'dragging a wire did not move the macro step first');
  note('macro: blocks, tree, rewired by drag');

  // ---- a quick event built in the tree, sent ----
  await page.goto(`${W}/gm/quick`);
  await page.getByTestId('quick-builder').getByTestId('view-tree').click();
  const q = page.getByRole('group', { name: 'Quick event tree' });
  check(await q.getByTestId('ng-node').count() === 4, 'a recall check tree is not see → check → success / failure');
  await page.getByLabel('Title').fill('Grey sails');
  await page.getByLabel('What players see').fill('Where have you heard of a ship with grey sails?');
  const qc = page.getByTestId('quick-check');
  await qc.getByLabel('Skill').fill('History');
  await qc.getByLabel('DC', { exact: true }).fill('13');
  await qc.getByLabel('On success').fill('The Wrecker fleet flies grey sails.');
  check(await node(q, 'check').innerText().then((t) => t.includes('History') && t.includes('DC 13')), 'the tree does not follow the check block');
  await page.getByTestId('quick-builder').getByTestId('view-blocks').click();
  check(await page.getByTestId('quick-check').getByLabel('On success').inputValue() === 'The Wrecker fleet flies grey sails.', 'the blocks view lost what the tree view wrote');
  await page.getByRole('button', { name: 'Send now' }).click();
  await page.waitForTimeout(800);
  const ev = (await api('GET', '/quick-events')).body.find?.((e) => e.title === 'Grey sails');
  check(ev && ev.dc === 13 && ev.skill === 'History' && /Wrecker/.test(ev.success_text ?? ''), `the quick event did not send with its check (${JSON.stringify(ev)?.slice(0, 200)})`);
  note('quick event: built in the tree, finished in blocks, sent');

  // ---- phone width ----
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId('quick-builder').getByTestId('view-tree').click();
  check(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'the quick event tree scrolls the page sideways at phone width');
  await page.getByTestId('quick-builder').getByTestId('view-blocks').click();
} catch (e) {
  problems.push(`crashed: ${e.stack ?? e}`);
} finally {
  await browser.close();
  srv.kill();
}
if (problems.length) { console.error('BUILDERS E2E FAILED:\n- ' + problems.join('\n- ')); process.exit(1); }
console.log('builders e2e: ok');
