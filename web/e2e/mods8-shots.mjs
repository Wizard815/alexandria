// Screenshots of the 8 new addons on the demo world. Run from web/: node e2e/mods8-shots.mjs <dir>
import path from 'node:path';
import fs from 'node:fs';
import { chromium, root, startScript, tmpDir, signIn } from './lib.mjs';

const OUT = process.argv[2] || '/tmp/mods8';
fs.mkdirSync(OUT, { recursive: true });
const PORT = 19877, base = `http://127.0.0.1:${PORT}`, W = `${base}/w/saltreach`, A = '/api/worlds/saltreach';
const api = async (method, url, token, body) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) console.log('  !', method, url, r.status, JSON.stringify(j).slice(0, 200));
  return j;
};
const login = async (u, p) => (await api('POST', '/api/auth/login', undefined, { username: u, password: p })).token;
const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('mods8'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const browser = await chromium.launch();
try {
  const gm = await login('gm', 'game master 123'), jess = await login('jess', 'player pass 123'), tom = await login('tom', 'player pass 123');
  // Tables
  await api('POST', `${A}/tables/starters`, gm, {});
  await api('POST', `${A}/tables/t`, gm, { name: 'Gem', die: 'd4', visibility: 'party', rows: [{ min: 1, max: 2, text: 'a ruby worth `2d6` gp' }, { min: 3, max: 4, text: 'a sea-green pearl' }] });
  await api('POST', `${A}/tables/t`, gm, { name: 'Harbour loot', die: 'd6', visibility: 'party', rows: [{ min: 1, max: 3, text: '2x [[Gem]]' }, { min: 4, max: 5, text: 'a soggy map of the reef' }, { min: 6, max: 6, text: 'a bottled message' }] });
  await api('POST', `${A}/tables/d`, gm, { name: 'Storm deck', visibility: 'party', cards: ['Lightning strikes the mast', 'Rogue wave', 'St. Elmo\'s fire', 'Calm eye', 'Hail'] });
  // Safety
  const s = await api('GET', `${A}/safety`, jess);
  const t = (l) => s.topics?.find((x) => x.label === l)?.id;
  await api('PUT', `${A}/safety/mine`, jess, { answers: { [t('Spiders and insects')]: 'veil', [t('Torture')]: 'line' }, done: true });
  await api('PUT', `${A}/safety/mine`, tom, { answers: { [t('Spiders and insects')]: 'line' }, anonymous: true, done: true });
  await api('PUT', `${A}/safety/questions`, gm, { questions: [{ q: 'Tone?', a: 'Heroic with some grim bits' }, { q: 'Player vs player?', a: 'Only if both agree' }] });
  // Quests
  await api('POST', `${A}/quests/q`, gm, { title: 'The drowned bell', summary: 'Find out why the bell rings at night', giverName: 'Old Hennet', placeLabel: 'Saltreach', rewardCp: 5000, rewardText: 'a boat ride', steps: ['Ask at the docks', 'Dive to the old chapel', { text: 'The mayor cursed the bell', hidden: true }], gmNotes: 'The mayor did it' });
  const job = await api('POST', `${A}/quests/q`, gm, { title: 'Rats in the cellar', status: 'posted', placeLabel: 'The Rusty Anchor', rewardCp: 200 });
  await api('POST', `${A}/quests/q`, gm, { title: 'Escort the salt cart', status: 'posted', placeLabel: 'Saltreach', rewardCp: 1500, deadlineDays: 3 });
  await api('POST', `${A}/quests/q/${job.id}/vote`, jess, { vote: 'take' });
  // Weather
  await api('POST', `${A}/weather/regions`, gm, { name: 'The Dunes', climate: 'arid', places: ['Sandport'] });
  await api('POST', `${A}/clock/advance`, gm, { minutes: 3 * 24 * 60 });
  await api('GET', `${A}/weather`, gm);
  // Rumours
  await api('POST', `${A}/rumours/r`, gm, { text: 'The lighthouse keeper sold his soul', truth: 'false', truthNote: 'He just drinks', town: 'Saltreach', source: 'a fishwife' });
  await api('POST', `${A}/rumours/r`, gm, { text: 'Smugglers land on moonless nights at the north cove', truth: 'true', town: 'Saltreach', source: 'a dock hand' });
  await api('POST', `${A}/rumours/r`, gm, { text: 'The mayor has a second ledger', truth: 'partial', town: 'Saltreach' });
  await api('POST', `${A}/rumours/gather`, jess, {});
  // Factions
  const f = await api('POST', `${A}/factions/f`, gm, { name: 'The Red Hand', goal: 'Take the harbour', town: 'Saltreach', tier: 3, clockSize: 6, notes: 'Led by the mayor', visibility: 'party' });
  await api('POST', `${A}/factions/f/${f.id}/tick`, gm, { by: 2, note: 'They bought the dock warden' });
  await api('POST', `${A}/factions/f/${f.id}/standing`, gm, { by: -2 });
  await api('POST', `${A}/factions/f`, gm, { name: 'The Salt Guild', town: 'Saltreach', tier: 4, clockSize: 8, mode: 'turns', visibility: 'party', goalKnown: true, goal: 'Own every pan on the flats' });
  await api('POST', `${A}/factions/f`, gm, { name: 'Sleepers under the reef', mode: 'threat' });
  await api('PUT', `${A}/library/pages`, gm, { path: 'people/Mayor Corvin.md', title: 'Mayor Corvin', body: 'The mayor.', frontmatter: { member_of: '[[The Red Hand]]' }, visibility: 'party' });
  const corvin = await api('POST', `${A}/people`, gm, { name: 'Mayor Corvin', role: 'Mayor', visibility: 'party' });
  await api('POST', `${A}/factions/people/${corvin.id}/standing`, gm, { by: -1, note: 'caught snooping in his study' });
  // Delve
  await api('POST', `${A}/tables/t`, gm, { name: 'Crypt wanderers', die: 'd4', rows: [{ min: 1, max: 4, text: 'Skeletons, `1d4+2` of them' }] });
  const dv = await api('POST', `${A}/delve/d`, gm, { name: 'The Sunken Crypt', encounterTable: 'Crypt wanderers', checkEvery: 2 });
  await api('POST', `${A}/delve/d/${dv.id}/lights`, jess, { kind: 'torch', label: "Jessamine's torch" });
  await api('POST', `${A}/delve/d/${dv.id}/lights`, tom, { kind: 'lantern', label: "Tomas's lantern" });
  const oss = (await api('POST', `${A}/delve/d/${dv.id}/rooms`, gm, { name: 'Ossuary', notes: 'The lich hides here' })).rooms.find((r) => r.name === 'Ossuary');
  await api('POST', `${A}/delve/d/${dv.id}/rooms`, gm, { name: 'Flooded well room' });
  await api('POST', `${A}/delve/d/${dv.id}/traps`, gm, { name: 'Scything blade', check: 'DEX save DC 14', effect: '2d10 slashing', initiative: 15, roomId: oss.id });
  for (let i = 0; i < 3; i++) await api('POST', `${A}/delve/d/${dv.id}/turn`, gm, { action: 'explore' });
  // Challenge (needs a session)
  await api('POST', `${A}/sessionchat/sessions/start`, gm, { title: 'Table night' });
  const c = await api('POST', `${A}/challenges/c`, gm, { template: 'influence', title: 'Win over the harbour council' });
  await api('POST', `${A}/challenges/c/${c.id}/start`, gm, {});
  await api('POST', `${A}/challenges/c/${c.id}/check`, jess, { skill: 'Persuasion', total: 22 });
  const bell = (await api('GET', `${A}/quests`, gm)).quests.find((x) => x.title === 'The drowned bell');
  await api('POST', `${A}/challenges/c`, gm, { template: 'research', title: 'Dig through the chapel records', links: { questId: bell.id, stepId: bell.steps[1].id, factionId: f.id, clues: 'party' } });

  const { page: g } = await signIn(browser, base, 'gm', 'game master 123', { width: 1440, height: 1000 });
  const closeQuick = async (p) => { const x = p.locator('.modal[role=dialog]').getByRole('button', { name: 'Close' }); if (await x.waitFor({ timeout: 1200 }).then(() => true, () => false)) await x.click(); };
  await g.goto(`${W}/gm/factions`); await closeQuick(g); await g.waitForTimeout(800);
  await g.getByRole('tab', { name: /People/ }).click(); await g.waitForTimeout(800);
  await g.screenshot({ path: path.join(OUT, 'gm-people-standing.png') });
  for (const r of ['tables', 'safety', 'quests', 'challenges', 'weather', 'rumours', 'factions', 'delve']) {
    await g.goto(`${W}/gm/${r}`); await closeQuick(g); await g.waitForTimeout(1500);
    await g.screenshot({ path: path.join(OUT, `gm-${r}.png`) });
  }
  await g.goto(`${W}/gm/challenges`); await closeQuick(g); await g.waitForTimeout(1000);
  await g.getByRole('button', { name: 'Edit' }).first().click(); await g.waitForTimeout(800);
  await g.screenshot({ path: path.join(OUT, 'gm-challenge-tree.png') });
  await g.getByText('Ties to').scrollIntoViewIfNeeded();
  await g.screenshot({ path: path.join(OUT, 'gm-challenge-ties.png') });
  await g.keyboard.press('Escape');
  await g.goto(`${W}/gm/quests`); await closeQuick(g); await g.waitForTimeout(800);
  await g.getByRole('button', { name: /Run as a challenge: Dive/ }).click(); await g.waitForTimeout(1200);
  await g.screenshot({ path: path.join(OUT, 'gm-step-to-challenge.png') });
  const { page: p } = await signIn(browser, base, 'jess', 'player pass 123', { width: 1440, height: 1000 });
  for (const r of ['quests', 'rumours', 'delve']) {
    await p.goto(`${W}/${r}`); await p.waitForTimeout(1500);
    await p.screenshot({ path: path.join(OUT, `player-${r}.png`) });
  }
  await p.goto(`${W}/live`); await p.waitForTimeout(1500);
  await p.screenshot({ path: path.join(OUT, `player-live-challenge.png`) });
  // Safety pause seen by the GM
  await api('POST', `${A}/safety/pause`, tom, {});
  await g.goto(`${W}/gm`); await g.waitForTimeout(2000);
  await g.screenshot({ path: path.join(OUT, `gm-paused.png`) });
} finally { await browser.close(); srv.kill(); }
