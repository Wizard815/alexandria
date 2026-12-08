// A floating chat button on every player and GM page, with an unread badge
// and a drawer holding the chat panel (a bottom sheet on phones). Also the
// trade pop-up, so a player hears about an offer on any page.
import { useEffect, useState } from 'react';
import { DockButton, useExclusivePanel } from '../../ui/Dock.tsx';
import { ChatPanel } from './ChatPanel.tsx';
import { TradeAlert } from './TradeDialog.tsx';
import { SHARE_EVENT, chatBoxesOpen, holdInsert, totalUnread, useCurrent } from './shared.tsx';

export default function ChatOverlay() {
  const [open, setOpen] = useState(false);
  const cur = useCurrent();
  useExclusivePanel('chat', open, () => setOpen(false));
  // Something was shared and no chat box is on screen: open the drawer; its box takes it when it mounts.
  useEffect(() => {
    const on = () => { if (!chatBoxesOpen()) setOpen(true); };
    // A name tapped in the turn order with no chat box open: open it with the name in the box.
    const ins = (e: Event) => { if (chatBoxesOpen()) return; const t = String((e as CustomEvent).detail ?? '').trim(); if (t) { holdInsert(t); setOpen(true); } };
    window.addEventListener(SHARE_EVENT, on);
    window.addEventListener('alx-chat-insert', ins);
    return () => { window.removeEventListener(SHARE_EVENT, on); window.removeEventListener('alx-chat-insert', ins); };
  }, []);
  const n = totalUnread(cur.data);
  return (
    <>
      {open && (
        <div className="sc-drawer dock-panel" role="dialog" aria-label="Session chat">
          <div className="row between"><strong>Chat</strong><button type="button" className="btn ghost small" onClick={() => setOpen(false)} aria-label="Close chat">✕</button></div>
          <ChatPanel onRead={() => void cur.reload()} />
        </div>
      )}
      <TradeAlert />
      <DockButton order={10} icon="fa-comment-dots" label={n ? `Chat, ${n} unread` : 'Chat'} title="Chat" active={open} badge={n > 99 ? '99+' : n} onClick={() => setOpen((o) => !o)} testId="dock-chat" />
    </>
  );
}
