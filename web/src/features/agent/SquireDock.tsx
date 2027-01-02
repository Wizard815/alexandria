// Squire in the dock: a tab of the dock's one Chats button (ui/Chats.tsx, kept visible on phones, where the rest of
// the dock folds), with the player's Squire's name on it. It opens the Squire card above the dock: the instant lookups (HP, pack, coin,
// slots, spells, stats), the small model's quick jobs and a question box. A hand-off opens the Ask page with the
// question waiting in the Squire's full chat box or The Broker's.
import { useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useWorld } from '../../lib/world.tsx';
import { useExclusivePanel } from '../../ui/Dock.tsx';
import { ChatTabs, ChatsDock, closeChat, openChat, useChatTab } from '../../ui/Chats.tsx';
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
  const { w } = useWorld();
  const [status, setStatus] = useState<QuickStatus | null>(null);
  const load = useCallback(() => { w.call<QuickStatus>('GET', '/helper/quick').then(setStatus).catch(() => setStatus(null)); }, [w]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { window.addEventListener(SQUIRE_CHANGED, load); return () => window.removeEventListener(SQUIRE_CHANGED, load); }, [load]);
  // Only a tab under Chats once the Squire is on for this player.
  return status?.on ? <SquireTab status={status} reload={load} /> : null;
}

function SquireTab({ status, reload }: { status: QuickStatus; reload: () => void }) {
  const { info } = useWorld();
  const loc = useLocation();
  const navigate = useNavigate();
  const watch = useSquireWatch();
  const waiting = watch.data?.on ? watch.data.nudges.length : 0;
  const name = status.squire?.name ?? 'Squire';
  const open = useChatTab('squire', { label: name, icon: 'fa-hat-wizard', order: 20, badge: waiting, title: `${name}: quick help` });
  const setOpen = useCallback((v: boolean) => (v ? openChat('squire') : closeChat('squire')), []);
  const close = useCallback(() => setOpen(false), [setOpen]);
  useExclusivePanel('squire', open, close);
  useEffect(() => { if (open) reload(); }, [open, reload]);
  // Their turn in a fight: the Squire's options arrive (only this player gets the event), so the panel opens on them.
  const { on } = useWorld();
  useEffect(() => on(['squire-turn'], () => { if (!document.documentElement.dataset.quiet) setOpen(true); }), [on, setOpen]);
  // A link in an answer (a spell's Compendium entry, the codex) goes to another page: the panel closes behind it.
  useEffect(() => { setOpen(false); }, [loc.pathname, loc.search, setOpen]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, setOpen]);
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
          <div className="row between chat-head"><ChatTabs current="squire" /><button type="button" className="btn ghost small" onClick={() => setOpen(false)} aria-label={`Close ${name}`}>✕</button></div>
          <SquireWatch name={status?.squire?.name ?? 'Squire'} watch={watch} />
          <QuickHelp dock onHandoff={handoff} />
        </div>
      )}
      <ChatsDock id="squire" />
    </>
  );
}
