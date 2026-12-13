// Collections that come with Alexandria: every *.alxcollection.json in the repo's collections/ folder (the Docker
// image copies it like mods/ and templates/). A server can point ALX_COLLECTIONS_DIR somewhere else. Read on first
// use; a bad file is left out and named in `problems`.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkCollection, type Collection } from './format.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
export const COLLECTIONS_DIR = path.resolve(process.env.ALX_COLLECTIONS_DIR || path.join(here, '../../../../collections'));
export const SUFFIX = '.alxcollection.json';

let cache: { list: Collection[]; problems: string[] } | null = null;

export function loadCollectionsDir(dir = COLLECTIONS_DIR): { list: Collection[]; problems: string[] } {
  const list: Collection[] = []; const problems: string[] = [];
  let names: string[] = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith(SUFFIX)).sort(); } catch { /* no folder: none ship */ }
  for (const n of names) {
    const { collection, errors } = checkCollection(fs.readFileSync(path.join(dir, n), 'utf8'));
    if (!collection) { problems.push(`${n}: ${errors.join('; ')}`); continue; }
    if (list.some((c) => c.id === collection.id)) { problems.push(`${n}: the id ${collection.id} is used twice`); continue; }
    list.push(collection);
  }
  return { list, problems };
}

export const shippedCollections = () => (cache ??= loadCollectionsDir());
export const shippedCollection = (id: string): Collection | undefined => shippedCollections().list.find((c) => c.id === id);
