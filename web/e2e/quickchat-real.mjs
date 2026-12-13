// The quick chat's ALT button on a real model (OpenRouter, Hy4 Flash by default): asks for three shopkeeper names
// and checks the answer is a short list. Needs NODE_USE_ENV_PROXY=1 behind a proxy. Screenshots go to E2E_SHOTS.
// Run from web/: npm run build && NODE_USE_ENV_PROXY=1 node e2e/quickchat-real.mjs
import fs from 'node:fs';
import path from 'node:path';
import { chromium, root, startScript, tmpDir, signIn } from './lib.mjs';

process.env.ALX_MODEL_ALT_URL = 'https://openrouter.ai/api/v1';
process.env.ALX_MODEL_ALT_MODEL = process.env.ALT_MODEL || 'tencent/hy4-flash';
process.env.ALX_MODEL_ALT_KEY ||= process.env.OPENROUTER_API_KEY || 'sk-or-placeholder';
const PORT = 8241;
const base = `http://127.0.0.1:${PORT}`;
const SHOTS = process.env.E2E_SHOTS || '';
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const { srv } = await startScript('librarian/scripts/demo.ts', ['--port', String(PORT), '--data', path.join(tmpDir('qcreal'), 'data'), '--web', path.join(root, 'web/dist')], 'Alexandria demo is running', 'demo');
const browser = await chromium.launch();
let failed = '';
try {
  const { page } = await signIn(browser, base, 'gm', 'game master 123', { width: 1400, height: 900 });
  await page.goto(`${base}/w/saltreach/gm`);
  await page.getByTestId('dock-agent').waitFor({ timeout: 15000 });
  await page.keyboard.press('Alt+k');
  const qc = page.getByTestId('quick-chat');
  await qc.waitFor();
  await page.locator('[data-ag-quick-input]').fill('Give me three names for the shopkeeper');
  await qc.getByTestId('ag-alt').click();
  await qc.locator('.ag-msg.ag-alt').nth(1).waitFor({ timeout: 30000 });
  await qc.getByRole('button', { name: 'Send', exact: true }).waitFor({ timeout: 90000 });
  const answer = await qc.locator('.ag-msg.ag-alt').nth(1).innerText();
  console.log('ALT answer:\n' + answer);
  const items = await qc.locator('.ag-msg.ag-alt').nth(1).locator('li').count();
  if (items !== 3) failed = `expected a 3-item list, got ${items} items`;
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, '4-real-alt-names.png') });
} catch (e) { failed = String(e?.stack ?? e); } finally { await browser.close(); srv.kill(); }
if (failed) { console.log('quickchat-real: ' + failed); process.exit(1); }
console.log('quickchat-real: ok');
