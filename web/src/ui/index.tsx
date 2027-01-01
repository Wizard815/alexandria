// Shared building blocks. Keep screens made of these so both looks match.
import { cloneElement, isValidElement, useEffect, useId, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { useLocation } from 'react-router-dom';
import { useNet, sinceText } from '../lib/net.ts';
import { panelForPath, popOutPanel } from '../features/screens/names.ts';
export { MoreMenu, type MoreItem } from './MoreMenu.tsx';

export function PageHead({ title, lead, children, popout = true }: { title: ReactNode; lead?: ReactNode; children?: ReactNode; popout?: boolean }) {
  // A GM page that has a panel gets a pop-out button, so it can move to another monitor.
  const panel = panelForPath(useLocation().pathname);
  const pop = popout && panel && (
    <button type="button" className="btn small ghost" data-testid="popout" title="Pop out into its own window (for another monitor)" aria-label={`Pop ${panel.name} out into its own window`}
      onClick={() => void popOutPanel(panel.world, panel.name)}>↗</button>
  );
  return (
    <header className="page-head">
      <div className="lead"><h1>{title}</h1>{lead && <p className="muted">{lead}</p>}</div>
      {(children || pop) && <div className="row">{children}{pop}</div>}
    </header>
  );
}

export function Loading({ what = '' }: { what?: string }) {
  return <p className="muted" role="status">Loading{what ? ` ${what}` : ''}…</p>;
}

export function ErrorBox({ error }: { error: string | null | undefined }) {
  return error ? <div className="error-box" role="alert">{error}</div> : null;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

export function Field({ label, help, children }: { label: string; help?: ReactNode; children: ReactNode }) {
  // Help text sits outside the <label> so it isn't read as part of the
  // field's name; it is linked to the control with aria-describedby.
  const helpId = useId();
  const control = help && isValidElement(children) ? cloneElement(children as ReactElement<any>, { 'aria-describedby': helpId }) : children;
  return (
    <div className="field">
      <label className="field" style={{ gap: 5 }}>
        <span className="label">{label}</span>
        {control}
      </label>
      {help && <span className="tiny" id={helpId}>{help}</span>}
    </div>
  );
}

export function Tabs<T extends string>({ value, onChange, items, label }: { value: T; onChange: (v: T) => void; items: [T, ReactNode][]; label: string }) {
  return (
    <div className="tabs" role="tablist" aria-label={label}>
      {items.map(([k, text]) => (
        <button key={k} type="button" role="tab" aria-selected={k === value} className="btn small" onClick={() => onChange(k)}>{text}</button>
      ))}
    </div>
  );
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} className="switch" disabled={disabled} onClick={() => onChange(!checked)} />;
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  // On a phone the modal is a bottom sheet: drag its handle down to close it.
  const drag = useRef<number | null>(null);
  const grip = {
    onPointerDown: (e: React.PointerEvent) => { drag.current = e.clientY; (e.target as Element).setPointerCapture?.(e.pointerId); },
    onPointerMove: (e: React.PointerEvent) => { if (drag.current !== null && box.current) box.current.style.transform = `translateY(${Math.max(0, e.clientY - drag.current)}px)`; },
    onPointerUp: (e: React.PointerEvent) => {
      const dy = drag.current === null ? 0 : e.clientY - drag.current;
      drag.current = null;
      if (box.current) box.current.style.transform = '';
      if (dy > 90) onClose();
    },
  };
  return (
    <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title} ref={box}>
        <div className="modal-grip" aria-hidden="true" {...grip} />
        <div className="row between" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}><h2 style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{title}</h2><button type="button" className="btn ghost small" style={{ flex: 'none' }} onClick={onClose} aria-label="Close">✕</button></div>
        {children}
      </div>
    </div>
  );
}

const VIS_LABEL: Record<string, string> = { gm: 'GM only', party: 'Party', me: 'Only me' };
export function VisChip({ v }: { v: string }) {
  return <span className={`chip ${v === 'party' ? 'teal' : v === 'me' ? '' : 'red'}`}>{VIS_LABEL[v] ?? v}</span>;
}

/** Pick who can see something. `options` limits the choices. */
export function VisibilityPicker({ value, onChange, options = ['gm', 'party'], labels }: { value: string; onChange: (v: any) => void; options?: string[]; labels?: Record<string, string> }) {
  return (
    <div className="tabs" role="radiogroup" aria-label="Who can see this">
      {options.map((o) => (
        <button key={o} type="button" role="radio" aria-checked={value === o} className={`btn small${value === o ? ' on' : ''}`} onClick={() => onChange(o)}>{labels?.[o] ?? VIS_LABEL[o] ?? o}</button>
      ))}
    </div>
  );
}

/**
 * Render library Markdown safely. [[Wiki links]] become links when `linkTo`
 * is given; "(hidden)" from the leak guard is shown greyed.
 */
export function Markdown({ text, linkTo }: { text: string; linkTo?: (title: string) => string }) {
  const html = useMemo(() => {
    const withLinks = text.replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g, (_m, t: string, label?: string) => {
      const shown = (label ?? t).replace(/[<>&"]/g, '');
      return linkTo ? `<a class="wikilink" href="${linkTo(t.trim()).replace(/"/g, '%22')}">${shown}</a>` : `<span class="wikilink">${shown}</span>`;
    }).replace(/\(hidden\)/g, '<span class="hidden-link">(hidden)</span>');
    const raw = marked.parse(withLinks, { async: false, gfm: true, breaks: false }) as string;
    return DOMPurify.sanitize(raw, { USE_PROFILES: { html: true } });
  }, [text, linkTo]);
  return <div className="md" dangerouslySetInnerHTML={{ __html: html }} />;
}

/** Small toast for "Saved" and errors. */
export function useToast() {
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(null), 3500);
    return () => clearTimeout(t);
  }, [msg]);
  const node = msg ? <div className="toast" role="status">{msg}</div> : null;
  return { toast: setMsg, toastNode: node };
}

/** Run an async action with busy state and error capture. */
/**
 * A button's action. While the server can't be reached the app is
 * read-only: `busy` stays true so action buttons are disabled, and the
 * client refuses any write that still gets through.
 */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const offline = !useNet().online;
  async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (e: any) {
      setError(e.message ?? String(e));
      return undefined;
    } finally {
      setBusy(false);
    }
  }
  return { busy: busy || offline, offline, error, setError, run };
}

/** The buttons that start a write. Offline they are disabled with a tooltip, whatever screen they are on. */
const WRITE_BUTTON = /^\s*(Share…|Share to chat|Suggest an edit|Ask about this page|New page|Trade…|New macro|New voice|New connection|Add an event|Add a source|Add a key|Attach a file|Upload a file|Publish( anyway| this revision)?|Stop sharing|Approve|Reject)\s*$/i;
export const OFFLINE_TIP = 'Offline: this needs the server';

function sweepWrites(offline: boolean) {
  for (const b of document.querySelectorAll<HTMLButtonElement>('button')) {
    if (offline && WRITE_BUTTON.test(b.textContent ?? '')) {
      if (b.dataset.offlineOff === undefined) b.dataset.offlineOff = b.title;
      if (!b.disabled) b.disabled = true;
      b.title = OFFLINE_TIP;
    } else if (!offline && b.dataset.offlineOff !== undefined) {
      b.disabled = false;
      b.title = b.dataset.offlineOff;
      delete b.dataset.offlineOff;
    }
  }
}

/** Safety net for write buttons that do not check for themselves (see WRITE_BUTTON). */
function useOfflineWrites(offline: boolean) {
  useEffect(() => {
    sweepWrites(offline);
    if (!offline) return;
    let queued = false;
    const again = () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; sweepWrites(true); }); };
    const mo = new MutationObserver(again);
    mo.observe(document.body, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, [offline]);
}

/** "Offline — read-only" bar, and quiet progress while saving for offline. */
export function OfflineBanner() {
  const net = useNet();
  useOfflineWrites(!net.online);
  if (!net.online) {
    const at = net.servedSince ?? net.lastOnline;
    return (
      <div role="status" className="offline-banner" style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 10px', alignItems: 'center', padding: '8px 16px', background: 'var(--danger-bg)', borderBottom: '1px solid var(--danger)', color: 'var(--danger-text)', fontSize: 14 }}>
        <b>Offline — read-only.</b>
        <span>{at ? `Showing what was saved ${sinceText(at)}.` : 'Showing what was saved on this device.'} Changes can be made once the server is back.</span>
      </div>
    );
  }
  if (net.prefetch && net.prefetch.total > 0) {
    return (
      <div role="status" aria-live="polite" className="tiny faint" style={{ position: 'fixed', right: 12, bottom: 'calc(72px + env(safe-area-inset-bottom))', zIndex: 30, padding: '4px 10px', borderRadius: 999, background: 'var(--panel)', border: '1px solid var(--line)', pointerEvents: 'none' }}>
        Saved for offline: {net.prefetch.done}/{net.prefetch.total} {net.prefetch.label}
      </div>
    );
  }
  return null;
}
