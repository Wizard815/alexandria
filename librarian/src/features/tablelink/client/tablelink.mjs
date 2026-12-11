#!/usr/bin/env node
// Alexandria Table Link: a small companion app for the GM's PC, beside Arkenforge.
//
// It tells Alexandria where things stand on the table, so Minerva can play creature turns from real positions:
//   - Material Plane: it connects to the Material Plane sensor (the IR tracker over the TV) on your home network and
//     sends where each mini's base stands. Name each base on Alexandria's Table Link page.
//   - Screen look: when Alexandria asks (a button, or Minerva before a creature's turn), it takes a picture of the
//     screen Arkenforge's player view is on, and Alexandria's vision model reads where the tokens are.
// Nothing is sent anywhere but your Alexandria server. It needs Node.js 22 or newer and nothing else.
//
// Run:   node tablelink.mjs --alexandria https://your-alexandria --key alx_tl_... --sensor ws://192.168.1.50 --screen 2
// Or put the same settings in tablelink.json next to this file: {"alexandria": "...", "key": "...", "sensor": "...", "screen": 2}
// Options:
//   --alexandria  your Alexandria address
//   --key         the Table Link key from Alexandria (GM → Setup → Table Link)
//   --sensor      the Material Plane sensor (or Material Companion) address, e.g. ws://materialsensor.local or
//                 ws://192.168.1.50:3000. Leave it out without Material Plane.
//   --screen      which screen the Arkenforge player view (the TV) is on: 1, 2, ... (default 1)
//   --no-look     never take screen pictures
//   --once-look   take one screen picture, send it, and stop (a test)
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const VERSION = '1.0.0';
const HELLO_MS = 3000;
const BASES_MS = 800;

export function readConfig(argv = process.argv.slice(2), dir = path.dirname(fileURLToPath(import.meta.url))) {
  let file = {};
  try { file = JSON.parse(fs.readFileSync(path.join(dir, 'tablelink.json'), 'utf8')); } catch { /* none */ }
  const cfg = { alexandria: '', key: '', sensor: '', screen: 1, look: true, onceLook: false, ...file };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = argv[i + 1];
    if (a === '--alexandria') { cfg.alexandria = v; i++; }
    else if (a === '--key') { cfg.key = v; i++; }
    else if (a === '--sensor') { cfg.sensor = v; i++; }
    else if (a === '--screen') { cfg.screen = Number(v) || 1; i++; }
    else if (a === '--no-look') cfg.look = false;
    else if (a === '--once-look') cfg.onceLook = true;
  }
  cfg.alexandria = String(cfg.alexandria || process.env.ALX_URL || '').replace(/\/+$/, '');
  cfg.key = String(cfg.key || process.env.ALX_TABLELINK_KEY || '');
  if (cfg.sensor && !/^wss?:\/\//.test(cfg.sensor)) cfg.sensor = `ws://${cfg.sensor}`;
  return cfg;
}

/** The positions of Material Plane bases from the sensor's messages: base id → last place (0..4095). A mini whose light goes off stays where it was. */
export function makeBases() {
  const at = new Map();
  let changed = false;
  return {
    take(msg) {
      let data = msg;
      if (typeof msg === 'string') { try { data = JSON.parse(msg); } catch { return; } }
      // Through Material Companion the sensor's message comes wrapped.
      if (data && data.data && data.data.status) data = data.data;
      if (!data || data.status !== 'IR data' || !Array.isArray(data.irPoints)) return;
      // A base sends command 1 (moving) or 129 (put down); the pen and remote send others.
      if (data.command > 1 && data.command !== 129) return;
      const id = Number(data.id);
      if (!Number.isInteger(id) || id <= 0) return;
      const p = data.irPoints[0];
      if (!p || p.x === -9999 || p.y === -9999 || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
      const x = Math.max(0, Math.min(4095, Math.round(p.x))), y = Math.max(0, Math.min(4095, Math.round(p.y)));
      const was = at.get(id);
      if (was && Math.abs(was.x - x) < 8 && Math.abs(was.y - y) < 8) return;
      at.set(id, { id: String(id), x, y });
      changed = true;
    },
    /** The bases that moved since the last call, or null. */
    flush() { if (!changed) return null; changed = false; return [...at.values()]; },
  };
}

async function api(cfg, method, p, body, type) {
  const r = await fetch(`${cfg.alexandria}/api/tablelink${p}`, {
    method,
    headers: { Authorization: `Bearer ${cfg.key}`, ...(body !== undefined ? { 'Content-Type': type || 'application/json' } : {}) },
    body: body === undefined ? undefined : type ? body : JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Alexandria answered ${r.status}`);
  return j;
}

const run = (cmd, args) => new Promise((res, rej) => execFile(cmd, args, { timeout: 20000, windowsHide: true }, (e, _o, err) => (e ? rej(new Error(String(err || e.message).slice(0, 300))) : res())));

/** A picture of one screen, as PNG bytes. Windows: PowerShell; macOS: screencapture; Linux: grim, gnome-screenshot or ImageMagick. */
export async function screenshot(screen = 1, platform = process.platform) {
  const file = path.join(os.tmpdir(), `tablelink-${process.pid}.png`);
  try {
    if (platform === 'win32') {
      const ps = `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $all=[System.Windows.Forms.Screen]::AllScreens; $s=$all[[Math]::Min(${Math.max(0, screen - 1)}, $all.Length-1)]; $b=New-Object System.Drawing.Bitmap $s.Bounds.Width,$s.Bounds.Height; $g=[System.Drawing.Graphics]::FromImage($b); $g.CopyFromScreen($s.Bounds.Location,[System.Drawing.Point]::Empty,$s.Bounds.Size); $b.Save('${file.replace(/'/g, "''")}',[System.Drawing.Imaging.ImageFormat]::Png)`;
      await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps]);
    } else if (platform === 'darwin') {
      await run('screencapture', ['-x', '-D', String(screen), file]);
    } else {
      const tries = [['grim', [file]], ['gnome-screenshot', ['-f', file]], ['import', ['-window', 'root', file]]];
      let ok = false, last = null;
      for (const [c, a] of tries) { try { await run(c, a); ok = true; break; } catch (e) { last = e; } }
      if (!ok) throw new Error(`No screenshot tool worked (grim, gnome-screenshot or ImageMagick's import): ${last?.message ?? ''}`);
    }
    return fs.readFileSync(file);
  } finally { try { fs.unlinkSync(file); } catch { /* gone */ } }
}

function connectSensor(cfg, bases, log) {
  if (!cfg.sensor) return { state: () => 'off', stop() {} };
  if (typeof WebSocket !== 'function') { log('This Node.js has no WebSocket: use Node.js 22 or newer for Material Plane.'); return { state: () => 'no WebSocket', stop() {} }; }
  let ws = null, state = 'connecting', stopped = false, timer = null;
  const open = () => {
    if (stopped) return;
    try { ws = new WebSocket(cfg.sensor); } catch (e) { state = `bad address: ${e.message}`; return; }
    ws.onopen = () => { state = 'connected'; log(`Material Plane: connected to ${cfg.sensor}`); };
    ws.onmessage = (m) => bases.take(String(m.data));
    ws.onclose = () => { if (state === 'connected') log('Material Plane: the sensor went away, trying again'); state = 'reconnecting'; timer = setTimeout(open, 5000); };
    ws.onerror = () => { /* onclose follows */ };
  };
  open();
  return { state: () => state, stop() { stopped = true; clearTimeout(timer); try { ws?.close(); } catch { /* closed */ } } };
}

async function main() {
  const cfg = readConfig();
  const log = (s) => console.log(`${new Date().toLocaleTimeString()}  ${s}`);
  if (!cfg.alexandria || !cfg.key) {
    console.log('Alexandria Table Link: set --alexandria and --key (or tablelink.json). See the top of this file.');
    process.exit(2);
  }
  const look = async () => {
    const img = await screenshot(cfg.screen);
    const r = await api(cfg, 'POST', '/look', img, 'image/png');
    log(`Screen look sent: ${r.note}`);
  };
  if (cfg.onceLook) { await api(cfg, 'POST', '/hello', { version: VERSION, sensor: cfg.sensor, screen: `screen ${cfg.screen}` }); await look(); return; }
  const bases = makeBases();
  const sensor = connectSensor(cfg, bases, log);
  let looking = false, first = true;
  const hello = async () => {
    try {
      const h = await api(cfg, 'POST', '/hello', { version: VERSION, sensor: cfg.sensor ? `${cfg.sensor} (${sensor.state()})` : '', screen: cfg.look ? `screen ${cfg.screen}` : 'off' });
      if (first) { log(`Linked to ${h.world || 'Alexandria'}.${h.version && h.version !== VERSION ? ` A newer Table Link (${h.version}) is on the Table Link page.` : ''}`); first = false; }
      if (h.look && cfg.look && !looking) { looking = true; await look().catch((e) => log(`Screen look failed: ${e.message}`)); looking = false; }
    } catch (e) { log(e.message); }
  };
  setInterval(hello, HELLO_MS);
  setInterval(async () => {
    const list = bases.flush();
    if (list) await api(cfg, 'PUT', '/bases', { bases: list }).catch((e) => log(`Bases not sent: ${e.message}`));
  }, BASES_MS);
  await hello();
  log(`Running. ${cfg.sensor ? 'Watching Material Plane.' : 'No Material Plane sensor set.'} ${cfg.look ? `Screen looks from screen ${cfg.screen}.` : 'Screen looks off.'} Ctrl+C stops.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e.message); process.exit(1); });
