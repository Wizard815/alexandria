// Reading handwritten pages: each page goes to Oracle (the `vision` job, which falls back to the GM assistant's model)
// through core/ai.ts, one page at a time, the GM's first.
//
// The prompt asks for an exact transcription, drawings in [brackets] and [?] for a word that cannot be read, with the
// world's names as a spelling hint (the way features/audio/hint.ts helps the speech model). A player's hint is built
// only from what that player may read; the GM's never has a classified page in it. core/ai.ts also refuses a request
// that repeats classified text (the owner's note, say): the page then fails with that reason and nothing is sent.
//
// With no vision model, or one that cannot see pictures, pages wait (status `waiting`) with a notice; nothing is lost,
// and they are read once a model is attached (the background check every minute, or Retry).
import fs from 'node:fs';
import type { Deps } from '../../app.ts';
import type { DB } from '../../core/db.ts';
import { all, one, run } from '../../core/db.ts';
import { ClassifiedRefused, GM_PRIORITY, ModelUnavailable, chat, jobConfig, withPriority } from '../../core/ai.ts';
import { now } from '../../core/util.ts';
import { buildHint } from '../audio/hint.ts';
import { visionCheck } from '../models/sight.ts';
import { readPdf } from '../../core/pdf.ts';
import { MIME, fixPhoto, renderPage, tools, turnPicture, type Kind } from './images.ts';
import { type Doc, type Page, audienceOf, fileOf, log, pagesOf } from './store.ts';

export const NO_MODEL = 'No vision model is attached (Oracle, or the Game Master assistant\'s model, in Admin → Models). The page is kept and will be read once one is.';
export const NO_RENDER = 'This server cannot draw PDF pages: install poppler-utils (pdftoppm). The Docker image has it. The page is kept and waits.';
export const CLASSIFIED = 'Classified pages are never sent to any model. Type the text in yourself.';
export const HINT_MAX = 600;

export const PROMPT = [
  'You transcribe handwritten notes for a tabletop role-playing game (TTRPG) table.',
  'Write out exactly what is written on the page, line by line, in reading order. Keep the writer\'s own words, spelling, abbreviations and line breaks. Do not correct, summarise, explain or add anything.',
  'Describe drawings, maps, diagrams and doodles in square brackets, for example [drawing: a tower with three windows].',
  'Write [?] for a word you cannot read. If you can partly read it, write your best guess followed by [?].',
  'Leave out crossed-out words unless they can still be read; then write them as ~~word~~.',
  'Answer with the transcription only, as plain text. Use Markdown lists or headings only where the page has them.',
].join('\n');

// ---- the spelling hint -----------------------------------------------------------------------------

const properName = (s: string) => {
  const t = String(s ?? '').trim();
  return t.length >= 3 && t.length <= 40 && /^\p{Lu}/u.test(t) && t.split(/\s+/).length <= 4 && !/[\[\]()#|/\\:<>{}]/.test(t);
};

function joinNames(list: string[], max: number): string {
  const seen = new Set<string>();
  let out = '';
  for (const n of list) {
    const k = n.toLowerCase();
    if (!properName(n) || seen.has(k)) continue;
    const next = out ? `${out}, ${n}` : n;
    if (next.length > max) continue;
    out = next;
    seen.add(k);
  }
  return out;
}

/** Names a player may read: the table's names and party pages (the speech hint), and people shown to the party. */
export function playerHint(db: DB, worldId: string, max = HINT_MAX): string {
  const base = buildHint(db, worldId, max).replace(/\.?\s*d4 d6 d8 d10 d12 d20.*$/, '');
  let people: string[] = [];
  try { people = all<any>(db, "SELECT name FROM people WHERE world_id = ? AND visibility = 'party' ORDER BY name LIMIT 200", worldId).map((r) => String(r.name)); } catch { /* no people */ }
  return joinNames([...base.split(/,\s*/), ...people], max);
}

/** Names the GM's notes may use: the table's names, every person, and every page title the GM's models may read (never a classified page). */
export function gmHint(db: DB, worldId: string, max = HINT_MAX): string {
  const out: string[] = [];
  try { for (const m of all<any>(db, "SELECT a.display_name AS d, m.character_name AS c FROM members m JOIN accounts a ON a.id = m.account_id WHERE m.world_id = ? AND m.role = 'player'", worldId)) out.push(m.c, m.d); } catch { /* no members */ }
  try { out.push(...all<any>(db, 'SELECT name FROM people WHERE world_id = ? ORDER BY name LIMIT 300', worldId).map((r) => String(r.name))); } catch { /* no people */ }
  try { out.push(...all<any>(db, "SELECT title FROM pages WHERE world_id = ? AND visibility IN ('party', 'broker', 'gm') AND path NOT LIKE 'Handwriting/%' ORDER BY updated_at DESC LIMIT 400", worldId).map((r) => String(r.title))); } catch { /* no pages */ }
  return joinNames(out.filter((x) => typeof x === 'string'), max);
}

// ---- the picture -----------------------------------------------------------------------------------

/** Makes the picture a page is read from (once; again after a turn). Throws a notice to wait with. */
async function picture(d: Deps, doc: Doc, p: Page): Promise<{ data: Buffer; mime: string }> {
  if (p.image && fs.existsSync(fileOf(d, doc, p.image))) return { data: fs.readFileSync(fileOf(d, doc, p.image)), mime: p.mime ?? 'image/png' };
  let data: Buffer, mime: string;
  if (doc.kind === 'pdf') {
    const v = one<any>(d.db, 'SELECT file FROM handwriting_versions WHERE doc_id = ? AND n = ?', doc.id, p.version);
    const file = fileOf(d, doc, v?.file ?? '');
    if (!v?.file || !fs.existsSync(file)) throw new Error('The PDF of this version is missing on the server');
    const t = await tools(d);
    if (t.pdf === 'pdftoppm') {
      data = await renderPage(d, file, p.n);
      mime = 'image/png';
      if (p.turn) ({ bytes: data, mime } = await turnPicture(d, data, 'png', p.turn));
    } else {
      const page = readPdf(fs.readFileSync(file)).pages[p.n - 1];
      if (!page?.jpeg) throw new Wait(NO_RENDER);
      ({ bytes: data, mime } = await turnPicture(d, page.jpeg, 'jpeg', (page.rotate + p.turn) % 360));
    }
  } else {
    const src = p.src ? fileOf(d, doc, p.src) : '';
    if (!src || !fs.existsSync(src)) throw new Error('The photo of this page is missing on the server');
    const kind = (p.src_kind ?? 'jpeg') as Exclude<Kind, 'pdf'>;
    const fixed = await fixPhoto(d, fs.readFileSync(src), kind, p.turn);
    if (fixed.note) log(d, doc, `Page ${p.n}: ${fixed.note}`);
    data = fixed.bytes;
    mime = fixed.mime;
  }
  const name = `img-${p.id}-${p.turn}.${mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : mime === 'image/gif' ? 'gif' : 'jpg'}`;
  fs.writeFileSync(fileOf(d, doc, name), data);
  run(d.db, 'UPDATE handwriting_pages SET image = ?, mime = ? WHERE id = ?', name, mime, p.id);
  return { data, mime };
}

class Wait extends Error {}

/** What the vision model said, without a code fence or a "Here is the transcription:" line around it. */
export function cleanReading(s: string): string {
  let t = String(s ?? '').replace(/\r\n?/g, '\n').trim();
  const fence = /^```[\w-]*\n([\s\S]*?)\n```$/.exec(t);
  if (fence) t = fence[1].trim();
  t = t.replace(/^(here is|here's) (the )?(exact )?transcription[^\n]*:\s*\n/i, '');
  return t.slice(0, 40_000);
}

const emit = (d: Deps, doc: Doc, page?: number) => d.hub.emit(doc.world_id, 'handwriting', { docId: doc.id, ...(page ? { page } : {}) }, audienceOf(doc));

/** Reads one page. Every outcome is written to the page (and the log); nothing throws. */
export async function readPage(d: Deps, pageId: string): Promise<void> {
  const p = one<Page>(d.db, 'SELECT * FROM handwriting_pages WHERE id = ?', pageId);
  if (!p) return;
  const doc = one<Doc>(d.db, 'SELECT * FROM handwriting_docs WHERE id = ?', p.doc_id);
  if (!doc) return;
  const set = (status: string, error: string | null, extra: Record<string, unknown> = {}) => {
    const keys = Object.keys(extra);
    run(d.db, `UPDATE handwriting_pages SET status = ?, error = ?${keys.map((k) => `, ${k} = ?`).join('')} WHERE id = ?`, status, error, ...keys.map((k) => extra[k]), p.id);
    emit(d, doc, p.n);
  };
  if (doc.level === 'classified') { set('waiting', CLASSIFIED); return; }
  run(d.db, "UPDATE handwriting_pages SET status = 'reading', attempts = attempts + 1 WHERE id = ?", p.id);
  emit(d, doc, p.n);
  const c = jobConfig(d, 'vision');
  if (!c) { set('waiting', NO_MODEL); return; }
  let pic: { data: Buffer; mime: string };
  try { pic = await picture(d, doc, p); } catch (e: any) {
    if (e instanceof Wait) { set('waiting', e.message); return; }
    set('failed', String(e?.message ?? e).slice(0, 300));
    log(d, doc, `Page ${p.n}: ${String(e?.message ?? e).slice(0, 200)}`, 'error');
    return;
  }
  const check = await visionCheck(d);
  if (check.sees === 'no') { set('waiting', check.why); return; }
  const total = (one<any>(d.db, 'SELECT COUNT(*) AS n FROM handwriting_pages WHERE doc_id = ? AND version = ?', doc.id, p.version)?.n as number) || 1;
  const hint = doc.gm ? gmHint(d.db, doc.world_id) : playerHint(d.db, doc.world_id);
  const user = [
    `Page ${p.n} of ${total} of "${doc.title}".`,
    hint ? `Names used at this table (spell them like this when you see them): ${hint}.` : '',
    doc.note.trim() ? `A note from the writer: ${doc.note.trim().slice(0, 500)}` : '',
  ].filter(Boolean).join('\n');
  try {
    const ask = () => chat(d, 'vision', {
      messages: [{ role: 'system', content: PROMPT }, { role: 'user', content: user, images: [`data:${pic.mime};base64,${pic.data.toString('base64')}`] }],
      temperature: 0, maxTokens: 3000,
    });
    const r = doc.gm ? await withPriority(GM_PRIORITY, ask) : await ask();
    const text = cleanReading(r.content);
    if (!text) throw new Error('Oracle sent back an empty answer');
    // A fix the owner made while this page was being read wins: only Oracle's own reading is replaced.
    set('review', null, { text, model: c.model, read_at: now() });
    log(d, doc, `Page ${p.n} read by ${c.model}${(text.match(/\[\?\]/g) ?? []).length ? `, ${(text.match(/\[\?\]/g) ?? []).length} words to check` : ''}`);
  } catch (e: any) {
    if (e instanceof ClassifiedRefused) {
      set('failed', 'Not sent: the request repeated classified text (in the note for Oracle?). Take it out and retry.');
      log(d, doc, `Page ${p.n}: not sent, it repeated classified text`, 'error');
      return;
    }
    if (e instanceof ModelUnavailable && !jobConfig(d, 'vision')) { set('waiting', NO_MODEL); return; }
    const msg = String(e?.message ?? e).slice(0, 300);
    set('failed', msg);
    log(d, doc, `Page ${p.n} failed: ${msg.slice(0, 200)}`, 'error');
  }
  const left = pagesOf(d, doc).filter((x) => x.status === 'pending' || x.status === 'reading').length;
  if (!left) log(d, doc, `"${doc.title}" is ready for review`);
}

// ---- the queue -------------------------------------------------------------------------------------

/** The next page to read: the GM's first, then in the order they came in. Switched-off documents and sources wait. */
function nextPending(db: DB, only?: Set<string>): string | null {
  const rows = all<any>(db, `SELECT p.id, p.doc_id FROM handwriting_pages p JOIN handwriting_docs d ON d.id = p.doc_id
    LEFT JOIN handwriting_sources s ON s.id = d.source_id
    WHERE p.status = 'pending' AND p.version = d.version AND d.enabled = 1 AND (s.id IS NULL OR s.enabled = 1)
    ORDER BY d.gm DESC, p.rowid LIMIT 50`);
  const r = only ? rows.find((x) => only.has(x.doc_id)) ?? rows[0] : rows[0];
  return r?.id ?? null;
}

const running = new WeakMap<DB, Promise<void>>();

/** Reads every pending page, one at a time. A second call waits for the run going on, then reads what is left. */
export function drain(d: Deps): Promise<void> {
  const cur = running.get(d.db);
  if (cur) return cur.then(() => drain(d));
  const job = (async () => {
    for (let i = 0; i < 10_000; i++) {
      const id = nextPending(d.db);
      if (!id) break;
      await readPage(d, id);
    }
  })().catch(() => { /* readPage records its own errors */ }).finally(() => { running.delete(d.db); });
  running.set(d.db, job);
  return job;
}

/** Pages waiting for a model (or for one that can see) go back in the queue once there is one; PDF pages once pdftoppm is here. */
export async function wakeWaiting(d: Deps): Promise<number> {
  let n = 0;
  // Nothing waiting: no look at the model list (an idle server makes no model calls).
  try { if (!one(d.db, "SELECT 1 FROM handwriting_pages WHERE status = 'waiting' LIMIT 1")) return 0; } catch { return 0; }
  if (jobConfig(d, 'vision') && (await visionCheck(d)).sees !== 'no') {
    n += run(d.db, "UPDATE handwriting_pages SET status = 'pending', error = NULL WHERE status = 'waiting' AND (error = ? OR error LIKE '%cannot see pictures%')", NO_MODEL);
  }
  if ((await tools(d)).pdf === 'pdftoppm') n += run(d.db, "UPDATE handwriting_pages SET status = 'pending', error = NULL WHERE status = 'waiting' AND error = ?", NO_RENDER);
  return n;
}

/** After a restart: pages that were being read are read again. */
export function resetReading(db: DB) {
  try { run(db, "UPDATE handwriting_pages SET status = 'pending' WHERE status = 'reading'"); } catch { /* no table yet */ }
}

export { MIME };
