// Locks and Hidden Finds (librarian/src/features/locks, docs/LOCKS.md): pages behind a code word or a puzzle, pages that
// belong to one player (with a PIN), and small marks hidden around the app for players to find.
import type { WebFeature } from '../registry.ts';
import { LocksPage, PageLockButton } from './gm.tsx';
import { FoundNotice, LibrarySide, PageEnd, PlayerPageEnd, SecretsPage } from './player.tsx';
import './locks.css';

const feature: WebFeature = {
  id: 'locks',
  overlay: FoundNotice,
  gmRoutes: [{ path: 'secrets', element: <LocksPage /> }],
  playerRoutes: [{ path: 'secrets', element: <SecretsPage /> }],
  gmNav: [{ to: 'secrets' }],
  playerNav: [{ to: 'secrets', label: 'Secrets', icon: 'fa-key' }],
  slots: { pageTools: PageLockButton, pageEnd: PageEnd, librarySide: LibrarySide, playerPageEnd: PlayerPageEnd },
};

export default feature;
