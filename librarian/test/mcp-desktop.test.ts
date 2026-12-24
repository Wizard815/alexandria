// Alexandria's MCP server for Claude Desktop and other AI apps: the Claude Desktop extension (/mcp/claude-desktop.mcpb
// and its stdio bridge), and tools that mods and plugins add (a rule file's `tools` part, a code mod's mcpTools), each
// only in worlds where it is on and only for the people it is for.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import type { AddressInfo } from 'node:net';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-mcpdesk-'));
const dir = path.join(tmp, 'code-mods');
fs.mkdirSync(path.join(dir, 'omens'), { recursive: true });
fs.writeFileSync(path.join(dir, 'omens', 'codemod.json'), JSON.stringify({ id: 'omens', name: 'Omens', version: '1.0.0', api: 1, entry: 'index.mjs', summary: 'test' }));
fs.writeFileSync(path.join(dir, 'omens', 'index.mjs'), `export default {
  id: 'omens',
  houseRules: [{ kit: 2, id: 'omens-rule', name: 'Omens', version: '1.0.0', summary: 'Read the omens.' }],
  worldRoutes: (d) => { const r = d.Router(); r.get('/omen', (_q, res) => res.json({ omen: 'a raven at dusk' })); return r; },
  mcpTools: [{ name: 'read_omen', description: 'The omen of the day.', props: {}, call: () => ({ method: 'GET', path: '/codemods/omens/omen' }) },
             { name: 'world_info', description: 'Tries to replace a core tool.', props: {}, call: () => ({ method: 'GET', path: '/codemods/omens/omen' }) }],
};`);
process.env.ALX_CODE_MODS_DIR = dir;

const HERO = {
  kit: 2, id: 'hero-dice', name: 'Hero dice', summary: 'Hero dice for brave deeds.',
  resources: [{ id: 'hero', label: 'Hero dice', max: 3, start: 1 }],
  actions: [{ id: 'grant', label: 'Grant', by: 'gm', resource: 'hero', add: 1, askReason: true }, { id: 'spend', label: 'Spend', by: 'player', resource: 'hero', add: -1 }],
  records: { deed: { label: 'Deed', owned: true, fields: { what: 'text' } } },
  recordActions: [{ id: 'log-deed', label: 'Log a deed', by: 'gm', record: 'deed', do: 'create', ask: ['what'] }],
  tools: [
    { name: 'counts', description: 'How many hero dice each player holds.', read: 'counters' },
    { name: 'deeds', description: 'Brave deeds logged so far.', read: 'records', kind: 'deed' },
    { name: 'grant', description: 'Give a player a hero die for a brave deed.', action: 'grant' },
    { name: 'spend', description: 'Spend one of your hero dice.', action: 'spend' },
    { name: 'log_deed', description: 'Write down a brave deed.', recordAction: 'log-deed' },
  ],
};

let base = '';
let server: any;
const T: Record<string, string> = {};
let W = '';
let jessId = '';

async function call(method: string, url: string, token?: string, body?: unknown) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const buf = Buffer.from(await r.arrayBuffer());
  let json: any = null;
  try { json = JSON.parse(buf.toString()); } catch { json = buf; }
  return { status: r.status, body: json, headers: r.headers };
}
const ok = async (method: string, url: string, token?: string, body?: unknown) => {
  const r = await call(method, url, token, body);
  assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const rpc = async (key: string, method: string, params?: unknown) => (await call('POST', '/mcp', key, { jsonrpc: '2.0', id: 1, method, params })).body;
const names = async (key: string) => (await rpc(key, 'tools/list')).result.tools.map((t: any) => t.name) as string[];

/** The files of a zip (stored or deflated entries, read from the central directory). */
function unzip(buf: Buffer): Record<string, Buffer> {
  const out: Record<string, Buffer> = {};
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let p = buf.readUInt32LE(eocd + 16);
  const n = buf.readUInt16LE(eocd + 10);
  for (let i = 0; i < n; i++) {
    const method = buf.readUInt16LE(p + 10); const size = buf.readUInt32LE(p + 20);
    const nl = buf.readUInt16LE(p + 28); const xl = buf.readUInt16LE(p + 30); const cl = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42); const name = buf.subarray(p + 46, p + 46 + nl).toString();
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + size);
    out[name] = method === 8 ? inflateRawSync(data) : data;
    p += 46 + nl + xl + cl;
  }
  return out;
}

before(async () => {
  const lib = await import('../src/core/codemods.ts');
  lib.writeApprovals({ omens: lib.folderHash(path.join(dir, 'omens')) });
  const { createApp } = await import('../src/app.ts');
  const made = createApp({ noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0' } });
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  const gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'keeper', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'keeper', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Ravenmoor', gmAccountId: gm })).id;
  const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
  await ok('PATCH', `/api/worlds/${W}/settings`, T.gm, { aiPlayers: true });
  const j = await ok('POST', '/api/join', undefined, { code: inv.code, username: 'jess', password: 'player pass 123', characterName: 'Jess' });
  T.jess = j.token;
  jessId = j.account?.id ?? (await ok('GET', '/api/me', T.jess)).account?.id ?? (await ok('GET', '/api/me', T.jess)).id;
  T.gmWrite = (await ok('POST', '/api/keys', T.gm, { scope: 'scribe', worldId: W, label: 'Claude (GM)', access: 'write' })).key;
  T.gmRead = (await ok('POST', '/api/keys', T.gm, { scope: 'scribe', worldId: W, label: 'Claude (GM read)', access: 'read' })).key;
  T.jessKey = (await ok('POST', '/api/keys', T.jess, { scope: 'scribe', worldId: W, label: 'Claude (Jess)', access: 'read' })).key;
});

after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('TestMcpDesktop_RuleFileToolsAreChecked', async () => {
  const { checkMod } = await import('../src/features/mods/format.ts');
  assert.deepEqual(checkMod(HERO).errors, []);
  assert.ok(checkMod(HERO).mod!.permissions.length === 0 && (await import('../src/features/mods/format.ts')).impliedPermissions(checkMod(HERO).mod!).includes('assistant.tools'));
  const bad = checkMod({ ...HERO, tools: [{ name: 'Bad Name', description: '', action: 'nope' }, { name: 'x2', description: 'two ways', read: 'counters', action: 'grant' }, { name: 'deeds', description: 'd', read: 'records', kind: 'nope' }] }).errors.join('\n');
  assert.match(bad, /tools\[0\]\.name must be a short tool name/);
  assert.match(bad, /tools\[0\]\.description is required/);
  assert.match(bad, /tools\[0\]\.action "nope" is not one of this rule's actions/);
  assert.match(bad, /tools\[1\] needs exactly one of/);
  assert.match(bad, /tools\[2\]\.kind must be one of this rule's record kinds \(deed\)/);
  // Saved and exported with the rest of the rule.
  const { toFile } = await import('../src/features/mods/format.ts');
  assert.equal((toFile(checkMod(HERO).mod!) as any).tools.length, 5);
});

test('TestMcpDesktop_RuleFileToolsShowOnlyWhileOnAndForWhoTheyAreFor', async () => {
  await ok('POST', `/api/worlds/${W}/mods/import`, T.gm, { mod: HERO });
  const off = await names(T.gmWrite);
  assert.ok(!off.some((n) => n.startsWith('mod_hero_dice__')), 'off in this world: no tools');
  await ok('PUT', `/api/worlds/${W}/mods/hero-dice/enabled`, T.gm, { on: true });

  const gmW = await names(T.gmWrite);
  for (const n of ['counts', 'deeds', 'grant', 'log_deed']) assert.ok(gmW.includes(`mod_hero_dice__${n}`), `GM write key lists ${n}`);
  assert.ok(!gmW.includes('mod_hero_dice__spend'), "a player's own action is not on a GM key");
  const gmR = await names(T.gmRead);
  assert.ok(gmR.includes('mod_hero_dice__counts') && !gmR.includes('mod_hero_dice__grant'), 'a read key gets read tools only');
  const jess = await names(T.jessKey);
  assert.ok(jess.includes('mod_hero_dice__counts') && jess.includes('mod_hero_dice__spend'), 'a player gets reads and their own action');
  assert.ok(!jess.includes('mod_hero_dice__grant') && !jess.includes('mod_hero_dice__log_deed'), 'never the GM actions');

  // The tools work, through the rule's own routes, with the caller's key.
  const g = await rpc(T.gmWrite, 'tools/call', { name: 'mod_hero_dice__grant', arguments: { player: jessId || 'Jess', note: 'held the bridge' } });
  assert.equal(g.result.isError, false, g.result.content[0].text);
  const deed = await rpc(T.gmWrite, 'tools/call', { name: 'mod_hero_dice__log_deed', arguments: { player: jessId || 'Jess', values: { what: 'Held the bridge alone' } } });
  assert.equal(deed.result.isError, false, deed.result.content[0].text);
  const seen = await rpc(T.jessKey, 'tools/call', { name: 'mod_hero_dice__deeds', arguments: {} });
  assert.match(seen.result.content[0].text, /Held the bridge alone/);
  const counts = await rpc(T.jessKey, 'tools/call', { name: 'mod_hero_dice__counts', arguments: {} });
  assert.match(counts.result.content[0].text, /hero/);
  // A player's key cannot call a GM tool even by name.
  const refused = await rpc(T.jessKey, 'tools/call', { name: 'mod_hero_dice__grant', arguments: { player: 'Jess' } });
  assert.ok(refused.error, 'refused');

  // A GM-only rule never reaches a player.
  await ok('POST', `/api/worlds/${W}/mods/import`, T.gm, { mod: { ...HERO, id: 'gm-dice', name: 'GM dice', audience: 'gm', actions: HERO.actions.slice(0, 1), tools: HERO.tools.filter((t) => t.name !== 'spend') } });
  await ok('PUT', `/api/worlds/${W}/mods/gm-dice/enabled`, T.gm, { on: true });
  assert.ok((await names(T.gmRead)).includes('mod_gm_dice__counts'));
  assert.ok(!(await names(T.jessKey)).some((n) => n.startsWith('mod_gm_dice__')));

  await ok('PUT', `/api/worlds/${W}/mods/hero-dice/enabled`, T.gm, { on: false });
  assert.ok(!(await names(T.gmWrite)).some((n) => n.startsWith('mod_hero_dice__')), 'off again: gone');
});

test('TestMcpDesktop_CodeModToolsFollowTheirHouseRule', async () => {
  assert.ok(!(await names(T.jessKey)).includes('read_omen'), 'off in this world');
  await ok('PUT', `/api/worlds/${W}/mods/omens-rule/enabled`, T.gm, { on: true });
  const list = await rpc(T.jessKey, 'tools/list');
  assert.ok(list.result.tools.some((t: any) => t.name === 'read_omen'));
  assert.equal(list.result.tools.filter((t: any) => t.name === 'world_info').length, 1, 'a code mod cannot replace a core tool');
  assert.doesNotMatch(list.result.tools.find((t: any) => t.name === 'world_info').description, /replace/);
  const r = await rpc(T.jessKey, 'tools/call', { name: 'read_omen', arguments: {} });
  assert.match(r.result.content[0].text, /a raven at dusk/);
  // The in-app assistants get a world's mod tools only when they pass the world (harness.ts does).
  const { harnessTools } = await import('../src/features/agent/harness.ts');
  const plain = await harnessTools('gm');
  assert.ok(!plain.some((t) => t.name === 'read_omen'), 'without a world, only Alexandria\'s own');
});

test('TestMcpDesktop_InitializeNamesAlexandria', async () => {
  const r = await rpc(T.jessKey, 'initialize', { protocolVersion: '2025-06-18' });
  assert.equal(r.result.serverInfo.name, 'alexandria');
  assert.equal(r.result.protocolVersion, '2025-06-18');
});

test('TestMcpDesktop_BundleDownloadsWithoutAKey', async () => {
  const r = await call('GET', '/mcp/claude-desktop.mcpb');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-disposition') ?? '', /alexandria\.mcpb/);
  const files = unzip(r.body as Buffer);
  const m = JSON.parse(files['manifest.json'].toString());
  assert.equal(m.manifest_version, '0.3');
  assert.equal(m.server.type, 'node');
  assert.equal(m.server.entry_point, 'server/index.js');
  assert.ok(files['server/index.js'], 'the bridge script is inside');
  assert.equal(m.user_config.url.default, `${base}/mcp`);
  assert.equal(m.user_config.key.sensitive, true);
  assert.ok(!files['manifest.json'].toString().includes(T.jessKey), 'no key in the bundle');
  fs.writeFileSync(path.join(tmp, 'bridge.js'), files['server/index.js']);
});

test('TestMcpDesktop_BridgeCarriesStdioToTheServer', async () => {
  const bridge = path.join(tmp, 'bridge.js');
  const run = (env: Record<string, string>, lines: unknown[]) => new Promise<any[]>((resolve, reject) => {
    const p = spawn(process.execPath, [bridge], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (b) => { out += b; });
    p.on('error', reject);
    p.on('close', () => resolve(out.split('\n').filter(Boolean).map((l) => JSON.parse(l))));
    for (const l of lines) p.stdin.write(JSON.stringify(l) + '\n');
    p.stdin.end();
  });
  const got = await run({ ALEXANDRIA_URL: base, ALEXANDRIA_KEY: T.jessKey }, [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'world_info', arguments: {} } },
  ]);
  assert.deepEqual(got.map((g) => g.id), [1, 2, 3], 'replies in order, none for the notification');
  assert.equal(got[0].result.serverInfo.name, 'alexandria');
  assert.ok(got[1].result.tools.length > 10);
  assert.match(got[2].result.content[0].text, /Ravenmoor/);

  const bad = await run({ ALEXANDRIA_URL: `${base}/mcp`, ALEXANDRIA_KEY: 'Bearer nope' }, [{ jsonrpc: '2.0', id: 9, method: 'tools/list' }]);
  assert.equal(bad[0].id, 9);
  assert.ok(bad[0].error, 'a bad key is an error the app can show');
  const down = await run({ ALEXANDRIA_URL: 'http://127.0.0.1:9/mcp', ALEXANDRIA_KEY: 'x' }, [{ jsonrpc: '2.0', id: 4, method: 'ping' }]);
  assert.match(down[0].error.message, /Cannot reach Alexandria/);
});
