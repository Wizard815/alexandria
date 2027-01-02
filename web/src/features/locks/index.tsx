// Locks and Hidden Finds (librarian/src/features/locks, docs/LOCKS.md): pages behind a code word or a puzzle, pages that
// belong to one player (with a PIN), and small marks hidden around the app for players to find.
import type { WebFeature } from '../registry.ts';
import { LocksPage, PageLockButton } from './gm.tsx';
import { FoundNotice, LibrarySide, SecretsPage } from './player.tsx';
import { PageEnd, PageTop, PlayerPageEnd, PlayerPageTop, Satchel } from './trinkets.tsx';
import './locks.css';

const feature: WebFeature = {
  id: 'locks',
  overlay: () => <><FoundNotice /><Satchel /></>,
  gmRoutes: [{ path: 'secrets', element: <LocksPage /> }],
  playerRoutes: [{ path: 'secrets', element: <SecretsPage /> }],
  gmNav: [{ to: 'secrets' }],
  playerNav: [{ to: 'secrets', label: 'Secrets', icon: 'fa-key' }],
  slots: { pageTools: PageLockButton, pageTop: PageTop, pageEnd: PageEnd, librarySide: LibrarySide, playerPageTop: PlayerPageTop, playerPageEnd: PlayerPageEnd },
};

export default feature;
