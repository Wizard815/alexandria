// One "Chats" button in the dock for every chat on the page: the table chat, the GM's assistant (Minerva) and quick
// chat, a player's Squire. Each chat registers itself as a tab with useChatTab; only one chat is open at a time, and
// every chat's header shows the same tab strip (<ChatTabs>) so switching is one tap. The dock button opens the chat
// used last (or the one with something unread) and closes whichever is open. Badges add up on the one button.
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { DockItem } from './Dock.tsx';

export interface ChatTabInfo {
  label: string;
  /** A Font Awesome solid name such as 'fa-comment-dots'. */
  icon: string;
  /** Left to right in the tab strip (lower first). */
  order: number;
  /** Unread or waiting count; added into the dock button's badge. */
  badge?: number;
  title?: string;
}

interface Hub { tabs: Record<string, ChatTabInfo>; open: string | null; last: string | null }

const LAST_KEY = 'alx-chats-last';
let hub: Hub = { tabs: {}, open: null, last: (() => { try { return localStorage.getItem(LAST_KEY); } catch { return null; } })() };
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
const snapshot = () => hub;
const put = (next: Partial<Hub>) => { hub = { ...hub, ...next }; emit(); };

/** Open one chat (and close the one that was open). */
export function openChat(id: string) {
  if (hub.open === id) return;
  try { localStorage.setItem(LAST_KEY, id); } catch { /* private mode */ }
  put({ open: id, last: id });
}
/** Close a chat if it is the open one. */
export function closeChat(id: string) { if (hub.open === id) put({ open: null }); }
/** Open it if it is closed, close it if it is open. */
export function toggleChat(id: string) { if (hub.open === id) closeChat(id); else openChat(id); }

const useHub = () => useSyncExternalStore(subscribe, snapshot, snapshot);
const sorted = (h: Hub) => Object.entries(h.tabs).sort((a, b) => a[1].order - b[1].order);

/**
 * Register a chat as a tab. Returns whether it is the open chat. The chat with the lowest order draws the one dock
 * button, so the button is there as long as any chat is.
 */
export function useChatTab(id: string, info: ChatTabInfo): boolean {
  const { label, icon, order, badge, title } = info;
  useEffect(() => {
    put({ tabs: { ...hub.tabs, [id]: { label, icon, order, badge, title } } });
  }, [id, label, icon, order, badge, title]);
  useEffect(() => () => {
    const { [id]: _gone, ...rest } = hub.tabs;
    put({ tabs: rest, open: hub.open === id ? null : hub.open });
  }, [id]);
  return useHub().open === id;
}

/** The single dock button. Rendered by the first chat tab (see ChatsDock below), never by pages. */
function ChatsButton() {
  const h = useHub();
  const tabs = sorted(h);
  const total = tabs.reduce((n, [, t]) => n + (t.badge ?? 0), 0);
  const open = h.open !== null && !!h.tabs[h.open];
  const click = () => {
    if (open) { put({ open: null }); return; }
    // Something unread goes first; else the chat used last; else the first one.
    const unread = tabs.find(([, t]) => (t.badge ?? 0) > 0)?.[0];
    const last = h.last && h.tabs[h.last] ? h.last : null;
    openChat(unread ?? last ?? tabs[0][0]);
  };
  const names = tabs.map(([, t]) => t.label).join(', ');
  return (
    <DockItem order={10} keep>
      <button type="button" className={`dock-btn${open ? ' on' : ''}`} aria-label={total ? `Chats, ${total} new` : 'Chats'} aria-pressed={open} title={`Chats: ${names}`} onClick={click} data-testid="dock-chats">
        <i className="fa-solid fa-comments" aria-hidden="true" />
        <span className="dock-text">Chats</span>
        {total > 0 && <span className="dock-badge">{total > 99 ? '99+' : total}</span>}
      </button>
    </DockItem>
  );
}

/** Put this next to useChatTab: only the first chat's copy draws the dock button. */
export function ChatsDock({ id }: { id: string }) {
  const h = useHub();
  const first = sorted(h)[0]?.[0];
  return first === id ? <ChatsButton /> : null;
}

/** The tab strip at the top of every chat panel (plain toggle buttons, not ARIA tabs: a chat can hold its own tabs, such as Table and Party).  With only one chat on the page it shows just that chat's name. */
export function ChatTabs({ current }: { current: string }) {
  const h = useHub();
  const tabs = useMemo(() => sorted(h), [h]);
  return (
    <div className="chat-tabs" role="group" aria-label="Chats">
      {tabs.map(([id, t]) => (
        <button key={id} type="button" aria-pressed={id === current} disabled={id === current} className={`chat-tab${id === current ? ' on' : ''}`} title={t.title ?? t.label} onClick={() => openChat(id)} data-testid={`chat-tab-${id}`}>
          <i className={`fa-solid ${t.icon}`} aria-hidden="true" />
          <span>{t.label}</span>
          {id !== current && (t.badge ?? 0) > 0 && <span className="chat-tab-badge">{t.badge}</span>}
        </button>
      ))}
    </div>
  );
}
