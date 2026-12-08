// End-to-end test of the 1.5.3 mod system in the browser: the GM opens Edit on Flanking (a rule that comes with
// Alexandria), sees its hook as blocks and as a tree, changes the bonus with a dropdown-and-field edit, adds a
// switch and saves; the edit becomes the world's own copy in the original's place. Jess rolls "attack flank" and the
// new bonus lands. A player rule (audience "player") shows its own switch on Jess's House rules page. The admin sees
// Admin → Code mods. With ASSISTANT_REAL=1 the assistant box asks a real model (OpenRouter, Hy4 Flash) for a change.
// Screenshots go to SHOTS. Run from web/: npm run build && node e2e/modeditor.mjs   (MODED_PORT, default 19822)
import fs from 'node:fs';
import path from 'node:path';
import { chromium, root, startScript, tmpDir, quiet } from './lib.mjs';

const PORT = Number(process.env.MODED_PORT || 19822);
const SHOTS = process.env.SHOTS || '';
const REAL = process.env.ASSISTANT_REAL === '1';
const base = `http://127.0.0.1:${PORT}`;
const W = `${base}/w/saltreach`;
const problems = [];
const note = (m) => console.log('  ' + m);
const check = (ok, msg) => { if (!ok) problems.push(msg); return ok; };
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: false }); } };

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('modeditor'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const j = async (m, p, tok, b) => { const r = await fetch(base + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: b ? JSON.stringify(b) : undefined }); const x = await r.json().catch(() => null); if (!r.ok) throw new Error(`${m} ${p} -> ${r.status} ${JSON.stringify(x)}`); return x; };
const gmTok = (await j('POST', '/api/auth/login', null, { username: 'gm', password: 'game master 123' })).token;
const jessTok = (await j('POST', '/api/auth/login', null, { username: 'jess', password: 'player pass 123' })).token;
const WID = (await j('GET', '/api/worlds', gmTok))[0].id;
const P = `/api/worlds/${WID}`;

const browser = await chromium.launch();
async function signIn(user, pass, opts, admin = false) {
  const ctx = await browser.newContext(opts);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => problems.push(`${user} page error on ${page.url()}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !quiet(m.text()) && !/409/.test(m.text())) problems.push(`${user} console on ${page.url()}: ${m.text()}`); });
  page.on('dialog', (d) => void d.accept());
  await page.goto(base + (admin ? '/admin/login' : '/login'));
  await page.getByLabel(/username/i).fill(user);
  await page.getByLabel(/password/i).fill(pass);
  await page.getByRole('button', { name: /sign in|log in/i }).click();
  await page.waitForURL(admin ? /\/admin(?!\/login)/ : /\/w\/saltreach/, { timeout: 15000 });
  return page;
}

try {
  if (REAL) {
    const admin = (await j('POST', '/api/admin-auth/login', null, { username: 'admin', password: 'library admin 123' })).token;
    const prov = await j('POST', '/api/admin/models/providers', admin, { name: 'OpenRouter', kind: 'openai-compatible', baseUrl: 'https://openrouter.ai/api/v1', apiKey: process.env.ASSISTANT_KEY || 'sk-or-proxy', location: 'cloud' });
    await j('PUT', '/api/admin/models', admin, { jobs: { chat: { providerId: prov.provider?.id ?? prov.id, model: process.env.ASSISTANT_CHAT || 'tencent/hy4-flash', enabled: true, options: { reasoning: 'off' } } } });
  }
  const opts = { viewport: { width: 1366, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 };
  const gm = await signIn('gm', 'game master 123', opts);
  await gm.goto(`${W}/gm/house-rules`);
  await gm.getByRole('tab', { name: /^Rules/ }).click();
  await gm.getByTestId('edit-flanking-bonus').click();
  await gm.getByTestId('mod-editor').waitFor({ timeout: 8000 });
  await gm.getByTestId('hook-card').first().waitFor();
  await shot(gm, '1-editor-blocks');
  // The hook's "do" is a bonus "$bonus": make it a flat +3, and add a switch (the turn order hidden from players).
  await gm.getByLabel('Add to the total').fill('3');
  await gm.getByLabel('Add a switch').selectOption({ label: 'The turn order' });
  await gm.getByRole('tab', { name: 'Tree' }).click();
  await gm.getByTestId('mod-tree').waitFor({ timeout: 5000 });
  await shot(gm, '2-editor-tree');
  await gm.getByRole('tab', { name: 'Blocks' }).click();
  if (REAL) {
    await gm.getByLabel('Ask the assistant to change this rule').fill('Also say "{name} flanks!" in chat when it happens.');
    await gm.getByRole('button', { name: 'Ask' }).click();
    await gm.getByText(/The assistant changed the blocks|is not|must/).first().waitFor({ timeout: 90000 });
    await shot(gm, '3-editor-assistant');
    const chatLine = await gm.getByLabel('Say in chat').count();
    check(chatLine > 0, 'the real assistant added a chat line block');
    note(`assistant: ${chatLine} chat line(s) after the ask`);
  }
  await gm.getByTestId('mod-editor-save').click();
  await gm.getByText(/Saved as .*this world's own copy/).waitFor({ timeout: 8000 });
  const mods = (await j('GET', `${P}/mods`, gmTok)).mods;
  const copy = mods.find((m) => m.id === 'flanking-bonus-edit');
  check(copy && copy.hooks.some((h) => /add 3/.test(h.says)), `the copy has the +3 hook (${JSON.stringify(copy?.hooks)})`);
  check(copy?.changes.some((c) => c.id === 'turn-order'), 'the copy carries the switch');
  await j('PUT', `${P}/mods/flanking-bonus-edit/enabled`, gmTok, { on: true });
  await gm.getByRole('switch', { name: /Flanking: \+2, not advantage \(edited\) on/ }).waitFor({ timeout: 8000 });
  await gm.getByTestId('edit-flanking-bonus-edit').scrollIntoViewIfNeeded();
  await shot(gm, '4-gm-rule-card-changes');
  note('gm: edited flanking as blocks and a tree, saved the copy, turned it on');

  // Jess rolls an attack with "flank": +3.
  await j('POST', `${P}/sessionchat/sessions/start`, gmTok, { title: 'Hooks night' }).catch(() => {});
  const r = await j('POST', `${P}/sessionchat/chat/table`, jessTok, { body: '/roll d20+5 attack flank' });
  const roll = typeof r.roll === 'string' ? JSON.parse(r.roll) : r.roll;
  check(roll.total === roll.terms[0].dice[0] + 8, `flank adds 3 (${JSON.stringify(roll)})`);

  // A player rule: Jess turns it on for herself.
  await j('POST', `${P}/mods/import`, gmTok, { mod: { kit: 2, id: 'lucky-charm', name: 'Lucky charm', version: '1.0.0', audience: 'player', summary: 'Carry the charm: +1 to your attack rolls.', hooks: [{ id: 'charm', label: 'Lucky charm', on: 'roll', if: { kind: ['attack'] }, do: [{ bonus: 1 }] }] } });
  await j('PUT', `${P}/mods/lucky-charm/enabled`, gmTok, { on: true });
  const pl = await signIn('jess', 'player pass 123', { viewport: { width: 412, height: 860 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  await pl.goto(`${W}/house-rules`);
  const sw = pl.getByRole('switch', { name: 'Use Lucky charm' });
  await sw.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await sw.click();
  await pl.getByText('On for you').waitFor({ timeout: 8000 });
  await shot(pl, '5-player-rule-for-me');
  note('player: turned the Lucky charm on for herself');

  const ad = await signIn('admin', 'library admin 123', opts, true);
  await ad.goto(`${base}/admin/code-mods`);
  await ad.getByRole('heading', { name: 'Code mods' }).waitFor({ timeout: 8000 });
  await shot(ad, '6-admin-code-mods');
  note('admin: code mods page');
} catch (e) {
  problems.push(`stopped: ${e.message}`);
  for (const c of browser.contexts()) for (const pg of c.pages()) { try { await pg.screenshot({ path: `/tmp/modeditor-fail-${c.pages().indexOf(pg)}-${Date.now()}.png` }); console.log('url', pg.url()); } catch { /* */ } }
} finally {
  await browser.close();
  srv.kill();
}
if (problems.length) { console.log('PROBLEMS:\n- ' + problems.join('\n- ')); process.exit(1); }
console.log('modeditor: ok');
