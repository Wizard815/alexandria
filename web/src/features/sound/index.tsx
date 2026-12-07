import type { WebFeature } from '../registry.ts';
import SoundOverlay from './Overlay.tsx';
import SoundCard from './PlayerCard.tsx';
import { lazy } from 'react';
const SoundBoard = lazy(() => import('./SoundBoard.tsx'));

const feature: WebFeature = {
  id: 'sound',
  gmRoutes: [{ path: 'sound', element: <SoundBoard /> }],
  gmNav: [{ to: 'sound' }],
  playerHome: [SoundCard],
  overlay: SoundOverlay,
};
export default feature;
