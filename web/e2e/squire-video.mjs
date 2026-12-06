// A side-by-side video of the Squire (desktop and phone, the same questions at the same time) with REAL models:
// the lookup buttons and typed lookups are answered by logic scripts (no model), one is handed up to the table helper,
// and questions no script can answer go straight to the Squire's small model. Every answer is also written to
// answers.md. Costs a few tenths of a cent on OpenRouter.
// Run from web/ after a build: NODE_USE_ENV_PROXY=1 SQUIRE_VIDEO=1 node e2e/squire-video.mjs
//   SQUIRE_MODEL (default prism-ml/ternary-bonsai-2-9b), HELPER_MODEL for the table helper (default tencent/hy4-flash),
//   SQUIRE_VIDEO_OUT (folder for the videos and answers).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { chromium, root, startScript, tmpDir } from './lib.mjs';

if (!process.env.SQUIRE_VIDEO) { console.log('squire-video: set SQUIRE_VIDEO=1 to record with real models'); process.exit(0); }
const PORT = Number(process.env.SQUIRE_VIDEO_PORT || 8261);
const base = `http://127.0.0.1:${PORT}`;
const W = `${base}/w/saltreach`;
const KEY = process.env.OPENROUTER_API_KEY || 'sk-or-v1-proxy';
for (const [job, model] of [['HELPER', process.env.SQUIRE_MODEL || 'prism-ml/ternary-bonsai-2-9b'], ['PLAYER', process.env.HELPER_MODEL || 'tencent/hy4-flash']]) {
  process.env[`ALX_MODEL_${job}_URL`] = 'https://openrouter.ai/api/v1';
  process.env[`ALX_MODEL_${job}_MODEL`] = model;
  process.env[`ALX_MODEL_${job}_KEY`] = KEY;
  process.env[`ALX_MODEL_${job}_OPTIONS`] = '{"contextTokens":4096,"reasoningModel":false}';
}
const out = process.env.SQUIRE_VIDEO_OUT || tmpDir('squire-video');
fs.mkdirSync(out, { recursive: true });
const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('squire-video-data'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');

const api = async (method, url, token, body) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  if (r.status >= 300) throw new Error(`${method} ${url} -> ${r.status} ${t.slice(0, 200)}`);
  return j;
};
const log = [];
const browser = await chromium.launch();
try {
  // The demo character: Jess imports Brindle Ashvale from D&D Beyond and names her Squire.
  const gm = (await api('POST', '/api/auth/login', undefined, { username: 'gm', password: 'game master 123' })).token;
  const jess = (await api('POST', '/api/auth/login', undefined, { username: 'jess', password: 'player pass 123' })).token;
  const worlds = await api('GET', '/api/worlds', jess);
  const WID = (Array.isArray(worlds) ? worlds : worlds.worlds).find((w) => w.slug === 'saltreach').id;
  await api('PATCH', `/api/worlds/${WID}/settings`, gm, { sheetDdbImport: true });
  await api('POST', `/api/worlds/${WID}/sheet/me/import/ddb`, jess, { json: JSON.parse(fs.readFileSync(path.join(root, 'web/e2e/fixtures/ddb-character.json'), 'utf8')) });
  await api('PUT', `/api/worlds/${WID}/helper/squire`, jess, { name: 'Pip', trait: 'a nervous halfling who loves pies' });

  // Two screens, recorded at the same time.
  const open = async (name, viewport, mobile) => {
    const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 });
    await ctx.addInitScript(([t]) => { try { localStorage.setItem('alx-token', t); } catch { /* */ } }, [jess]);
    const page = await ctx.newPage();
    return { name, ctx, page };
  };
  const screens = [await open('desktop', { width: 1280, height: 800 }, false), await open('phone', { width: 390, height: 844 }, true)];
  // The recording: both screens captured at the same moment, several times a second (Playwright's own video drifts
  // between two pages), so the two halves of the video stay in step.
  const frames = path.join(out, 'frames');
  fs.rmSync(frames, { recursive: true, force: true });
  fs.mkdirSync(frames, { recursive: true });
  const stamps = [];
  let recording = true;
  const last = {};
  const recorder = (async () => {
    while (recording) {
      const t = Date.now();
      const n = String(stamps.length).padStart(5, '0');
      await Promise.all(screens.map(async (sc) => {
        const file = path.join(frames, `${sc.name}-${n}.jpg`);
        try { fs.writeFileSync(file, await sc.page.screenshot({ type: 'jpeg', quality: 82, timeout: 3000 })); last[sc.name] = file; }
        catch { if (last[sc.name]) fs.copyFileSync(last[sc.name], file); }
      }));
      if (screens.every((sc) => fs.existsSync(path.join(frames, `${sc.name}-${n}.jpg`)))) stamps.push(t);
      const wait = 200 - (Date.now() - t);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    }
  })();
  const both = (fn) => Promise.all(screens.map(fn));
  // A model call: one screen at a time (the Squire answers one question per player at once), desktop first.
  const inTurn = async (fn) => { const r = []; for (const s of screens) r.push(await fn(s)); return r; };
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));

  // A caption across the top of both screens: what is being done and who answers.
  const caption = (text, kind = '') => both(({ page }) => page.evaluate(([text, kind]) => {
    let el = document.getElementById('demo-caption');
    if (!el) {
      el = document.createElement('div');
      el.id = 'demo-caption';
      el.style.cssText = 'position:fixed;left:8px;right:8px;top:8px;z-index:2147483647;padding:10px 14px;border-radius:10px;font:600 15px/1.35 system-ui,sans-serif;color:#fff;box-shadow:0 4px 18px rgba(0,0,0,.45);pointer-events:none;transition:background .2s';
      document.body.appendChild(el);
    }
    el.style.background = kind === 'logic' ? '#1f7a4d' : kind === 'model' ? '#6b3fa0' : kind === 'up' ? '#a5641a' : '#26324a';
    el.textContent = text;
  }, [text, kind]));

  // Sign in (the token goes in the page; if this build keeps it elsewhere, use the form).
  await both(async ({ page }) => {
    await page.goto(base + '/login');
    if (/\/login/.test(page.url())) {
      await page.getByLabel(/username/i).fill('jess');
      await page.getByLabel(/password/i).fill('player pass 123');
      await page.getByRole('button', { name: /sign in|log in/i }).click();
      await page.waitForURL(/\/w\/saltreach/, { timeout: 15000 });
    }
    await page.goto(W);
    await page.getByTestId('dock-squire').waitFor({ timeout: 15000 });
  });
  await caption("Jess's character (imported from D&D Beyond). One tap on the Squire button opens Pip.");
  await pause(1500);
  await both(({ page }) => page.getByTestId('dock-squire').click());
  await pause(1500);

  const panel = (page) => page.getByTestId('squire-panel');
  /** Wait for the answer (or hand-off) after a tap or a question, show it, and log it. */
  const answered = async (label, how, go, model) => {
    const got = await (model ? inTurn : both)(async ({ name, page }) => {
      const p = panel(page);
      const t0 = Date.now();
      await go(page);
      await p.locator('[data-testid="quick-answer"], [data-testid="quick-handoff"], [role="alert"]').first().waitFor({ timeout: 90000 });
      const ms = Date.now() - t0;
      const ans = p.locator('[data-testid="quick-answer"], [data-testid="quick-handoff"], [role="alert"]').first();
      const text = (await ans.innerText()).trim();
      const scripted = await p.getByTestId('quick-scripted').count() > 0;
      const handoff = await p.getByTestId('quick-handoff').count() > 0;
      await ans.evaluate((e) => e.scrollIntoView({ block: 'start', behavior: 'smooth' }));
      return { name, text, ms, scripted, handoff };
    });
    const d = got[0];
    const who = d.handoff ? 'handed off' : d.scripted ? 'logic script, no model' : 'Squire model';
    await caption(`${label} → ${who} (${(d.ms / 1000).toFixed(1)} s)`, d.handoff ? 'up' : d.scripted ? 'logic' : 'model');
    log.push({ label, how, results: got });
    console.log(`\n=== ${label} [${who}]\n${got.map((g) => `  ${g.name} (${(g.ms / 1000).toFixed(1)} s): ${g.text.replace(/\n+/g, ' | ').slice(0, 400)}`).join('\n')}`);
    await pause(3000);
    // Long answers: scroll to the end so the whole answer is on screen at some point.
    await both(({ page }) => panel(page).locator('[data-testid="quick-answer"], [data-testid="quick-handoff"]').first().evaluate((e) => e.scrollIntoView({ block: 'end', behavior: 'smooth' })).catch(() => {}));
    await pause(2000);
    return got;
  };
  const tap = async (task, label, model = false) => {
    await caption(`Tap “${label}”${model ? ' (desktop first, then phone)' : ''}`, model ? 'model' : '');
    await pause(800);
    return answered(`Tap “${label}”`, 'button', (page) => panel(page).getByTestId(`quick-${task}`).click(), model);
  };
  const ask = async (q, model = false) => {
    await caption(`Type: “${q}”`);
    await both(async ({ page }) => {
      const box = panel(page).getByLabel('Quick question');
      await box.scrollIntoViewIfNeeded();
      await box.fill('');
      await box.pressSequentially(q, { delay: 35 });
    });
    await pause(500);
    if (model) await caption(`Ask: “${q}” (desktop first, then phone)`, 'model');
    return answered(`Typed “${q}”`, 'typed', (page) => panel(page).getByRole('button', { name: 'Ask', exact: true }).click(), model);
  };

  // 1. The lookup buttons: logic scripts read the sheet, no model.
  await caption('1 · The lookup buttons: answered by logic from the sheet, no model', 'logic');
  await pause(2000);
  for (const [task, label] of [['hp', 'HP'], ['items', 'Pack'], ['slots', 'Slots'], ['spells', 'Spells'], ['stats', 'Stats']]) await tap(task, label);

  // 2. Typed questions: the logic checks first; a plain lookup never reaches a model.
  await caption('2 · Typed questions: the logic checks every question first', 'logic');
  await pause(2000);
  await ask("what's in my pack?");
  await ask('how many spell slots left?');
  await ask('how much gold do I have');

  // 3. Answered by logic, then handed up: "Ask the table helper instead" sends it to the bigger model.
  await caption('3 · Answered by logic, then handed up to the table helper (bigger model)', 'up');
  await pause(2000);
  await ask('how much hp do I have');
  await caption('Tap “Ask the table helper instead”: the Ask page opens with the question in the box', 'up');
  await pause(1500);
  // A fuller question for the table helper, so it has something to add over the number.
  await both(async ({ page }) => {
    await panel(page).getByRole('button', { name: 'Ask the table helper instead' }).click();
    await page.waitForURL(/\/assistant$/, { timeout: 10000 });
    const box = page.locator('textarea').first();
    await box.waitFor({ timeout: 10000 });
    await box.click();
    await box.fill('');
    await box.pressSequentially('How much HP do I have, and should I take a short rest before the next fight?', { delay: 25 });
  });
  await pause(800);
  await caption('Send: the table helper (Hy4 Flash) answers in the chat (desktop first, then phone)', 'up');
  const up = await inTurn(async ({ name, page }) => {
    const t0 = Date.now();
    await page.locator('textarea').first().press('Enter');
    await page.getByTestId('ag-working').waitFor({ timeout: 10000 }).catch(() => {});
    await page.getByTestId('ag-working').waitFor({ state: 'detached', timeout: 120000 }).catch(() => {});
    await pause(800);
    const last = page.getByTestId('ag-log').locator('.md').last();
    const text = (await last.innerText().catch(() => '')).trim();
    await last.evaluate((e) => e.scrollIntoView({ block: 'start', behavior: 'smooth' })).catch(() => {});
    await pause(2500);
    await last.evaluate((e) => e.scrollIntoView({ block: 'end', behavior: 'smooth' })).catch(() => {});
    return { name, text, ms: Date.now() - t0, scripted: false, handoff: false };
  });
  log.push({ label: 'Handed up to the table helper: “How much HP do I have, and should I take a short rest before the next fight?”', how: 'table helper', results: up });
  console.log(`\n=== table helper\n${up.map((g) => `  ${g.name}: ${g.text.replace(/\n+/g, ' | ').slice(-500)}`).join('\n')}`);
  await caption(`Table helper answered (${(up[0].ms / 1000).toFixed(1)} s)`, 'up');
  await pause(5000);
  await both(async ({ page }) => { await page.goto(W); await page.getByTestId('dock-squire').click(); await panel(page).waitFor(); });

  // 4. Questions no script answers: straight to the Squire's small model.
  await caption('4 · Questions logic cannot answer go straight to the Squire model (Bonsai 2 9B)', 'model');
  await pause(2000);
  await ask('What does the Dodge action do?', true);
  await ask('Can I cast Shield after I get hit?', true);
  await tap('turn', 'My turn', true);
  await tap('sheet', 'Sum up my sheet', true);
  // 5. Too big for the Squire: it hands off with the question kept.
  await caption('5 · Too big for the Squire: it hands off, the question kept', 'up');
  await pause(1500);
  await ask('Write my journal entry about climbing the lighthouse', true);
  await caption('Done', '');
  await pause(1500);

  recording = false;
  await recorder;
  // Each frame lasts until the next one was taken; both halves use the same timings.
  const mp4 = path.join(out, 'squire-desktop-phone.mp4');
  for (const sc of screens) {
    const lines = [];
    stamps.forEach((t, i) => { const n = String(i).padStart(5, '0'); lines.push(`file '${sc.name}-${n}.jpg'`, `duration ${(((stamps[i + 1] ?? t + 200) - t) / 1000).toFixed(3)}`); });
    lines.push(`file '${sc.name}-${String(stamps.length - 1).padStart(5, '0')}.jpg'`);
    fs.writeFileSync(path.join(frames, `${sc.name}.txt`), lines.join('\n'));
  }
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', path.join(frames, 'desktop.txt'), '-f', 'concat', '-safe', '0', '-i', path.join(frames, 'phone.txt'), '-filter_complex',
    '[0:v]scale=1280:800,setsar=1,pad=iw+16:ih:0:0:color=0x111111[d];[1:v]scale=-2:800,setsar=1[p];[d][p]hstack=inputs=2,format=yuv420p[v]', '-map', '[v]', '-r', '25', '-c:v', 'libx264', '-crf', '23', '-preset', 'medium', '-movflags', '+faststart', mp4]);
  for (const sc of screens) await sc.ctx.close();
  // Every answer, as text.
  const md = ['# Squire: every answer from the video', '', `Squire model: ${process.env.ALX_MODEL_HELPER_MODEL}. Table helper: ${process.env.ALX_MODEL_PLAYER_MODEL}. Desktop and phone asked the same things at the same time, so model answers can differ a little between the two.`, ''];
  for (const e of log) {
    const r0 = e.results[0];
    md.push(`## ${e.label}`, '', `*${e.how === 'table helper' ? 'Table helper model' : r0.handoff ? 'Handed off' : r0.scripted ? 'Logic script, no model' : 'Squire model'}*`, '');
    for (const r of e.results) md.push(`**${r.name}** (${(r.ms / 1000).toFixed(1)} s):`, '', r.text.split('\n').map((l) => `> ${l}`).join('\n'), '');
  }
  fs.writeFileSync(path.join(out, 'answers.md'), md.join('\n'));
  console.log(`\nvideo: ${mp4}\nanswers: ${path.join(out, 'answers.md')}`);
} finally {
  await browser.close();
  srv.kill();
}
