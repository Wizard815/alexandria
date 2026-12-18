import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const librarian = process.env.LIBRARIAN_URL ?? 'http://localhost:8090';
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

/**
 * Pages load their code on first visit (React.lazy), so index.html no longer names every built file. The service worker
 * reads this list to keep all of them on the device for offline use (public/sw.js).
 */
const offlineList = (): Plugin => ({
  name: 'alx-offline-list',
  generateBundle(_o, bundle) {
    const files = Object.keys(bundle).filter((f) => /^assets\/.+\.(js|css)$/.test(f) && !/owlbear-/.test(f)).map((f) => `/${f}`);
    this.emitFile({ type: 'asset', fileName: 'offline-assets.json', source: JSON.stringify(files) });
  },
});

export default defineConfig({
  plugins: [react(), offlineList()],
  resolve: { alias: { '@alx/client': here('../packages/client/src/AlexandriaClient.ts') } },
  server: {
    port: 5173,
    fs: { allow: ['..'] },
    proxy: Object.fromEntries(['/api', '/mcp', '/dav', '/v1', '/health', '/codemod-pages'].map((p) => [p, { target: librarian, changeOrigin: false }])),
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
    // The Owlbear Rodeo extension's two pages (src/owlbear), served by the librarian at /owlbear/.
    rollupOptions: { input: { main: here('index.html'), 'owlbear-popover': here('owlbear/popover.html'), 'owlbear-background': here('owlbear/background.html') } },
  },
});
