// The guides against the code: links that lead nowhere, settings (ALX_*) that only one side knows, routes in
// docs/API.md that the server does not have, and guides or rule files missing from their index. When one of these fails, the
// docs and the code have drifted apart: fix whichever is wrong.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listRoutes, recordMounts } from './security-kit.ts';

recordMounts();
const { createApp } = await import('../src/app.ts');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SKIP_DIRS = new Set(['node_modules', 'dist', 'dist-split', 'data', '.git', 'target', 'gen', 'screenshots', 'vaults', 'LegendKeeperMCP']);
/** Old plans and history: true when written, not kept up to date. */
const OLD = /^(CHANGELOG|PLAN|TODO|Spell_Plan)\.md$|^docs\/releases\/|^librarian\/MCP_MODULE_SYSTEM\.md$|^library\//;

function files(dir: string, want: RegExp): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })) {
      const rel = path.posix.join(d, e.name);
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(rel); } else if (want.test(e.name)) out.push(rel);
    }
  };
  if (fs.existsSync(path.join(ROOT, dir))) walk(dir);
  return out;
}
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const guides = files('.', /\.md$/);
const noFences = (s: string) => s.replace(/^(```|~~~)[\s\S]*?^\1/gm, '');

/** The anchors GitHub makes from a file's headings. */
function anchors(f: string): Set<string> {
  const out = new Set<string>(), seen = new Map<string, number>();
  for (const m of noFences(read(f)).matchAll(/^#{1,6}\s+(.+?)\s*#*$/gm)) {
    const h = m[1].replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[`*]/g, '').toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
    const n = seen.get(h);
    out.add(n === undefined ? h : `${h}-${n + 1}`);
    seen.set(h, n === undefined ? 0 : n + 1);
  }
  for (const m of read(f).matchAll(/(?:id|name)="([^"]+)"/g)) out.add(m[1]);
  return out;
}

test('TestDocs_LinksAndPicturesLeadSomewhere', () => {
  assert.ok(guides.length > 60, `only ${guides.length} guides found`);
  const dead: string[] = [];
  for (const f of guides) {
    for (const m of noFences(read(f)).replace(/`[^`\n]*`/g, '').matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)|(?:src|href)="([^"]+)"/g)) {
      const url = m[1] ?? m[2];
      if (/^[a-z]+:|^\/\//i.test(url)) continue;
      const [p, hash] = url.split('#');
      const to = p ? path.posix.join(path.posix.dirname(f), decodeURI(p)) : f;
      if (!fs.existsSync(path.join(ROOT, to))) dead.push(`${f}: ${url} (no such file)`);
      else if (hash && to.endsWith('.md') && !anchors(to).has(hash)) dead.push(`${f}: ${url} (no such heading)`);
    }
  }
  assert.deepEqual(dead, []);
});

const names = (text: string) => [...text.matchAll(/\bALX_[A-Z0-9_]*[A-Z0-9]\b(?!_)/g)].map((m) => m[0]);
/** One per model job, written as ALX_MODEL_<JOB>_URL in docs/MODELS.md. */
const PER_JOB = /^ALX_MODEL_[A-Z]+_(URL|MODEL|KEY|OPTIONS)$/;

test('TestDocs_EverySettingTheServerReadsIsDocumented', () => {
  const documented = new Set([...guides.filter((f) => !OLD.test(f)), ...files('deploy', /\.example$/), ...files('.', /^\.env\.example$/)].flatMap((f) => names(read(f))));
  const missing = new Map<string, string>();
  assert.ok(documented.size > 80, `only ${documented.size} settings found in the guides`);
  for (const f of files('librarian/src', /\.(ts|mjs)$/)) for (const n of names(read(f))) if (!documented.has(n) && !PER_JOB.test(n) && !/_DM$/.test(n)) missing.set(n, f);
  assert.deepEqual([...missing].map(([n, f]) => `${n} (${f}) is in no guide: add it to docs/HOSTING.md or the feature's guide`), []);
});

test('TestDocs_EveryDocumentedSettingExists', () => {
  const code = [
    ...['librarian/src', 'librarian/scripts', 'bard', 'scripts', 'web/e2e', 'code-mods'].flatMap((d) => files(d, /\.(ts|mjs|js|sh)$/)),
    ...files('deploy', /\.(sh|ya?ml)$|^Caddyfile/), ...fs.readdirSync(ROOT).filter((f) => /^Dockerfile$|\.ya?ml$/.test(f)),
  ];
  const known = new Set(code.flatMap((f) => names(read(f))));
  const gone: string[] = [];
  for (const f of guides) if (!OLD.test(f)) for (const n of new Set(names(read(f)))) if (!known.has(n) && !PER_JOB.test(n)) gone.push(`${f}: nothing reads ${n}`);
  assert.deepEqual(gone, []);
});

test('TestDocs_RoutesInTheApiGuideExist', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-docs-'));
  const made = createApp({ noScheduler: true, dbFile: path.join(dir, 'l.db'), dataDir: dir, vaultsDir: path.join(dir, 'v'), env: {} } as any);
  try {
    const parts = (p: string) => p.replace(/\?.*$/, '').replace(/:\w+|<[^>]+>|…/g, ':x').split('/').filter(Boolean);
    const routes = listRoutes(made.app).map((r) => ({ method: r.method, parts: parts(r.path) }));
    // The guide leaves out the start of a path ("/live/combat" for "/api/worlds/:world/live/combat"), so the ends are compared.
    const has = (method: string, want: string[]) => routes.some((r) => r.method === method && r.parts.length >= want.length
      && want.every((x, i) => { const y = r.parts[r.parts.length - want.length + i]; return x === y || x === ':x' || y === ':x'; }));
    const wrong: string[] = [];
    let checked = 0;
    for (const m of read('docs/API.md').matchAll(/`((?:GET|POST|PUT|PATCH|DELETE)(?:\/(?:GET|POST|PUT|PATCH|DELETE))*) (\/[^\s`,;)[{]*)/g)) {
      if (m[2].endsWith('*') || m[2] === '/') continue;
      for (const method of m[1].split('/')) { checked++; if (!has(method, parts(m[2]))) wrong.push(`${method} ${m[2]}`); }
    }
    assert.ok(checked > 100, `only ${checked} routes found in docs/API.md: has its format changed?`);
    assert.deepEqual(wrong, []);
  } finally { made.deps.db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('TestDocs_EveryGuideAndRuleFileIsListed', () => {
  const index = read('docs/GUIDES.md');
  // MODEL_TESTING.md comes with its own pull request: list it in docs/GUIDES.md and drop this line once both are in.
  const later = ['MODEL_TESTING.md'];
  assert.deepEqual(fs.readdirSync(path.join(ROOT, 'docs')).filter((f) => f.endsWith('.md') && f !== 'GUIDES.md' && !later.includes(f) && !index.includes(`(${f}`)), [], 'guides missing from docs/GUIDES.md');
  const rules = read('mods/README.md');
  assert.deepEqual(fs.readdirSync(path.join(ROOT, 'mods')).filter((f) => f.endsWith('.alxmod.json') && !rules.includes(`\`${f}\``)), [], 'rule files missing from mods/README.md');
});
