// Pictures in a chat: pick, paste or drop one, see it before sending, and see it again in the conversation.
// A photo is shrunk to about 1600 px (fewer tokens, faster upload) before it leaves the device. The server decides
// which model sees it (librarian features/agent/pictures.ts): the chat model itself, or the Oracle, which describes it.
import { useEffect, useState } from 'react';
import type { WorldClient } from '@alx/client';

export const MAX_PICTURES = 4;
const PICTURE = /^image\/(png|jpe?g|webp|gif)$/i;

export interface Pending { key: string; blob: Blob; url: string }

/** Whether pictures can go in a chat now, and which model sees them (GET /agent/pictures). */
export interface PictureInfo { ok: boolean; how?: 'direct' | 'oracle'; model?: string; sure?: boolean; why?: string }

export function usePictureInfo(w: WorldClient, harness: string): PictureInfo | null {
  const [info, setInfo] = useState<PictureInfo | null>(null);
  useEffect(() => {
    let alive = true;
    w.call<PictureInfo>('GET', '/agent/pictures').then((i) => { if (alive) setInfo(i); }).catch(() => { if (alive) setInfo(null); });
    return () => { alive = false; };
  }, [w, harness]);
  return info;
}

export const pictureTitle = (i: PictureInfo | null) => !i ? 'Add a picture'
  : !i.ok ? i.why ?? 'Pictures cannot be sent now'
  : i.how === 'oracle' ? `Add a picture (the Oracle, ${i.model}, looks at it and tells the assistant what it shows)`
  : `Add a picture (${i.model} sees it${i.sure ? '' : '; the provider does not say whether it can see pictures'})`;

/** The pictures among picked, pasted or dropped files. */
export const pictureFiles = (files: FileList | File[] | null | undefined): File[] => [...(files ?? [])].filter((f) => PICTURE.test(f.type));

/** A photo shrunk to at most 1600 px on its long side, as JPEG (a GIF is left as it is). */
export async function shrink(f: File): Promise<Blob> {
  if (f.type === 'image/gif') return f;
  try {
    const bmp = await createImageBitmap(f, { imageOrientation: 'from-image' } as ImageBitmapOptions);
    const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    if (k === 1 && f.size < 1_500_000 && /jpe?g|webp/i.test(f.type)) { bmp.close(); return f; }
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close();
    return (await new Promise<Blob | null>((ok) => c.toBlob(ok, 'image/jpeg', 0.85))) ?? f;
  } catch { return f; }
}

/** Upload one picture to a chat; answers its id. */
export async function uploadPicture(w: WorldClient, chatId: string, blob: Blob): Promise<string> {
  const c = w.client;
  let r: Response;
  try { r = await fetch(`${c.baseUrl}${w.path(`/agent/chats/${chatId}/pictures`)}`, { method: 'POST', headers: { 'Content-Type': blob.type || 'application/octet-stream', ...(c.token ? { Authorization: `Bearer ${c.token}` } : {}) }, body: blob }); }
  catch { throw new Error('The picture did not reach the server. Check the connection and try again.'); }
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(j?.error ?? (r.status === 413 ? 'That picture is too big' : `Picture upload failed (${r.status})`));
  return j.id as string;
}

/** The pictures waiting to go with the next message, each with a remove button. */
export function PendingPictures({ list, remove }: { list: Pending[]; remove: (key: string) => void; phone?: boolean }) {
  if (!list.length) return null;
  return (
    <div className="row ag-pics" aria-label="Pictures to send" data-testid="ag-pending-pics">
      {list.map((p, i) => (
        <span key={p.key} className="ag-pic">
          <img src={p.url} alt={`Picture ${i + 1} to send`} />
          <button type="button" className="ag-pic-x" aria-label={`Do not send picture ${i + 1}`} onClick={() => remove(p.key)}>×</button>
        </span>
      ))}
    </div>
  );
}

/** One sent picture, fetched with the account's token (the route is owner-only), opened full size on a tap. */
function SentPicture({ w, chatId, id, n }: { w: WorldClient; chatId: string; id: string; n: number }) {
  const [url, setUrl] = useState('');
  const [big, setBig] = useState(false);
  useEffect(() => {
    let alive = true;
    let made = '';
    const c = w.client;
    fetch(`${c.baseUrl}${w.path(`/agent/chats/${chatId}/pictures/${id}`)}`, { headers: c.token ? { Authorization: `Bearer ${c.token}` } : {} })
      .then((r) => (r.ok ? r.blob() : null)).then((b) => { if (b && alive) { made = URL.createObjectURL(b); setUrl(made); } }).catch(() => {});
    return () => { alive = false; if (made) URL.revokeObjectURL(made); };
  }, [w, chatId, id]);
  if (!url) return <span className="ag-pic ag-pic-wait" aria-label={`Picture ${n}`} />;
  return (
    <button type="button" className={`ag-pic${big ? ' big' : ''}`} onClick={(e) => { e.stopPropagation(); setBig((b) => !b); }} aria-label={big ? `Shrink picture ${n}` : `Show picture ${n} full size`} data-testid="ag-sent-pic">
      <img src={url} alt={`Picture ${n}`} />
    </button>
  );
}

export function SentPictures({ w, chatId, ids }: { w: WorldClient; chatId: string; ids?: string[] }) {
  if (!ids?.length) return null;
  return <div className="row ag-pics">{ids.map((id, i) => <SentPicture key={id} w={w} chatId={chatId} id={id} n={i + 1} />)}</div>;
}
