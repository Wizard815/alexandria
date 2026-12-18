// The GM's quick chat: a small popup for one quick thing with the assistant, apart from the main chats. It is one
// temporary chat (never listed, deleted when closed), there is only ever one, and it can be hidden and brought back
// as it was. Opened from its tab under the dock's Chats button (ui/Chats.tsx) or Alt+K; hidden when another chat opens. Like every GM chat it has
// the ALT button when an ALT model is set.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useWorld } from '../../lib/world.tsx';
import { useExclusivePanel } from '../../ui/Dock.tsx';
import { ChatTabs, ChatsDock, closeChat, openChat, useChatTab } from '../../ui/Chats.tsx';
import Chat from './Chat.tsx';
import './agent.css';

/** Ask the quick chat to open (the assistant's header button sends it). */
export const QUICK_CHAT_EVENT = 'alx-quick-chat';
export const openQuickChat = () => { try { window.dispatchEvent(new Event(QUICK_CHAT_EVENT)); } catch { /* no window */ } };

type State = 'closed' | 'shown' | 'hidden';
const KEY = 'alx-quick-chat';
// After a reload the chat comes back hidden (as it was, one tap away under Chats), so it never fights another chat for the screen.
const saved = (): State => { try { const v = sessionStorage.getItem(KEY); return v === 'shown' || v === 'hidden' ? 'hidden' : 'closed'; } catch { return 'closed'; } };

/** Alt+K (Option+K on a Mac, matched by the key's place so the typed character does not matter). */
export const isQuickChatKey = (e: Pick<KeyboardEvent, 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'key' | 'code'>) =>
  e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.code === 'KeyK' || e.key === 'k' || e.key === 'K');

export default function QuickChat() {
  const { isGM } = useWorld();
  return isGM ? <QuickChatPopup /> : null;
}

function QuickChatPopup() {
  const [state, setStateRaw] = useState<State>(saved);
  const isOpen = useChatTab('quick', { label: 'Quick', icon: 'fa-feather-pointed', order: 30, title: 'Quick chat (Alt+K): one temporary chat with Minerva, deleted when you close it' });
  // A new number starts a new chat: the old one is left, and so deleted (Chat leaves an incognito chat when unmounted).
  const [n, setN] = useState(0);
  const loc = useLocation();
  const page = new URLSearchParams(loc.search).get('page') ?? undefined;
  const set = useCallback((s: State) => { setStateRaw(s); try { sessionStorage.setItem(KEY, s); } catch { /* private mode */ } }, []);
  const focus = () => setTimeout(() => document.querySelector<HTMLTextAreaElement>('[data-ag-quick-input]')?.focus(), 30);
  // Shown is the same as being the open chat in the Chats hub; any other chat opening hides this one (kept as it was).
  const show = useCallback(() => { openChat('quick'); focus(); }, []);
  const hide = useCallback(() => closeChat('quick'), []);
  const close = () => { set('closed'); closeChat('quick'); };
  useEffect(() => {
    if (isOpen) { if (state !== 'shown') set('shown'); }
    else if (state === 'shown') set('hidden');
  }, [isOpen, state, set]);
  useExclusivePanel('quick-chat', state === 'shown', hide);
  const openRef = useRef(isOpen);
  openRef.current = isOpen;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isQuickChatKey(e)) {
        e.preventDefault();
        if (openRef.current) hide(); else show();
      } else if (e.key === 'Escape' && document.activeElement?.hasAttribute('data-ag-quick-input') && !(document.activeElement as HTMLTextAreaElement).value) hide();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener(QUICK_CHAT_EVENT, show);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener(QUICK_CHAT_EVENT, show); };
  }, [show, hide]);

  const shown = state === 'shown';
  return (
    <>
      <ChatsDock id="quick" />
      {state !== 'closed' && (
        <section className="ag-quickchat dock-panel" hidden={!shown} aria-label="Quick chat" data-testid="quick-chat">
          <header className="ag-head">
            <ChatTabs current="quick" />
            <button type="button" className="btn small ghost" title="Start over: this chat is deleted" aria-label="New quick chat" onClick={() => { setN((x) => x + 1); focus(); }} data-testid="quick-chat-new"><i className="fa-solid fa-rotate" aria-hidden="true" /></button>
            <button type="button" className="btn small ghost" title="Hide (Alt+K brings it back as it was)" aria-label="Hide the quick chat" onClick={hide} data-testid="quick-chat-hide"><i className="fa-solid fa-minus" aria-hidden="true" /></button>
            <button type="button" className="btn small ghost" title="Close: this chat is deleted" aria-label="Close the quick chat" onClick={close} data-testid="quick-chat-close"><i className="fa-solid fa-xmark" aria-hidden="true" /></button>
          </header>
          <p className="tiny muted" style={{ margin: '6px 10px 0' }}>Temporary: not saved, deleted when you close it. What it does in the world stays.</p>
          <div className="ag-qbody"><Chat key={n} harness="gm" quick page={page} placeholder="One quick thing…" /></div>
        </section>
      )}
    </>
  );
}
