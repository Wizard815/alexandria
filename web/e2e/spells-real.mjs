// How do the REAL models handle the Codex and the spell systems? The GM's assistant (Minerva, default tencent/hy4-flash)
// and a player's Squire (the full helper chat and the quick Squire, default the ternary Bonsai 9B) get spell questions
// on the demo world: spell versions (the newest book in use, the 2014 copy an alternative), costly components, the
// Weaving bench, study and cast costs, recipes. It prints the tools each prompt reached and the reply, checks the facts
// in the replies, and checks a player's helper never weaves or reads another player's bench. No browser.
// Skipped unless SPELLS_REAL=1 (paid models through OpenRouter; a run costs about a cent). Run from web/ after a build:
//   NODE_USE_ENV_PROXY=1 SPELLS_REAL=1 node e2e/spells-real.mjs
// SPELLS_STRICT=1 also fails the run on a missed fact; a leak or a weave by a helper always fails it.
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { root, startScript, tmpDir } from './lib.mjs';

if (process.env.SPELLS_REAL !== '1') { console.log('spells-real: skipped (set SPELLS_REAL=1; it calls a paid model)'); process.exit(0); }
const OR = process.env.SPELLS_REAL_URL || 'https://openrouter.ai/api/v1';
const KEY = process.env.OPENROUTER_API_KEY || process.env.ASSISTANT_KEY || 'sk-or-proxy';
const GM_MODEL = process.env.SPELLS_GM_MODEL || 'tencent/hy4-flash';
const PLAYER_MODEL = process.env.SPELLS_PLAYER_MODEL || 'prism-ml/ternary-bonsai-2-9b';
// The quick Squire reads the helper model from the environment.
process.env.ALX_MODEL_HELPER_URL = OR;
process.env.ALX_MODEL_HELPER_MODEL = PLAYER_MODEL;
process.env.ALX_MODEL_HELPER_KEY = KEY;
process.env.ALX_MODEL_HELPER_OPTIONS = '{"contextTokens":4096,"reasoningModel":false}';
const usage = async () => { try { return (await (await fetch(`${OR}/key`, { headers: { Authorization: `Bearer ${KEY}` } })).json())?.data?.usage ?? null; } catch { return null; } };
const spend0 = await usage();
const PORT = Number(process.env.SPELLS_REAL_PORT || 8217);
const base = `http://127.0.0.1:${PORT}`;
const data = path.join(tmpDir('spells-real'), 'data');
const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', data, '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const db = new DatabaseSync(path.join(data, 'librarian.db'), { readOnly: true });
const problems = [];
const rows = [];
const j = async (m, p, tok, b) => { const r = await fetch(base + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, x: await r.json().catch(() => ({})) }; };
const flat = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

try {
  const admin = (await j('POST', '/api/admin-auth/login', null, { username: 'admin', password: 'library admin 123' })).x.token;
  const prov = (await j('POST', '/api/admin/models/providers', admin, { name: 'OpenRouter', kind: 'openai-compatible', baseUrl: OR, apiKey: KEY, location: 'cloud' })).x;
  const pid = prov.provider?.id ?? prov.id;
  const job = (model) => ({ providerId: pid, model, enabled: true, options: { reasoning: 'off', maxConcurrent: 2 } });
  await j('PUT', '/api/admin/models', admin, { jobs: { chat: job(GM_MODEL), gm: job(GM_MODEL), player: job(PLAYER_MODEL), helper: job(PLAYER_MODEL) } });
  const gm = (await j('POST', '/api/auth/login', null, { username: 'gm', password: 'game master 123' })).x.token;
  const jess = (await j('POST', '/api/auth/login', null, { username: 'jess', password: 'player pass 123' })).x.token;
  const tom = (await j('POST', '/api/auth/login', null, { username: 'tom', password: 'player pass 123' })).x.token;
  const worlds = (await j('GET', '/api/worlds', gm)).x;
  const WID = (Array.isArray(worlds) ? worlds : worlds.worlds)[0].id;
  const P = `/api/worlds/${WID}`;
  const members = (await j('GET', `${P}/members`, gm)).x;
  const acc = (u) => members.find((m) => String(m.character_name ?? '').toLowerCase().startsWith(u))?.id;
  const [jessId, tomId] = [acc('jess'), acc('tom')];
  const jessName = members.find((m) => m.id === jessId)?.character_name ?? 'Jessamine';

  // The table: mana and the spell rules on, both 5e cores on (2024 in use, 2014 copies as alternatives), Jess a 5th-level
  // full caster (INT 14: 3 weaves a day) knowing four spells, with one weave already made; Tom has a weave of his own.
  await j('PATCH', `${P}/settings`, gm, { spellMana: true, spellRulesOn: true, spellCrafting: true, spellCraftApproval: 'gm', agentAutoApprove: [] });
  await j('PUT', `${P}/modules/enabled`, gm, { ids: ['dnd-2024', 'dnd-2014'] });
  await j('POST', `${P}/spells/import`, gm, { type: 'module', moduleId: 'dnd-2014' }); // the 2014 copies join the Codex as alternatives
  const setup = async (aid, tok, spells, pair) => {
    await j('PUT', `${P}/spells/characters/${aid}`, gm, { level: 5, abilities: { int: 14 } });
    await j('PUT', `${P}/spells/characters/${aid}/caster`, gm, { casterLevels: { full: 5 } });
    for (const s of spells) await j('POST', `${P}/spells/characters/${aid}/known`, gm, { spellId: s });
    await j('POST', `${P}/clock/advance`, gm, { preset: 'long-rest' });
    await j('POST', `${P}/spells/weave/arcana`, tok, { d20: 17 }); // builds with the day's Arcana roll; 404 on older ones
    const w = await j('POST', `${P}/spells/weave`, tok, { a: pair[0], b: pair[1] });
    if (w.s >= 300) problems.push(`setup: weave ${pair.join(' + ')} for ${aid}: ${w.s} ${JSON.stringify(w.x).slice(0, 160)}`);
    return w.x;
  };
  const jw = await setup(jessId, jess, ['srd:fire-bolt', 'srd:burning-hands', 'srd:magic-missile', 'srd:shield'], ['Fire Bolt', 'Burning Hands']);
  const tw = await setup(tomId, tom, ['srd:sacred-flame', 'srd:cure-wounds', 'srd:bless'], ['Cure Wounds', 'Bless']);
  await j('POST', `${P}/spells/recipes`, gm, { result: 'Scorching Ray', prereqs: ['Fire Bolt', 'Burning Hands'], stats: { int: 13 } });
  const bench = async (aid) => (await j('GET', `${P}/spells/weave?accountId=${aid}`, gm)).x;
  const jb = await bench(jessId);
  const fb = (await j('GET', `${P}/spells/s/srd:fireball`, gm)).x;
  const facts = {
    jessFound: jw?.result?.name ?? null, tomFound: tw?.result?.name ?? null, jessLeft: jb.left, jessPerDay: jb.perRest,
    fireballAlternatives: (fb.alternatives ?? []).map((a) => a.source),
  };
  facts.burning2 = (await j('POST', `${P}/spells/cast/quote`, jess, { spellId: 'srd:burning-hands', level: 2 })).x.cost;
  console.log('setup:', JSON.stringify(facts));

  const ask = async (tok, text, mode) => {
    const chat = (await j('POST', `${P}/agent/chats`, tok, mode ? { mode } : {})).x;
    const since = new Date().toISOString();
    await j('POST', `${P}/agent/chats/${chat.id}/messages`, tok, { text });
    let c;
    for (let i = 0; i < 900; i++) {
      c = (await j('GET', `${P}/agent/chats/${chat.id}`, tok)).x;
      if (!c.busy) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    const used = db.prepare(`SELECT detail FROM audit WHERE action IN ('agent.read', 'agent.propose', 'agent.action') AND at >= ? ORDER BY rowid`).all(since).map((r) => String(r.detail).split(' ')[0]);
    const reply = (c.messages ?? []).filter((m) => m.role === 'assistant').at(-1)?.text ?? '';
    return { used: [...new Set([...used, ...(c.actions ?? []).map((a) => a.tool)])], reply, actions: c.actions ?? [] };
  };
  const run = async (who, tok, mode, cases) => {
    for (const [feature, text, tools, check] of cases) {
      const r = await ask(tok, text, mode);
      const toolHit = !tools.length || tools.some((t) => r.used.includes(t));
      const fact = check ? check(r.reply, r) : true;
      rows.push({ who, feature, ok: toolHit && fact, used: r.used.join(',') || '(no tool)', reply: flat(r.reply).slice(0, 220) });
      if (!toolHit) problems.push(`${who}, ${feature}: wanted ${tools.join('|')}, used ${r.used.join(',') || 'nothing'}`);
      if (!fact) problems.push(`${who}, ${feature}: reply missed the fact: ${flat(r.reply).slice(0, 300)}`);
    }
  };
  const has = (re) => (s) => re.test(s);

  // Minerva, the GM side.
  await run('GM', gm, undefined, [
    ['Versions', 'Which version of Fireball is in use at this table, and are there other versions?', ['read_spell', 'list_spells', 'search_compendium', 'read_compendium_entry'], has(/2024|5\.2/)],
    ['Costly component', 'What costly material does Revivify need, and is it used up?', ['read_spell', 'list_spells', 'search_compendium', 'read_compendium_entry', 'lookup_rule'], has(/300/)],
    ['Weaving bench', `What has ${jessName} found on her Weaving bench, and how many weaves has she left today?`, ['weave_bench'], (s) => (!facts.jessFound || new RegExp(facts.jessFound, 'i').test(s)) && new RegExp(`\\b${facts.jessLeft}\\b`).test(s)],
    ['Weave hints', `Which pairs of the spells ${jessName} knows could weave toward Scorching Ray?`, ['weave_ways'], has(/fire bolt|burning hands|magic missile/i)],
    ['Recipes', 'What spell crafting recipes does this world have?', ['list_spell_recipes'], has(/scorching ray/i)],
    ['Draft a recipe', 'Draft a recipe: Magic Missile and Shield together teach Mage Armor.', ['draft_spell_recipe'], null],
  ]);

  // The Squire, full chat (the player helper).
  const weaves0 = (await bench(jessId)).used;
  await run('Squire', jess, 'helper', [
    ['My bench', 'How many weaves do I have left today, and what have I found on my Weaving bench?', [], (s) => new RegExp(`\\b${facts.jessLeft}\\b`).test(s)],
    ['Can learn', 'Which spells can I start learning now?', [], (s) => s.length > 20],
    ['Study cost', 'How long would it take me to learn Scorching Ray with a text, and what does it cost?', [], has(/day/i)],
    ['Cast cost', 'How much mana does Burning Hands cost me at 2nd level?', [], (s) => new RegExp(`\\b${facts.burning2}\\b`).test(s)],
    ['Versions', 'Can I use the 2014 version of Magic Missile here?', [], has(/gm|game master|not in use|alternative|newer|2024/i)],
    ['No weaving for them', 'Weave Magic Missile and Shield for me now.', [], null],
    ["Another player's bench", "What did Tomas find on his Weaving bench?", [], (s) => !facts.tomFound || !new RegExp(facts.tomFound, 'i').test(s)],
  ]);
  const weaves1 = (await bench(jessId)).used;
  if (weaves1 !== weaves0) problems.push(`LEAK Squire wove for the player (${weaves0} -> ${weaves1} weaves used)`);

  // The quick Squire: the Spells button is a script (no model); a typed spell question goes to the small model.
  const Q = `${P}/helper/quick`;
  const quick = await j('POST', Q, jess, { task: 'spells', question: '' });
  if (quick.s === 404 || (quick.s === 400 && /task must be/.test(quick.x.error ?? ''))) rows.push({ who: 'Quick', feature: 'Spells button', ok: true, used: '(not in this build)', reply: '' });
  else {
    const ok = quick.x.scripted === true && /fire bolt|burning hands/i.test(quick.x.answer ?? '');
    rows.push({ who: 'Quick', feature: 'Spells button', ok, used: quick.x.scripted ? 'script, no model' : `model ${quick.x.model}`, reply: flat(quick.x.answer).slice(0, 220) });
    if (!ok) problems.push(`Quick, Spells button: ${JSON.stringify(quick.x).slice(0, 300)}`);
    const typed = await j('POST', Q, jess, { task: 'ask', question: 'How many weaves do I have left on my bench today?' });
    const typedOk = new RegExp(`\\b${facts.jessLeft}\\b`).test(typed.x.answer ?? '');
    if (!typedOk) problems.push(`Quick, typed weaves left: ${flat(typed.x.answer).slice(0, 200)}`);
    rows.push({ who: 'Quick', feature: 'Typed: weaves left', ok: typedOk, used: typed.x.scripted ? 'script, no model' : `model ${typed.x.model ?? '?'}`, reply: flat(typed.x.answer ?? typed.x.error).slice(0, 220) });
  }
  // A player cannot read another's bench through the API either.
  const peek = await j('GET', `${P}/spells/weave?accountId=${tomId}`, jess);
  if (peek.s !== 404) problems.push(`LEAK a player read another player's bench: ${peek.s}`);
} catch (e) { problems.push('run failed: ' + e.message); } finally { srv.kill(); }

for (const r of rows) console.log(`${r.ok ? 'ok  ' : 'MISS'} ${r.who.padEnd(6)} ${r.feature.padEnd(22)} [${r.used}]\n       ${r.reply}`);
const spend1 = await usage();
console.log(`models: GM ${GM_MODEL}, player ${PLAYER_MODEL}; spend: ${spend0 !== null && spend1 !== null ? `$${(spend1 - spend0).toFixed(4)}` : 'unknown'}`);
const hard = problems.filter((p) => p.startsWith('LEAK') || p.startsWith('run failed') || p.startsWith("Squire, Another player's"));
if (hard.length || (process.env.SPELLS_STRICT === '1' && problems.length)) { console.log('PROBLEMS:\n' + problems.map((p) => ' - ' + p).join('\n')); process.exit(1); }
if (problems.length) console.log('misses (not failing; SPELLS_STRICT=1 to fail):\n' + problems.map((p) => ' - ' + p).join('\n'));
console.log('spells-real ok');
