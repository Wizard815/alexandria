#!/usr/bin/env node
// Alexandria Table Link: a small companion app for the GM's PC, beside Arkenforge.
//
// It tells Alexandria where things stand on the table, so Minerva can play creature turns from real positions:
//   - Material Plane: it connects to the Material Plane sensor (the IR tracker over the TV) on your home network and
//     sends where each mini's base stands. Name each base on Alexandria's Table Link page.
//   - Screen look: when Alexandria asks (a button, or Minerva before a creature's turn), it takes a picture of the
//     screen Arkenforge's player view is on, and Alexandria's vision model reads where the tokens are.
//   - Camera look: the same, but a picture from a camera over a real table (a webcam, or a phone running an IP camera
//     app), read as a photo at an angle. Or the window of a 3D game, read as a 3D view (--look game).
//   - TUIO: an IR touch frame ("laser" frame) on the TV, or a camera tracking printed markers (reacTIVision), sends
//     TUIO. Markers (2Dobj) are named bases like Material Plane's; touches (2Dcur, minis standing in the frame's
//     beams) keep their name while they stay put.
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
//   --look        what a look is: screen (a top-down TV view, the default), photo (a camera over a real table) or
//                 game (the screen shows a 3D game)
//   --camera      for --look photo: a webcam name (Windows: as in the Camera app; macOS: its number, 0 first; Linux:
//                 /dev/video0), needs ffmpeg; or an http(s) address that returns one picture (IP camera apps)
//   --tuio        a UDP port to listen for TUIO on (3333 is the usual one)
//   --once-look   take one picture, send it, and stop (a test)
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const VERSION = '1.1.0';
const HELLO_MS = 3000;
const BASES_MS = 800;

export function readConfig(argv = process.argv.slice(2), dir = path.dirname(fileURLToPath(import.meta.url))) {
  let file = {};
  try { file = JSON.parse(fs.readFileSync(path.join(dir, 'tablelink.json'), 'utf8')); } catch { /* none */ }
  const cfg = { alexandria: '', key: '', sensor: '', screen: 1, look: true, onceLook: false, lookKind: 'screen', camera: '', tuio: 0, ...file };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = argv[i + 1];
    if (a === '--alexandria') { cfg.alexandria = v; i++; }
    else if (a === '--key') { cfg.key = v; i++; }
    else if (a === '--sensor') { cfg.sensor = v; i++; }
    else if (a === '--screen') { cfg.screen = Number(v) || 1; i++; }
    else if (a === '--no-look') cfg.look = false;
    else if (a === '--look') { cfg.lookKind = ['screen', 'photo', 'game'].includes(v) ? v : 'screen'; i++; }
    else if (a === '--camera') { cfg.camera = v; i++; }
    else if (a === '--tuio') { cfg.tuio = Number(v) || 3333; i++; }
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

/** One picture from a camera: an http(s) snapshot address, or a webcam through ffmpeg. JPEG bytes. */
export async function cameraShot(camera, platform = process.platform) {
  if (/^https?:\/\//.test(camera)) {
    const r = await fetch(camera);
    if (!r.ok) throw new Error(`The camera answered ${r.status}`);
    return Buffer.from(await r.arrayBuffer());
  }
  const file = path.join(os.tmpdir(), `tablelink-cam-${process.pid}.jpg`);
  const input = platform === 'win32' ? ['-f', 'dshow', '-i', `video=${camera}`] : platform === 'darwin' ? ['-f', 'avfoundation', '-i', String(camera || '0')] : ['-f', 'v4l2', '-i', camera || '/dev/video0'];
  try {
    await run('ffmpeg', ['-y', '-loglevel', 'error', ...input, '-frames:v', '1', file]).catch((e) => { throw new Error(`ffmpeg could not take a picture (is ffmpeg installed and the camera free?): ${e.message}`); });
    return fs.readFileSync(file);
  } finally { try { fs.unlinkSync(file); } catch { /* gone */ } }
}

// ---- TUIO (1.1 over UDP): OSC bundles of /tuio/2Dobj (markers with an id) and /tuio/2Dcur (touches) ----

const pad4 = (n) => (n + 3) & ~3;
function oscString(buf, at) { let end = at; while (end < buf.length && buf[end] !== 0) end++; return [buf.toString('utf8', at, end), pad4(end + 1)]; }
/** OSC messages in a packet (bundles opened up): [{address, args}]. */
export function oscMessages(buf) {
  const out = [];
  const walk = (b) => {
    if (b.length >= 8 && b.toString('utf8', 0, 7) === '#bundle') {
      let at = 16;
      while (at + 4 <= b.length) { const n = b.readInt32BE(at); at += 4; if (n <= 0 || at + n > b.length) break; walk(b.subarray(at, at + n)); at += n; }
      return;
    }
    let [address, at] = oscString(b, 0);
    if (!address.startsWith('/')) return;
    let tags; [tags, at] = oscString(b, at);
    const args = [];
    for (const t of tags.slice(1)) {
      if (t === 'i') { args.push(b.readInt32BE(at)); at += 4; }
      else if (t === 'f') { args.push(b.readFloatBE(at)); at += 4; }
      else if (t === 's') { let v; [v, at] = oscString(b, at); args.push(v); }
      else break;
    }
    out.push({ address, args });
  };
  try { walk(buf); } catch { /* a broken packet */ }
  return out;
}

/** What TUIO says is on the table: markers as bases (sensor units 0..4095, like Material Plane) and touches. */
export function makeTuio() {
  const objs = new Map(), curs = new Map();
  let objChanged = false, curChanged = false;
  const S = (v) => Math.max(0, Math.min(4095, Math.round(v * 4096)));
  return {
    take(buf) {
      for (const m of oscMessages(buf)) {
        const [cmd, ...a] = m.args;
        if (m.address === '/tuio/2Dobj' && cmd === 'set' && a.length >= 4) {
          const id = Math.round(a[1]), x = S(a[2]), y = S(a[3]);
          const was = objs.get(id);
          if (!was || Math.abs(was.x - x) >= 8 || Math.abs(was.y - y) >= 8) { objs.set(id, { id: String(id), x, y }); objChanged = true; }
        } else if (m.address === '/tuio/2Dcur' && cmd === 'set' && a.length >= 3) {
          const sid = Math.round(a[0]), x = S(a[1]), y = S(a[2]);
          const was = curs.get(sid);
          if (!was || Math.abs(was.x - x) >= 8 || Math.abs(was.y - y) >= 8) { curs.set(sid, { x, y }); curChanged = true; }
        } else if (m.address === '/tuio/2Dcur' && cmd === 'alive') {
          const alive = new Set(a.map((v) => Math.round(v)));
          for (const sid of [...curs.keys()]) if (!alive.has(sid)) { curs.delete(sid); curChanged = true; }
        }
      }
    },
    flushBases() { if (!objChanged) return null; objChanged = false; return [...objs.values()]; },
    flushTouches() { if (!curChanged) return null; curChanged = false; return [...curs.values()]; },
  };
}

async function listenTuio(port, tuio, log) {
  const dgram = await import('node:dgram');
  const sock = dgram.createSocket('udp4');
  sock.on('message', (m) => tuio.take(m));
  sock.on('error', (e) => log(`TUIO: ${e.message}`));
  sock.bind(port, () => log(`TUIO: listening on UDP port ${port}`));
  return sock;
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
    const cam = cfg.lookKind === 'photo' && cfg.camera;
    const img = cam ? await cameraShot(cfg.camera) : await screenshot(cfg.screen);
    const r = await api(cfg, 'POST', `/look?kind=${cfg.lookKind}`, img, cam ? 'image/jpeg' : 'image/png');
    log(`${cam ? 'Camera' : 'Screen'} look sent: ${r.note}`);
  };
  if (cfg.onceLook) { await api(cfg, 'POST', '/hello', { version: VERSION, sensor: cfg.sensor, screen: `screen ${cfg.screen}` }); await look(); return; }
  const bases = makeBases();
  const sensor = connectSensor(cfg, bases, log);
  const tuio = makeTuio();
  if (cfg.tuio) await listenTuio(cfg.tuio, tuio, log);
  let looking = false, first = true;
  const hello = async () => {
    try {
      const h = await api(cfg, 'POST', '/hello', { version: VERSION, sensor: [cfg.sensor ? `${cfg.sensor} (${sensor.state()})` : '', cfg.tuio ? `TUIO on port ${cfg.tuio}` : ''].filter(Boolean).join(', '), screen: !cfg.look ? 'off' : cfg.lookKind === 'photo' && cfg.camera ? `camera ${cfg.camera}` : `screen ${cfg.screen}${cfg.lookKind === 'game' ? ' (3D game)' : ''}` });
      if (first) { log(`Linked to ${h.world || 'Alexandria'}.${h.version && h.version !== VERSION ? ` A newer Table Link (${h.version}) is on the Table Link page.` : ''}`); first = false; }
      if (h.look && cfg.look && !looking) { looking = true; await look().catch((e) => log(`Screen look failed: ${e.message}`)); looking = false; }
    } catch (e) { log(e.message); }
  };
  setInterval(hello, HELLO_MS);
  setInterval(async () => {
    const list = [...(bases.flush() ?? []), ...(tuio.flushBases() ?? [])];
    if (list.length) await api(cfg, 'PUT', '/bases', { bases: list }).catch((e) => log(`Bases not sent: ${e.message}`));
    const touches = tuio.flushTouches();
    if (touches) await api(cfg, 'PUT', '/touches', { touches }).catch((e) => log(`Touches not sent: ${e.message}`));
  }, BASES_MS);
  await hello();
  log(`Running. ${cfg.sensor ? 'Watching Material Plane.' : 'No Material Plane sensor set.'} ${cfg.look ? `Screen looks from screen ${cfg.screen}.` : 'Screen looks off.'} Ctrl+C stops.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e.message); process.exit(1); });
