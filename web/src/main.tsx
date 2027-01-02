import { StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { AuthProvider } from './lib/auth.tsx';
import { App } from './App.tsx';
import '@fortawesome/fontawesome-free/css/all.min.css';
import './fonts.css';
import './theme.css';
import './phone.css';
import './fold.css';
import './gmtouch.css';
import './lib/install.tsx';
import { initNavSide } from './lib/navSide.tsx';
import { initZoom, ZoomSync } from './lib/uiZoom.tsx';
import { loadAddons, useAddonSync } from './lib/addons.ts';

initNavSide();
initZoom();

/** The app, drawn again when addons join (moving into another world, a GM turning one on). */
function Root() {
  useAddonSync();
  return <App />;
}

// The addons of the place the page opened at (a world's, or the admin's) join the app's features before it first
// draws (lib/addons.ts); a server that can't be reached draws the app without them.
void loadAddons().finally(() => createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <ZoomSync />
        {/* Pages load on first visit (React.lazy); the layouts hold their own boundary, this one catches the rest. */}
        <Suspense fallback={null}><Root /></Suspense>
      </AuthProvider>
    </BrowserRouter>
  </StrictMode>,
));

// Keep the app on the device so it opens offline (production builds only:
// in development Vite serves files that change all the time).
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => { void navigator.serviceWorker.register('/sw.js').catch(() => {}); });
}
