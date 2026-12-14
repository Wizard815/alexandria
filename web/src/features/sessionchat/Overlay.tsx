// The table chat on every player and GM page: a tab of the dock's one Chats
// button (ui/Chats.tsx), with its unread count, and a drawer holding the chat
// panel (a bottom sheet on phones). Also the trade pop-up, so a player hears
// about an offer on any page.
import { useCallback, useEffect } from 'react';
import { useExclusivePanel } from '../../ui/Dock.tsx';
import { ChatTabs, ChatsDock, closeChat, openChat, useChatTab } from '../../ui/Chats.tsx';
import { ChatPanel } from './ChatPanel.tsx';
import { TradeAlert } from './TradeDialog.tsx';
import { SHARE_EVENT, chatBoxesOpen, holdInsert, totalUnread, useCurrent } from './shared.tsx';

export default function ChatOverlay() {
  const cur = useCurrent();
  const n = totalUnread(cur.data);
  const open = useChatTab('table', { label: 'Table chat', icon: 'fa-comment-dots', order: 10, badge: n, title: n ? `Table chat, ${n} unread` : 'Table chat: everyone at the table' });
  const setOpen = useCallback((v: boolean) => (v ? openChat('table') : closeChat('table')), []);
  useExclusivePanel('chat', open, () => setOpen(false));
  // Something was shared and no chat box is on screen: open the drawer; its box takes it when it mounts.
  useEffect(() => {
    const on = () => { if (!chatBoxesOpen()) setOpen(true); };
    // A name tapped in the turn order with no chat box open: open it with the name in the box.
    const ins = (e: Event) => { if (chatBoxesOpen()) return; const t = String((e as CustomEvent).detail ?? '').trim(); if (t) { holdInsert(t); setOpen(true); } };
    window.addEventListener(SHARE_EVENT, on);
    window.addEventListener('alx-chat-insert', ins);
    return () => { window.removeEventListener(SHARE_EVENT, on); window.removeEventListener('alx-chat-insert', ins); };
  }, [setOpen]);
  return (
    <>
      {open && (
        <div className="sc-drawer dock-panel" role="dialog" aria-label="Session chat">
          <div className="row between chat-head"><ChatTabs current="table" /><button type="button" className="btn ghost small" onClick={() => setOpen(false)} aria-label="Close chat">✕</button></div>
          <ChatPanel onRead={() => void cur.reload()} />
        </div>
      )}
      <TradeAlert />
      <ChatsDock id="table" />
    </>
  );
}
