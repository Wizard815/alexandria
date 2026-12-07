// Squire in the dock: one button on every player page (kept visible on phones, where the rest of the dock folds), with
// the player's Squire's name on it. It opens the Squire card above the dock: the instant lookups (HP, pack, coin,
// slots, spells, stats), the small model's quick jobs and a question box. A hand-off opens the Ask page with the
// question waiting in the Squire's full chat box or The Broker's.
import { useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useWorld } from '../../lib/world.tsx';
import { DockItem, useExclusivePanel } from '../../ui/Dock.tsx';
import QuickHelp, { SQUIRE_CHANGED, type QuickHandoff, type QuickStatus } from './QuickHelp.tsx';
import SquireWatch, { useSquireWatch } from './SquireWatch.tsx';
import './agent.css';

/** Where a hand-off from the dock waits for the Ask page (read once). */
export const SQUIRE_HANDOFF = 'alx-squire-handoff';

export default function SquireDock() {
  const { isGM, info } = useWorld();
  if (isGM || (info?.settings as any)?.quickHelper === false) return null;
  return <Dock />;
}

function Dock() {
  const { w, info } = useWorld();
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<QuickStatus | null>(null);
  const loc = useLocation();
  const navigate = useNavigate();
  const close = useCallback(() => setOpen(false), []);
  const watch = useSquireWatch();
  const waiting = watch.data?.on ? watch.data.nudges.length : 0;
  useExclusivePanel('squire', open, close);
  const load = useCallback(() => { w.call<QuickStatus>('GET', '/helper/quick').then(setStatus).catch(() => setStatus(null)); }, [w]);
  useEffect(() => { load(); }, [load, open]);
  useEffect(() => { window.addEventListener(SQUIRE_CHANGED, load); return () => window.removeEventListener(SQUIRE_CHANGED, load); }, [load]);
  // Their turn in a fight: the Squire's options arrive (only this player gets the event), so the panel opens on them.
  const { on } = useWorld();
  useEffect(() => on(['squire-turn'], () => setOpen(true)), [on]);
  // A link in an answer (a spell's Compendium entry, the codex) goes to another page: the panel closes behind it.
  useEffect(() => { setOpen(false); }, [loc.pathname, loc.search]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  if (!status?.on) return null;
  const name = status.squire?.name ?? 'Squire';
  const handoff = (h: QuickHandoff) => {
    try { sessionStorage.setItem(SQUIRE_HANDOFF, JSON.stringify(h)); } catch { /* private window */ }
    setOpen(false);
    const ask = `/w/${info.slug}/assistant`;
    // Already on the Ask page: tell it directly.
    if (loc.pathname === ask) window.dispatchEvent(new CustomEvent(SQUIRE_HANDOFF));
    else navigate(ask);
  };
  return (
    <>
      {open && (
        <div className="squire-panel dock-panel" role="dialog" aria-label={name} data-testid="squire-panel">
          <button type="button" className="btn ghost small squire-close" onClick={() => setOpen(false)} aria-label={`Close ${name}`}>✕</button>
          <SquireWatch name={status?.squire?.name ?? 'Squire'} watch={watch} />
          <QuickHelp dock onHandoff={handoff} />
        </div>
      )}
      <DockItem order={5} keep>
        <button type="button" className={`dock-btn squire-btn${open ? ' on' : ''}`} aria-label={name} aria-pressed={open} title={`${name}: quick help`} onClick={() => setOpen((o) => !o)} data-testid="dock-squire">
          <i className="fa-solid fa-hat-wizard" aria-hidden="true" />
          <span className="dock-text">{name}</span>
          {waiting > 0 && <span className="squire-badge" aria-label={`${waiting} new`} data-testid="squire-badge">{waiting}</span>}
        </button>
      </DockItem>
    </>
  );
}
