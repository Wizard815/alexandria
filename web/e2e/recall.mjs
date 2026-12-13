// Squire recall in the browser: a Squire answer built from moments of the table transcript offers "Exact words"; the
// player rolls History with the shared roll prompt (a tapped face), a miss locks that moment for the session, a pass
// shows the lines. No model: the chat answer is written into the demo database as the Squire would have saved it.
// Run from web/: npm run build && node e2e/recall.mjs   (RECALL_PORT, default 19833; E2E_DSF=2 for screenshots)
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { chromium, root, startScript, tmpDir, signIn, quiet } from './lib.mjs';

const PORT = Number(process.env.RECALL_PORT || 19833);
const base = `http://127.0.0.1:${PORT}`;
const out = process.env.RECALL_SHOTS || tmpDir('recall');
fs.mkdirSync(out, { recursive: true });
const problems = [];
const check = (ok, msg) => { if (!ok) problems.push(msg); return ok; };
const note = (m) => console.log(`  ✓ ${m}`);
for (const k of ['ALX_MODEL_HELPER_URL', 'ALX_MODEL_HELPER_MODEL']) delete process.env[k];

const data = path.join(tmpDir('recall-data'), 'data');
const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', data, '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const api = async (method, url, token, body) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  if (r.status >= 300) throw new Error(`${method} ${url} -> ${r.status} ${t.slice(0, 200)}`);
  return j;
};
const browser = await chromium.launch();
try {
  const jess = (await api('POST', '/api/auth/login', undefined, { username: 'jess', password: 'player pass 123' })).token;
  const worlds = await api('GET', '/api/worlds', jess);
  const WID = (Array.isArray(worlds) ? worlds : worlds.worlds).find((w) => w.slug === 'saltreach').id;
  // Tonight's table: who said what, then the Squire's answer citing the moment (as the full chat saves it).
  const db = new DatabaseSync(path.join(data, 'librarian.db'));
  const at = new Date().toISOString();
  db.prepare("INSERT INTO audio_sessions (id, world_id, name, started_at) VALUES ('ses_e2e', ?, 'Session 7', ?)").run(WID, at);
  const lines = ['Sora slides a small paper folded into a crane across the table.', 'I take it.', "Inside: 'White Basin Emporium. Ask for Ciridan. Do not mention Mori Shin.'", 'Why not mention Mori Shin?', "Sora: 'Because Mori Shin sold your names.'"];
  lines.forEach((t, i) => db.prepare("INSERT INTO audio_lines (id, session_id, world_id, start_ms, end_ms, speaker_account, speaker_label, text, sources, audience, updated_at) VALUES (?, 'ses_e2e', ?, ?, ?, NULL, ?, ?, '[]', 'players', ?)").run(`ln_e2e${i}`, WID, 900000 + i * 4000, 903000 + i * 4000, i % 2 ? 'Jess' : 'GM', t, at));
  const chat = await api('POST', `/api/worlds/${WID}/agent/chats`, jess, { mode: 'helper' });
  const cite = (id, title) => ({ kind: 'transcript', id, title, sessionId: 'ses_e2e', snippet: 'GM, Jess: crane, note', recall: true });
  db.prepare("INSERT INTO agent_messages (id, chat_id, role, content, status, citations, context, blocked, created_at) VALUES ('msg_e2e_q', ?, 'user', 'What did the crane note say?', 'done', '[]', NULL, 0, ?)").run(chat.id, at);
  db.prepare("INSERT INTO agent_messages (id, chat_id, role, content, status, citations, context, blocked, created_at) VALUES ('msg_e2e_a', ?, 'assistant', ?, 'done', ?, NULL, 0, ?)").run(chat.id, 'Session 7, about 15 minutes in: the note sent you to the White Basin Emporium to ask for Ciridan, and warned you off Mori Shin.', JSON.stringify([cite('ln_e2e2', 'Session 7, 15:08'), cite('ln_e2e0', 'Session 7, 15:00')]), at);
  db.close();

  for (const [label, view, mobile] of [['desktop', { width: 1280, height: 860 }, false], ['phone', { width: 390, height: 844 }, true]]) {
    const { page, ctx } = await signIn(browser, base, 'jess', 'player pass 123', view, mobile);
    page.on('pageerror', (e) => problems.push(`${label} page error: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error' && !quiet(m.text())) problems.push(`${label} console: ${m.text()}`); });
    await page.goto(`${base}/w/saltreach/assistant`);
    const helperTab = page.getByTestId('ask-helper');
    await helperTab.waitFor();
    await helperTab.click();
    const open = page.getByTestId('recall-open').first();
    await open.waitFor({ timeout: 15000 }).catch(async (e) => { await page.screenshot({ path: path.join(out, `debug-${label}.png`), fullPage: true }); throw e; });
    check(/Exact words \(Session 7, 15:08\)/.test(await open.innerText()), `${label}: the button names the moment`);
    note(`${label}: "Exact words" under the Squire's recall answer`);
    await open.click();
    if (label === 'desktop') {
      await page.getByTestId('recall-roll').first().waitFor();
      check(/History check, DC 12/.test(await page.getByTestId('recall-exact').first().innerText()), 'desktop: the check says History and DC 12');
      // A miss: a tapped 4 (+0) against DC 12. The words stay hidden and the moment is locked for the session.
      await page.getByTestId('recall-roll-table').first().click();
      await page.getByTestId('recall-roll-face-4').first().click();
      await page.getByTestId('recall-miss').first().waitFor();
      check(!(await page.getByTestId('recall-lines').count()), 'desktop: a miss shows no words');
      note('desktop: a missed History check keeps the words hidden');
      await page.screenshot({ path: path.join(out, 'recall-miss-desktop.png'), fullPage: false });
      // The other moment: a 17 passes.
      await page.getByTestId('recall-open').first().click();
      await page.getByTestId('recall-roll').first().waitFor();
      await page.getByTestId('recall-roll-table').first().click();
      await page.getByTestId('recall-roll-face-17').first().click();
      const words = page.getByTestId('recall-lines').first();
      await words.waitFor();
      check(/Sora slides a small paper/.test(await words.innerText()), 'desktop: a pass shows the lines word for word');
      note('desktop: a passed History check shows the exact lines');
      await page.screenshot({ path: path.join(out, 'recall-pass-desktop.png'), fullPage: false });
    } else {
      // The phone: the first moment was missed this session, so it says so; the second is remembered (no new roll).
      await page.getByTestId('recall-locked').first().waitFor();
      check(/slipped away/.test(await page.getByTestId('recall-locked').first().innerText()), 'phone: the missed moment says it slipped away');
      await page.getByTestId('recall-open').first().click();
      await page.getByTestId('recall-lines').first().waitFor();
      note('phone: a missed moment stays locked, a remembered one shows its words without a roll');
      const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      check(!wide, 'phone: no sideways scroll');
      await page.screenshot({ path: path.join(out, 'recall-phone.png'), fullPage: false });
    }
    await ctx.close();
  }
} catch (e) {
  problems.push(`crashed: ${e?.stack ?? e}`);
} finally {
  await browser.close();
  srv.kill();
}
console.log(`screenshots: ${out}`);
if (problems.length) { console.log(`\n${problems.length} problem(s):\n- ${problems.join('\n- ')}`); process.exit(1); }
console.log('recall e2e: all good');
