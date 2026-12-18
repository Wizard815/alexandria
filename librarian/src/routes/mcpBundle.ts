// Alexandria as a Claude Desktop extension: GET /mcp/claude-desktop.mcpb hands out an MCP bundle (a zip with a
// manifest.json and a tiny Node script, https://github.com/modelcontextprotocol/mcpb). Claude Desktop runs the script on
// the person's computer; it passes every MCP message on to this server's /mcp with their scribe key. So Alexandria can
// stay on a home network (no public address, no OAuth) and Claude Desktop still reaches it, as long as that computer
// can open Alexandria in a browser.
//
// The bundle never holds a key: Claude Desktop asks for one when it is installed and keeps it in the system keychain.
import fs from 'node:fs';
import path from 'node:path';
import type { Request, Response } from 'express';
import { writeZip, type ZipEntry } from '../core/zipstream.ts';
import { VERSION } from '../version.ts';

/** This server's address as AI apps see it: ALX_PUBLIC_URL when set, else what this request came in on. */
export const baseUrl = (req: Request) => (process.env.ALX_PUBLIC_URL?.replace(/\/$/, '') || `${req.protocol}://${req.get('host')}`);
/** The address AI apps use for /mcp. */
export const mcpUrl = (req: Request): string => `${baseUrl(req)}/mcp`;

/** MCPB wants plain semver; a beta tag such as 1.5.0-beta.4 is fine, anything else falls back. */
const semver = (v: string) => (/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(v) ? v : '1.0.0');

export function bundleManifest(url: string, hasIcon: boolean) {
  return {
    manifest_version: '0.3',
    name: 'alexandria',
    display_name: 'Alexandria',
    version: semver(VERSION),
    description: 'Your Alexandria world in Claude: lore, people, sessions, sheets, and (with a GM write key) changes.',
    long_description: 'Connects Claude Desktop to an Alexandria server with a scribe key. A player\'s key only reads what that player may see; a GM\'s write key can also make changes. Tools that house rules (mods) and code mods add show up while they are on in the world.',
    author: { name: 'Alexandria' },
    ...(hasIcon ? { icon: 'icon.png' } : {}),
    server: {
      type: 'node',
      entry_point: 'server/index.js',
      mcp_config: {
        command: 'node',
        args: ['${__dirname}/server/index.js'],
        env: { ALEXANDRIA_URL: '${user_config.url}', ALEXANDRIA_KEY: '${user_config.key}' },
      },
    },
    tools_generated: true,
    user_config: {
      url: { type: 'string', title: 'Alexandria address', description: 'Your server\'s MCP address, ending in /mcp.', default: url, required: true },
      key: { type: 'string', title: 'Scribe key', description: 'Make one in your world under Connect an AI. A read-only key cannot change anything.', sensitive: true, required: true },
    },
    compatibility: { platforms: ['darwin', 'win32', 'linux'], runtimes: { node: '>=18.0.0' } },
    keywords: ['ttrpg', 'tabletop', 'game master', 'worldbuilding'],
    license: 'PolyForm-Shield-1.0.0',
  };
}

/**
 * The script Claude Desktop runs: MCP over stdio on one side, Alexandria's Streamable HTTP /mcp on the other. No
 * dependencies (Node 18+ has fetch). Messages go one at a time, in order, so replies come back in the order asked.
 */
export const BRIDGE = String.raw`#!/usr/bin/env node
// Alexandria for Claude Desktop: passes MCP messages between stdio and an Alexandria server.
'use strict';
const readline = require('node:readline');

let url = (process.env.ALEXANDRIA_URL || '').trim().replace(/\/+$/, '');
const key = (process.env.ALEXANDRIA_KEY || '').trim().replace(/^Bearer\s+/i, '');
if (url && !/\/mcp$/.test(url)) url += '/mcp';
let session = null;

const write = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
const fail = (id, message) => { if (id !== undefined && id !== null) write({ jsonrpc: '2.0', id, error: { code: -32000, message } }); };
const log = (s) => process.stderr.write('[alexandria] ' + s + '\n');

async function send(msg) {
  if (!url) return fail(msg.id, 'Set the Alexandria address in the extension settings.');
  if (!key) return fail(msg.id, 'Set your scribe key in the extension settings (make one under Connect an AI in your world).');
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: 'Bearer ' + key, ...(session ? { 'Mcp-Session-Id': session } : {}) },
      body: JSON.stringify(msg),
      signal: AbortSignal.timeout(120000),
    });
  } catch (e) {
    log('cannot reach ' + url + ': ' + (e && e.message));
    return fail(msg.id, 'Cannot reach Alexandria at ' + url + '. Is the server on, and can this computer open it in a browser?');
  }
  const sid = res.headers.get('mcp-session-id');
  if (sid) session = sid;
  if (res.status === 202 || res.status === 204) return;
  const text = await res.text();
  const type = res.headers.get('content-type') || '';
  if (type.includes('text/event-stream')) {
    for (const line of text.split(/\r?\n/)) if (line.startsWith('data:')) { try { write(JSON.parse(line.slice(5))); } catch { /* not JSON */ } }
    return;
  }
  try {
    const body = JSON.parse(text);
    if (Array.isArray(body)) body.forEach(write); else write(body);
  } catch {
    fail(msg.id, res.status === 401 ? 'Alexandria did not accept the scribe key. Make a new one under Connect an AI.' : 'Alexandria answered ' + res.status + ': ' + text.slice(0, 200));
  }
}

let chain = Promise.resolve();
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
  const list = Array.isArray(msg) ? msg : [msg];
  for (const m of list) chain = chain.then(() => send(m)).catch((e) => fail(m && m.id, String(e && e.message)));
});
rl.on('close', () => { chain.finally(() => process.exit(0)); });
`;

function iconFile(): string | null {
  const dirs = [process.env.ALX_WEB_DIR, new URL('../../../web/dist', import.meta.url).pathname, new URL('../../../web/public', import.meta.url).pathname].filter(Boolean) as string[];
  for (const d of dirs) { const p = path.join(d, 'icons', 'icon-512.png'); if (fs.existsSync(p)) return p; }
  return null;
}

export async function claudeDesktopBundle(req: Request, res: Response) {
  const icon = iconFile();
  const entries: ZipEntry[] = [
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(bundleManifest(mcpUrl(req), !!icon), null, 2)) },
    { name: 'server/index.js', data: Buffer.from(BRIDGE) },
    ...(icon ? [{ name: 'icon.png', file: icon, size: fs.statSync(icon).size }] : []),
  ];
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', 'attachment; filename="alexandria.mcpb"');
  res.setHeader('Cache-Control', 'no-store');
  await writeZip(res, entries);
  res.end();
}
