// Sends errors in this app to the world's audit log, so the GM can find, after a session, what broke on whose screen.
// Every member's app does it (players too); the server keeps at most a few a minute per person. The same error is sent
// once per minute, errors from browser extensions are skipped, and a failed report is never reported.
//
// It also keeps a short log in memory (the last errors, failed calls and pages), which the Report a problem flag
// (ReportButton.tsx) sends along with what the person says went wrong.
import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { useWorld } from '../../lib/world.tsx';
import ReportButton from './ReportButton.tsx';

const NOISE = /ResizeObserver loop|Script error\.?$|chrome-extension:|moz-extension:|safari-extension:|AbortError|The user aborted|Load failed$/i;

export interface RecentItem { at: string; kind: 'error' | 'rejection' | 'call' | 'console'; message?: string; stack?: string; path?: string; method?: string; status?: number; ms?: number }

/** What this app saw lately: kept in memory only, for a problem report. */
const recent: RecentItem[] = [];
const pages: { at: string; path: string }[] = [];
const keep = <T,>(list: T[], item: T, max: number) => { list.push(item); if (list.length > max) list.splice(0, list.length - max); };

export function recentLog() {
  return { recent: recent.slice().reverse(), pages: pages.slice(-10) };
}

let fetchWrapped = false;
/** Note API calls that failed (path, status, time taken; never what was sent or answered). */
function watchFetch() {
  if (fetchWrapped || typeof window === 'undefined' || !window.fetch) return;
  fetchWrapped = true;
  const orig = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const path = (() => { try { return new URL(url, location.href).pathname; } catch { return String(url).slice(0, 200); } })();
    const method = (init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET')).toUpperCase();
    const t0 = performance.now();
    const api = path.startsWith('/api/') && !/\/auditlog\/(client|report)$/.test(path);
    try {
      const r = await orig(input, init);
      if (api && r.status >= 400) keep(recent, { at: new Date().toISOString(), kind: 'call', method, path: path.replace(/^\/api\/worlds\/[^/]+/, ''), status: r.status, ms: Math.round(performance.now() - t0) }, 40);
      return r;
    } catch (e) {
      if (api) keep(recent, { at: new Date().toISOString(), kind: 'call', method, path: path.replace(/^\/api\/worlds\/[^/]+/, ''), status: 0, ms: Math.round(performance.now() - t0), message: 'no answer (offline or the server is down)' }, 40);
      throw e;
    }
  };
}

// Wrapped when this module loads (the feature registry loads every feature before the app signs in), so the API client
// made at sign-in already goes through it.
watchFetch();

export default function AppErrorReporter() {
  const { w, readOnly } = useWorld();
  const { pathname } = useLocation();
  useEffect(() => { if (pages.at(-1)?.path !== pathname) keep(pages, { at: new Date().toISOString(), path: pathname }, 20); }, [pathname]);
  useEffect(() => {
    if (readOnly) return;
    const seen = new Map<string, number>();
    const send = (kind: 'error' | 'rejection', message: string, stack?: string) => {
      const text = (message || 'Unknown error').slice(0, 2000);
      if (NOISE.test(text) || (stack && NOISE.test(stack))) return;
      keep(recent, { at: new Date().toISOString(), kind, message: text.slice(0, 500), stack: stack?.slice(0, 1200), path: location.pathname }, 40);
      const key = `${kind}|${text}`;
      const t = Date.now();
      if ((seen.get(key) ?? 0) > t - 60_000) return;
      seen.set(key, t);
      void w.call('POST', '/auditlog/client', { kind, message: text, stack: stack?.slice(0, 3000), page: location.pathname, app: navigator.userAgent.includes('wv') ? 'android-app' : 'web' }).catch(() => {});
    };
    const onError = (e: ErrorEvent) => send('error', e.message || String(e.error ?? ''), e.error?.stack ?? (e.filename ? `${e.filename}:${e.lineno}:${e.colno}` : undefined));
    const onRejection = (e: PromiseRejectionEvent) => {
      const r: any = e.reason;
      // A refused or failed API call already shows on the server's side of the log (and in the recent calls above).
      if (r && typeof r === 'object' && typeof r.status === 'number') return;
      send('rejection', String(r?.message ?? r ?? 'Promise rejected'), r?.stack);
    };
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    return () => { window.removeEventListener('error', onError); window.removeEventListener('unhandledrejection', onRejection); };
  }, [w, readOnly]);
  return readOnly ? null : <ReportButton />;
}
