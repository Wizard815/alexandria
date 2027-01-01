// Addon versions on record: each packaged addon's version and a fingerprint of its code when it was last written.
// Servers also take a same-version package whose files differ, but people tell builds apart by version, so code that
// changes must raise it. The librarian test addon-versions.test.ts fails until the version is raised and this record
// is written again.
//
//   node scripts/addons/versions.mjs           list what changed (exit 1 when anything did)
//   node scripts/addons/versions.mjs --write   record every packaged addon's version and code fingerprint
//
// The fingerprint is a sha256 over the addon's server part folders (librarian/src/features/<part>) and web folders
// (web/src/features/<web>), file names and contents. The version is the highest feature.json version of its parts:
// raise the "version" in one of them (1.0.0 -> 1.0.1 for a fix, 1.1.0 for something new).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT, SERVER_FEATURES, WEB_FEATURES, cmpVer, planSplit } from './graph.mjs';

export const VERSIONS_FILE = path.join(ROOT, 'scripts', 'addons', 'versions.json');

function filesUnder(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...filesUnder(p));
    else if (e.isFile()) out.push(p);
  }
  return out;
}

/** id -> { version, sha } for every packaged addon, from the code as it is now. */
export function currentVersions() {
  const plan = planSplit();
  const out = {};
  for (const a of plan.packaged) {
    const dirs = [...a.parts.map((p) => path.join(SERVER_FEATURES, p)), ...(a.web ?? []).map((w) => path.join(WEB_FEATURES, w))];
    const h = crypto.createHash('sha256');
    for (const f of dirs.flatMap(filesUnder).sort()) {
      h.update(path.relative(ROOT, f).split(path.sep).join('/'));
      h.update('\0');
      h.update(fs.readFileSync(f));
      h.update('\0');
    }
    out[a.id] = { version: a.version, sha: h.digest('hex') };
  }
  return out;
}

export function readRecorded() {
  try { return JSON.parse(fs.readFileSync(VERSIONS_FILE, 'utf8')).addons ?? {}; } catch { return {}; }
}

/**
 * What does not match the record. changed: code changed, version not raised (raise it). stale: the version was raised,
 * or the addon is new, and the record was not written (run --write). lowered: the version went down.
 */
export function compareVersions(now = currentVersions(), rec = readRecorded()) {
  const changed = [], stale = [], lowered = [];
  for (const [id, cur] of Object.entries(now)) {
    const r = rec[id];
    if (!r) { stale.push(`${id}: new addon, not recorded yet`); continue; }
    const c = cmpVer(cur.version, r.version);
    if (c < 0) lowered.push(`${id}: version went down from ${r.version} to ${cur.version}`);
    else if (c === 0 && cur.sha !== r.sha) changed.push(`${id}: code changed but the version is still ${cur.version}`);
    else if (c > 0) stale.push(`${id}: raised from ${r.version} to ${cur.version}, not recorded yet`);
  }
  for (const id of Object.keys(rec)) if (!now[id]) stale.push(`${id}: recorded but no longer packaged`);
  return { changed, stale, lowered };
}

export function writeVersions(now = currentVersions()) {
  const sorted = Object.fromEntries(Object.entries(now).sort(([a], [b]) => a.localeCompare(b)));
  fs.writeFileSync(VERSIONS_FILE, JSON.stringify({ note: 'Written by node scripts/addons/versions.mjs --write. Raise an addon\'s version when its code changes.', addons: sorted }, null, 2) + '\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--write')) {
    const { changed, lowered } = compareVersions();
    if (changed.length || lowered.length) {
      for (const l of [...changed, ...lowered]) console.error(`  ${l}`);
      console.error('Raise those versions first (the "version" in one of the addon\'s feature.json files), then write again.');
      console.error('To record them anyway (an addon whose code moved but did not change), run with --force.');
      if (!process.argv.includes('--force')) process.exit(1);
    }
    writeVersions();
    console.log(`Recorded ${Object.keys(currentVersions()).length} addons in ${path.relative(ROOT, VERSIONS_FILE)}.`);
  } else {
    const { changed, stale, lowered } = compareVersions();
    for (const l of [...changed, ...lowered, ...stale]) console.log(`  ${l}`);
    if (changed.length || lowered.length || stale.length) {
      console.log(changed.length ? 'Raise the versions above, then run with --write.' : 'Run with --write to record them.');
      process.exit(1);
    }
    console.log('Every packaged addon matches its recorded version.');
  }
}
