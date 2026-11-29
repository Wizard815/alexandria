// Handwriting intake, the parts every screen uses: the types the server sends, status words, the upload (photos are
// turned upright and made smaller here first), and the styles.
import type { WorldClient } from '@alx/client';

export type Status = 'pending' | 'reading' | 'review' | 'done' | 'failed' | 'waiting';
export interface Session { id: string; title: string; startsAt: string }
export interface DocSummary {
  id: string; title: string; kind: 'pdf' | 'photos'; fileName: string; origin: 'upload' | 'folder' | 'watch'; gm: boolean; version: number;
  status: Status; pages: number; counts: Record<Status, number>; unsure: number; error: string | null;
  session: Session | null; sessionHow: 'picked' | 'guessed' | null; date: string | null; enabled: boolean; feedsLog: boolean;
  savedAt: string | null; savedVersion: number | null; pageId: string | null; createdAt: string; updatedAt: string; cover: string | null;
  level?: 'gm' | 'party' | 'classified'; sourcePath?: string | null; share?: 'me' | 'gm' | 'party'; owner?: string; note?: string;
}
export interface PageView {
  n: number; status: Status; error: string | null; text: string; read: string | null; edited: boolean; unsure: number;
  visible: number[]; model: string | null; readAt: string | null; turn: number; url: string | null;
}
export interface DocView extends Omit<DocSummary, 'pages'> {
  canEdit: boolean; viewing: number; pages: PageView[]; ownerName?: string | null;
  versions: { n: number; pages: number; changed: number[]; note: string; at: string }[];
  log: { at: string; level: 'info' | 'error'; message: string }[];
}
export interface Overview {
  on: boolean; canUpload: boolean; max: number; vision: { ready: boolean; model: string | null; why: string };
  tools: { pdf: 'pdftoppm' | 'embedded'; photo: 'ffmpeg' | 'magick' | 'none' }; queue: Record<Status, number>; docs: DocSummary[]; sessions: Session[];
}

export const STATUS: Record<Status, { label: string; tone: string; icon: string }> = {
  pending: { label: 'Waiting to be read', tone: '', icon: 'fa-clock' },
  reading: { label: 'Reading', tone: 'teal', icon: 'fa-eye' },
  review: { label: 'Needs review', tone: 'gold', icon: 'fa-pen' },
  done: { label: 'Done', tone: 'green', icon: 'fa-check' },
  failed: { label: 'Failed', tone: 'red', icon: 'fa-triangle-exclamation' },
  waiting: { label: 'Waiting', tone: '', icon: 'fa-hourglass-half' },
};

export function StatusChip({ s }: { s: Status }) {
  const x = STATUS[s];
  return <span className={`chip ${x.tone}`} data-testid={`hw-status-${s}`}><i className={`fa-solid ${x.icon}`} aria-hidden="true" /> {x.label}</span>;
}

export const LEVEL_LABEL: Record<string, string> = { gm: 'Game Master only', party: 'Players see all of it', classified: 'Classified (never sent to a model)' };
export const SHARE_LABEL: Record<string, string> = { me: 'Only me', gm: 'Sent to the Game Master', party: 'Shared with the party' };

const PHOTO = /^image\/(png|jpeg|gif|webp)$/;
/** A photo upright (the browser reads its EXIF turn), at most 2400 px, as JPEG. The server greys it and adds contrast. */
export async function preparePhoto(f: File): Promise<Blob> {
  if (f.type === 'image/gif') return f;
  try {
    const bmp = await createImageBitmap(f, { imageOrientation: 'from-image' } as ImageBitmapOptions);
    const k = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close();
    const b = await new Promise<Blob | null>((ok) => c.toBlob(ok, 'image/jpeg', 0.9));
    return b ?? f;
  } catch { return f; }
}

/** Sends a file to a handwriting route as the request body. */
export async function sendFile<T = any>(w: WorldClient, path: string, file: File, q: Record<string, string> = {}): Promise<T> {
  const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
  if (!isPdf && !PHOTO.test(file.type)) throw new Error('Pick a PDF or a photo (JPEG, PNG, WebP or GIF)');
  const body = isPdf ? file : await preparePhoto(file);
  const c = w.client;
  const qs = new URLSearchParams({ name: file.name, ...q });
  let r: Response;
  try { r = await fetch(`${c.baseUrl}${w.path(path)}?${qs}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', ...(c.token ? { Authorization: `Bearer ${c.token}` } : {}) }, body }); }
  catch { throw new Error('The file did not reach the server. Check the connection and try again.'); }
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(j?.error ?? (r.status === 413 ? 'That file is too big' : `Upload failed (${r.status})`));
  return j as T;
}

export const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '');
export const day = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '');

export const CSS = `
.hw-notice { border-left: 3px solid var(--accent); padding: 8px 12px; background: var(--accent-bg); border-radius: 6px; }
.hw-notice.red { border-color: var(--danger); background: var(--danger-bg); }
.hw-drop { border: 2px dashed var(--line-strong); border-radius: 10px; padding: 14px; text-align: center; }
.hw-drop.over { border-color: var(--accent); background: var(--accent-bg); }
.hw-list { display: grid; gap: 8px; }
.hw-row { display: grid; grid-template-columns: 56px 1fr auto; gap: 10px; align-items: center; padding: 8px; border: 1px solid var(--line); border-radius: 8px; background: var(--panel); color: inherit; text-decoration: none; }
.hw-row:hover { border-color: var(--line-strong); }
.hw-row.off { opacity: .6; }
.hw-thumb { width: 56px; height: 72px; object-fit: cover; border-radius: 4px; background: var(--panel-2); display: grid; place-items: center; color: var(--faint); }
.hw-thumb img { width: 56px; height: 72px; object-fit: cover; border-radius: 4px; }
.hw-meta { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.hw-filters { display: flex; flex-wrap: wrap; gap: 6px; }
.hw-filters .btn[aria-pressed="true"] { border-color: var(--accent); color: var(--accent-strong); }
.hw-page { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 14px; align-items: start; }
.hw-pic { position: sticky; top: 8px; }
.hw-pic img { width: 100%; max-height: 80vh; object-fit: contain; border: 1px solid var(--line); border-radius: 6px; background: #fff; cursor: zoom-in; }
.hw-pic .none { aspect-ratio: 3 / 4; display: grid; place-items: center; border: 1px dashed var(--line); border-radius: 6px; color: var(--faint); padding: 12px; text-align: center; }
.hw-lines { font-family: var(--font-read); line-height: 1.6; display: grid; gap: 2px; }
.hw-line { display: grid; grid-template-columns: auto 1fr; gap: 8px; align-items: start; padding: 1px 4px; border-radius: 4px; }
.hw-line.shown { background: var(--teal-bg); }
.hw-line .t { white-space: pre-wrap; word-break: break-word; min-height: 1.4em; }
.hw-unsure { background: var(--danger-bg); color: var(--danger-text); border-radius: 3px; padding: 0 2px; font-weight: 600; }
.hw-draw { color: var(--muted); font-style: italic; }
.hw-text { width: 100%; min-height: 260px; font-family: var(--font-read); line-height: 1.55; }
.hw-zoom img { max-width: 100%; max-height: 82vh; display: block; margin: 0 auto; background: #fff; }
@media (max-width: 760px) {
  .hw-page { grid-template-columns: 1fr; }
  .hw-pic { position: static; }
  .hw-pic img { max-height: 55vh; }
  .hw-row { grid-template-columns: 44px 1fr; }
  .hw-row > :last-child { grid-column: 1 / -1; }
  .hw-thumb, .hw-thumb img { width: 44px; height: 58px; }
}
`;
