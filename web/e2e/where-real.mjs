// "Can Minerva find where everyone is?" with REAL models (OpenRouter; Hy4 Flash for chat and pictures by default).
// One fight, the same seven creatures in the same squares, reaches Alexandria every way we support:
//   exact positions: Owlbear Rodeo, Roll20 (the Mod's tokens event), Foundry VTT (the real module on a stand-in
//   world), Table Link with Material Plane bases, Table Link with an IR touch frame (TUIO touches named by a screen
//   look), Alexandria's own map with a square grid and with hexes;
//   pictures read by the vision model: a top-down VTT screenshot with names, the same without names (only the token
//   art), a phone photo of a real table at an angle (name flags on the minis), the same photo without flags, and a
//   3D game screenshot at a low angle.
// For each, Minerva answers three questions in a fresh chat (who is next to the Ogre, how far Brindle is from Goblin 2,
// which enemy is nearest Brindle), scored against the board Alexandria built; for pictures, the board is also scored
// against the truth (who was found, and how far off the distances between them are).
// Skipped unless WHERE_REAL=1 (it calls paid models, a few cents). Run from web/ after npm run build:
//   NODE_USE_ENV_PROXY=1 WHERE_REAL=1 WHERE_OUT=/tmp/where node e2e/where-real.mjs
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { chromium, root, startScript, tmpDir } from './lib.mjs';
import { foundryWorld } from './foundry-world.mjs';

if (process.env.WHERE_REAL !== '1') { console.log('where-real: skipped (set WHERE_REAL=1; it calls paid models)'); process.exit(0); }
const OR = 'https://openrouter.ai/api/v1';
const KEY = process.env.ASSISTANT_KEY || 'sk-or-proxy';
const CHAT = process.env.ASSISTANT_CHAT || 'tencent/hy4-flash';
const VISION = process.env.WHERE_VISION || CHAT;
const OUT = process.env.WHERE_OUT || tmpDir('where-out');
const ONLY = (process.env.WHERE_ONLY || '').split(',').filter(Boolean);
// WHERE_NOCHAT=1: only read the boards (a vision-model comparison); Minerva is not asked.
const NOCHAT = process.env.WHERE_NOCHAT === '1';
const PICS = (process.env.WHERE_PICS || '').split(',').filter(Boolean);
fs.mkdirSync(OUT, { recursive: true });
const usage = async () => { try { return (await (await fetch(`${OR}/key`, { headers: { Authorization: `Bearer ${KEY}` } })).json())?.data?.usage ?? null; } catch { return null; } };
const spend0 = await usage();
const PORT = Number(process.env.WHERE_PORT || 8231);
const base = `http://127.0.0.1:${PORT}`;
const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('where'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const j = async (m, p, tok, b, type) => {
  const r = await fetch(base + p, { method: m, headers: { 'Content-Type': type || 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) });
  const x = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${m} ${p} -> ${r.status} ${JSON.stringify(x).slice(0, 300)}`);
  return x;
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- the fight: 16 x 10 squares, top-left square of each creature, size in squares ----
const COLS = 16, ROWS = 10;
const TRUTH = [
  { name: 'Ogre', x: 3, y: 3, s: 2, foe: true, art: '👹' },
  { name: 'Goblin 1', x: 10, y: 2, s: 1, foe: true, art: '👺', tag: '1' },
  { name: 'Goblin 2', x: 12, y: 7, s: 1, foe: true, art: '👺', tag: '2' },
  { name: 'Wolf', x: 6, y: 5, s: 1, foe: true, art: '🐺' },
  { name: 'Brindle', x: 13, y: 2, s: 1, foe: false, art: '🧝' },
  { name: 'Mira', x: 5, y: 4, s: 1, foe: false, art: '🧙‍♀️' },
  { name: 'Tamsin', x: 4, y: 5, s: 1, foe: false, art: '🤺' },
];
const center = (t) => ({ x: t.x + t.s / 2, y: t.y + t.s / 2 });
/** 5e distance (every diagonal 5 ft), edge to edge, as the board counts it. */
const feet = (a, b) => {
  const gx = Math.max(0, Math.round(Math.abs(a.x - b.x) - (a.w + b.w) / 2)), gy = Math.max(0, Math.round(Math.abs(a.y - b.y) - (a.h + b.h) / 2));
  return (Math.max(gx, gy) + 1) * 5;
};
const box = (t) => ({ ...center(t), w: t.s, h: t.s });
const QUESTIONS = [
  { id: 'next', text: 'On the battle board, who is standing right next to the Ogre?' },
  { id: 'far', text: 'How far is Brindle from Goblin 2?' },
  { id: 'near', text: 'Which enemy is nearest to Brindle, and how far away is it?' },
];

// ---- pictures of the fight ----
const CELL = 80;
const tokenHtml = (t, labels) => {
  const d = t.s * CELL - 10, c = center(t);
  const ring = t.foe ? '#d0503c' : '#3fb6a8';
  return `<div style="position:absolute;left:${c.x * CELL - d / 2}px;top:${c.y * CELL - d / 2}px;width:${d}px;height:${d}px;border-radius:50%;background:radial-gradient(#3a3530,#1c1a18);border:4px solid ${ring};display:flex;align-items:center;justify-content:center;font-size:${d * 0.55}px;box-shadow:0 4px 10px #000a">${t.art}</div>`
    + (labels ? `<div style="position:absolute;left:${c.x * CELL - 70}px;top:${c.y * CELL + d / 2 - 4}px;width:140px;text-align:center;font:600 15px sans-serif;color:#fff;text-shadow:0 0 3px #000,0 0 3px #000">${t.name}</div>` : '')
    + (!labels && t.tag ? `<div style="position:absolute;left:${c.x * CELL + d / 2 - 22}px;top:${c.y * CELL + d / 2 - 22}px;width:22px;height:22px;border-radius:50%;background:#fff;color:#000;font:700 14px sans-serif;display:flex;align-items:center;justify-content:center">${t.tag}</div>` : '');
};
const decor = `<div style="position:absolute;left:${0}px;top:${8 * CELL}px;width:${3 * CELL}px;height:${2 * CELL}px;background:#2b2f36;border:3px solid #555"></div>
  <div style="position:absolute;left:${8 * CELL}px;top:${0}px;width:${CELL}px;height:${5 * CELL}px;background:#2b2f36;border:3px solid #555"></div>
  <div style="position:absolute;left:${14 * CELL + 10}px;top:${8 * CELL + 10}px;width:${CELL - 20}px;height:${CELL - 20}px;background:#6b4a26;border:3px solid #a07838"></div>`;
const flat = (labels) => `<html><body style="margin:0;background:#111"><div style="position:relative;width:${COLS * CELL}px;height:${ROWS * CELL}px;background:repeating-linear-gradient(0deg,#0000 0 ${CELL - 2}px,#0006 ${CELL - 2}px ${CELL}px),repeating-linear-gradient(90deg,#0000 0 ${CELL - 2}px,#0006 ${CELL - 2}px ${CELL}px),radial-gradient(circle at 30% 40%,#5b5346,#3b362e 70%);">${decor}${TRUTH.map((t) => tokenHtml(t, labels)).join('')}</div></body></html>`;

/** A table in perspective: the mat lies flat, the minis stand up (photo: a phone over the table; game: a low 3D camera). */
const require = createRequire(path.join(root, 'librarian/package.json'));
const ARD = new (require('js-aruco2/src/aruco.js').AR.Dictionary)('ARUCO_MIP_36h12');
/** A printed corner marker (white card, marker middle on the grid corner): ids 0-3 = front-left, front-right, back-right, back-left. */
const markerHtml = (id, x, y) => { const s = CELL * 0.9; return `<div style="position:absolute;left:${x - s / 2}px;top:${y - s / 2}px;width:${s}px;height:${s}px;background:#fff;padding:${s * 0.12}px;box-sizing:border-box">${ARD.generateSVG(id).replace('<svg', '<svg width="100%" height="100%"')}</div>`; };
const tilted = (kind, flags, markers = false) => {
  const tilt = kind === 'game' ? 64 : 52;
  const mat = kind === 'game'
    ? `background:repeating-linear-gradient(0deg,#0000 0 ${CELL - 3}px,#0003 ${CELL - 3}px ${CELL}px),repeating-linear-gradient(90deg,#0000 0 ${CELL - 3}px,#0003 ${CELL - 3}px ${CELL}px),radial-gradient(circle at 60% 40%,#7a6a52,#4a4034 80%);`
    : `background:repeating-linear-gradient(0deg,#0000 0 ${CELL - 2}px,#24496a ${CELL - 2}px ${CELL}px),repeating-linear-gradient(90deg,#0000 0 ${CELL - 2}px,#24496a ${CELL - 2}px ${CELL}px),#e9e2cf;`;
  const minis = TRUTH.map((t) => {
    const c = center(t), h = t.s * CELL * 1.25;
    const baseD = t.s * CELL * 0.8;
    const flag = flags && (!t.foe || t.tag) ? `<div style="font:700 ${kind === 'game' ? 20 : 18}px sans-serif;background:${kind === 'game' ? '#000b' : '#fff'};color:${kind === 'game' ? (t.foe ? '#ff8a7a' : '#8af0e0') : '#000'};padding:2px 8px;border:${kind === 'game' ? '0' : '2px solid #000'};border-radius:4px;white-space:nowrap;margin-bottom:4px">${kind === 'game' ? t.name : t.tag ?? t.name}</div>${kind === 'game' ? `<div style="width:70px;height:7px;background:#400;margin:0 auto 4px"><div style="width:${t.foe ? 70 : 55}%;height:100%;background:${t.foe ? '#e33' : '#3c3'}"></div></div>` : ''}` : '';
    return `<div style="position:absolute;left:${c.x * CELL - baseD / 2}px;top:${c.y * CELL - baseD / 2}px;width:${baseD}px;height:${baseD}px;border-radius:50%;background:${kind === 'game' ? 'radial-gradient(#0008,#0000 70%)' : '#222'};"></div>
      <div style="position:absolute;left:${c.x * CELL - 100}px;top:${c.y * CELL - h}px;width:200px;height:${h}px;transform-origin:50% 100%;transform:rotateX(-${tilt}deg);display:flex;flex-direction:column;align-items:center;justify-content:flex-end">
        ${flag}<div style="font-size:${h * 0.7}px;line-height:1;filter:drop-shadow(0 6px 4px #0008)">${t.art}</div></div>`;
  }).join('');
  const props = kind === 'game' ? '' : `<div style="position:absolute;left:${8 * CELL}px;top:0;width:${CELL}px;height:${5 * CELL}px;background:#888;transform-origin:50% 100%;"></div>`;
  return `<html><body style="margin:0;width:1280px;height:900px;overflow:hidden;background:${kind === 'game' ? 'linear-gradient(#1a2233,#0b0e14)' : 'linear-gradient(#6b5a48,#3d3228)'};perspective:${kind === 'game' ? 800 : 1100}px;perspective-origin:50% ${kind === 'game' ? 10 : 0}%">
    <div style="position:absolute;left:0;top:${kind === 'game' ? 120 : 60}px;width:${COLS * CELL}px;height:${ROWS * CELL}px;transform-style:preserve-3d;transform:${markers ? 'translateY(-20px) scale(0.6) ' : ''}rotateX(${tilt}deg) ${kind === 'game' ? 'rotateZ(-8deg) scale(1.05)' : ''};${mat}">${props}${markers ? markerHtml(0, 0, ROWS * CELL) + markerHtml(1, COLS * CELL, ROWS * CELL) + markerHtml(2, COLS * CELL, 0) + markerHtml(3, 0, 0) : ''}${minis}</div>
    ${kind === 'game' ? '<div style="position:absolute;left:20px;bottom:20px;font:600 18px sans-serif;color:#cde">Turn 3 · Ogre\'s turn</div>' : ''}</body></html>`;
};

async function shoot(browser, name, html, size) {
  const page = await browser.newPage({ viewport: size, deviceScaleFactor: 1 });
  await page.setContent(html);
  await page.waitForTimeout(150);
  const file = path.join(OUT, `${name}.png`);
  await page.screenshot({ path: file });
  await page.close();
  return file;
}

// ---- scoring ----
const results = [];
const names = TRUTH.map((t) => t.name);
function expectedFrom(board) {
  // What the board Alexandria built says (the engine's answer Minerva should repeat).
  const at = Object.fromEntries(board.placed.map((p) => [p.name, p]));
  const tok = (n) => { const p = at[n]; const t = p && board.current.tokens.find((x) => x.id === p.token); return t ? { x: t.x, y: t.y, w: t.w, h: t.h } : null; };
  const hex = board.current.grid && board.current.grid !== 'square';
  return { tok, hex };
}
function scoreAnswers(ans, exp) {
  const low = (s) => s.toLowerCase();
  const has = (s, n) => new RegExp(`\\b${n.replace(' ', '\\s*')}s?\\b`, 'i').test(s) || (/^Goblin/.test(n) && /\bgoblins\b/i.test(s));
  const out = {};
  // A name is claimed as next to the Ogre when it sits in a sentence or list line that does not push it away
  // ("the Wolf is 10 ft away", "the goblins are farther off").
  // A lead-in ending with ':' ("the Wolf, Mira and Tamsin are near the Ogre:") claims nothing; the lines after it do.
  const parts = ans.next.split(/(?<=[.;!?:])\s+|\s+[-*•]\s+|\n|(?<=\))\s+(?=[A-Z])/).filter((p) => p && !/:\W*$/.test(p.trim()));
  const away = /farther|further|not (next|adjacent)|isn'?t|aren'?t|\b(1\d|[2-9]\d|\d{3})\s*(ft|feet)|away from/i;
  const claimed = names.filter((n) => n !== 'Ogre' && parts.some((p) => has(p, n) && !away.test(p)));
  out.next = exp.next.length ? JSON.stringify([...claimed].sort()) === JSON.stringify([...exp.next].sort()) : /no one|nobody|none/i.test(ans.next);
  out.claimed = claimed;
  out.far = exp.far === null ? /not on|can'?t|unknown|no /i.test(ans.far) : new RegExp(`\\b${exp.far}\\s*(ft|feet|foot)`, 'i').test(ans.far);
  out.near = exp.near ? has(ans.near, exp.near.name) && new RegExp(`\\b${exp.near.ft}\\s*(ft|feet|foot)`, 'i').test(low(ans.near)) : true;
  return out;
}
function engineExpect(board) {
  const { tok } = expectedFrom(board);
  const ogre = tok('Ogre'), brindle = tok('Brindle'), g2 = tok('Goblin 2');
  const hex = board.current.grid && board.current.grid !== 'square';
  const dist = (a, b) => (a && b ? (hex ? null : feet(a, b)) : null);
  return { ogre, brindle, g2, tok, hex, dist };
}

let browser;
try {
  const admin = (await j('POST', '/api/admin-auth/login', null, { username: 'admin', password: 'library admin 123' })).token;
  const prov = await j('POST', '/api/admin/models/providers', admin, { name: 'OpenRouter', kind: 'openai-compatible', baseUrl: OR, apiKey: KEY, location: 'cloud' });
  const pid = prov.provider?.id ?? prov.id;
  await j('PUT', '/api/admin/models', admin, { jobs: { chat: { providerId: pid, model: CHAT, enabled: true, options: { reasoning: 'off', maxConcurrent: 2 } }, vision: { providerId: pid, model: VISION, enabled: true, options: { reasoning: 'off' } } } });
  const tok = (await j('POST', '/api/auth/login', null, { username: 'gm', password: 'game master 123' })).token;
  const WID = (await j('GET', '/api/worlds', tok))[0].id;
  const P = `/api/worlds/${WID}`;
  for (const c of (await j('GET', `${P}/live/combat`, tok)).combatants ?? []) await j('DELETE', `${P}/live/combatants/${c.id}`, tok);
  // The ogre has its stat block (Large), as at a real table: a base or a touch is a point, the stat block says how big.
  const ogrePage = (await j('PUT', `${P}/library/pages`, tok, { path: 'gm/Ogre', visibility: 'gm', markdown: '# Ogre\n\n*Large giant, chaotic evil*\n\n**AC** 11 · **HP** 59 · **Speed** 40 ft.\n\n### Actions\n\n**Greatclub.** Melee Weapon Attack: +6 to hit, reach 5 ft., one target. Hit: 13 (2d8 + 4) bludgeoning damage.\n' })).id;
  for (const [i, t] of TRUTH.entries()) await j('POST', `${P}/live/combatants`, tok, { name: t.name, initiative: 20 - i, hp: 20, maxHp: 20, ac: 13, ...(t.name === 'Ogre' ? { statblockPage: ogrePage } : {}) });

  const read = async (who) => (await j('GET', `${P}/battlemap/read?combatant=${encodeURIComponent(who)}`, tok)).text;
  const ask = async (text) => {
    const chat = await j('POST', `${P}/agent/chats`, tok, {});
    await j('POST', `${P}/agent/chats/${chat.id}/messages`, tok, { text });
    let c;
    for (let i = 0; i < 600; i++) { c = await j('GET', `${P}/agent/chats/${chat.id}`, tok); if (!c.busy) break; await wait(250); }
    const m = [...(c.messages ?? [])].reverse().find((x) => x.role === 'assistant');
    const tools = (c.messages ?? []).flatMap((x) => x.tools ?? x.toolCalls ?? []).map((x) => x.name ?? x.tool).filter(Boolean);
    return { text: String(m?.text ?? m?.body ?? m?.content ?? '').replace(/\s+/g, ' ').trim(), tools };
  };

  /** Pin a board, read what Alexandria built, ask Minerva, score both. */
  async function evaluate(source, key, extra = {}) {
    await j('PATCH', `${P}/settings`, tok, { battleBoard: key });
    const board = await j('GET', `${P}/battlemap`, tok);
    if (!board.current) { results.push({ source, error: 'no board', ...extra }); return; }
    const e = engineExpect(board);
    // Expected answers from the board itself (what read_board tells Minerva).
    const fromOgre = await read('Ogre'), fromBrindle = await read('Brindle');
    const ftOf = (txt, n) => { const m = new RegExp(`- ${n}\\b[^\\n]*?(\\d+) ft from`, 'i').exec(txt); return m ? Number(m[1]) : null; };
    const next = names.filter((n) => n !== 'Ogre' && ftOf(fromOgre, n) === 5);
    const far = ftOf(fromBrindle, 'Goblin 2');
    const foes = ['Ogre', 'Goblin 1', 'Goblin 2', 'Wolf'].map((n) => ({ name: n, ft: ftOf(fromBrindle, n) })).filter((x) => x.ft !== null).sort((a, b) => a.ft - b.ft);
    const exp = { next, far, near: foes[0] && (!foes[1] || foes[1].ft > foes[0].ft) ? foes[0] : null };
    const truthNext = ['Mira', 'Tamsin'];
    // On hexes Brindle and Goblin 2 are 30 ft apart (hex steps), not 25: that is the grid, not a mistake.
    const hexBoard = !!board.current.grid && board.current.grid !== 'square';
    const boardRight = { next: JSON.stringify([...next].sort()) === JSON.stringify(truthNext), far: far === (hexBoard ? 30 : 25), near: exp.near?.name === 'Goblin 1' && exp.near?.ft === 15 };
    const ans = {};
    const tools = new Set();
    if (!NOCHAT) for (const q of QUESTIONS) { const a = await ask(q.text); ans[q.id] = a.text; a.tools.forEach((t) => tools.add(t)); }
    const minerva = NOCHAT ? null : scoreAnswers(ans, exp);
    // Pictures: who was found and how far off the distances between them are, against the truth.
    let found = null, distErr = null;
    if (extra.picture) {
      const { tok: at } = expectedFrom(board);
      const seen = names.filter((n) => at(n));
      found = `${seen.length}/${names.length}`;
      const errs = [];
      for (let i = 0; i < seen.length; i++) for (let k = i + 1; k < seen.length; k++) {
        const A = TRUTH.find((t) => t.name === seen[i]), B = TRUTH.find((t) => t.name === seen[k]);
        errs.push(Math.abs(feet(box(A), box(B)) - feet(at(seen[i]), at(seen[k]))));
      }
      distErr = errs.length ? Math.round((errs.reduce((a, b) => a + b, 0) / errs.length) * 10) / 10 : null;
    }
    const r = { source, board: board.current.name, boardRight, expected: exp, minerva, answers: ans, tools: [...tools], found, distErr, ...extra };
    results.push(r);
    console.log(`${source}: board ${Object.values(boardRight).filter(Boolean).length}/3 right ${minerva ? ` · Minerva ${[minerva.next, minerva.far, minerva.near].filter(Boolean).length}/3 matches the board` : ''}${found ? ` · found ${found}, distances off by ${distErr} ft on average` : ''}`);
  }
  const want = (s) => !ONLY.length || ONLY.includes(s);

  // ---- exact positions ----
  if (want('owlbear')) {
    const k = (await j('POST', `${P}/owlbear/key`, tok, {})).key;
    await j('PUT', '/api/owlbear/tokens', k, { name: 'Cave', feet: 5, tokens: TRUTH.map((t) => ({ id: t.name, name: t.name, ...center(t), w: t.s, h: t.s })) });
    await evaluate('Owlbear Rodeo', 'owlbear:room');
  }
  if (want('roll20')) {
    const k = (await j('POST', `${P}/roll20/key`, tok, {})).key;
    await j('POST', '/api/roll20/bridge/hello', k, { mode: 'mod', mod: '1.1.0' });
    await j('POST', '/api/roll20/bridge/events', k, { instance: 'where', events: [{ seq: 1, t: 'tokens', page: { id: 'cave', name: 'Cave', cols: COLS, rows: ROWS, feet: 5 }, list: TRUTH.map((t, i) => ({ id: `r${i}`, name: t.name, ...center(t), w: t.s, h: t.s })) }] });
    await evaluate('Roll20', 'roll20:cave');
  }
  let fd = null;
  if (want('foundry')) {
    const k = (await j('POST', `${P}/foundry/key`, tok, {})).key;
    const png = (() => { const crc = (b) => { let c = ~0; for (const x of b) { c ^= x; for (let q = 0; q < 8; q++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; }; const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); }; const ih = Buffer.alloc(13); ih.writeUInt32BE(160, 0); ih.writeUInt32BE(100, 4); ih[8] = 8; const raw = Buffer.alloc(161 * 100, 0x90); for (let y = 0; y < 100; y++) raw[y * 161] = 0; return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]); })();
    fd = foundryWorld(base, k, png);
    // The stand-in's own three tokens leave; the fight's seven come in (40 px squares on a 40 x 25 scene).
    for (const t of [fd.jt, fd.tt, fd.gt]) fd.keep.tokens.delete(t.id);
    for (const t of TRUTH) fd.fv.addToken(fd.keep, t.name, null, t.x, t.y, { width: t.s, height: t.s, disposition: t.foe ? -1 : 1 });
    await fd.start();
    await j('POST', `${P}/foundry/scenes/${fd.keep.id}/import`, tok, {});
    for (let i = 0; i < 60; i++) { const b = await j('GET', `${P}/battlemap`, tok); if (b.boards.some((x) => x.key === `foundry:${fd.keep.id}` && x.tokens >= 7)) break; await wait(300); }
    await evaluate('Foundry VTT', `foundry:${fd.keep.id}`);
    fd.stop();
  }
  const tlKey = async () => { try { await j('DELETE', `${P}/tablelink/key`, tok); } catch { /* none */ } return (await j('POST', `${P}/tablelink/key`, tok, {})).key; };
  const S = (v, span) => Math.round((v / span) * 4096);
  if (want('materialplane')) {
    const k = await tlKey();
    await j('POST', '/api/tablelink/hello', k, { version: '1.1.0', sensor: 'ws://sensor (connected)', screen: 'screen 2' });
    await j('PATCH', `${P}/settings`, tok, { tablelinkGrid: { cols: COLS, rows: ROWS, left: 0, top: 0, feet: 5 }, tablelinkBases: Object.fromEntries(TRUTH.map((t, i) => [String(i + 1), t.name])) });
    // Bases sit at the mini's center; big minis read 1 square wide (a base is a point), as at a real table.
    await j('PUT', '/api/tablelink/bases', k, { bases: TRUTH.map((t, i) => ({ id: i + 1, x: S(center(t).x, COLS), y: S(center(t).y, ROWS) })) });
    await evaluate('Table Link: Material Plane bases', 'tablelink:table');
  }

  browser = await chromium.launch();
  const shots = {
    vttNames: await shoot(browser, 'vtt-names', flat(true), { width: COLS * CELL, height: ROWS * CELL }),
    vttArt: await shoot(browser, 'vtt-art-only', flat(false), { width: COLS * CELL, height: ROWS * CELL }),
    photoFlags: await shoot(browser, 'photo-name-flags', tilted('photo', true), { width: 1280, height: 900 }),
    photoPlain: await shoot(browser, 'photo-plain', tilted('photo', false), { width: 1280, height: 900 }),
    game: await shoot(browser, 'game-3d', tilted('game', true), { width: 1280, height: 900 }),
    photoMarkers: await shoot(browser, 'photo-markers', tilted('photo', true, true), { width: 1280, height: 900 }),
    photoMarkersPlain: await shoot(browser, 'photo-markers-plain', tilted('photo', false, true), { width: 1280, height: 900 }),
  };
  if (process.env.WHERE_SHOTS_ONLY === '1') throw new Error('shots only');
  const send = (file, kind) => j('POST', `${P}/tablelink/picture?kind=${kind}`, tok, fs.readFileSync(file), 'image/png');

  if (want('tuio')) {
    // An IR touch frame: minis in the beams are touches with no names; one screen look names them.
    const k = await tlKey();
    await j('PATCH', `${P}/settings`, tok, { tablelinkGrid: { cols: COLS, rows: ROWS, left: 0, top: 0, feet: 5 }, tablelinkBases: {} });
    await send(shots.vttNames, 'screen');
    const t = await j('PUT', '/api/tablelink/touches', k, { touches: TRUTH.map((x) => ({ x: S(center(x).x, COLS), y: S(center(x).y, ROWS) })) });
    console.log('  touches named:', t.touches.map((x) => x.name).join(', '));
    await evaluate('Table Link: IR touch frame + screen look', 'tablelink:table', { touchNames: t.touches.map((x) => x.name) });
  }
  if (want('grid')) {
    for (const [kind, pic] of [['square', 'sq'], ['hex-pointy', 'hex']]) {
      await j('PUT', `${P}/battlemap/grid`, tok, { map: 'cave', pic, kind, cols: COLS, aspect: COLS / ROWS, feet: 5 });
      for (const t of TRUTH) { const c = center(t); await j('POST', `${P}/battlemap/pieces`, tok, { map: 'cave', pic, x: (c.x / COLS) * 100, y: (c.y / ROWS) * 100, label: t.name, side: t.foe ? 'foe' : 'friend', size: t.s }); }
      await evaluate(`Alexandria map, ${kind === 'square' ? 'square grid' : 'hex grid'}`, `alexandria:cave|${pic}`);
      // The next grid's pieces are new marks on the same map: clear these.
      for (const m of await j('GET', `${P}/map/cave/marks`, tok)) await j('DELETE', `${P}/map/cave/marks/${m.id}`, tok);
      await j('PUT', `${P}/battlemap/grid`, tok, { map: 'cave', pic, kind: 'none' });
    }
  }
  // ---- pictures ----
  if (want('pictures')) {
    await tlKey();
    await j('PATCH', `${P}/settings`, tok, { tablelinkGrid: { cols: COLS, rows: ROWS, left: 0, top: 0, feet: 5 }, tablelinkBases: {} });
    for (const [label, file, kind, key] of [
      ['Picture: top-down VTT screenshot with names', shots.vttNames, 'screen', 'tablelink:table'],
      ['Picture: top-down, token art only', shots.vttArt, 'screen', 'tablelink:table'],
      ['Picture: phone photo, name flags on the minis', shots.photoFlags, 'photo', 'tablelink:picture'],
      ['Picture: phone photo, no flags', shots.photoPlain, 'photo', 'tablelink:picture'],
      ['Picture: 3D game screenshot', shots.game, 'game', 'tablelink:picture'],
      ['Picture: phone photo, name flags + corner markers', shots.photoMarkers, 'photo', 'tablelink:picture'],
      ['Picture: phone photo, corner markers, no flags', shots.photoMarkersPlain, 'photo', 'tablelink:picture'],
    ]) {
      if (PICS.length && !PICS.some((p) => path.basename(file).startsWith(p))) continue;
      const r = await send(file, kind);
      console.log(`  ${label}: ${r.note}: ${r.tokens.map((t) => `${t.name}@${t.col},${t.row}`).join(' ')}`);
      await evaluate(label, key, { picture: path.basename(file), read: r.tokens });
    }
  }
} catch (e) {
  results.push({ error: String(e?.stack ?? e) });
  console.error(e);
} finally {
  await browser?.close();
  srv.kill();
}
await wait(8000);
const spend1 = await usage();
const cost = spend0 !== null && spend1 !== null ? Math.round((spend1 - spend0) * 10000) / 10000 : null;
fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ chat: CHAT, vision: VISION, cost, results }, null, 2));
console.log(`where-real: done · cost ${cost ?? 'unknown'} · ${OUT}/results.json`);
