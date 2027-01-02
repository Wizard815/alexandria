import fs from 'node:fs';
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
    const files = Object.keys(bundle).filter((f) => /^(assets|share)\/.+\.(js|css)$/.test(f) && !/owlbear-/.test(f)).map((f) => `/${f}`);
    this.emitFile({ type: 'asset', fileName: 'offline-assets.json', source: JSON.stringify(files) });
  },
});

/** Font Awesome names a .ttf beside every .woff2 for browsers from before 2016: 670 KB nobody loads, but every device would save offline. */
const woff2Only = (): Plugin => ({
  name: 'alx-woff2-only',
  enforce: 'pre',
  transform(code, id) {
    return /@fortawesome[\\/].+\.css/.test(id) ? { code: code.replace(/,\s*url\([^)]*\.ttf[^)]*\)\s*format\(["']truetype["']\)/g, ''), map: null } : null;
  },
});

/**
 * A Base System build (scripts/addons/build.mjs sets ALX_SPLIT_PLAN; docs/ADDONS.md). Without the plan every feature is
 * compiled in, as always. With it:
 * - the feature folders of addons that ship as packages are left out of the registry's glob, so none of their code is
 *   in this build;
 * - every Base System file and package an addon imports becomes an entry of its own at a fixed address,
 *   /share/<path>.js and /share/npm/<package>.js, with its exports kept, so addons load against this exact build.
 */
interface SplitPlan { exclude: string[]; files: string[]; npm: Record<string, string[]> }
const plan: SplitPlan | null = process.env.ALX_SPLIT_PLAN ? JSON.parse(fs.readFileSync(process.env.ALX_SPLIT_PLAN, 'utf8')) : null;
const ROOT = here('..');
const shareName = (abs: string) => `share/${abs.slice(ROOT.length).replace(/^[\\/]+/, '').split(/[\\/]/).join('/').replace(/\.(tsx?|m?js)$/, '')}`;
const NPM = '\0alx-npm:';
const baseSplit = (p: SplitPlan): Plugin => ({
  name: 'alx-base-split',
  enforce: 'pre',
  transform(code, id) {
    if (!id.endsWith('/src/features/registry.ts')) return null;
    const glob = "import.meta.glob<{ default: WebFeature }>('./*/index.tsx', { eager: true })";
    if (!code.includes(glob)) throw new Error('features/registry.ts: the feature glob changed; update vite.config.ts baseSplit');
    const not = p.exclude.map((f) => `'!./${f}/index.tsx'`).join(', ');
    return { code: code.replace(glob, `import.meta.glob<{ default: WebFeature }>(['./*/index.tsx'${not ? `, ${not}` : ''}], { eager: true })`), map: null };
  },
  resolveId(source) { return source.startsWith(NPM) ? source : null; },
  load(id) {
    if (!id.startsWith(NPM)) return null;
    // A package re-exported by name (names read from the package in Node by the build script), its default when it has one.
    const spec = id.slice(NPM.length);
    const names = p.npm[spec] ?? [];
    const named = names.filter((n) => n !== 'default');
    return `export { ${named.join(', ')} } from ${JSON.stringify(spec)};\n` + (names.includes('default') ? `export { default } from ${JSON.stringify(spec)};\n` : '');
  },
});
const shareInputs = (p: SplitPlan | null): Record<string, string> => (p ? {
  ...Object.fromEntries(p.files.map((f) => [shareName(f), f])),
  ...Object.fromEntries(Object.keys(p.npm).map((n) => [`share/npm/${n}`, `${NPM}${n}`])),
} : {});

export default defineConfig({
  plugins: [...(plan ? [baseSplit(plan)] : []), react(), woff2Only(), offlineList()],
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
    rollupOptions: {
      input: { main: here('index.html'), 'owlbear-popover': here('owlbear/popover.html'), 'owlbear-background': here('owlbear/background.html'), ...shareInputs(plan) },
      ...(plan ? {
        // Shared entries keep every export and their address; everything else is named by content as usual.
        preserveEntrySignatures: 'strict' as const,
        output: { entryFileNames: (c: { name: string }) => (c.name.startsWith('share/') ? '[name].js' : 'assets/[name]-[hash].js') },
      } : {}),
    },
  },
});
