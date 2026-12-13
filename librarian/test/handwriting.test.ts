// Handwriting intake: PDF pages split and fingerprinted, a new version reads only the pages that changed, the GM's
// pages stay GM-only until shown (whole or line by line), a player's notes are theirs alone, the vision request
// carries no classified text, the queue waits with no model, and folders become documents. All with fake models.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { makePdf, readPdf, pdfDate } from '../src/features/handwriting/pdf.ts';
import { composeBody, safeLine } from '../src/features/handwriting/store.ts';
import { cleanReading } from '../src/features/handwriting/reader.ts';
import { exifOrientation, orientFilters, renderPage, sniff } from '../src/features/handwriting/images.ts';
import { redactMarkdown } from '../src/core/policy.ts';

const HOST = 'http://vision.test';
/** A "JPEG" whose bytes say what is written on it: the fake vision model reads that back. */
const jpeg = (text: string) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`TEXT:${text}:END`), Buffer.from([0xff, 0xd9])]);

interface Call { body: any; raw: string }
function fakeVision(real: typeof fetch) {
  const calls: Call[] = [];
  const f = (async (input: any, init?: any) => {
    const url = String(typeof input === 'string' ? input : input.url ?? input);
    if (!url.startsWith(HOST)) return real(input, init);
    const raw = typeof init?.body === 'string' ? init.body : '';
    const json = (o: unknown) => new Response(JSON.stringify(o), { headers: { 'Content-Type': 'application/json' } });
    if (url.endsWith('/models')) return json({ data: [{ id: 'fake-vision', architecture: { input_modalities: ['text', 'image'] } }] });
    if (url.endsWith('/embeddings')) { const b = JSON.parse(raw); return json({ data: (Array.isArray(b.input) ? b.input : [b.input]).map((_x: unknown, i: number) => ({ index: i, embedding: [0.1, 0.2, 0.3] })) }); }
    const body = JSON.parse(raw || '{}');
    calls.push({ body, raw });
    let content = 'A quiet session.';
    for (const m of body.messages ?? []) {
      if (!Array.isArray(m.content)) continue;
      for (const part of m.content) {
        const u = part?.image_url?.url ?? '';
        if (!u) continue;
        const bytes = Buffer.from(u.slice(u.indexOf(',') + 1), 'base64').toString('latin1');
        const t = /TEXT:([\s\S]*?):END/.exec(bytes)?.[1];
        content = t ? t.replace(/\\n/g, '\n') : 'Unreadable [?] page';
      }
    }
    return json({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
  }) as unknown as typeof fetch;
  return { fetch: f, calls };
}

let base = '';
let server: any;
let deps: any;
let tmp = '';
const T: Record<string, string> = {};
const ID: Record<string, string> = {};
let W = '';
let fake: ReturnType<typeof fakeVision>;
const H = () => `/api/worlds/${W}/handwriting`;

async function call(method: string, url: string, token?: string, body?: unknown, raw?: Buffer) {
  const headers: Record<string, string> = { ...(token ? { Authorization: `Bearer ${token}` } : {}) };
  if (raw) headers['Content-Type'] = 'application/octet-stream';
  else if (body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch(base + url, { method, headers, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
  const text = await r.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, body: json };
}
const ok = async (method: string, url: string, token?: string, body?: unknown, raw?: Buffer) => {
  const r = await call(method, url, token, body, raw);
  assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const upload = (token: string, bytes: Buffer, q: string) => ok('POST', `${H()}/docs?wait=1&${q}`, token, undefined, bytes);
const visionCalls = () => fake.calls.filter((c) => c.raw.includes('image_url'));

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-handwriting-'));
  fake = fakeVision(fetch);
  const made = createApp({
    noScheduler: true, dataDir: path.join(tmp, 'data'), vaultsDir: path.join(tmp, 'vaults'), fetch: fake.fetch,
    env: {
      ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0', ALX_HANDWRITING_PDF: 'embedded', ALX_HANDWRITING_PHOTO: 'none',
      ALX_MODEL_CHAT_URL: `${HOST}/v1`, ALX_MODEL_CHAT_MODEL: 'fake-chat', ALX_MODEL_VISION_URL: `${HOST}/v1`, ALX_MODEL_VISION_MODEL: 'fake-vision',
    },
  });
  deps = made.deps;
  server = made.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  T.admin = (await ok('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
  ID.gm = (await ok('POST', '/api/admin/accounts', T.admin, { username: 'keeper', password: 'gm password 123' })).account.id;
  T.gm = (await ok('POST', '/api/auth/login', undefined, { username: 'keeper', password: 'gm password 123' })).token;
  W = (await ok('POST', '/api/admin/worlds', T.admin, { name: 'Inkwell', gmAccountId: ID.gm })).id;
  for (const name of ['jess', 'tom']) {
    const inv = await ok('POST', `/api/worlds/${W}/invites`, T.gm, { role: 'player' });
    const j = await ok('POST', '/api/join', undefined, { code: inv.code, username: name, password: 'player pass 123', characterName: name === 'jess' ? 'Jessamine' : 'Tomas' });
    T[name] = j.token;
    ID[name] = j.account.id;
  }
  // Names: one the players know, one only the GM knows.
  await ok('PUT', `/api/worlds/${W}/library/pages`, T.gm, { path: 'NPCs/Senshi Peakiel.md', body: 'A ranger of the north.', visibility: 'party' });
  await ok('PUT', `/api/worlds/${W}/library/pages`, T.gm, { path: 'Secrets/Vault of Xyzzarine.md', body: 'Where the crown is hidden.', visibility: 'gm' });
});

after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('TestHandwriting_PdfPagesAreSplitAndFingerprinted', () => {
  const a = readPdf(makePdf([{ text: 'one' }, { text: 'two' }, { text: 'three', jpeg: jpeg('three') }]));
  assert.equal(a.pages.length, 3);
  assert.equal(new Set(a.pages.map((p) => p.hash)).size, 3, 'each page has its own fingerprint');
  assert.equal(a.pages[0].jpeg, null);
  assert.ok(a.pages[2].jpeg?.includes(Buffer.from('TEXT:three')), 'a scanned page carries its picture');
  assert.equal(a.created, '2026-11-20T19:30:00.000Z');
  // The same pages compressed another way are the same pages; a changed page is not.
  const b = readPdf(makePdf([{ text: 'one' }, { text: 'two, changed' }, { text: 'three', jpeg: jpeg('three') }, { text: 'four' }], { compress: true }));
  assert.equal(b.pages.length, 4);
  assert.equal(b.pages[0].hash, a.pages[0].hash);
  assert.notEqual(b.pages[1].hash, a.pages[1].hash);
  assert.equal(b.pages[2].hash, a.pages[2].hash);
  assert.throws(() => readPdf(Buffer.from('not a pdf')), /not a PDF/);
  assert.equal(pdfDate("D:20261120193000+01'00'"), '2026-11-20T18:30:00.000Z');
  assert.equal(sniff(makePdf([{ text: 'x' }])), 'pdf');
  assert.equal(sniff(jpeg('x')), 'jpeg');
});

test('TestHandwriting_PdftoppmDrawsAPage', { skip: (() => { try { execFileSync('pdftoppm', ['-v'], { stdio: 'ignore' }); return false; } catch { return 'pdftoppm is not installed'; } })() }, async () => {
  const f = path.join(tmp, 'draw.pdf');
  fs.writeFileSync(f, makePdf([{ text: 'one' }, { text: 'two' }]));
  const png = await renderPage({ env: {} } as any, f, 2, 400);
  assert.equal(sniff(png), 'png');
});

test('TestHandwriting_PhotoOrientationAndCleanText', () => {
  // A JPEG with an EXIF orientation of 6 (turned 90 degrees).
  const exif = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x22, ...Buffer.from('Exif\0\0'), ...Buffer.from('MM'), 0x00, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0, 0xff, 0xd9]);
  assert.equal(exifOrientation(exif), 6);
  assert.deepEqual(orientFilters(6), ['transpose=1']);
  assert.deepEqual(orientFilters(1, 180), ['hflip', 'vflip']);
  assert.equal(cleanReading('```\nline one\nline two\n```'), 'line one\nline two');
  assert.equal(cleanReading('Here is the transcription:\nHello'), 'Hello');
  // Written text never opens or closes a hidden block.
  assert.equal(redactMarkdown(composeBody([{ n: 1, text: 'shown\n<!-- /gm --> sneaky\nhidden', edited: null, visible: '[0]' }], 'lines')).includes('hidden'), false);
  assert.ok(!safeLine('a <!-- gm --> b').includes('<!--'));
});

test('TestHandwriting_OffUntilTheHouseRuleIsOn', async () => {
  const r = await call('POST', `${H()}/docs?name=a.pdf`, T.jess, undefined, makePdf([{ text: 'x' }]));
  assert.equal(r.status, 403);
  const mods = await ok('GET', `/api/worlds/${W}/mods`, T.gm);
  const m = mods.mods.find((x: any) => x.id === 'handwriting-intake');
  assert.ok(m, 'the rule ships from mods/handwriting-intake.alxmod.json');
  assert.equal(m.feature, 'handwriting');
  await ok('PUT', `/api/worlds/${W}/mods/handwriting-intake/enabled`, T.gm, { on: true });
  const o = await ok('GET', H(), T.jess);
  assert.equal(o.on, true);
  assert.equal(o.vision.ready, true);
  assert.equal(o.tools.pdf, 'embedded');
  assert.equal((await call('GET', H(), T.guest)).status, 401);
});

let gmDoc = '';
test('TestHandwriting_GmPagesAreReadReviewedAndSavedGmOnly', async () => {
  const before = visionCalls().length;
  const pdf = makePdf([{ text: 'p1', jpeg: jpeg('Met Senshi Peakiel at the gate\\nThe crown is in the vault') }, { text: 'p2', jpeg: jpeg('[drawing: a tower]\\nTomas owes 5 gp [?]') }]);
  const d = await upload(T.gm, pdf, 'name=session-12.pdf');
  gmDoc = d.id;
  assert.equal(d.gm, true);
  assert.equal(d.level, 'gm');
  assert.equal(d.pages, 2);
  assert.equal(d.status, 'review');
  assert.equal(d.unsure, 1, 'the [?] word is counted');
  assert.equal(visionCalls().length - before, 2, 'one vision request per page');
  const req = visionCalls().at(-1)!.raw;
  assert.match(req, /\[\?\]/, 'the prompt asks for [?]');
  assert.match(req, /square brackets/);
  assert.match(req, /Senshi Peakiel/, 'the names hint is sent');
  assert.match(req, /Jessamine/);
  assert.match(req, /Xyzzarine/, "the GM's hint has the GM's names");
  const full = await ok('GET', `${H()}/docs/${gmDoc}`, T.gm);
  assert.equal(full.pages[0].text, 'Met Senshi Peakiel at the gate\nThe crown is in the vault');
  assert.equal(full.pages[0].status, 'review');
  assert.ok(full.pages[0].url.startsWith('/api/media/handwriting/'));
  const img = await fetch(base + full.pages[0].url);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/jpeg');
  // Players never see it.
  assert.equal((await call('GET', `${H()}/docs/${gmDoc}`, T.jess)).status, 404);
  assert.equal((await ok('GET', `${H()}/docs`, T.jess)).length, 0);
  assert.equal((await call('PUT', `${H()}/docs/${gmDoc}/pages/1`, T.jess, { text: 'x' })).status, 404);
  // Fix a word, save: a GM-only library page.
  await ok('PUT', `${H()}/docs/${gmDoc}/pages/2`, T.gm, { text: '[drawing: a tower]\nTomas owes 5 gp' });
  const saved = await ok('POST', `${H()}/docs/${gmDoc}/save`, T.gm);
  assert.equal(saved.status, 'done');
  assert.equal(saved.path, 'Handwriting/session 12.md');
  const page = await ok('GET', `/api/worlds/${W}/library/pages/${encodeURIComponent(saved.pageId)}`, T.gm);
  assert.match(page.body ?? page.markdown ?? JSON.stringify(page), /## Page 2/);
  assert.equal((await call('GET', `/api/worlds/${W}/library/pages/${encodeURIComponent(saved.pageId)}`, T.jess)).status, 404);
  const fm = page.frontmatter ?? {};
  assert.deepEqual(fm.tags, ['handwriting']);
  assert.match(String(fm.method), /Oracle \(fake-vision\)/);
});

test('TestHandwriting_NewVersionRereadsOnlyChangedPages', async () => {
  const before = visionCalls().length;
  const v2 = makePdf([{ text: 'p1', jpeg: jpeg('Met Senshi Peakiel at the gate\\nThe crown is in the vault') }, { text: 'p2 again', jpeg: jpeg('Tomas paid back 5 gp') }, { text: 'p3', jpeg: jpeg('Next: the docks') }], { compress: true });
  const r = await ok('POST', `${H()}/docs/${gmDoc}/file?wait=1`, T.gm, undefined, v2);
  assert.deepEqual(r.changed, [2, 3]);
  assert.equal(visionCalls().length - before, 2, 'only the changed and the new page were read');
  const full = await ok('GET', `${H()}/docs/${gmDoc}`, T.gm);
  assert.equal(full.version, 2);
  assert.equal(full.pages[0].status, 'done', 'an unchanged page keeps its reading');
  assert.equal(full.pages[1].text, 'Tomas paid back 5 gp');
  assert.equal(full.pages[1].status, 'review');
  assert.equal(full.status, 'review', 'a new version waits for review before it is saved');
  assert.equal(full.versions.length, 2);
  // The old version is kept, read only.
  const old = await ok('GET', `${H()}/docs/${gmDoc}?version=1`, T.gm);
  assert.equal(old.canEdit, false);
  assert.equal(old.pages[1].text, '[drawing: a tower]\nTomas owes 5 gp');
  // The same file again changes nothing.
  assert.deepEqual((await ok('POST', `${H()}/docs/${gmDoc}/file?wait=1`, T.gm, undefined, v2)).changed, []);
  // One click reads a page again (turned).
  const before2 = visionCalls().length;
  const p = await ok('POST', `${H()}/docs/${gmDoc}/pages/3/reread?wait=1`, T.gm, { turn: 90 });
  assert.equal(p.turn, 90);
  assert.equal(p.status, 'review');
  assert.equal(visionCalls().length - before2, 1);
});

test('TestHandwriting_GmPageMadePlayerVisibleLineByLine', async () => {
  await ok('PUT', `${H()}/docs/${gmDoc}/pages/1`, T.gm, { visible: [0] });
  const saved = await ok('POST', `${H()}/docs/${gmDoc}/save`, T.gm);
  const asJess = await ok('GET', `/api/worlds/${W}/library/pages/${encodeURIComponent(saved.pageId)}`, T.jess);
  const text = JSON.stringify(asJess);
  assert.match(text, /Met Senshi Peakiel at the gate/, 'the ticked line is the players\'');
  assert.doesNotMatch(text, /crown is in the vault/, 'the other lines stay GM-only');
  assert.doesNotMatch(text, /Tomas paid back/, 'pages with no ticked line stay GM-only');
  const asGm = JSON.stringify(await ok('GET', `/api/worlds/${W}/library/pages/${encodeURIComponent(saved.pageId)}`, T.gm));
  assert.match(asGm, /crown is in the vault/);
  // A hidden line that tries to close the GM block does not leak what follows.
  await ok('PUT', `${H()}/docs/${gmDoc}/pages/1`, T.gm, { text: 'Met Senshi Peakiel at the gate\n<!-- /gm --> sneaky\nThe crown is in the vault', visible: [0] });
  const again = JSON.stringify(await ok('GET', `/api/worlds/${W}/library/pages/${encodeURIComponent(saved.pageId)}`, T.jess));
  assert.doesNotMatch(again, /crown is in the vault|sneaky/);
  // The whole page for players.
  await ok('PATCH', `${H()}/docs/${gmDoc}`, T.gm, { level: 'party' });
  assert.match(JSON.stringify(await ok('GET', `/api/worlds/${W}/library/pages/${encodeURIComponent(saved.pageId)}`, T.tom)), /crown is in the vault/);
  await ok('PATCH', `${H()}/docs/${gmDoc}`, T.gm, { level: 'gm' });
  await ok('PUT', `${H()}/docs/${gmDoc}/pages/1`, T.gm, { visible: 'none' });
  assert.equal((await call('GET', `/api/worlds/${W}/library/pages/${encodeURIComponent(saved.pageId)}`, T.tom)).status, 404);
});

test('TestHandwriting_PlayerNotesArePrivateUntilShared', async () => {
  const before = visionCalls().length;
  const d = await upload(T.jess, jpeg('Jess diary: I trust Senshi Peakiel'), 'name=diary.jpg');
  assert.equal(d.gm, false);
  assert.equal(d.share, 'me');
  assert.equal(d.kind, 'photos');
  assert.equal(d.status, 'review');
  const req = visionCalls().slice(before).map((c) => c.raw).join('\n');
  assert.match(req, /Senshi Peakiel/, "a player's hint has the names players know");
  assert.doesNotMatch(req, /Xyzzarine/, "a player's hint never has a GM-only name");
  // Nobody else sees it: not Tom, not the GM.
  for (const who of ['tom', 'gm']) {
    assert.equal((await call('GET', `${H()}/docs/${d.id}`, T[who])).status, 404, `${who} cannot open it`);
    assert.ok(!(await ok('GET', `${H()}/docs`, T[who])).some((x: any) => x.id === d.id), `${who} does not list it`);
    assert.equal((await ok('GET', `${H()}/search?q=diary`, T[who])).length, 0);
    assert.equal((await call('POST', `${H()}/docs/${d.id}/save`, T[who])).status, 404);
  }
  const full = await ok('GET', `${H()}/docs/${d.id}`, T.jess);
  const img = await fetch(base + full.pages[0].url);
  assert.equal(img.status, 200);
  assert.equal((await ok('GET', `${H()}/search?q=trust`, T.jess)).length, 1);
  // A second photo is page 2.
  const two = await ok('POST', `${H()}/docs/${d.id}/file?wait=1`, T.jess, undefined, jpeg('Page two of the diary'));
  assert.deepEqual(two.changed, [2]);
  // Send to the GM: the GM may read it (and only read it).
  await ok('POST', `${H()}/docs/${d.id}/share`, T.jess, { to: 'gm' });
  assert.match(JSON.stringify(await ok('GET', `${H()}/docs/${d.id}`, T.gm)), /I trust Senshi Peakiel/);
  assert.equal((await call('PUT', `${H()}/docs/${d.id}/pages/1`, T.gm, { text: 'GM was here' })).status, 404, "the GM cannot write into a player's notes");
  assert.equal((await call('GET', `${H()}/docs/${d.id}`, T.tom)).status, 404);
  // Share with the party: a party page with her text only.
  const shared = await ok('POST', `${H()}/docs/${d.id}/share`, T.jess, { to: 'party' });
  assert.ok(shared.pageId);
  const asTom = JSON.stringify(await ok('GET', `/api/worlds/${W}/library/pages/${encodeURIComponent(shared.pageId)}`, T.tom));
  assert.match(asTom, /I trust Senshi Peakiel/);
  assert.doesNotMatch(asTom, /crown|Xyzzarine/, "a player's page never has the GM's text in it");
  // Back to only me: the page goes.
  await ok('POST', `${H()}/docs/${d.id}/share`, T.jess, { to: 'me' });
  assert.equal((await call('GET', `/api/worlds/${W}/library/pages/${encodeURIComponent(shared.pageId)}`, T.tom)).status, 404);
  assert.equal((await call('GET', `${H()}/docs/${d.id}`, T.gm)).status, 404);
  // Players can be kept out.
  await ok('PUT', `/api/worlds/${W}/mods/handwriting-intake/options`, T.gm, { players: false }).catch(async () => {
    await ok('PATCH', `/api/worlds/${W}/settings`, T.gm, { handwritingPlayers: false });
  });
  assert.equal((await call('POST', `${H()}/docs?name=x.jpg`, T.tom, undefined, jpeg('x'))).status, 403);
  await ok('PATCH', `/api/worlds/${W}/settings`, T.gm, { handwritingPlayers: true });
});

test('TestHandwriting_VisionRequestNeverCarriesClassifiedText', async () => {
  const secret = 'the silver key of the drowned abbey lies beneath the third pew on the left';
  await ok('PUT', `/api/worlds/${W}/library/pages`, T.gm, { path: 'Secrets/Abbey.md', body: `${secret}.`, visibility: 'classified' });
  const d = await upload(T.gm, jpeg('A plain page'), 'name=plain.jpg');
  assert.equal(d.status, 'review');
  const before = fake.calls.length;
  await ok('PATCH', `${H()}/docs/${d.id}`, T.gm, { note: `Remember ${secret}` });
  const p = await ok('POST', `${H()}/docs/${d.id}/pages/1/reread?wait=1`, T.gm, {});
  assert.equal(p.status, 'failed');
  assert.match(p.error, /classified/);
  assert.ok(!fake.calls.slice(before).some((c) => c.raw.includes('drowned abbey')), 'nothing with the classified text was sent');
  // A classified document is never sent at all.
  await ok('PATCH', `${H()}/docs/${d.id}`, T.gm, { note: '', level: 'classified' });
  const before2 = fake.calls.length;
  const q = await ok('POST', `${H()}/docs/${d.id}/pages/1/reread?wait=1`, T.gm, {});
  assert.equal(q.status, 'waiting');
  assert.match(q.error, /never sent/);
  assert.equal(fake.calls.length, before2);
});

test('TestHandwriting_SessionIsGuessedAndFeedsTheSessionLog', async () => {
  const s = await ok('POST', `/api/worlds/${W}/calendar`, T.gm, { title: 'Session 12', startsAt: '2026-11-20T18:00:00.000Z', endsAt: '2026-11-20T23:00:00.000Z' });
  const sid = s.id ?? s.session?.id;
  const d = await upload(T.gm, makePdf([{ text: 'x', jpeg: jpeg('The party reached Gullhaven\\nThe mayor is a doppelganger') }]), 'name=night.pdf');
  assert.equal(d.session?.id, sid, 'the session is guessed from the date the PDF was made');
  assert.equal(d.sessionHow, 'guessed');
  await ok('PUT', `${H()}/docs/${d.id}/pages/1`, T.gm, { visible: [0] });
  await ok('POST', `${H()}/docs/${d.id}/save`, T.gm);
  const before = fake.calls.length;
  await ok('POST', `/api/worlds/${W}/sessionlog/drafts`, T.gm, { from: '2026-11-20T17:00:00.000Z', to: '2026-11-21T01:00:00.000Z' });
  const sent = fake.calls.slice(before).map((c) => c.raw).join('\n');
  assert.match(sent, /reached Gullhaven/, "the players' lines feed the draft");
  assert.doesNotMatch(sent, /doppelganger/, 'GM-only lines never do');
  // Picked by hand.
  const p = await ok('PATCH', `${H()}/docs/${d.id}`, T.gm, { sessionId: null });
  assert.equal(p.session, null);
});

test('TestHandwriting_NoVisionModelKeepsPagesWaiting', async () => {
  const t2 = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-handwriting-none-'));
  const made = createApp({ noScheduler: true, dataDir: path.join(t2, 'data'), vaultsDir: path.join(t2, 'vaults'), fetch: fake.fetch, env: { ALX_ADMIN_TABLE_LOGIN: '1', ALX_RATE_LIMIT: '0', ALX_HANDWRITING_PDF: 'embedded', ALX_HANDWRITING_PHOTO: 'none' } });
  const srv = made.app.listen(0);
  await new Promise((r) => srv.once('listening', r));
  const b2 = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const c2 = async (method: string, url: string, token?: string, body?: unknown, raw?: Buffer) => {
    const r = await fetch(b2 + url, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': raw ? 'application/octet-stream' : 'application/json' }, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
    const j = await r.json().catch(() => null);
    assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${JSON.stringify(j)}`);
    return j;
  };
  try {
    const admin = (await c2('POST', '/api/setup', undefined, { username: 'wizard', password: 'correct horse battery' })).token;
    const gmId = (await c2('POST', '/api/admin/accounts', admin, { username: 'keeper', password: 'gm password 123' })).account.id;
    const gm = (await c2('POST', '/api/auth/login', undefined, { username: 'keeper', password: 'gm password 123' })).token;
    const w = (await c2('POST', '/api/admin/worlds', admin, { name: 'Dry', gmAccountId: gmId })).id;
    await c2('PUT', `/api/worlds/${w}/mods/handwriting-intake/enabled`, gm, { on: true });
    const o = await c2('GET', `/api/worlds/${w}/handwriting`, gm);
    assert.equal(o.vision.ready, false);
    assert.match(o.vision.why, /No vision model/);
    const before = fake.calls.length;
    const d = await c2('POST', `/api/worlds/${w}/handwriting/docs?wait=1&name=a.pdf`, gm, undefined, makePdf([{ text: 'a', jpeg: jpeg('Kept safe') }, { text: 'b' }]));
    assert.equal(d.status, 'waiting');
    assert.equal(d.counts.waiting, 2);
    assert.match(d.error, /No vision model/);
    assert.equal(fake.calls.length, before, 'nothing was sent');
    // Nothing is lost: the owner can type it, or wait for a model.
    await c2('PUT', `/api/worlds/${w}/handwriting/docs/${d.id}/pages/2`, gm, { text: 'Typed by hand' });
    made.deps.env.ALX_MODEL_VISION_URL = `${HOST}/v1`;
    made.deps.env.ALX_MODEL_VISION_MODEL = 'fake-vision';
    const r = await c2('POST', `/api/worlds/${w}/handwriting/docs/${d.id}/retry?wait=1`, gm);
    assert.equal(r.counts.review, 2);
    const full = await c2('GET', `/api/worlds/${w}/handwriting/docs/${d.id}`, gm);
    assert.equal(full.pages[0].text, 'Kept safe');
    assert.equal(full.pages[1].text, 'Typed by hand');
  } finally { srv.close(); fs.rmSync(t2, { recursive: true, force: true }); }
});

test('TestHandwriting_FoldersBecomeDocuments', async () => {
  // The watched folder under ALX_DATA_DIR.
  const s = await ok('POST', `${H()}/sources`, T.gm, { kind: 'watch' });
  assert.ok(s.path.endsWith(path.join('handwriting-inbox', W)));
  assert.equal((await call('POST', `${H()}/sources`, T.jess, { kind: 'watch' })).status, 403);
  fs.writeFileSync(path.join(s.path, 'Quest notes.pdf'), makePdf([{ text: 'q', jpeg: jpeg('Find the lost bell') }]));
  const r = await ok('POST', `${H()}/sources/${s.id}/scan?wait=1`, T.gm);
  assert.equal(r.added, 1);
  const doc = (await ok('GET', `${H()}/docs`, T.gm)).find((x: any) => x.sourcePath === 'Quest notes.pdf');
  assert.equal(doc.origin, 'watch');
  assert.equal(doc.status, 'review');
  assert.equal((await ok('POST', `${H()}/sources/${s.id}/scan`, T.gm)).added, 0, 'a file seen before is not added again');
  // A changed file is a new version; a document switched off is left alone.
  fs.writeFileSync(path.join(s.path, 'Quest notes.pdf'), makePdf([{ text: 'q', jpeg: jpeg('Find the lost bell') }, { text: 'r', jpeg: jpeg('It rings at dusk') }]));
  fs.utimesSync(path.join(s.path, 'Quest notes.pdf'), new Date(), new Date(Date.now() + 5000));
  assert.equal((await ok('POST', `${H()}/sources/${s.id}/scan?wait=1`, T.gm)).updated, 1);
  const v2 = await ok('GET', `${H()}/docs/${doc.id}`, T.gm);
  assert.equal(v2.version, 2);
  assert.deepEqual(v2.versions[0].changed, [2]);
  await ok('PATCH', `${H()}/docs/${doc.id}`, T.gm, { enabled: false });
  fs.writeFileSync(path.join(s.path, 'Quest notes.pdf'), makePdf([{ text: 'z', jpeg: jpeg('All new') }]));
  fs.utimesSync(path.join(s.path, 'Quest notes.pdf'), new Date(), new Date(Date.now() + 9000));
  assert.equal((await ok('POST', `${H()}/sources/${s.id}/scan`, T.gm)).updated, 0);
  // The source's own switch.
  await ok('PATCH', `${H()}/sources/${s.id}`, T.gm, { enabled: false });
  assert.equal((await call('POST', `${H()}/sources/${s.id}/scan`, T.gm)).status, 409);
  // A vault folder that is already a library source (a reMarkable/Scrybble export in Obsidian).
  fs.mkdirSync(path.join(tmp, 'vaults', 'campaign', 'reMarkable'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'vaults', 'campaign', 'reMarkable', 'Map sketch.pdf'), makePdf([{ text: 'm', jpeg: jpeg('[drawing: the coast road]') }]));
  const lib = await ok('POST', `/api/admin/worlds/${W}/sources`, T.admin, { kind: 'vault', name: 'Campaign vault', config: { folder: 'campaign' } });
  const libId = lib.id ?? lib.source?.id;
  const ls = await ok('POST', `${H()}/sources`, T.gm, { kind: 'library', sourceId: libId, folder: 'reMarkable' });
  const r2 = await ok('POST', `${H()}/sources/${ls.id}/scan?wait=1`, T.gm);
  assert.equal(r2.added, 1);
  assert.equal((await call('POST', `${H()}/sources`, T.gm, { kind: 'library', sourceId: libId, folder: '../..' })).status, 400);
});

test('TestHandwriting_MinervaCanReadItForANewPage', async () => {
  const tools = await ok('GET', `/api/worlds/${W}/handwriting/docs/${gmDoc}/text`, T.gm);
  assert.equal(tools.pages.length, 3);
  assert.match(tools.pages[0].text, /Senshi/);
});
