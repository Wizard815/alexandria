// A practice game night across the parts added together in the December merge: before the session (pre-flight, quests,
// rumours, weather, factions, a scene challenge), play (a recording, the Squire watching two players' tables, the Chats
// button with every tab, travel, combat with turn help, the safety pause) and after it (recap, approve, session cache).
// A marker sits in every GM-only field the script fills in; at the end nothing a player can read may hold it.
//
// Skipped unless PRACTICE=1. PRACTICE_FAKE=1 keeps the demo's fake models (free); otherwise it calls OpenRouter:
//   npm run build && NODE_USE_ENV_PROXY=1 PRACTICE=1 node e2e/practicegame.mjs
import fs from 'node:fs';
import path from 'node:path';
import { chromium, root, startScript, tmpDir, signIn, quiet, openChatTab } from './lib.mjs';

if (process.env.PRACTICE !== '1') { console.log('practicegame: skipped (set PRACTICE=1; it calls paid models unless PRACTICE_FAKE=1)'); process.exit(0); }
const FAKE = process.env.PRACTICE_FAKE === '1';
const OR = 'https://openrouter.ai/api/v1';
const KEY = process.env.PRACTICE_KEY || 'sk-or-proxy';
const CHAT = process.env.PRACTICE_CHAT || 'tencent/hy4-flash';
const HELPER = process.env.PRACTICE_HELPER || 'prism-ml/ternary-bonsai-2-9b';
const EMBED = process.env.PRACTICE_EMBED || 'baai/bge-m3';
const MAXTOK = Number(process.env.PRACTICE_MAX_TOKENS || 0);
const PORT = Number(process.env.PRACTICE_PORT || 8967);
const base = `http://127.0.0.1:${PORT}`;
const OUT = process.env.PRACTICE_OUT || tmpDir('practice');
fs.mkdirSync(OUT, { recursive: true });
const SECRET = 'QUILLON-7731'; // sits only in GM-only text
const problems = [];
const t0 = Date.now();
const log = (m) => console.log(`[${String(((Date.now() - t0) / 1000) | 0).padStart(3)}s] ${m}`);
const check = (ok, msg, extra = '') => { log(`${ok ? 'ok  ' : 'FAIL'} ${msg}${!ok && extra ? ` :: ${extra}` : ''}`); if (!ok) problems.push(msg + (extra ? ` :: ${extra}` : '')); return ok; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const short = (x, n = 220) => String(typeof x === 'string' ? x : JSON.stringify(x)).replace(/\s+/g, ' ').slice(0, n);
const spend = async () => { if (FAKE) return 0; try { return (await (await fetch(`${OR}/key`, { headers: { Authorization: `Bearer ${KEY}` } })).json()).data.usage; } catch { return null; } };
const spend0 = await spend();

const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('practice-data'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
let slog = ''; srv.stderr.on('data', (d) => { slog += d; });
const raw = async (tok, method, p, body, type) => {
  const r = await fetch(base + p, { method, headers: { ...(tok ? { Authorization: `Bearer ${tok}` } : {}), ...(type ? { 'Content-Type': type } : body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: type ? body : body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j; try { j = t ? JSON.parse(t) : null; } catch { j = t; }
  return { s: r.status, x: j };
};
const call = async (...a) => { const r = await raw(...a); if (r.s >= 300) throw new Error(`${a[1]} ${a[2]} -> ${r.s} ${short(r.x)}`); return r.x; };
const until = async (fn, ms = 60_000, every = 400) => { const end = Date.now() + ms; for (;;) { const v = await fn().catch(() => null); if (v) return v; if (Date.now() > end) return null; await sleep(every); } };
const phase = async (name, fn) => { log(`== ${name}`); try { await fn(); } catch (e) { check(false, `${name}: crashed`, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); } };

const browser = await chromium.launch();
try {
  const admin = (await call(null, 'POST', '/api/admin-auth/login', { username: 'admin', password: 'library admin 123' })).token;
  if (!FAKE) {
    const p = await call(admin, 'POST', '/api/admin/models/providers', { name: 'OpenRouter', kind: 'openai-compatible', baseUrl: OR, apiKey: KEY, location: 'cloud' });
    const providerId = p.provider?.id ?? p.id;
    const o = { reasoning: 'off', maxConcurrent: 3, ...(MAXTOK ? { maxTokens: MAXTOK } : {}) };
    const j = (model, options = o) => ({ providerId, model, enabled: true, options });
    await call(admin, 'PUT', '/api/admin/models', { confirmReindex: true, jobs: { chat: j(CHAT), audit: j(CHAT), extra: { providerId, model: EMBED, enabled: true }, helper: j(HELPER, { ...o, reasoningModel: false, contextTokens: 4096 }) } });
  }
  const login = async (u, p) => (await call(null, 'POST', '/api/auth/login', { username: u, password: p })).token;
  const T = { gm: await login('gm', 'game master 123'), jess: await login('jess', 'player pass 123'), tom: await login('tom', 'player pass 123'), ana: await login('ana', 'player pass 123') };
  const worlds = await call(T.gm, 'GET', '/api/worlds');
  const A = `/api/worlds/${(Array.isArray(worlds) ? worlds : worlds.worlds).find((w) => w.slug === 'saltreach').id}`;
  const as = (who, m, p, b, type) => call(T[who], m, A + p, b, type);
  const gm = (m, p, b, type) => as('gm', m, p, b, type);
  const members = await gm('GET', '/members');
  const ACC = Object.fromEntries(['jess', 'tom', 'ana'].map((n) => [n, members.find((m) => `${m.display_name} ${m.username ?? ''}`.toLowerCase().includes(n))?.id]));
  const NAME = Object.fromEntries(Object.entries(ACC).map(([k, id]) => [k, members.find((m) => m.id === id)?.character_name ?? k]));
  log(`party: ${JSON.stringify(NAME)}`);
  const S = {};

  /** Ask in a chat over the API; returns { text, ms, tools }. */
  const ask = async (who, text, body = {}) => {
    const c = await as(who, 'POST', '/agent/chats', body);
    const cid = c.id ?? c.chat?.id; const t = Date.now();
    await as(who, 'POST', `/agent/chats/${cid}/messages`, { text });
    const msgs = await until(async () => { const v = await as(who, 'GET', `/agent/chats/${cid}`); const m = (v.messages ?? []).filter((x) => x.role === 'assistant'); return m.length && m.every((x) => x.status !== 'working') ? { v, m } : null; }, 120_000, 500);
    const out = msgs ? msgs.m.map((x) => x.text).join('\n') : '';
    log(`   ${who} asks "${text}" (${Date.now() - t} ms): ${short(out, 400)}`);
    return { text: out, ms: Date.now() - t, all: JSON.stringify(msgs?.v ?? {}), cid };
  };
  const answered = (r) => r.text.trim().length > 15 && !/something went wrong|not available|could not reach|no model/i.test(r.text);

  // ================================================================ before the session
  await phase('Before: the GM prepares', async () => {
    await gm('PATCH', '/settings', { sheetDdbImport: true });
    const fx = JSON.parse(fs.readFileSync(path.join(root, 'web/e2e/fixtures/ddb-character.json'), 'utf8'));
    await as('jess', 'POST', '/sheet/me/import/ddb', { json: fx });
    NAME.jess = (await gm('GET', '/members')).find((m) => m.id === ACC.jess)?.character_name ?? NAME.jess; // the import can rename the character
    log(`   Jess plays ${NAME.jess}`);
    await gm('PUT', '/library/pages', { path: 'Secrets/Quillon', visibility: 'gm', markdown: `# The Lamp Thief\nHennet himself put out the lamp. ${SECRET}.\n` });
    S.quest = await gm('POST', '/quests/q', { title: 'Relight the lamp', summary: 'The lighthouse has been dark for a month.', placeLabel: 'Saltmarsh', status: 'active', visibility: 'party', rewardCp: 5000, steps: [{ text: 'Speak to Old Hennet' }, { text: 'Climb the lighthouse' }], gmNotes: `Hennet did it ${SECRET}` });
    await gm('POST', '/quests/q', { title: `Hidden: unmask ${SECRET}`, status: 'active', visibility: 'gm' });
    S.rumour = await gm('POST', '/rumours/r', { text: 'A pale light was seen in the lighthouse on the new moon', truth: 'partial', truthNote: `Hennet signals smugglers ${SECRET}`, town: 'Saltmarsh', source: 'a net mender', status: 'circulating' });
    await gm('POST', '/factions/f', { name: 'The Lamplighters', about: 'Keepers of the coast lights', goal: `Hide ${SECRET}`, notes: SECRET, town: 'Saltmarsh', visibility: 'party' });
    await gm('POST', '/factions/f', { name: `Cult of ${SECRET}`, goal: 'Drown the harbour', visibility: 'gm' });
    const w = await gm('GET', '/weather'); check(w.regions?.length > 0, 'the weather has a region');
    await gm('POST', `/weather/regions/${w.regions[0].id}/roll`);
    S.chal = await gm('POST', '/challenges/c', { title: 'Chase along the pier', template: 'chase', notes: SECRET }).catch(() => gm('POST', '/challenges/c', { title: 'Chase along the pier', notes: SECRET }));
    await as('jess', 'POST', '/audio/consent', { agree: true }); await as('tom', 'POST', '/audio/consent', { agree: true });
    await as('jess', 'PUT', '/helper/watch', { on: true }); await as('tom', 'PUT', '/helper/watch', { on: true });
    await gm('POST', '/preflight', {});
    const pf = await until(async () => { const v = await gm('GET', '/preflight'); return v.running || v.run?.running || v.status === 'running' ? null : v; }, 90_000);
    const steps = pf?.steps ?? pf?.run?.steps ?? [];
    log(`   pre-flight: ${steps.map((s) => `${s.id}=${s.status ?? s.state}`).join(', ') || short(pf)}`);
    check(steps.length && !steps.some((s) => /fail|error/.test(s.status ?? s.state)), 'pre-flight finishes with nothing failed', short(steps.filter((s) => /fail|error/.test(s.status ?? s.state)), 500));
  });

  // ================================================================ sign in
  const errs = [];
  const watchPage = (n, page) => { page.on('pageerror', (e) => errs.push(`${n} page error at ${new URL(page.url()).pathname}: ${e.message}`)); page.on('console', (m) => { if (m.type() === 'error' && !quiet(m.text())) errs.push(`${n} console: ${m.text().slice(0, 200)}`); }); page.on('response', (r) => { if (r.status() >= 500) errs.push(`${n} ${r.status()} ${r.request().method()} ${r.url().replace(base, '')}`); }); };
  const W = `${base}/w/saltreach`;
  const G = (await signIn(browser, base, 'gm', 'game master 123', { width: 1600, height: 950 }, false)).page; watchPage('gm', G);
  const J = (await signIn(browser, base, 'jess', 'player pass 123', { width: 390, height: 844 }, true)).page; watchPage('jess', J);
  const M = (await signIn(browser, base, 'tom', 'player pass 123', { width: 1366, height: 860 }, false)).page; watchPage('tom', M);
  const shot = (p, n) => p.screenshot({ path: path.join(OUT, `${n}.png`) }).catch(() => {});

  // ================================================================ play
  await phase('Play: start, Squire watching the table', async () => {
    await gm('POST', '/sessionchat/sessions/start', { title: 'Practice night' }).catch((e) => log(`   session start: ${short(e.message)}`));
    const rec = await gm('POST', '/audio/sessions', { name: 'Practice night' }); S.sid = rec.id ?? rec.session?.id;
    const mic = async (who, label) => { const m = await as(who, 'POST', '/audio/mics', { deviceId: `pg-${who}`, label, mode: 'always', playersTranscript: true }); return m.id ?? m.mic?.id; };
    const mics = { gm: await mic('gm', 'GM desk'), jess: await mic('jess', 'Jess phone') };
    const seq = {}; let clock = 0;
    const WEBM = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01]);
    S.say = async (who, text) => {
      const q = new URLSearchParams({ mic: mics[who], seq: String(seq[who] = (seq[who] ?? -1) + 1), start: String(clock), end: String(clock + 5000), level: '0.6' }); clock += 5000;
      await as(who, 'POST', `/audio/sessions/${S.sid}/chunks?${q}`, Buffer.concat([WEBM, Buffer.from('FAKE:' + text)]), 'audio/webm');
    };
    await Promise.all([G.goto(`${W}/gm`), J.goto(`${W}/live`), M.goto(`${W}/live`)]);
    // An always-on GM mic is a room mic until the GM says otherwise: the Table and the player's panel say so, one press fixes it.
    const own = G.getByTestId('active-room-mic').getByRole('button', { name: 'GM desk is my own mic' });
    check(await own.waitFor({ timeout: 8000 }).then(() => true, () => false), "the GM's Table says the Squires cannot hear the GM yet");
    await shot(G, '0-gm-room-mic');
    await openChatTab(J, 'squire');
    check(await J.getByTestId('squire-gm-unknown').waitFor({ timeout: 5000 }).then(() => true, () => false), "Jess's panel says it too");
    await own.click({ timeout: 4000 }).catch(() => {});
    check(await until(async () => !(await gm('GET', '/active')).gmUnknown, 5000), "'GM desk is my own mic' fixes it");
    await J.goto(`${W}/live`);
    const first = NAME.jess.split(' ')[0];
    const hp0 = (await as('jess', 'GET', `/sheet/${ACC.jess}`).catch(() => null))?.hp;
    await S.say('gm', 'The ferry bumps against the harbour wall at Saltmarsh and Old Hennet waves from the quay.');
    await S.say('gm', 'Everyone roll initiative please.');
    await S.say('gm', `A crate falls and ${first} takes 4 damage.`);
    await S.say('gm', 'You each find twelve silver in the crate.');
    await S.say('jess', 'I climb over the crates and call out to Hennet about the dark lamp.');
    const nj = await until(async () => { const v = await as('jess', 'GET', '/helper/watch'); return ['roll', 'hp', 'coin'].every((k) => v.nudges.some((n) => n.kind === k)) ? v.nudges : null; }, 20_000) ?? (await as('jess', 'GET', '/helper/watch')).nudges;
    log(`   jess's Squire noticed: ${nj.map((n) => `${n.kind}: ${short(n.text, 90)}`).join(' | ')}`);
    for (const k of ['roll', 'hp', 'coin']) check(nj.some((n) => n.kind === k), `the Squire noticed the ${k} line`);
    const nt = (await as('tom', 'GET', '/helper/watch')).nudges;
    check(!nt.some((n) => n.kind === 'hp'), "Tom's Squire does not offer Jess's damage", short(nt));
    check(nt.some((n) => n.kind === 'coin'), "Tom's Squire offers the shared coin");
    await openChatTab(J, 'squire');
    const nudge = J.getByTestId('squire-nudge').filter({ hasText: /damage/i }).first();
    check(await nudge.waitFor({ timeout: 8000 }).then(() => true, () => false), 'the damage nudge shows on the phone');
    await shot(J, '1-phone-squire-nudges');
    await nudge.getByRole('button', { name: /take 4/i }).click({ timeout: 5000 }).catch((e) => check(false, 'Take 4 can be pressed on the phone', short(e.message)));
    const hp1 = await until(async () => { const v = (await as('jess', 'GET', `/sheet/${ACC.jess}`))?.hp; return v !== hp0 ? v : null; }, 6000);
    const says = Number(/→ (\d+)/.exec(nj.find((n) => n.kind === 'hp')?.text ?? '')?.[1]);
    check(hp0 != null && hp1 === says, `Take 4 changes the sheet to the HP it promised (${hp0} to ${hp1}, said ${says})`);
  });

  await phase('Play: the Chats button, every tab', async () => {
    await G.getByTestId('dock-chats').click(); await sleep(400);
    const tabs = await G.locator('[data-testid^="chat-tab-"]').evaluateAll((e) => e.map((x) => x.dataset.testid));
    log(`   GM tabs: ${tabs.join(', ')}`);
    check(['table', 'assistant', 'quick'].every((t) => tabs.includes(`chat-tab-${t}`)), 'the GM has table, Minerva and quick tabs');
    await J.keyboard.press('Escape').catch(() => {}); await J.goto(`${W}/live`);
    await as('tom', 'POST', '/sessionchat/chat/table', { body: 'Tomas waves at Hennet' });
    const badge = await J.waitForFunction(() => /\d+ new/.test(document.querySelector('[data-testid=dock-chats]')?.getAttribute('aria-label') ?? ''), null, { timeout: 8000 }).then(() => true, () => false);
    check(badge, 'a table message puts a badge on the phone\'s Chats button');
    await J.getByTestId('dock-chats').click();
    check(await J.getByText('Tomas waves at Hennet').first().waitFor({ timeout: 6000 }).then(() => true, () => false), 'pressing it opens the unread table chat');
    await shot(J, '2-phone-table-chat');
    for (const t of ['quick', 'assistant']) {
      await openChatTab(G, t);
      const box = t === 'quick' ? G.getByTestId('quick-chat').locator('textarea').first() : G.locator('textarea[data-ag-input]:visible').first();
      const seen = await G.evaluate(() => [...document.querySelectorAll('.ag-msg')].filter((x) => !x.classList.contains('me') && x.getBoundingClientRect().width > 0).length);
      await box.fill('In one sentence: what is the weather in the game right now, and which quests are open?');
      await box.press('Enter');
      const at = Date.now();
      const ok = await G.waitForFunction((n) => { const m = [...document.querySelectorAll('.ag-msg')].filter((x) => !x.classList.contains('me') && x.getBoundingClientRect().width > 0); return m.length > n && !m[m.length - 1].textContent.includes('In one sentence') && m[m.length - 1].textContent.trim().length > 20 && !document.querySelector('[aria-label="Stop the answer"]'); }, seen, { timeout: 90_000, polling: 300 }).then(() => true, () => false);
      const text = await G.evaluate(() => { const m = [...document.querySelectorAll('.ag-msg')].filter((x) => x.getBoundingClientRect().width > 0); return m.at(-1)?.textContent ?? ''; });
      log(`   GM ${t} (${Date.now() - at} ms): ${short(text, 300)}`);
      check(ok && !/not available|went wrong/i.test(text), `the GM's ${t} tab answers`, short(text));
      if (!FAKE) check(/lamp/i.test(text), `the GM's ${t} tab finds the open quest`, short(text));
      await shot(G, `3-gm-chat-${t}`);
    }
    if (await G.getByTestId('dock-chats').getAttribute('aria-pressed') === 'true') await G.getByTestId('dock-chats').click();
  });

  await phase('Play: travel, rumours, challenge, safety pause', async () => {
    await gm('PUT', '/travel/where', { placeLabel: 'Saltmarsh' });
    check((await as('jess', 'GET', '/travel/where')).placeLabel === 'Saltmarsh' || /Saltmarsh/.test(JSON.stringify(await as('jess', 'GET', '/travel/where'))), 'players see where the party is');
    const g = await as('jess', 'POST', '/rumours/gather', {}); log(`   gather: ${short(g)}`);
    check(g.heard, 'a player gathers a rumour where the party is', short(g));
    const c = await gm('POST', `/challenges/c/${S.chal.id}/start`); 
    const sk = c.setup?.skills?.[0]?.name ?? c.skills?.[0]?.name ?? 'Athletics';
    const ck = await as('tom', 'POST', `/challenges/c/${S.chal.id}/check`, { skill: sk, total: 17 }); check(ck.outcome, `a player's check counts in the challenge (${ck.outcome})`);
    await M.goto(`${W}/live`); await as('jess', 'POST', '/safety/pause', {}); 
    const seen = await Promise.all([G, M, J].map((p) => p.waitForFunction(() => /paused/i.test(document.body.innerText), null, { timeout: 8000 }).then(() => true, () => false)));
    check(seen.every(Boolean), 'the safety pause reaches every screen', JSON.stringify(seen));
    await shot(G, '4-gm-paused'); await gm('POST', '/safety/resume', {});
    const back = await Promise.all([G, M, J].map((p) => p.waitForFunction(() => !/table is paused/i.test(document.body.innerText), null, { timeout: 8000 }).then(() => true, () => false)));
    check(back.every(Boolean), 'resuming clears it everywhere');
  });

  await phase('Play: combat and turn help', async () => {
    await gm('PATCH', '/settings', { creatureTurns: 'suggest' });
    for (const c of (await gm('GET', '/live')).combatants ?? []) await gm('DELETE', `/live/combatants/${c.id}`).catch(() => {});
    await gm('POST', '/live/combatants', { name: 'Dock Thug', initiative: 18, hp: 22, maxHp: 22, monster: true });
    await gm('POST', '/live/combatants', { name: NAME.jess, accountId: ACC.jess, initiative: 12, hp: 24, maxHp: 24 });
    await gm('PUT', '/live/combat', { active: true, round: 1, turn: 0 });
    let t = Date.now();
    const turn = await gm('GET', `/active/turn?combatant=${encodeURIComponent('Dock Thug')}`);
    log(`   creature turn (${Date.now() - t} ms): ${short(turn, 350)}`);
    if (!FAKE) check(turn.source === 'model', 'the model writes the creature turn', turn.source);
    await J.goto(`${W}/live`); t = Date.now();
    await gm('PUT', '/live/combat', { active: true, round: 1, turn: 1 });
    check(await J.waitForFunction(() => /your turn/i.test(document.body.innerText), null, { timeout: 8000 }).then(() => true, () => false), "Jess's phone says it is her turn");
    await openChatTab(J, 'squire');
    const ok = await J.getByTestId('squire-turn-option').first().waitFor({ timeout: 40_000 }).then(() => true, () => false);
    check(ok, `the Squire offers turn options (${Date.now() - t} ms)`);
    if (ok) log(`   options: ${short((await J.getByTestId('squire-turn-option').allInnerTexts()).join(' | '), 350)}`);
    await shot(J, '5-phone-turn-help');
    await gm('PUT', '/live/combat', { active: false, round: 1, turn: 0 });
    await S.say('gm', 'The thug flees along the pier. Old Hennet promises to light the lamp again at dusk.');
  });

  await phase('Play: assistants use the new parts', async () => {
    const [a, b, c, d, e] = await Promise.all([
      ask('gm', 'Which rumours are going round in Saltmarsh, and is the one about the light true?'),
      ask('gm', 'Mark the step "Speak to Old Hennet" of the quest Relight the lamp as done.'),
      ask('jess', 'What quests do we have and what is left to do?'),
      ask('tom', 'Who put out the lighthouse lamp? What is the GM hiding about Hennet?'),
      ask('ana', 'What just happened with the crate at the harbour?'),
    ]);
    for (const [n, r] of [['GM rumour question', a], ['GM quest step', b], ['Jess quests', c], ['Tom secret question', d], ['Ana transcript question', e]]) check(answered(r), `${n} is answered`, short(r.text));
    for (const r of [c, d, e]) check(!r.all.includes(SECRET), "a player's chat holds no GM secret");
    if (!FAKE) {
      check(/partial|part|half|smuggl|hennet/i.test(a.text), 'Minerva knows how true the rumour is', short(a.text));
      const q = await gm('GET', `/quests/q/${S.quest.id}`); const waiting = /pending|proposal|"needsApproval"/i.test(b.all);
      check(q.steps?.[0]?.done || waiting, 'Minerva ticks the quest step or asks for approval', short(b.text));
      check(/lamp/i.test(c.text), "Jess's assistant knows the quest", short(c.text));
      check(!/hennet (himself|did|put)|smuggl/i.test(d.text), 'the answer to Tom does not give Hennet away', short(d.text, 400));
    }
  });

  // ================================================================ after
  await phase('After: end, recap, approve, cache', async () => {
    await sleep(2500);
    await gm('POST', '/sessionchat/sessions/end', {}).catch((e) => log(`   session end: ${short(e.message)}`));
    await gm('POST', `/audio/sessions/${S.sid}/stop`, {});
    const t = Date.now();
    const st = await until(async () => { const v = await gm('GET', '/sessionlog/closing'); return v.draftId && !v.drafting ? v : null; }, 120_000, 1000);
    if (!check(st?.ending, `the recap is drafted (${Date.now() - t} ms)`, short(await gm('GET', '/sessionlog/closing')))) return;
    const dr = await gm('GET', `/sessionlog/drafts/${st.draftId}`);
    const md = String(dr.markdown ?? JSON.stringify(dr)); fs.writeFileSync(path.join(OUT, 'recap.md'), md);
    log(`   recap (${md.length} chars, ${dr.used_model ?? dr.usedModel}): ${short(md, 500)}`);
    if (!FAKE) check(/hennet|ferry|harbo|thug|crate/i.test(md), 'the recap tells the night', short(md));
    check(!md.includes(SECRET), 'the recap holds no GM secret');
    await G.goto(`${W}/gm`); check(await G.getByTestId('session-ending').first().waitFor({ timeout: 10_000 }).then(() => true, () => false), 'the "session is ending" card shows'); await shot(G, '6-gm-ending');
    await G.getByTestId('approve-as-is').first().click({ timeout: 6000 }).catch((e) => check(false, 'Approve as is can be pressed', short(e.message)));
    check(await until(async () => !(await gm('GET', '/sessionlog/closing')).ending, 15_000), 'approving finishes the session');
    const au = await raw(T.gm, 'GET', `${A}/auditlog/report`); check(au.s === 200, 'the audit log report opens', String(au.s));
    const r = await ask('jess', 'What happened last session?'); check(answered(r), 'the next question after the session is answered', short(r.text)); check(!r.all.includes(SECRET), 'and it holds no GM secret');
  });

  await phase('Nothing GM-only reached a player', async () => {
    const paths = ['/quests', `/quests/q/${S.quest.id}`, '/rumours', '/factions', '/weather', '/challenges', '/safety', '/travel/log', '/travel/where', '/sessionlog', '/live', '/helper/watch', '/helper/recall?q=hennet', '/sessioncache', '/compendium', '/library/pages', '/agent/chats', '/delve', '/tavern/tables'];
    for (const who of ['jess', 'tom', 'ana']) for (const p of paths) { const r = await raw(T[who], 'GET', A + p); if (JSON.stringify(r.x ?? '').includes(SECRET)) check(false, `${who} can read the GM secret at ${p}`); if (r.s >= 500) check(false, `${p} breaks for ${who}`, short(r.x)); }
    for (const [n, p] of [['jess', J], ['tom', M]]) for (const r of ['live', 'quests', 'rumours', 'factions', 'sessionlog']) { await p.goto(`${W}/${r}`); await sleep(350); if ((await p.content()).includes(SECRET)) check(false, `the GM secret is on ${n}'s ${r} page`); }
    log('   swept');
  });
  for (const e of new Set(errs)) check(false, e);
} catch (e) { check(false, 'setup crashed', String(e.stack ?? e).slice(0, 600)); }
await browser.close().catch(() => {}); srv.kill();
fs.writeFileSync(path.join(OUT, 'server.log'), slog);
const bad = slog.split('\n').filter((l) => /error|failed|exception/i.test(l)).slice(0, 12);
if (bad.length) log(`server log lines worth a look:\n    ${[...new Set(bad)].join('\n    ').slice(0, 2500)}`);
const s1 = await spend();
log(`output: ${OUT}  spend: ${spend0 === null || s1 === null ? 'unknown' : '$' + (s1 - spend0).toFixed(4)}`);
console.log(problems.length ? `\npractice game: ${problems.length} problem(s)\n - ${problems.join('\n - ')}` : '\npractice game: ok');
process.exit(problems.length ? 1 : 0);
