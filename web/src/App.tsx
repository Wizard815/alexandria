import { Navigate, Route, Routes, Link, useLocation } from 'react-router-dom';
import { useAuth } from './lib/auth.tsx';
import { WorldProvider } from './lib/world.tsx';
import { AdminLayout } from './layouts/AdminLayout.tsx';
import { GMLayout } from './layouts/GMLayout.tsx';
import { PlayerLayout } from './layouts/PlayerLayout.tsx';
import { Setup, Login, Join, Reset } from './pages/auth/Auth.tsx';
import { AccessHub, SearchHub, SourcesHub } from './pages/admin/Hubs.tsx';
import { ADMIN_REDIRECTS } from './lib/adminnames.ts';
import * as F from './features/registry.ts';
import GetApp, { AppLinkFallback } from './features/apps/GetApp.tsx';

export function App() {
  const { ready } = useAuth();
  if (!ready) return <div className="t-fantasy"><div className="page"><p className="muted">Opening the library…</p></div></div>;
  return (
    <Routes>
      <Route path="/setup" element={<Setup />} />
      <Route path="/login" element={<Login />} />
      <Route path="/join" element={<Join />} />
      <Route path="/reset" element={<Reset />} />
      <Route path="/get-app" element={<GetApp />} />
      <Route path="/share" element={<SharePage />} />
      <Route path="/connect" element={<ConnectApp />} />
      <Route path="/app-link/*" element={<AppLinkFallback />} />
      <Route path="/" element={<Worlds />} />
      <Route path="/biblio" element={<BiblioHome />} />
      <Route path="/admin" element={<AdminLayout />}>
        <Route index element={<AdminOverview />} />
        <Route path="accounts" element={<AdminAccounts />} />
        <Route path="worlds" element={<AdminWorlds />} />
        <Route path="sources" element={<SourcesHub />} />
        <Route path="access" element={<AccessHub />} />
        <Route path="search" element={<SearchHub />} />
        {Object.entries(ADMIN_REDIRECTS).map(([from, to]) => <Route key={from} path={from} element={<Navigate to={`/admin/${to}`} replace />} />)}
        <Route path="keys" element={<div className="page"><ConnectAI /></div>} />
        <Route path="audit" element={<AdminAudit />} />
        {F.adminRoutes.map((r) => <Route key={r.path} path={r.path} element={r.element} />)}
      </Route>
      <Route path="/w/:world" element={<WorldProvider><WorldOutlet /></WorldProvider>}>
        <Route path="assistant-window" element={<AssistantWindow />} />
        <Route path="transcript-window" element={<TranscriptWindow />} />
        <Route path="screen/players" element={<PlayerScreen />} />
        <Route path="panel/:name" element={<PanelRoute />} />
        <Route path="screen/side" element={<SideScreen />} />
        <Route path="screen/table" element={<TableScreen />} />
        <Route path="gm/*" element={<OldGmPath />} />
        <Route path="gm" element={<GMLayout />}>
          <Route index element={<GMTable />} />
          <Route path="library" element={<LibraryPage />} />
          <Route path="broker" element={<GMBroker />} />
          <Route path="inbox" element={<GMInbox />} />
          <Route path="approvals" element={<Navigate to="../inbox?tab=approvals" replace />} />
          <Route path="requests" element={<Navigate to="../inbox?tab=requests" replace />} />
          <Route path="combat" element={<GMCombat />} />
          <Route path="quick" element={<GMQuickEvents />} />
          <Route path="party" element={<GMParty />} />
          <Route path="people" element={<GMPeople />} />
          <Route path="relations" element={<GMRelations />} />
          <Route path="map" element={<MapBoard />} />
          <Route path="messages" element={<Messages />} />
          <Route path="calendar" element={<Calendar />} />
          <Route path="whiteboard" element={<Whiteboard />} />
          <Route path="sharing" element={<GMSharing />} />
          <Route path="settings" element={<GMSettings />} />
          <Route path="connect" element={<ConnectAI />} />
          {F.gmRoutes.map((r) => <Route key={r.path} path={r.path} element={r.element} />)}
        </Route>
        <Route element={<PlayerLayout />}>
          <Route index element={<PlayerHome />} />
          <Route path="live" element={<PlayerLive />} />
          <Route path="library" element={<LibraryPage />} />
          <Route path="lore" element={<Navigate to="../library" replace />} />
          <Route path="broker" element={<PlayerBroker />} />
          <Route path="people" element={<PlayerPeople />} />
          <Route path="me" element={<PlayerMe />} />
          <Route path="inventory" element={<PlayerInventory />} />
          <Route path="map" element={<MapBoard />} />
          <Route path="messages" element={<Messages />} />
          <Route path="calendar" element={<Calendar />} />
          <Route path="ask" element={<PlayerAskGM />} />
          <Route path="whiteboard" element={<Whiteboard />} />
          <Route path="connect" element={<ConnectAI />} />
          {F.playerRoutes.map((r) => <Route key={r.path} path={r.path} element={r.element} />)}
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

import { Outlet } from 'react-router-dom';
import { lazy } from 'react';
const LibraryPage = lazy(() => import('./pages/library/LibraryPage.tsx'));
const PlayerBroker = lazy(() => import('./pages/broker/PlayerBroker.tsx'));
const GMBroker = lazy(() => import('./pages/broker/GMBroker.tsx'));
const Messages = lazy(() => import('./pages/shared/Messages.tsx'));
const Calendar = lazy(() => import('./pages/shared/Calendar.tsx'));
const Whiteboard = lazy(() => import('./pages/shared/Whiteboard.tsx'));
const ConnectAI = lazy(() => import('./pages/shared/ConnectAI.tsx'));
const MapBoard = lazy(() => import('./pages/shared/MapBoard.tsx'));
const AssistantWindow = lazy(() => import('./features/agent/AssistantWindow.tsx'));
const TranscriptWindow = lazy(() => import('./features/audio/TranscriptWindow.tsx'));
const PlayerScreen = lazy(() => import('./features/playerscreen/PlayerScreen.tsx'));
const PanelRoute = lazy(() => import('./features/screens/PanelRoute.tsx'));
const SideScreen = lazy(() => import('./features/screens/SideScreen.tsx'));
const TableScreen = lazy(() => import('./features/screens/TableScreen.tsx'));
const SharePage = lazy(() => import('./features/apps/SharePage.tsx'));
const ConnectApp = lazy(() => import('./pages/auth/ConnectApp.tsx'));
const AdminOverview = lazy(() => import('./pages/admin/Overview.tsx'));
const AdminAccounts = lazy(() => import('./pages/admin/Accounts.tsx'));
const AdminWorlds = lazy(() => import('./pages/admin/Worlds.tsx'));
const AdminAudit = lazy(() => import('./pages/admin/Audit.tsx'));
const GMTable = lazy(() => import('./pages/gm/Table.tsx'));
const GMInbox = lazy(() => import('./pages/gm/Inbox.tsx'));
const GMCombat = lazy(() => import('./pages/gm/Combat.tsx'));
const GMQuickEvents = lazy(() => import('./pages/gm/QuickEvents.tsx'));
const GMParty = lazy(() => import('./pages/gm/Party.tsx'));
const GMPeople = lazy(() => import('./pages/gm/People.tsx'));
const GMRelations = lazy(() => import('./pages/gm/Relations.tsx'));
const GMSharing = lazy(() => import('./pages/gm/Sharing.tsx'));
const GMSettings = lazy(() => import('./pages/gm/Settings.tsx'));
const PlayerHome = lazy(() => import('./pages/player/Home.tsx'));
const PlayerLive = lazy(() => import('./pages/player/Live.tsx'));
const PlayerPeople = lazy(() => import('./pages/player/People.tsx'));
const PlayerMe = lazy(() => import('./pages/player/Me.tsx'));
const PlayerInventory = lazy(() => import('./pages/player/Inventory.tsx'));
const PlayerAskGM = lazy(() => import('./pages/player/AskGM.tsx'));

/** /biblio (or /Biblio): your world's Biblio, as its GM (to edit) or as a player. With several worlds, pick one. */
function BiblioHome() {
  const { me, needsSetup } = useAuth();
  if (needsSetup) return <Navigate to="/setup" replace />;
  if (!me) return <Navigate to="/login" replace />;
  const to = (w: { slug: string; role: string }) => (w.role === 'gm' ? `/w/${w.slug}/gm/biblio` : `/w/${w.slug}/biblio`);
  if (me.worlds.length === 1) return <Navigate to={to(me.worlds[0])} replace />;
  return (
    <div className="t-fantasy">
      <div className="page" style={{ maxWidth: 720 }}>
        <h1><i className="fa-solid fa-book-atlas" aria-hidden="true" /> Biblio</h1>
        <p className="muted">{me.worlds.length ? 'Which world’s library?' : 'You are not in a world yet.'}</p>
        <div className="card flush"><div className="list">
          {me.worlds.map((w) => <Link key={w.id} className="list-item" to={to(w)}><span className="grow"><strong>{w.name}</strong></span><span className="chip">{w.role === 'gm' ? 'Game Master: edit' : 'Read'}</span></Link>)}
        </div></div>
      </div>
    </div>
  );
}

/** Old GM addresses (/w/:world/dm/...) keep working: same page under /gm, query and hash kept (OAuth return links too). */
function OldGmPath() {
  const loc = useLocation();
  return <Navigate to={`${loc.pathname.replace(/\/dm(?=\/|$)/, '/gm')}${loc.search}${loc.hash}`} replace />;
}

function WorldOutlet() {
  return <Outlet />;
}

/** Home: pick a world, or go to setup / sign in. */
function Worlds() {
  const { me, needsSetup, signOut } = useAuth();
  if (needsSetup) return <Navigate to="/setup" replace />;
  if (!me) return <Navigate to="/login" replace />;
  if (me.worlds.length === 1 && !me.account.is_admin) {
    const w = me.worlds[0];
    return <Navigate to={w.role === 'gm' ? `/w/${w.slug}/gm` : `/w/${w.slug}`} replace />;
  }
  return (
    <div className="t-fantasy">
      <div className="page" style={{ maxWidth: 720 }}>
        <div className="row between"><h1>Alexandria</h1><button type="button" className="btn small" onClick={() => void signOut()}>Sign out</button></div>
        <p className="muted">Welcome, {me.account.display_name}. Pick a world.</p>
        <div className="card flush">
          <div className="list">
            {me.worlds.map((w) => (
              <Link key={w.id} className="list-item" to={w.role === 'gm' ? `/w/${w.slug}/gm` : `/w/${w.slug}`}>
                <span className="grow"><strong>{w.name}</strong>{w.character_name && <span className="muted"> · {w.character_name}</span>}</span>
                <span className={`chip ${w.role === 'gm' ? 'red' : 'teal'}`}>{w.role === 'gm' ? 'Game Master' : w.role === 'player' ? 'Player' : 'Guest'}</span>
              </Link>
            ))}
            {!me.worlds.length && <div className="empty">You are not in a world yet. Ask your GM for an invite code{me.account.is_admin ? ', or make a world in Library admin' : ''}.</div>}
          </div>
        </div>
        <div className="row">
          <Link className="btn" to="/join">Join with an invite code</Link>
          {me.account.is_admin && <Link className="btn primary" to="/admin">Library admin</Link>}
        </div>
      </div>
    </div>
  );
}
