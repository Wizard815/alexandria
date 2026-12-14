// Sends errors in this app to the world's audit log, so the GM can find, after a session, what broke on whose screen.
// Every member's app does it (players too); the server keeps at most a few a minute per person. The same error is sent
// once per minute, errors from browser extensions are skipped, and a failed report is never reported.
import { useEffect } from 'react';
import { useWorld } from '../../lib/world.tsx';

const NOISE = /ResizeObserver loop|Script error\.?$|chrome-extension:|moz-extension:|safari-extension:|AbortError|The user aborted|Load failed$/i;

export default function AppErrorReporter() {
  const { w, readOnly } = useWorld();
  useEffect(() => {
    if (readOnly) return;
    const seen = new Map<string, number>();
    const send = (kind: string, message: string, stack?: string) => {
      const text = (message || 'Unknown error').slice(0, 2000);
      if (NOISE.test(text) || (stack && NOISE.test(stack))) return;
      const key = `${kind}|${text}`;
      const t = Date.now();
      if ((seen.get(key) ?? 0) > t - 60_000) return;
      seen.set(key, t);
      void w.call('POST', '/auditlog/client', { kind, message: text, stack: stack?.slice(0, 3000), page: location.pathname, app: navigator.userAgent.includes('wv') ? 'android-app' : 'web' }).catch(() => {});
    };
    const onError = (e: ErrorEvent) => send('error', e.message || String(e.error ?? ''), e.error?.stack ?? (e.filename ? `${e.filename}:${e.lineno}:${e.colno}` : undefined));
    const onRejection = (e: PromiseRejectionEvent) => {
      const r: any = e.reason;
      // A refused or failed API call already shows on the server's side of the log.
      if (r && typeof r === 'object' && typeof r.status === 'number') return;
      send('rejection', String(r?.message ?? r ?? 'Promise rejected'), r?.stack);
    };
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    return () => { window.removeEventListener('error', onError); window.removeEventListener('unhandledrejection', onRejection); };
  }, [w, readOnly]);
  return null;
}
