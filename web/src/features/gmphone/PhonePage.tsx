// The GM phone assistant at /w/:world/gm/phone: five tabs, one job each.
// A near-square screen (a Fold's inner screen) shows two panes: the chosen
// tab beside Ask, with the tabs as a side rail.
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useWorld, useLoad } from '../../lib/world.tsx';
import { OfflineBanner } from '../../ui/index.tsx';
import { loadSpeakers, saveSpeakers } from '../sound/engine.ts';
import NowTab, { type Summary } from './NowTab.tsx';
import RemoteTab from './RemoteTab.tsx';
import QueueTab from './QueueTab.tsx';
import AskTab from './AskTab.tsx';
import NotesTab from './NotesTab.tsx';
import { useNavSide } from '../../lib/navSide.tsx';
import { buzz, lsGet, lsSet, useKeyboardInset, useShape, useUndo } from './hooks.ts';
import { ACTIONS_CHANGED } from '../agent/Chat.tsx';
import { SpokenNotice } from '../agent/aloud.tsx';
import ModeBadge from '../active/ModeBadge.tsx';
import { ConfirmCards, UndoToasts } from '../active/Cards.tsx';
import './gmphone.css';

type Tab = 'now' | 'remote' | 'queue' | 'ask' | 'notes';
const TABS: [Tab, string, string][] = [['now', 'Now', 'fa-shield-halved'], ['remote', 'Remote', 'fa-sliders'], ['queue', 'Inbox', 'fa-inbox'], ['ask', 'Ask', 'fa-comments'], ['notes', 'Notes', 'fa-pen-to-square']];
const LABELS: Record<Tab, string> = { now: 'Now', remote: 'Remote', queue: 'Inbox', ask: 'Ask', notes: 'Notes' };

export default function PhonePage() {
  const { w, info, connected } = useWorld();
  const shape = useShape();
  useNavSide();
  const key = `alx.gmphone.tab.${info.id}`;
  const [tab, setTab] = useState<Tab>(() => { const t = lsGet(key); return (TABS.some((x) => x[0] === t) ? t : 'now') as Tab; });
  const [seen, setSeen] = useState<Set<Tab>>(() => new Set<Tab>(['now', 'ask']));
  const { undo, show, clear } = useUndo();
  const sum = useLoad<Summary>(() => w.call<Summary>('GET', '/gmphone/summary?next=2'), [w], ['combat', 'approval', 'coin', 'item', 'item-removed', 'request', 'broker', 'clock', 'recording', 'agent', 'models-warm']);

  // The combatant the GM sent to the assistant from Now; stays attached to what they ask until dropped.
  const [focus, setFocus] = useState<{ id: string; name: string } | null>(null);
  const kb = useKeyboardInset();
  // An action decided in the chat or in the Queue changes the counts at once, not when the server's event comes back.
  useEffect(() => {
    const h = () => void sum.reload();
    window.addEventListener(ACTIONS_CHANGED, h);
    return () => window.removeEventListener(ACTIONS_CHANGED, h);
  }, [sum.reload]);

  const pick = (t: Tab) => { buzz(8); setTab(t); lsSet(key, t); setSeen((s) => (s.has(t) ? s : new Set(s).add(t))); };
  const left: Tab = shape.wide && tab === 'ask' ? 'now' : tab;
  const visible = (k: Tab) => (shape.wide ? k === left || k === 'ask' : k === tab);
  useEffect(() => { if (shape.wide) setSeen((s) => (s.has(left) ? s : new Set(s).add(left))); }, [shape.wide, left]);

  // The desktop plays the table's sound. This phone stays quiet unless the GM turns it on in Remote.
  useEffect(() => {
    if (lsGet('alx.gmphone.soundInit')) return;
    lsSet('alx.gmphone.soundInit', '1');
    saveSpeakers({ ...loadSpeakers(), tableOn: false });
  }, []);
  useEffect(() => {
    const el = document.documentElement;
    const prev = el.style.overflow;
    el.style.overflow = 'hidden';
    return () => { el.style.overflow = prev; };
  }, []);

  // The assistant covers the whole screen: make everything behind it inert, so
  // keyboard focus, clicks and screen readers stay inside it. Restored on leave.
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const made: Element[] = [];
    // In a workspace pane it fills only its pane: the menu and the other panes stay usable.
    if (rootRef.current?.closest('.ws-body')) return;
    for (let node: Element | null = rootRef.current; node && node !== document.body; node = node.parentElement) {
      for (const sib of Array.from(node.parentElement?.children ?? [])) {
        if (sib !== node && !sib.hasAttribute('inert') && !['SCRIPT', 'STYLE'].includes(sib.tagName)) { sib.setAttribute('inert', ''); made.push(sib); }
      }
    }
    return () => { for (const e of made) e.removeAttribute('inert'); };
  }, []);

  // Queue counts everything waiting; Ask only what the assistant itself proposed, and only while it is out of sight.
  const badge = (t: Tab) => (t === 'queue' ? sum.data?.counts.all ?? 0 : t === 'ask' && !visible('ask') ? sum.data?.counts.agent ?? 0 : 0);
  const body = (k: Tab) => {
    if (!seen.has(k)) return null;
    return k === 'now' ? <NowTab sum={sum} onUndo={show} goQueue={() => pick('queue')} onAsk={(x) => { setFocus(x); pick('ask'); }} />
      : k === 'remote' ? <RemoteTab />
        : k === 'queue' ? <QueueTab />
          : k === 'notes' ? <NotesTab /> : <AskTab focus={focus} setFocus={setFocus} turn={sum.data?.combat.current ? { id: sum.data.combat.current.id, name: sum.data.combat.current.name } : null} />;
  };

  return (
    <div ref={rootRef} className={`gmp${shape.wide ? ' wide' : ''}${kb ? ' kb' : ''}`} style={kb ? { bottom: kb } : undefined} data-testid="gmphone" data-layout={shape.wide ? 'two-pane' : 'one-pane'}>
      <div className="gmp-col">
        <header className="gmp-top">
          <Link to={`/w/${info.slug}/gm`} className="b gmp-full" style={{ padding: '0 12px', textDecoration: 'none' }} aria-label="Full GM view" data-testid="to-full"><i className="fa-solid fa-table-columns" aria-hidden="true" /> <span>Full GM</span></Link>
          <span className="brand">{info.name}</span>
          <ModeBadge phone />
          <span className="date" data-testid="phone-date"><span className={`live-dot${connected ? '' : ' off'}`} style={{ marginRight: 6 }} />{sum.data?.date.label ?? ''}</span>
        </header>
        <OfflineBanner />
        <div className={`gmp-main${shape.wide ? ' rail' : ''}`}>
          {/* Cards waiting for a tap sit with the panes, so the tabs stay where the GM put them (top, side or bottom). */}
          <div className="gmp-work">
          <ConfirmCards phone />
          <div className="gmp-panes">
            {(['now', 'remote', 'queue', 'notes', 'ask'] as Tab[]).map((k) => (
              <section key={k} className="gmp-pane" role="tabpanel" aria-label={LABELS[k]} hidden={!visible(k)} style={{ order: k === 'ask' ? 9 : 1, display: visible(k) ? 'flex' : 'none' }}>
                {k === 'ask' ? body(k) : <div className="gmp-body">{body(k)}</div>}
              </section>
            ))}
          </div>
          </div>
          <nav className="gmp-tabs" role="tablist" aria-label="Phone assistant">
            {/* Two panes: Ask is always on screen, so it needs no tab. */}
            {TABS.filter(([k]) => !(shape.wide && k === 'ask')).map(([k, label, icon]) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k} className="gmp-tab" onClick={() => pick(k)} aria-label={badge(k) ? `${label}, ${badge(k)} waiting` : label}>
                <i className={`fa-solid ${icon}`} aria-hidden="true" />{label}
                {badge(k) > 0 && <span className="gmp-badge" aria-hidden="true">{badge(k)}</span>}
              </button>
            ))}
          </nav>
        </div>
      </div>
      <SpokenNotice phone onOpen={() => pick('ask')} />
      <UndoToasts phone />
      {undo && <div className="gmp-undo" role="status"><span className="grow tx">{undo.text}</span><button type="button" className="b" onClick={() => { buzz(10); undo.undo(); clear(); }}>Undo</button></div>}
    </div>
  );
}
