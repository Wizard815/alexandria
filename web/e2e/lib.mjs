// Shared parts of the browser crawlers (buttons.mjs, leaks.mjs).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
export const { chromium } = require('playwright');
export const here = path.dirname(new URL(import.meta.url).pathname);
export const root = path.resolve(here, '../..');

/** Start a script from librarian/scripts under Node's type stripping and wait until it prints `ready`. */
export async function startScript(script, args, ready, tag) {
  const srv = spawn(process.execPath, ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', script, ...args], { cwd: root, env: { ...process.env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  srv.stdout.on('data', (d) => { out += d; });
  srv.stderr.on('data', (d) => { out += d; if (process.env.E2E_VERBOSE) process.stderr.write(`[${tag}] ${d}`); });
  for (let i = 0; i < 300 && !out.includes(ready); i++) await new Promise((r) => setTimeout(r, 200));
  if (!out.includes(ready)) { console.log(out); srv.kill(); throw new Error(`${tag} did not start`); }
  return { srv, out };
}

export const tmpDir = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `alx-${name}-`));

export async function signIn(browser, base, user, pass, viewport, mobile, landing = /\/w\/saltreach/) {
  // E2E_DSF=2 for screenshots a person will look at.
  const ctx = await browser.newContext({ viewport, isMobile: !!mobile, hasTouch: !!mobile, ...(process.env.E2E_DSF ? { deviceScaleFactor: Number(process.env.E2E_DSF) } : {}) });
  const page = await ctx.newPage();
  await page.goto(base + '/login');
  await page.getByLabel(/username/i).fill(user);
  await page.getByLabel(/password/i).fill(pass);
  await page.getByRole('button', { name: /sign in|log in/i }).click();
  await page.waitForURL(landing, { timeout: 15000 });
  return { ctx, page };
}

export const GM_ROUTES = ['', 'codex', 'combat', 'quick', 'party', 'inbox', 'approvals', 'broker', 'clock', 'sessionlog', 'bible', 'sound', 'audio', 'recordings', 'stage', 'screens', 'chat', 'library', 'people', 'relations', 'map', 'requests', 'messages', 'calendar', 'whiteboard', 'rules', 'compendium', 'sculpt', 'generators', 'worldlore', 'minerva', 'settings', 'connect', 'phone', 'shops', 'items', 'money', 'templates', 'house-rules', 'downtime', 'app', 'crew', 'clueboard', 'session-cache', 'wrapup', 'tavern', 'secrets'];
export const PLAYER_ROUTES = ['', 'live', 'library', 'codex', 'broker', 'people', 'me', 'inventory', 'map', 'messages', 'calendar', 'world-calendar', 'ask', 'whiteboard', 'connect', 'rules', 'compendium', 'chat', 'sessionlog', 'bible', 'stage', 'audio', 'recordings', 'journal', 'shop', 'house-rules', 'downtime', 'app', 'crew', 'session-cache', 'tavern', 'secrets'];

/** Console noise that is expected: permission checks (403/404), fonts, ResizeObserver. */
export const quiet = (t) => /Failed to load resource.*(40[34])|fonts\.g|net::ERR_|ResizeObserver/.test(t);

export const DESTRUCTIVE = /delete|remove|sign out|log ?out|wipe|unload|end (the )?(session|combat|fight)|clear|discard|revoke|purge|reset|disconnect|✕|×|trash|archive|stop (session|recording)|kick|\bban\b|leave world|pause the table/i;

// Helper installed in every page: lists and finds controls the same way every time.
export const INIT = () => {
  const SEL = 'button, a[href], [role=button], [role=tab], [role=switch], [role=menuitem], summary, input[type=checkbox], input[type=radio]';
  const visible = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const region = (e) => e.closest('#alx-dock') ? 'dock' : e.closest('[role=dialog], [aria-modal=true], .modal') ? 'overlay' : e.closest('nav, .topbar, .side, .gm-phonebar, .bottomnav, .sheet, .side-foot') ? 'shell' : 'main';
  const label = (e) => (e.getAttribute('aria-label') || e.innerText || e.getAttribute('title') || e.getAttribute('href') || e.getAttribute('name') || 'unnamed').trim().replace(/\s+/g, ' ').slice(0, 60);
  window.__crawl = {
    list() {
      const counts = {};
      return [...document.querySelectorAll(SEL)].filter((e) => visible(e) && !e.disabled && e.getAttribute('aria-disabled') !== 'true' && !e.closest('[inert]')).map((e) => {
        const r = region(e), l = label(e), k = `${r}|${l}`;
        counts[k] = (counts[k] ?? -1) + 1;
        const submit = e.tagName === 'BUTTON' && !!e.form && (e.type === 'submit');
        return { region: r, label: l, key: k, nth: counts[k], href: e.tagName === 'A' ? e.getAttribute('href') : null, target: e.getAttribute('target'), download: e.hasAttribute('download'), submit, title: e.getAttribute('title') || '', selected: e.getAttribute('aria-checked') === 'true' || e.getAttribute('aria-selected') === 'true' || (e.getAttribute('aria-current') ?? 'false') !== 'false' };
      });
    },
    find(key, nth) {
      const counts = {};
      for (const e of document.querySelectorAll(SEL)) {
        if (!visible(e) || e.disabled) continue;
        const k = `${region(e)}|${label(e)}`;
        counts[k] = (counts[k] ?? -1) + 1;
        if (k === key && counts[k] === nth) return e;
      }
      return null;
    },
    snap() {
      let h = 0; const s = document.body.innerHTML;
      for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
      let ls = ''; try { ls = JSON.stringify(localStorage); } catch { /* blocked */ }
      return `${location.href}#${h}#${s.length}#${ls.length}#${document.querySelectorAll('dialog[open], [role=dialog]').length}#${document.activeElement?.tagName}`;
    },
  };
};


// A page glued to the screen's edge (its root is not laid out like a page), or a control in the browser's own grey.
export const LOOKS = () => {
  const shown = (e) => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1 && getComputedStyle(e).visibility !== 'hidden'; };
  const main = document.querySelector('main');
  const out = { edge: [], plain: [] };
  if (!main) return out;
  const M = main.getBoundingClientRect();
  for (const e of main.querySelectorAll('h1, .card')) if (shown(e) && e.getBoundingClientRect().left - M.left < 8) out.edge.push(`${e.tagName.toLowerCase()}.${e.className} "${(e.innerText || '').slice(0, 24)}"`);
  // The greys Chromium draws an unstyled button or box in, dark and light.
  const GREY = /^(rgb\(107, 107, 107\)|rgb\(59, 59, 59\)|rgb\(239, 239, 239\))$/;
  for (const e of document.querySelectorAll('button, select, textarea, input:not([type=checkbox], [type=radio], [type=range], [type=file], [type=color], [type=hidden])')) {
    if (shown(e) && !e.disabled && GREY.test(getComputedStyle(e).backgroundColor)) out.plain.push(`${e.tagName.toLowerCase()} "${(e.getAttribute('aria-label') || e.placeholder || e.innerText || '').slice(0, 28)}"`);
  }
  return out;
};

// Phone audit (mobile.mjs, gmmobile.mjs). Runs inside the page and returns what is wrong on the
// current screen: sideways scroll, wider-than-screen elements, small targets, small inputs/text.
export const AUDIT = () => {
  const vw = window.innerWidth;
  const out = { scrollW: document.scrollingElement.scrollWidth, vw, wide: [], small: [], inputs: [], text: [] };
  const desc = (e) => `${e.tagName.toLowerCase()}${e.id ? '#' + e.id : ''}${typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\s+/).slice(0, 2).join('.') : ''} "${(e.getAttribute('aria-label') || e.innerText || e.getAttribute('placeholder') || e.getAttribute('href') || '').trim().replace(/\s+/g, ' ').slice(0, 28)}"`;
  const shown = (e) => { const s = getComputedStyle(e); if (s.visibility === 'hidden' || s.display === 'none' || +s.opacity === 0) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const inScroller = (e) => { for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) { const s = getComputedStyle(p); if (/(auto|scroll|hidden|clip)/.test(s.overflowX) && p.getBoundingClientRect().width <= vw + 1) return true; if (s.position === 'fixed') return false; } return false; };
  const sr = (e) => !!e.closest('.sr-only, [aria-hidden=true]:not(button):not(a)');
  const all = [...document.querySelectorAll('body *')].filter((e) => !/^(SCRIPT|STYLE|HEAD|META|LINK|TITLE|NOSCRIPT|PATH|G|CIRCLE|RECT|LINE|POLYLINE|DEFS|USE)$/i.test(e.tagName) && !(e instanceof SVGElement && e.tagName !== 'svg'));
  for (const e of all) {
    if (!shown(e) || sr(e)) continue;
    const r = e.getBoundingClientRect();
    if ((r.right > vw + 1 || r.left < -1) && !inScroller(e) && getComputedStyle(e).position !== 'fixed' && !e.closest('.bottomnav.kb-open')) out.wide.push(`${desc(e)} ${Math.round(r.left)}..${Math.round(r.right)}`);
  }
  const SEL = 'button, a[href], [role=button], [role=tab], [role=switch], [role=menuitem], summary, select, input:not([type=hidden])';
  for (const e of document.querySelectorAll(SEL)) {
    if (!shown(e) || sr(e)) continue;
    const s = getComputedStyle(e);
    const isInput = /^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName);
    if (e.tagName === 'A' && s.display === 'inline') continue; // an inline link in a sentence
    if (e.matches('input[type=file]') || e.closest('.sr-only')) continue;
    let r = e.getBoundingClientRect();
    if (e.matches('input[type=checkbox], input[type=radio]')) { const l = e.closest('label'); if (l) r = l.getBoundingClientRect(); }
    if (r.width < 40 || r.height < 40) out.small.push(`${desc(e)} ${Math.round(r.width)}x${Math.round(r.height)}`);
    if (isInput && !e.matches('input[type=checkbox], input[type=radio], input[type=range], input[type=file], input[type=color]') && parseFloat(s.fontSize) < 16) out.inputs.push(`${desc(e)} ${s.fontSize}`);
  }
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!n.nodeValue.trim()) continue;
    const e = n.parentElement;
    if (!e || /^(SCRIPT|STYLE|NOSCRIPT|OPTION)$/.test(e.tagName) || !shown(e) || sr(e) || e.closest('.fa-solid, i')) continue;
    const fs = parseFloat(getComputedStyle(e).fontSize);
    if (fs < 12) out.text.push(`${desc(e)} ${fs}px "${n.nodeValue.trim().slice(0, 24)}"`);
  }
  return out;
};

/** Open one chat from the dock's Chats button (ui/Chats.tsx): 'table', 'assistant', 'quick' or 'squire'. */
export async function openChatTab(page, id) {
  const tab = page.locator(`[data-testid="chat-tab-${id}"]:visible`);
  if (!(await tab.count())) {
    await page.getByTestId('dock-chats').click();
    await page.locator('[data-testid^="chat-tab-"]:visible').first().waitFor({ timeout: 8000 });
  }
  // The open chat's own tab is disabled: nothing to press.
  if ((await tab.first().getAttribute('aria-pressed')) !== 'true') await tab.first().click();
}
