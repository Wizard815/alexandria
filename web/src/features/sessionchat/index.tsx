import type { WebFeature } from '../registry.ts';
import ChatOverlay from './Overlay.tsx';
import './chat.css';
import { lazy } from 'react';
const ChatPage = lazy(() => import('./Page.tsx'));

const feature: WebFeature = {
  id: 'sessionchat',
  gmRoutes: [{ path: 'chat', element: <ChatPage /> }],
  playerRoutes: [{ path: 'chat', element: <ChatPage /> }],
  gmNav: [{ to: 'chat' }],
  playerNav: [{ to: 'chat', label: 'Session chat', icon: 'fa-comments' }],
  overlay: ChatOverlay,
};
export default feature;
