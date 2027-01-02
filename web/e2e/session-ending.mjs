// End-to-end test of the ending session, on the demo world: ending the table chat and stopping the recording puts the
// session in "ending" and the model drafts the recap; the GM's Table and the Recaps page say so; editing and approving
// the recap finishes it (the after-session work runs then); "Approve the recap as is" takes the model's draft unchanged.
// Run from web/: npm run build && node e2e/session-ending.mjs   (ENDING_PORT; ENDING_SHOTS=<folder> saves screenshots)
import fs from 'node:fs';
import path from 'node:path';
import { chromium, root, startScript, tmpDir, signIn, quiet } from './lib.mjs';

const PORT = Number(process.env.ENDING_PORT || 8233);
const base = `http://127.0.0.1:${PORT}`;
const W = `${base}/w/saltreach`;
const SHOTS = process.env.ENDING_SHOTS || '';
const problems = [];
const check = (ok, msg) => { if (!ok) problems.push(msg); return ok; };
const shows = (loc, ms = 8000) => loc.waitFor({ state: 'visible', timeout: ms }).then(() => true, () => false);
const gone = (loc, ms = 8000) => loc.waitFor({ state: 'hidden', timeout: ms }).then(() => true, () => false);
const shot = async (page, name) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name) }); };

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('ending'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const browser = await chromium.launch();
let token = '';
const api = async (method, p, body) => {
  const r = await fetch(`${base}/api/worlds/saltreach${p}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status} ${JSON.stringify(j)}`);
  return j;
};
const endAll = async () => {
  await api('POST', '/sessionchat/sessions/end').catch(() => {});
  const st = await api('GET', '/audio/status').catch(() => null);
  if (st?.recording && st.session?.id) await api('POST', `/audio/sessions/${st.session.id}/stop`).catch(() => {});
};

try {
  token = (await (await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'gm', password: 'game master 123' }) })).json()).token;
  await endAll();
  const st = await api('GET', '/sessionlog/closing');
  check(st.ending && !st.live, `after ending the demo session it should be ending, got ${JSON.stringify(st)}`);

  const { page } = await signIn(browser, base, 'gm', 'game master 123', { width: 1440, height: 900 });
  page.on('pageerror', (e) => problems.push(`page error on ${page.url()}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !quiet(m.text())) problems.push(`console on ${page.url()}: ${m.text()}`); });
  await page.goto(`${W}/gm`);
  check(await shows(page.getByTestId('session-ending')), 'no "session is ending" card on the Table');
  await shot(page, '1-table-ending.png');
  // The top bar: a Recap button while the session is ending; the Pre-flight button's model light and its popup.
  check(await shows(page.getByTestId('recap-btn')), 'no Recap button in the top bar while the session is ending');
  check(await shows(page.getByTestId('pf-llm')), 'the Pre-flight button has no model light');
  await page.getByTestId('pf-btn').click();
  check(await shows(page.getByTestId('pf-sheet')), 'the Pre-flight button did not open the popup');
  check(await shows(page.getByTestId('model-glance')), 'the popup shows no model status');
  check(await shows(page.getByText('Nobody is waiting on a model.')), 'the popup does not say who is asking a model');
  check(await shows(page.getByTestId('models-unload-now')), 'no Unload now in the popup');
  await page.waitForTimeout(400);
  await shot(page, '7-preflight-models-popup.png');
  await page.getByTestId('models-unload-now').click();
  check(await shows(page.getByText(/Unloaded \d+ model|Nothing was loaded/)), 'Unload now said nothing');
  await page.keyboard.press('Escape');
  const editLink = page.getByTestId('session-ending').getByRole('link', { name: 'Edit the recap' });
  check(await shows(editLink, 30_000), 'the model did not draft the recap (no Edit the recap link)');
  await editLink.click();
  await page.waitForURL(/\/gm\/sessionlog\?draft=/, { timeout: 8000 }).catch(() => problems.push('Edit the recap did not open the draft on Recaps'));
  check(await shows(page.getByTestId('session-ending')), 'no ending notice on Recaps');
  check(await shows(page.getByTestId('approve-recap'), 30_000), 'the drafted recap did not open');
  // Another draft of the same session asks first.
  await page.getByRole('button', { name: 'Draft a summary' }).click();
  check(await shows(page.getByTestId('draft-exists')), 'a second draft of the same session did not ask first');
  await page.getByTestId('draft-exists').getByRole('button', { name: 'Open it' }).click();
  // A model at work, then one that failed: the GM can go on by hand, stop it, or ask again.
  let fake = { writing: { step: 'summary', since: new Date(Date.now() - 65_000).toISOString() } };
  await page.route(/\/sessionlog\/drafts\/sld_[^/]+$/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const r = await route.fetch(); return route.fulfill({ response: r, json: { ...(await r.json()), ...fake } });
  });
  await page.reload();
  check(await shows(page.getByTestId('stop-model')), 'the draft does not show the model at work');
  check(await page.getByTestId('approve-recap').isEnabled(), 'the recap cannot be approved while the model writes');
  const box = page.getByLabel(/^Summary \(Markdown\)/);
  await box.fill('Typed by hand.');
  check(await page.getByRole('button', { name: 'Save as new version' }).isEnabled(), 'the recap cannot be edited while the model writes');
  await shot(page, '9-model-writing.png');
  fake = { writing: null, usedModel: false, modelError: 'The model gave no answer in 5 minutes. It may be busy, or still loading.' };
  await page.getByTestId('stop-model').click();
  check(await shows(page.getByTestId('write-again')), 'a model that failed does not offer to ask again');
  check(await box.inputValue() === 'Typed by hand.', 'a reload took the text the GM was typing');
  await shot(page, '10-model-failed.png');
  await page.unroute(/\/sessionlog\/drafts\/sld_[^/]+$/);
  await page.reload();
  check(await shows(page.getByTestId('approve-recap')), 'the draft did not open again');
  check(await page.getByText('drafted when the session ended').isVisible().catch(() => false), 'the open draft is not the one drafted at the end');
  await shot(page, '2-recaps-ending.png');
  await page.getByTestId('approve-recap').click();
  check(await shows(page.getByText('The session is finished')), 'approving did not say the session finished');
  check(await gone(page.getByTestId('session-ending')), 'the ending notice stayed after approving');
  check(!(await api('GET', '/sessionlog/closing')).ending, 'still ending after approving');
  check(await gone(page.getByTestId('recap-btn')), 'the Recap button stayed after approving');
  // Approved is not shared: it offers to, and one press shares it.
  const entries = async () => (await api('GET', '/sessionlog')).filter((e) => e.published).length;
  const before = await entries();
  check(await shows(page.getByTestId('share-recap')), 'Recaps did not offer to share the approved recap');
  await shot(page, '3-recap-approved.png');
  await page.getByTestId('share-recap-later').click();
  check(await gone(page.getByTestId('share-recap')), 'Not now left the offer');
  check(await entries() === before, 'approving alone shared the recap');

  // Night two: one quick note from the card, the wrap-up page, then approve the recap as is.
  await api('POST', '/sessionchat/sessions/start', { title: 'Quick night' });
  await api('POST', '/sessionchat/chat/table', { body: 'We only have an hour tonight' });
  await endAll();
  await page.goto(`${W}/gm`);
  check(await shows(page.getByTestId('session-ending')), 'second night: no ending card');
  check(await shows(page.getByTestId('approve-as-is')), 'second night: no Approve as is');
  // Its recap waits: Start session offers the next part, in one press. Ending that empty part leaves the recap waiting.
  const waits = (await api('GET', '/sessionlog/drafts')).length;
  await page.getByTestId('session-btn').click();
  check(await shows(page.getByTestId('recap-waiting')), 'Start session does not say a recap is waiting');
  await shot(page, '8-carry-on.png');
  const record = page.getByRole('switch', { name: 'Record and transcribe' });
  if (await record.getAttribute('aria-checked') === 'true') await record.click();
  await page.getByTestId('session-start').click();
  check(await gone(page.getByTestId('recap-waiting')), 'carrying on did not start');
  check((await api('GET', '/sessionchat/current')).session?.title === 'Quick night, part 2', 'carrying on did not start part 2');
  await endAll();
  check(await shows(page.getByTestId('approve-as-is')), 'after an empty part 2 the recap no longer waits');
  check((await api('GET', '/sessionlog/drafts')).length === waits, 'an empty part 2 made a recap');
  await page.getByTestId('add-next-note').click();
  const form = page.getByTestId('next-note-form');
  check(await shows(form), 'Add a note did not open the note form');
  await form.getByRole('textbox').fill('The party owes Vex fifty gold. He wants it by the new moon.');
  await form.getByLabel('Who the note is for').selectOption('players');
  await shot(page, '4-table-add-note.png');
  await page.getByTestId('save-next-note').click();
  check(await shows(page.getByText('Saved for next session: The party owes Vex fifty gold')), 'the quick note did not say it was saved');
  const notes = (await api('GET', '/sessionlog/wrapup')).notes;
  check(notes.some((n) => n.for === 'players' && n.title === 'The party owes Vex fifty gold'), `the quick note is not in the wrap-up: ${JSON.stringify(notes)}`);
  await page.getByTestId('recap-btn').click();
  await page.waitForURL(/\/gm\/wrapup/, { timeout: 8000 }).catch(() => problems.push('the Recap button did not go to the wrap-up page'));
  await page.goto(`${W}/gm`);
  await page.getByTestId('open-wrapup').click();
  await page.waitForURL(/\/gm\/wrapup/, { timeout: 8000 }).catch(() => problems.push('Open did not go to the wrap-up page'));
  check(await shows(page.getByTestId('wrapup-page')), 'no wrap-up page');
  check(await shows(page.getByTestId('next-note').first()), 'the wrap-up page lists no notes');
  check(await shows(page.getByText('Table chat “Quick night”')), 'the wrap-up page does not show the table chat');
  check(await shows(page.getByText('not used yet').first()), 'notes do not say when they were last used');
  await page.getByRole('button', { name: 'Edit note The party owes Vex fifty gold' }).click();
  await page.getByRole('textbox', { name: 'Edit note The party owes Vex fifty gold' }).fill('The party owes Vex fifty gold by the new moon, or he sends the Brass Knives.');
  await page.getByTestId('next-note').getByRole('button', { name: 'Save' }).click();
  check(await shows(page.getByText('or he sends the Brass Knives')), 'editing a note did not save');
  await shot(page, '5-wrapup-page.png');
  await page.goto(`${W}/gm`);
  await shot(page, '6-table-ending-card.png');
  await page.getByTestId('approve-as-is').click();
  check(await gone(page.getByTestId('session-ending'), 30_000), 'Approve the recap as is left the card');
  check(!(await api('GET', '/sessionlog/closing')).ending, 'still ending after approving as is');
  check(await shows(page.getByTestId('share-recap')), 'the Table did not offer to share the approved recap');
  await shot(page, '8-table-share.png');
  const n = await entries();
  await page.goto(`${W}/gm/wrapup`);
  check(await shows(page.getByTestId('share-recap')), 'the wrap-up page did not offer to share the approved recap');
  await page.getByTestId('share-recap-yes').click();
  check(await gone(page.getByTestId('share-recap'), 30_000), 'sharing did not finish');
  check(await entries() === n + 1, 'Share with players did not publish the recap');
  const drafts = await api('GET', '/sessionlog/drafts');
  check(drafts[0]?.approvedAt, 'the newest draft (the model\'s) is not approved');
} catch (e) {
  problems.push(`crashed: ${e?.stack ?? e}`);
} finally {
  await browser.close();
  srv.kill();
}
if (problems.length) { console.error('session ending: FAIL\n' + problems.map((p) => '  - ' + p).join('\n')); process.exit(1); }
console.log('session ending: OK');
