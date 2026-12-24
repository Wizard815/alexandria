// A demo video of a game night from the GM's desktop, on the demo world with real models (OpenRouter, Hy4 Flash):
// last session's recap, the pre-flight, Start session, about a minute of the session running (transcript, chat, rolls,
// the assistant in Assistant mode then Active mode), then a fight: 3 players against 5 bandits with ranged and melee
// attacks, spells, conditions and effects. Speech is the demo's fake speech model fed scripted lines.
//
// Run from web/ after a build:  NODE_USE_ENV_PROXY=1 DEMO_OUT=/tmp/demo node e2e/demo-video.mjs
// Writes DEMO_OUT/raw.webm and DEMO_OUT/marks.json (when each part starts) and screenshots.
import fs from 'node:fs';
import path from 'node:path';
import { chromium, root, startScript, tmpDir } from './lib.mjs';

const OR = 'https://openrouter.ai/api/v1';
const KEY = process.env.DEMO_KEY || 'sk-or-proxy';
const CHAT = process.env.DEMO_CHAT || 'tencent/hy4-flash';
const OUT = process.env.DEMO_OUT || tmpDir('demo-video');
fs.mkdirSync(OUT, { recursive: true });
const PORT = Number(process.env.DEMO_PORT || 8961);
const base = `http://127.0.0.1:${PORT}`;
const W = `${base}/w/saltreach`;
const API = '/api/worlds/saltreach';
const PASS = { gm: 'game master 123', player: 'player pass 123', admin: 'library admin 123' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const log = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s] ${m}`);

async function http(token, method, p, body, raw) {
  const r = await fetch(base + p, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(raw ? { 'Content-Type': raw } : body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: raw ? body : body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let j = null; try { j = text ? JSON.parse(text) : null; } catch { j = text; }
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status} ${text.slice(0, 200)}`);
  return j;
}
const login1 = async (u, p) => (await http(null, 'POST', '/api/auth/login', { username: u, password: p })).token;
let TK = {};
const gm = (m, p, b, raw) => http(TK.gm, m, API + p, b, raw);
const as = (who, m, p, b, raw) => http(TK[who], m, API + p, b, raw);
const soft = (p) => p.catch((e) => log(`  (skipped: ${String(e.message).slice(0, 140)})`));

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('demo-video-data'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const browser = await chromium.launch();
const marks = [];
let recStart = 0;
const mark = (name) => { marks.push({ name, at: (Date.now() - recStart) / 1000 }); log(`== ${name}`); };

try {
  // ---- real models, as an admin sets them -------------------------------------------------------------------
  const admin = (await http(null, 'POST', '/api/admin-auth/login', { username: 'admin', password: PASS.admin })).token;
  const prov = await http(admin, 'POST', '/api/admin/models/providers', { name: 'OpenRouter', kind: 'openai-compatible', baseUrl: OR, apiKey: KEY, location: 'cloud' });
  const pid = prov.provider?.id ?? prov.id;
  await http(admin, 'PUT', '/api/admin/models', { jobs: {
    chat: { providerId: pid, model: CHAT, enabled: true, options: { reasoning: 'off', maxConcurrent: 3 } },
    audit: { providerId: pid, model: CHAT, enabled: true, options: { reasoning: 'off' } },
  } });
  TK = { gm: await login1('gm', PASS.gm), jess: await login1('jess', PASS.player), tom: await login1('tom', PASS.player), ana: await login1('ana', PASS.player) };
  const members = await gm('GET', '/members');
  const acc = Object.fromEntries(members.map((m) => [(m.username || m.display_name || '').toLowerCase(), m.id]));
  const idOf = (u) => acc[u] ?? members.find((m) => (m.display_name || '').toLowerCase().startsWith(u))?.id;
  log(`members: ${members.map((m) => m.display_name).join(', ')}`);

  // ---- last session (Session 21) runs and ends, the model drafts its recap (before the video starts) -------------
  const WEBM = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01]);
  let clock = 0;
  const seq = { gm: 0, jess: 0 };
  const mic = {};
  let sid = null;
  const say = async (who, text, ms = 5000) => {
    const q = new URLSearchParams({ mic: mic[who], seq: String(seq[who]++), start: String(clock), end: String(clock + ms), level: '0.6' });
    clock += ms;
    await soft(http(who === 'gm' ? TK.gm : TK.jess, 'POST', `${API}/audio/sessions/${sid}/chunks?${q}`, Buffer.concat([WEBM, Buffer.from('FAKE:' + text)]), 'audio/webm'));
  };
  const chat = (who, body) => soft(as(who, 'POST', '/sessionchat/chat/table', { body }));
  const stopAll = async () => {
    const st = await gm('GET', '/audio/status').catch(() => null);
    if (st?.recording && st.session?.id) await soft(gm('POST', `/audio/sessions/${st.session.id}/stop`));
    await soft(gm('POST', '/sessionchat/sessions/end'));
  };
  const record = async (name) => {
    const rec = await gm('POST', '/audio/sessions', { name });
    sid = rec?.id ?? rec?.session?.id ?? (await gm('GET', '/audio/status').catch(() => null))?.session?.id;
    mic.gm = (await gm('POST', '/audio/mics', { deviceId: 'demo-table', label: 'Table', mode: 'always', playersTranscript: true }))?.id;
    mic.jess = (await as('jess', 'POST', '/audio/mics', { deviceId: 'demo-jess', label: "Jessamine's phone", mode: 'always' }))?.id;
    seq.gm = 0; seq.jess = 0; clock = 0;
  };
  await stopAll();
  for (let i = 0; i < 30; i++) { const c = await gm('GET', '/sessionlog/closing').catch(() => null); if (!c?.ending) break; if (!c.drafting) { await soft(gm('POST', '/sessionlog/closing/close')); } await sleep(1500); }
  await soft(gm('POST', '/sessionchat/sessions/start', { title: 'Session 21: Fog over Saltmarsh' }));
  await record('Session 21');
  for (const [who, text] of [
    ['gm', 'You arrive in Saltmarsh as fog rolls in. The harbour council meets tonight in the old customs hall.'],
    ['jess', 'Jessamine asks councillor Odo Fennick why the lighthouse has gone dark.'],
    ['gm', 'Odo Fennick laughs it off, but he hides a ledger under his coat with the crest of the Black Pearl.'],
    ['gm', 'Tomas notices two men in grey cloaks following the party back to the Wicker Goat inn.'],
    ['jess', 'We pay the innkeeper twenty gold for a room overlooking the harbour and take turns on watch.'],
    ['gm', 'At midnight a lantern flashes three times from a boat near the dark lighthouse. Then the fog swallows it.'],
  ]) await say(who, text);
  await chat('tom', 'Tomas keeps first watch and sharpens his longsword');
  await chat('ana', 'Anselm prays to the Lady of the Waves for safe passage');
  await sleep(3000);
  await stopAll();
  for (let i = 0; i < 60; i++) { const c = await gm('GET', '/sessionlog/closing').catch(() => null); if (c && c.ending && !c.drafting && i > 1) { log(`closing: ending=${c.ending} drafting=${c.drafting}`); break; } await sleep(2000); }

  // ---- the recorded GM desktop ---------------------------------------------------------------------------------
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, recordVideo: { dir: OUT, size: { width: 1920, height: 1080 } } });
  // A visible cursor and a caption band, so the video reads without sound.
  await ctx.addInitScript(() => {
    addEventListener('DOMContentLoaded', () => {
      const c = document.createElement('div');
      c.id = 'demo-cursor';
      c.style.cssText = 'position:fixed;z-index:2147483647;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;background:rgba(255,215,90,.55);border:2px solid #fff;pointer-events:none;left:-40px;top:-40px;transition:transform .12s';
      document.body.appendChild(c);
      addEventListener('mousemove', (e) => { c.style.left = e.clientX + 'px'; c.style.top = e.clientY + 'px'; }, true);
      addEventListener('mousedown', () => { c.style.transform = 'scale(.6)'; }, true);
      addEventListener('mouseup', () => { c.style.transform = ''; }, true);
      const cap = document.createElement('div');
      cap.id = 'demo-caption';
      cap.style.cssText = 'position:fixed;z-index:2147483646;left:50%;bottom:18px;transform:translateX(-50%);max-width:80%;padding:10px 18px;border-radius:10px;background:rgba(10,12,18,.86);color:#f3e6c4;font:600 20px/1.3 system-ui,sans-serif;pointer-events:none;box-shadow:0 6px 20px rgba(0,0,0,.5);display:none';
      document.body.appendChild(cap);
      const saved = sessionStorage.getItem('demo-caption');
      if (saved) { cap.textContent = saved; cap.style.display = 'block'; }
    });
  });
  const page = await ctx.newPage();
  recStart = Date.now();
  const caption = async (t) => { await page.evaluate((t) => { sessionStorage.setItem('demo-caption', t); const c = document.getElementById('demo-caption'); if (c) { c.textContent = t; c.style.display = t ? 'block' : 'none'; } }, t).catch(() => {}); };
  const point = async (loc) => { const b = await loc.boundingBox().catch(() => null); if (b) await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 18 }); };
  const click = async (loc, ms = 600) => { try { await loc.waitFor({ state: 'visible', timeout: 8000 }); await point(loc); await sleep(250); await loc.click({ timeout: 5000 }); await sleep(ms); return true; } catch (e) { log(`  click failed: ${String(e.message).split('\n')[0]}`); return false; } };
  const go = async (p) => { await page.goto(`${W}${p}`); await sleep(900); };

  await page.goto(base + '/login');
  await page.getByLabel(/username/i).fill('gm');
  await page.getByLabel(/password/i).fill(PASS.gm);
  await page.getByRole('button', { name: /sign in|log in/i }).click();
  await page.waitForURL(/\/w\/saltreach/, { timeout: 20000 });
  await go('/gm');
  await page.getByTestId('dock-sound').click({ timeout: 2000 }).catch(() => {});

  // ---- 1. last session's recap ---------------------------------------------------------------------------------
  mark('recap');
  await caption('Last session is ending: the recap is drafted and waits for the GM');
  await sleep(1500);
  if (await click(page.getByTestId('recap-btn'), 1500)) {
    await page.mouse.wheel(0, 400); await sleep(2500); await page.mouse.wheel(0, -400); await sleep(800);
    await caption('The GM approves the recap: the session closes and its notes go into the session cache');
    await click(page.getByTestId('wrapup-approve-as-is').or(page.getByTestId('approve-as-is')).first(), 2000);
  }
  await page.screenshot({ path: path.join(OUT, '01-recap.png') });

  // ---- 2. pre-flight -------------------------------------------------------------------------------------------
  mark('preflight');
  await go('/gm');
  await caption('Pre-flight: get everything ready without starting the session');
  await click(page.getByTestId('pf-btn'), 800);
  await click(page.getByTestId('pf-sheet').getByTestId('pf-run').first(), 500);
  await page.waitForFunction(() => document.documentElement.dataset.gmMode === 'ready' || document.querySelector('.pf-btn.pf-fail'), null, { timeout: 90_000 }).catch(() => log('  pre-flight did not finish in 90 s'));
  await caption('Models loaded and tested, the library read, the session cache reviewed for Minerva and each Squire');
  await click(page.getByTestId('pf-btn'), 900);
  const sheet = page.getByTestId('pf-sheet');
  await page.screenshot({ path: path.join(OUT, '02-preflight-popup.png') });
  await sheet.evaluate((el) => el.scrollBy({ top: 500, behavior: 'smooth' })).catch(() => {});
  await sleep(2500);
  await sheet.evaluate((el) => el.scrollTo({ top: 0, behavior: 'smooth' })).catch(() => {});
  await sleep(1200);
  await page.keyboard.press('Escape'); await sleep(500);
  await page.getByTestId('tb-preflight').screenshot({ path: path.join(OUT, '02-preflight-table-block.png') }).catch(() => {});

  // ---- 3. start the session ------------------------------------------------------------------------------------
  mark('start');
  await caption('Ready: the Start session button lights up');
  await click(page.getByTestId('session-btn'), 800);
  await page.locator('.dmx-session-panel input').first().fill('Session 22: The dark lighthouse').catch(() => {});
  await sleep(600);
  await click(page.getByRole('button', { name: 'Start', exact: true }), 1500);
  // The recording: a table mic and Jessamine's phone, fed scripted lines through the app's own audio path.
  const auto = await gm('GET', '/audio/status').catch(() => null);
  if (auto?.recording && auto.session?.id) await soft(gm('POST', `/audio/sessions/${auto.session.id}/stop`));
  await record('Session 22');
  await page.getByRole('button', { name: /open the transcript/i }).click({ timeout: 3000 }).catch(() => {});

  // ---- 4. a minute of the session running: Assistant mode, then Active mode --------------------------------------
  mark('session');
  await soft(gm('PUT', '/active', { mode: 'assistant' }));
  log(`  mode now: ${(await gm('GET', '/active').catch(() => ({}))).effective}`);
  await caption('Assistant mode (light): it listens, suggests and answers, and acts only when asked');
  const flow1 = (async () => {
    await say('gm', 'The ferry bumps against the harbour wall at Saltmarsh. Rain hisses on the grey water.');
    await sleep(2500);
    await chat('jess', 'I look for Old Hennet by the lighthouse steps');
    await say('jess', 'I walk up to Old Hennet and ask why the lighthouse lamp has been dark for a month.');
    await sleep(2500);
    await say('gm', 'Hennet lowers his voice. He says the smugglers paid him to keep the lamp dark on moonless nights.');
    await chat('tom', '/roll 1d20+4 Insight on Hennet');
    await sleep(2500);
    await say('gm', 'Tomas, Hennet is telling the truth, but he is terrified of someone in the harbour council.');
    await chat('ana', 'Anselm keeps a hand on his holy symbol and watches the docks');
    await sleep(2000);
  })();
  await go('/gm');
  if (await page.locator('.dock-btn[aria-label^="Close Minerva"]').count()) await click(page.locator('.dock-btn[aria-label^="Close Minerva"]').first(), 400);
  await sleep(4000);
  // Ask Minerva from the dock.
  if (await click(page.getByTestId('dock-chats'), 500) && await click(page.locator('[data-testid="chat-tab-assistant"]:visible').first(), 900)) {
    const panel = page.locator('aside.ag-panel');
    const box = panel.locator('textarea[data-ag-input]').first();
    await box.click().catch(() => {});
    await box.pressSequentially('Who in the harbour council could be paying the smugglers?', { delay: 25 }).catch(() => {});
    await click(panel.getByRole('button', { name: 'Send', exact: true }).first(), 300);
    await page.waitForFunction(() => !document.querySelector('[aria-label="Stop the answer"]') && [...document.querySelectorAll('aside.ag-panel .ag-msg')].some((m) => !m.classList.contains('me') && m.textContent.trim().length > 60), null, { timeout: 60_000, polling: 300 }).catch(() => log('  Minerva did not answer in 60 s'));
    await sleep(5000);
    await page.screenshot({ path: path.join(OUT, '04-minerva-answer.png') });
    await click(page.getByRole('button', { name: 'Collapse the assistant' }), 600);
  }
  await flow1;
  await go('/gm/chat');
  await caption('Table chat: the players talk and roll, the dice are rolled on the server');
  await sleep(4000);
  // Active mode: it listens and acts on what it hears (HP, coin, conditions), each action shown as a card to undo.
  await go('/gm');
  await caption('Active mode (full): it listens to the table and acts on what it hears, every action undoable');
  await click(page.getByTestId('mode-badge').locator('button').first(), 800);
  await soft(gm('PUT', '/active', { mode: 'active' }));
  const flow2 = (async () => {
    await say('gm', 'In the chest under the stairs you find forty gold pieces. Jessamine, you take them.');
    await sleep(2500);
    await say('gm', 'Tomas, a loose board snaps and you fall into the cellar. Take 6 bludgeoning damage.');
    await sleep(2500);
    await say('jess', 'I drink my potion of healing before going down after him.');
    await chat('jess', '/roll 2d4+2 potion of healing');
    await sleep(2500);
    await say('gm', 'Down in the cellar you hear boots on the pier. Five bandits are coming for the ledger.');
    await soft(gm('POST', '/active/flush'));
  })();
  log(`  dock: ${await page.evaluate(() => [...document.querySelectorAll('.dock-btn')].map((b) => `${b.getAttribute('aria-label')}${b.offsetParent ? '' : '(hidden)'}`).join(' | '))}`);
  if (await page.locator('.dock-btn[aria-label^="Open Minerva"]').count()) await click(page.locator('.dock-btn[aria-label^="Open Minerva"]').first(), 600);
  await sleep(8000);
  await flow2;
  await sleep(8000);
  await page.screenshot({ path: path.join(OUT, '04-active-thoughts.png') });
  await sleep(3000);
  await page.screenshot({ path: path.join(OUT, '04-active-mode.png') });
  await go('/gm');
  await caption('The Table: the world, the session, the party and what needs the GM, live');
  await page.mouse.wheel(0, 500); await sleep(2500); await page.mouse.wheel(0, -500); await sleep(1500);

  // ---- 5. combat: 3 players against 5 bandits --------------------------------------------------------------------
  mark('combat');
  await soft(gm('PATCH', '/settings', { monsterHealth: 'exact', initiativeVisible: true }));
  const pcs = {};
  for (const [u, name, init, hp, ac] of [['jess', 'Jessamine', 18, 27, 15], ['tom', 'Tomas', 13, 38, 18], ['ana', 'Anselm', 9, 31, 16]]) {
    pcs[u] = (await soft(gm('POST', '/live/combatants', { name, accountId: idOf(u), initiative: init, hp, maxHp: hp, ac })))?.id;
  }
  const foe = {};
  for (const [name, init, hp, ac] of [['Bandit Captain', 15, 65, 15], ['Bandit Archer', 14, 11, 12], ['Bandit Hedge Mage', 11, 22, 12], ['Bandit Thug', 10, 32, 11], ['Bandit Cutthroat', 6, 16, 13]]) {
    foe[name] = (await soft(gm('POST', '/live/combatants', { name, initiative: init, hp, maxHp: hp, ac, monster: true })))?.id;
  }
  await go('/gm/combat');
  await page.getByRole('button', { name: "Close Minerva's thoughts" }).click({ timeout: 2000 }).catch(() => {});
  await page.getByTestId('dock-transcript').last().click({ timeout: 2000 }).catch(() => {});
  await caption('Combat: Jessamine, Tomas and Anselm against five bandits on the pier');
  await sleep(1500);
  const startBtn = page.getByRole('button', { name: /^Start combat/ }).first();
  if (!(await click(startBtn, 1200))) await soft(gm('PUT', '/combat', { active: true }));
  const hit = (id, patch) => soft(gm('PATCH', `/live/combatants/${id}`, patch));
  const next = async () => { const b = page.getByRole('button', { name: /^next turn/i }).first(); if (!(await click(b, 1400))) await soft(gm('POST', '/live/combat/next')); };
  // Scroll a combatant's card into view (by its name in the card header).
  const show = async (name) => {
    if (!name) return;
    await page.evaluate((n) => {
      const el = [...document.querySelectorAll('main h2, main h3, main b, main strong, main span, main div')].find((e) => e.children.length <= 2 && e.textContent.replace(/[▶\s]+/g, ' ').trim() === n);
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, name).catch(() => {});
    await sleep(900);
  };
  const turn = async (cap, actor, target, actions, wait = 2200) => {
    await page.evaluate(() => scrollTo({ top: 0, behavior: 'smooth' })); await sleep(700);
    await caption(cap); await show(actor); await actions(); await sleep(900); await show(target); await sleep(wait);
    await page.evaluate(() => scrollTo({ top: 0, behavior: 'smooth' })); await sleep(600); await next();
  };

  await turn('Jessamine (ranged): longbow at the Bandit Archer, 14 piercing. The archer goes down.', 'Jessamine', 'Bandit Archer', async () => {
    await chat('jess', '/roll 1d20+7 longbow attack'); await sleep(900); await chat('jess', '/roll 1d8+4 piercing');
    await hit(foe['Bandit Archer'], { damage: 14 });
  });
  await turn('Bandit Captain (melee): scimitar on Tomas, 9 slashing', 'Bandit Captain', 'Tomas', async () => { await hit(pcs.tom, { damage: 9 }); });
  await turn('Bandit Archer is down: its turn is skipped', 'Bandit Archer', null, async () => {}, 1200);
  await turn('Tomas (melee): longsword on the Thug, 12 slashing, then shoves it Prone', 'Tomas', 'Bandit Thug', async () => {
    await chat('tom', '/roll 1d20+6 longsword'); await sleep(900); await chat('tom', '/roll 1d8+4 slashing');
    await hit(foe['Bandit Thug'], { damage: 12 }); await sleep(500);
    await hit(foe['Bandit Thug'], { effects: [{ name: 'Prone' }] });
  });
  await turn('Hedge Mage (spell): Ray of Sickness on Anselm, 7 poison and Poisoned', 'Bandit Hedge Mage', 'Anselm', async () => {
    await hit(pcs.ana, { damage: 7 }); await sleep(400);
    await hit(pcs.ana, { effects: [{ name: 'Poisoned', rounds: 1 }] });
  });
  await turn('Thug (prone, melee): stands up and swings at Tomas, misses', 'Bandit Thug', 'Tomas', async () => { await hit(foe['Bandit Thug'], { effects: [] }); });
  await turn('Anselm (spell): Bless on the party: everyone Blessed for 10 rounds, Anselm concentrating', 'Anselm', 'Jessamine', async () => {
    await chat('ana', 'Anselm casts Bless on Jessamine and Tomas');
    await hit(pcs.ana, { concentration: { spell: 'Bless' } });
    for (const id of [pcs.jess, pcs.tom, pcs.ana]) await hit(id, { effects: [{ name: 'Blessed', rounds: 10 }] });
  });
  await turn('Cutthroat (melee): dagger on Anselm, 6 piercing: concentration save to keep Bless', 'Bandit Cutthroat', 'Anselm', async () => {
    await hit(pcs.ana, { damage: 6 });
    await chat('ana', '/roll 1d20+2 Constitution save, DC 10');
  });
  // Round 2.
  await turn('Round 2. Jessamine (spell): Hunter’s Mark on the Captain, who is Frightened too; two arrows, 19 damage', 'Jessamine', 'Bandit Captain', async () => {
    await hit(foe['Bandit Captain'], { effects: [{ name: 'Hunter’s Mark', rounds: 10 }, { name: 'Frightened', rounds: 1 }] });
    await chat('jess', '/roll 2d8+8 longbow + Hunter’s Mark');
    await hit(foe['Bandit Captain'], { damage: 19 });
  });
  await turn('Bandit Captain (frightened): attacks with disadvantage, misses Jessamine', 'Bandit Captain', 'Jessamine', async () => {});
  await caption('Conditions, effects, concentration and HP stay in sync on every screen and every player’s phone');
  await page.mouse.wheel(0, 300); await sleep(3000); await page.mouse.wheel(0, -300);
  await page.screenshot({ path: path.join(OUT, '05-combat.png') });
  await caption('What the players’ TV shows: the turn order, HP bars and every condition');
  await page.goto(`${W}/screen/players`); await sleep(5500);
  await page.screenshot({ path: path.join(OUT, '05-players-tv.png') });
  mark('end');
  await caption('');
  await sleep(800);
  await page.close();
  const v = await page.video()?.path();
  await ctx.close();
  if (v) fs.renameSync(v, path.join(OUT, 'raw.webm'));
  fs.writeFileSync(path.join(OUT, 'marks.json'), JSON.stringify(marks, null, 2));
  // The pre-flight popup whole, on a tall screen (a fresh pre-flight so it reads as before a session).
  await stopAll();
  for (let i = 0; i < 40; i++) { const c = await gm('GET', '/sessionlog/closing').catch(() => null); if (!c?.ending) break; if (!c.drafting) await soft(gm('POST', '/sessionlog/closing/close')); await sleep(1500); }
  await soft(gm('PUT', '/live/combat', { active: false }));
  const tall = await browser.newContext({ viewport: { width: 1440, height: 1500 } });
  const tp = await tall.newPage();
  await tp.goto(base + '/login');
  await tp.getByLabel(/username/i).fill('gm'); await tp.getByLabel(/password/i).fill(PASS.gm);
  await tp.getByRole('button', { name: /sign in|log in/i }).click();
  await tp.waitForURL(/\/w\/saltreach/, { timeout: 20000 });
  await tp.goto(`${W}/gm`); await sleep(1500);
  await soft(gm('POST', '/preflight'));
  await tp.waitForFunction(() => document.documentElement.dataset.gmMode === 'ready' || document.querySelector('.pf-btn.pf-fail'), null, { timeout: 90_000 }).catch(() => {});
  await tp.getByTestId('pf-btn').click(); await sleep(1200);
  await tp.getByTestId('pf-sheet').screenshot({ path: path.join(OUT, 'preflight-popup-whole.png') }).catch((e) => log(`popup shot: ${e.message}`));
  await tp.screenshot({ path: path.join(OUT, 'preflight-popup-page.png') });
  await tall.close();
  log(`video: ${path.join(OUT, 'raw.webm')}`);
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
  srv.kill();
}
