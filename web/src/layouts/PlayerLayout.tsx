import { useEffect, useRef, useState, Suspense } from 'react';
import { NavLink, Outlet, Navigate, Link, useLocation } from 'react-router-dom';
import { useAuth } from '../lib/auth.tsx';
import { useWorld, useLoad } from '../lib/world.tsx';
import { availableLinks, desktopTabs, loadPinned, savePinned, tabsFor } from '../lib/playerNav.ts';
import { useKeyboardInset } from '../lib/viewport.ts';
import { useNavSide, useTopHeight } from '../lib/navSide.tsx';
import QuickPrompt from '../pages/player/QuickPrompt.tsx';
import { OfflineBanner } from '../ui/index.tsx';
import './gmmenu.css';
import { MoreSheet } from './MoreSheet.tsx';
import * as F from '../features/registry.ts';
import { Slot } from '../ui/Slot.tsx';
import { useTrades, waitingForMe } from '../features/sessionchat/TradeDialog.tsx';

export function PlayerLayout() {
  const { info, isGM, connected, w, me: meId } = useWorld();
  const { me, signOut } = useAuth();
  const [menu, setMenu] = useState(false);
  const [pinned, setPinned] = useState<string[] | null>(() => loadPinned(info.slug));
  const loc = useLocation();
  const kb = useKeyboardInset();
  const top = useRef<HTMLElement>(null);
  useTopHeight(top);
  useNavSide();
  useEffect(() => setMenu(false), [loc.pathname]);
  useEffect(() => setPinned(loadPinned(info.slug)), [info.slug]);
  const update = (next: string[] | null) => { setPinned(next); savePinned(info.slug, next); };
  // Broker offers waiting for this player: a badge on the Broker link.
  const brokerOn = !isGM && (info.settings as { brokerEnabled?: boolean }).brokerEnabled !== false;
  const offers = useLoad(() => (brokerOn ? w.call<{ status: string }[]>('GET', '/broker/offers') : Promise.resolve([])), [w, brokerOn], ['broker-offer']);
  const offerCount = (offers.data ?? []).filter((o) => o.status === 'open').length;
  // Trade offers waiting for this player: a badge on the Inventory link.
  const trades = useTrades();
  const tradeCount = waitingForMe(trades.data, meId);
  const counts: Record<string, [number, string]> = { broker: [offerCount, 'offer'], inventory: [tradeCount, 'trade offer'] };
  const badge = (to: string) => {
    const [n, what] = counts[to] ?? [0, ''];
    return n > 0 ? <span className="nav-badge" data-testid={`nav-badge-${to}`} aria-label={`${n} ${what}${n === 1 ? '' : 's'} waiting`}>{n}</span> : null;
  };
  // Badges for pages that are not on the bottom bar go on More.
  const hidden = (ids: string[]) => Object.keys(counts).filter((k) => !ids.includes(k)).reduce((n, k) => n + counts[k][0], 0);
  if (isGM) return <Navigate to={`/w/${info.slug}/gm`} replace />;
  const base = `/w/${info.slug}`;
  const links = availableLinks(info.settings);
  const tabIds = tabsFor(pinned, info.settings);
  const tabs = tabIds.map((id) => links.find((l) => l.to === id)!).filter(Boolean);
  const here = (to: string) => (to === '' ? loc.pathname === base || loc.pathname === `${base}/` : loc.pathname === `${base}/${to}` || loc.pathname.startsWith(`${base}/${to}/`));
  const moreActive = !tabs.some((t) => here(t.to));
  // The desktop bar: the phone's tabs plus a couple more, the page you are on if it is not one of them, and More.
  const deskIds = desktopTabs(tabIds, info.settings);
  const current = links.find((l) => here(l.to));
  const desk = [...deskIds.map((id) => links.find((l) => l.to === id)!).filter(Boolean), ...(current && !deskIds.includes(current.to) ? [current] : [])];
  const short = (label: string) => (label === 'Assistant' ? 'Ask' : label);
  return (
    <div className="t-fantasy player">
      <header className="topbar" ref={top}>
        <Link to={base} className="brand">{info.name}</Link>
        {F.topbars.map((C, i) => <Suspense key={i} fallback={null}><C /></Suspense>)}
        <span className="phone-only"><span className={`live-dot${connected ? '' : ' off'}`} title={connected ? 'Live updates on' : 'Reconnecting'} role="img" aria-label={connected ? 'Live updates on' : 'Reconnecting'} /></span>
        <nav className="topnav desktop" aria-label="Scribe">
          {desk.map(({ to, label, icon }) => (
            <NavLink key={to} to={`${base}/${to}`} end={to === ''} className="nav-link" data-desk-tab={to}><i className={`fa-solid ${icon}`} aria-hidden="true" /> {short(label)}{badge(to)}</NavLink>
          ))}
          <button type="button" className={`nav-link pl-more${menu ? ' active' : ''}`} aria-haspopup="dialog" aria-expanded={menu} onClick={() => setMenu((m) => !m)} data-testid="more-btn-desktop">
            <i className="fa-solid fa-bars" aria-hidden="true" /> More{hidden(deskIds) > 0 && <span className="nav-badge">{hidden(deskIds)}</span>}
          </button>
        </nav>
        <span className="row topbar-end desktop-only">
          <span className="tiny faint" title={connected ? 'Live updates on' : 'Reconnecting'}><span className={`live-dot${connected ? '' : ' off'}`} role="img" aria-label={connected ? 'Live updates on' : 'Reconnecting'} /></span>
          <NavLink to="/" className="chip gold" style={{ textDecoration: 'none' }} title="Your worlds">{me?.account.display_name}</NavLink>
        </span>
      </header>
      <OfflineBanner />
      <main><Suspense fallback={null}><Slot name="playerPageTop" page={loc.pathname.slice(base.length + 1).split('/')[0]} /></Suspense><Suspense fallback={<div className="page-loading" aria-busy="true" />}><Outlet /></Suspense><Suspense fallback={null}><Slot name="playerPageEnd" page={loc.pathname.slice(base.length + 1).split('/')[0]} /></Suspense></main>
      <nav className={`bottomnav${kb > 120 ? ' kb-open' : ''}`} aria-label="Scribe (phone)" data-testid="tabbar">
        {tabs.map(({ to, label, icon }) => (
          <NavLink key={to} to={`${base}/${to}`} end={to === ''} data-tab={to}>
            <span className="icon" aria-hidden="true"><i className={`fa-solid ${icon}`} />{badge(to)}</span>{label === 'Assistant' ? 'Ask' : label}
          </NavLink>
        ))}
        <button type="button" className={moreActive ? 'active' : ''} aria-haspopup="dialog" aria-expanded={menu} onClick={() => setMenu((m) => !m)} data-testid="more-btn">
          <span className="icon" aria-hidden="true"><i className="fa-solid fa-bars" />{hidden(tabIds) > 0 && <span className="nav-badge" data-testid="nav-badge-more" aria-label={`${hidden(tabIds)} waiting`}>{hidden(tabIds)}</span>}</span>More
        </button>
      </nav>
      {menu && (
        <MoreSheet base={base} links={links} tabIds={tabIds} isDefault={!pinned} badge={badge} name={me?.account.display_name ?? ''}
          onPins={update} onClose={() => setMenu(false)} onSignOut={() => void signOut()}
          hide={info.settings?.aiPlayers || isGM ? [] : ['connect']} />
      )}
      <QuickPrompt />
      {F.overlays.map((C, i) => <Suspense key={i} fallback={null}><C /></Suspense>)}
    </div>
  );
}
