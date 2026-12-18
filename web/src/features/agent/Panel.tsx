// The GM's assistant: docked to the right edge on every GM page, collapsible.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useParams } from 'react-router-dom';
import { useWorld } from '../../lib/world.tsx';
import { useDockShift } from '../../ui/Dock.tsx';
import { ChatTabs, ChatsDock, closeChat, openChat, useChatTab } from '../../ui/Chats.tsx';
import { useMainPrefs } from '../screens/prefs.ts';
import Chat, { ACTIONS_CHANGED } from './Chat.tsx';
import { SpokenNotice } from './aloud.tsx';
import Statblock from './Statblock.tsx';
import { PREFILL_EVENT } from './prefill.ts';
import './agent.css';

const KEY = 'alx-agent-open';
const wasOpen = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };

export default function AgentPanel() {
  const { isGM } = useWorld();
  const [main] = useMainPrefs();
  // With the assistant on the side screen the main monitor keeps its full width.
  return isGM && !main.hideAssistant ? <Panel /> : null;
}

/** How many of the assistant's changes wait for the GM: shown on the folded assistant's dock button. */
function usePendingCount(): number {
  const { w, on } = useWorld();
  const [n, setN] = useState(0);
  const load = useCallback(() => { void w.call<{ actions: unknown[] }>('GET', '/agent/actions?status=pending').then((r) => setN(r.actions?.length ?? 0)).catch(() => {}); }, [w]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => on(['agent'], (e) => { const k = (e.data as any)?.kind; if (k === 'action' || k === 'message') load(); }), [on, load]);
  useEffect(() => { window.addEventListener(ACTIONS_CHANGED, load); return () => window.removeEventListener(ACTIONS_CHANGED, load); }, [load]);
  return n;
}

function Panel() {
  const pending = usePendingCount();
  // One of the dock's Chats tabs (ui/Chats.tsx): it opens from there, and the dock button shows what waits for the GM.
  const open = useChatTab('assistant', { label: 'Minerva', icon: 'fa-wand-magic-sparkles', order: 20, badge: pending, title: pending ? `Minerva, your assistant (Ctrl+K): ${pending} change${pending === 1 ? '' : 's'} waiting` : 'Minerva, your assistant (Ctrl+K)' });
  const [tab, setTab] = useState<'chat' | 'statblock'>('chat');
  const loc = useLocation();
  const { world } = useParams();
  const page = new URLSearchParams(loc.search).get('page') ?? undefined;
  const focusInput = () => setTimeout(() => document.querySelector<HTMLTextAreaElement>('[data-ag-input]')?.focus(), 30);
  const set = useCallback((v: boolean) => (v ? openChat('assistant') : closeChat('assistant')), []);
  // Left open last time: open again, without taking the cursor (the side panel stays put from page to page).
  const restoring = useRef(wasOpen());
  useEffect(() => { if (restoring.current) openChat('assistant'); }, []);
  // Remember open or closed (closed too when another chat took its place); opened by hand puts the cursor in the box.
  const was = useRef(open);
  useEffect(() => {
    if (was.current !== open) {
      try { localStorage.setItem(KEY, open ? '1' : '0'); } catch { /* private mode */ }
      if (open && !restoring.current) focusInput();
      restoring.current = false;
    }
    was.current = open;
  }, [open]);

  // Ctrl/Cmd+K opens the assistant and puts the cursor in its box; again (from the box) closes it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        const box = document.querySelector('[data-ag-input]');
        if (box && document.activeElement === box) { set(false); return; }
        setTab('chat');
        set(true);
        focusInput();
      } else if (e.key === 'Escape' && document.activeElement === document.querySelector('[data-ag-input]') && !(document.activeElement as HTMLTextAreaElement).value) set(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [set]);

  // "Ask the assistant" from another page opens the panel on the chat; the chat puts the text in its box.
  useEffect(() => {
    const onFill = () => { setTab('chat'); set(true); };
    window.addEventListener(PREFILL_EVENT, onFill);
    return () => window.removeEventListener(PREFILL_EVENT, onFill);
  }, [set]);
  useDockShift(open);
  // Heard even with the panel folded away; clicking it unfolds the panel on the chat it names.
  const notice = <SpokenNotice onOpen={() => { setTab('chat'); set(true); }} />;
  if (!open) return <>{notice}<ChatsDock id="assistant" /></>;
  return (
    <>{notice}<ChatsDock id="assistant" /><aside className="ag-panel" aria-label="Assistant">
      <header className="ag-head">
        <ChatTabs current="assistant" />
        <button type="button" className={`btn small ghost${tab === 'statblock' ? ' on' : ''}`} aria-pressed={tab === 'statblock'} aria-label={tab === 'statblock' ? 'Back to the chat' : 'Make a statblock'} title={tab === 'statblock' ? 'Back to the chat' : 'Statblock maker'} data-testid="ag-statblock" onClick={() => setTab(tab === 'statblock' ? 'chat' : 'statblock')}><i className="fa-solid fa-scroll" aria-hidden="true" /></button>
        <button type="button" className="btn small ghost" aria-label="Pop the assistant out into its own window" title="Pop out (its own window: a second screen, beside other apps)" data-testid="ag-popout" onClick={() => { window.open(`/w/${encodeURIComponent(world ?? '')}/assistant-window`, 'alx-assistant', 'popup,width=460,height=800'); set(false); }}><i className="fa-solid fa-up-right-from-square" aria-hidden="true" /></button>
        <button type="button" className="btn small ghost" aria-label="Collapse the assistant" onClick={() => set(false)}><i className="fa-solid fa-chevron-right" aria-hidden="true" /></button>
      </header>
      <div className="ag-body">
        <div style={{ display: tab === 'chat' ? 'flex' : 'none', flexDirection: 'column', flex: 1, minHeight: 0 }}><Chat harness="gm" page={page} placeholder="Ask, or tell it what to do…" /></div>
        {tab === 'statblock' && <Statblock page={page} />}
      </div>
    </aside></>
  );
}
