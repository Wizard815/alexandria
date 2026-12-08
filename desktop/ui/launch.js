// Start-up screen when a server is saved: check it answers, then open it (replacing this page,
// so Back never returns here). When it does not answer (down, offline, or moved to another
// address) the person can try again, open the copy the service worker saved, or type a new
// address. Without this, a phone app whose server moved showed only "Webpage not available",
// and Change server lives inside the web app it could not load.
const invoke = window.__TAURI__.core.invoke;
const state = document.getElementById('state');
const down = document.getElementById('down');
let server = '';

async function reachable(base) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 5000);
  try { await fetch(base + '/health', { mode: 'no-cors', signal: ctl.signal, cache: 'no-store' }); return true; } catch { return false; } finally { clearTimeout(t); }
}

const open = () => location.replace(server + '/');

async function check() {
  down.hidden = true;
  state.textContent = 'Opening your server…';
  if (!server) server = (await invoke('get_server').catch(() => null)) || '';
  if (!server) { location.replace('index.html'); return; }
  if (await reachable(server)) { open(); return; }
  state.textContent = `Could not reach ${server}.`;
  down.hidden = false;
}

document.getElementById('retry').addEventListener('click', () => void check());
document.getElementById('saved').addEventListener('click', open);
document.getElementById('change').addEventListener('click', () => location.replace('index.html'));
void check();
