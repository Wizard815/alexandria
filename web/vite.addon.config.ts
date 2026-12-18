// Builds ONE addon's web part as a package piece (scripts/addons/build.mjs runs it once per addon; docs/ADDONS.md).
//
// The addon's own folders (web/src/features/<folder>) are bundled. Everything else it imports is left out and loaded
// from the Base System at run time, by address:
//   a Base System file    web/src/lib/api.ts         → /share/web/src/lib/api.js
//   a package             react, react/jsx-runtime   → /share/npm/react.js, /share/npm/react/jsx-runtime.js
// The Base System build (vite.config.ts with ALX_SPLIT_PLAN) emits exactly those files, with their exports kept, so
// the addon and the app share one React, one router, one registry. The list of what this addon needed is written to
// `needs` for that build. Styles and pictures are bundled into the addon.
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

interface Job { id: string; folders: string[]; others: Record<string, string>; outDir: string; needs: string }
const job: Job = JSON.parse(fs.readFileSync(process.env.ALX_ADDON_BUILD ?? '', 'utf8'));
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const ROOT = here('..');
const CLIENT = here('../packages/client/src/AlexandriaClient.ts');
const EXTS = ['', '.ts', '.tsx', '.js', '.mjs', '/index.ts', '/index.tsx', '/index.js'];
const ENTRY = '\0alx-addon-entry';

export const shareName = (abs: string) => `share/${path.relative(ROOT, abs).split(path.sep).join('/').replace(/\.(tsx?|m?js)$/, '')}`;

function resolveFile(spec: string, importer: string): string | null {
  const base = path.resolve(path.dirname(importer), spec.split('?')[0]);
  for (const e of EXTS) { const p = base + e; if (fs.existsSync(p) && fs.statSync(p).isFile()) return p; }
  return null;
}
const inside = (file: string, dirs: string[]) => dirs.some((d) => file === d || file.startsWith(d + path.sep));

function split(): Plugin {
  const files = new Set<string>();
  const npm = new Set<string>();
  return {
    name: 'alx-addon-split',
    enforce: 'pre',
    resolveId(source, importer) {
      if (source === ENTRY) return ENTRY;
      if (!importer || source.startsWith('\0') || source.startsWith('/@') || source.startsWith('virtual:')) return null;
      let file: string | null = null;
      if (source === '@alx/client') file = CLIENT;
      else if (source.startsWith('.') || source.startsWith('/')) file = resolveFile(source, importer.replace(/\?.*$/, ''));
      else if (!/\.(css|scss|png|svg|jpe?g|webp|gif|woff2?|json)$/.test(source)) {
        // A package: the Base System build re-exports it from /share/npm/.
        npm.add(source);
        return { id: `/share/npm/${source}.js`, external: true };
      }
      if (!file) return null;
      if (!/\.(tsx?|m?js)$/.test(file)) return null; // styles, pictures, data: bundled
      if (inside(file, job.folders)) return null;
      const other = Object.entries(job.others).find(([dir]) => inside(file!, [dir]));
      if (other) throw new Error(`${job.id} imports ${path.relative(ROOT, file)} from addon ${other[1]}: addons may only import the Base System (move the shared code into web/src/lib or ui)`);
      files.add(file);
      return { id: `/${shareName(file)}.js`, external: true };
    },
    load(id) {
      if (id !== ENTRY) return null;
      // One module per addon: its features (one per folder), the first as the default.
      const names = job.folders.map((_, i) => `f${i}`);
      return job.folders.map((f, i) => `import ${names[i]} from ${JSON.stringify(path.join(f, 'index.tsx'))};`).join('\n')
        + `\nexport const features = [${names.join(', ')}];\nexport default ${names[0]};\n`;
    },
    generateBundle(_o, bundle) {
      const entry = Object.values(bundle).find((c) => c.type === 'chunk' && c.isEntry) as any;
      const css = [...(entry?.viteMetadata?.importedCss ?? [])];
      fs.writeFileSync(job.needs, JSON.stringify({ files: [...files].sort(), npm: [...npm].sort(), css }, null, 2));
    },
  };
}

export default defineConfig({
  root: here('.'),
  base: `/addons/${job.id}/web/`,
  plugins: [split(), react()],
  resolve: { alias: { '@alx/client': CLIENT } },
  publicDir: false,
  logLevel: 'warn',
  build: {
    outDir: job.outDir,
    emptyOutDir: true,
    sourcemap: false,
    copyPublicDir: false,
    rollupOptions: {
      input: { index: ENTRY },
      preserveEntrySignatures: 'strict',
      output: { format: 'es', entryFileNames: 'index.js', chunkFileNames: 'chunks/[name]-[hash].js', assetFileNames: 'assets/[name]-[hash][extname]' },
    },
  },
});
