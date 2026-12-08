// The app's one "⋯" menu: the main one or two actions of a row sit beside the button on a wider
// screen (`outside`), everything else is inside it. On a phone every action is inside, so a row is
// just its title and the ⋯ button. The list is placed with fixed positioning, so a card's
// overflow never clips it.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import './more.css';

export type MoreItem = {
  label: string;
  /** Shorter text for the button beside the menu. */
  short?: string;
  icon?: string;
  testid?: string;
  run: () => void;
  danger?: boolean;
  disabled?: boolean;
  /** Shown beside the ⋯ button on a wider screen (and still in the menu on a phone). */
  outside?: boolean;
  /** Style for the outside button: 'primary' or 'ghost'. */
  tone?: 'primary' | 'ghost';
  hidden?: boolean;
};

export function MoreMenu({ items, label, testid = 'more-menu', children }: { items: MoreItem[]; label: string; testid?: string; children?: ReactNode }) {
  const list = items.filter((it) => !it.hidden);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; right: number; up: boolean } | null>(null);
  const box = useRef<HTMLSpanElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!open || !btn.current) return;
    const r = btn.current.getBoundingClientRect();
    const up = r.bottom + 260 > innerHeight && r.top > 260;
    setPos({ top: up ? r.top - 4 : r.bottom + 4, right: Math.max(8, innerWidth - r.right), up });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const close = () => setOpen(false);
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); btn.current?.focus(); } };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc); window.removeEventListener('resize', close); window.removeEventListener('scroll', close, true); };
  }, [open]);
  if (!list.length) return null;
  const inside = list.filter((it) => !it.outside);
  return (
    <span className={`xmore${inside.length ? '' : ' xmore-all-out'}`} ref={box}>
      {children}
      {list.filter((it) => it.outside).map((it) => (
        <button key={it.label} type="button" className={`btn small xmore-out${it.tone ? ` ${it.tone}` : ''}`} disabled={it.disabled} onClick={it.run} data-testid={it.testid}>
          {it.icon && <i className={`fa-solid ${it.icon}`} aria-hidden="true" />} {it.short ?? it.label}
        </button>
      ))}
      <button ref={btn} type="button" className="btn small xmore-btn" aria-haspopup="menu" aria-expanded={open} aria-label={`More for ${label}`} title="More" onClick={() => setOpen((o) => !o)} data-testid={testid}>
        <i className="fa-solid fa-ellipsis" aria-hidden="true" />
      </button>
      {open && (
        <span className="xmore-list" role="menu" aria-label={`More for ${label}`} style={pos ? { top: pos.top, right: pos.right, transform: pos.up ? 'translateY(-100%)' : undefined } : { visibility: 'hidden' }}>
          {list.map((it) => (
            <button key={it.label} type="button" role="menuitem" disabled={it.disabled} className={`xmore-item${it.danger ? ' danger' : ''}${it.outside ? ' xmore-phone-only' : ''}`} onClick={() => { setOpen(false); it.run(); }} data-testid={it.testid ? (it.outside ? `${it.testid}-m` : it.testid) : undefined}>
              {it.icon && <i className={`fa-solid ${it.icon}`} aria-hidden="true" />} {it.label}
            </button>
          ))}
        </span>
      )}
    </span>
  );
}
