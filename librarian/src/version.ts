// The release this build belongs to: ALX_RELEASE and ALX_VERSION when set (the release workflow passes them to the
// Docker build), else the files RELEASE_NAME and VERSION at the repo root (the image keeps them in /app), else these
// defaults. Addon packages check the version against their Base System range (core/addons.ts), so an image built
// without the build args must still know its real version.
import fs from 'node:fs';

const fromFile = (name: string) => {
  try { return fs.readFileSync(new URL(`../../${name}`, import.meta.url), 'utf8').trim(); } catch { return ''; }
};
export const RELEASE = process.env.ALX_RELEASE || fromFile('RELEASE_NAME') || 'BetaV1.5.4';
export const VERSION = process.env.ALX_VERSION || fromFile('VERSION') || '1.5.0-beta.4';
