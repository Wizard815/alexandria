// Highlighted key words in transcript bubbles. The Compendium answers
// POST /compendium/match (the modules' terms, library pages and the world's
// own spells and items); cards come from GET /modules/card/:source/:id and
// GET /compendium/entry/:id. Players only ever get what the server allows
// them. A 404 means it is not there: no highlights, and we stop asking for a
// while. Click a word to keep its card; "Go to" opens it in the Compendium.
import { ShareButton } from '../sessionchat/shared.tsx';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { WorldClient } from '@alx/client';
import { Markdown } from '../../ui/index.tsx';
import { useWorld } from '../../lib/world.tsx';

export interface Match { start: number; end: number; term: string; kind: string; source: 'module' | 'library' | 'compendium'; id: string }

const cache = new Map<string, Match[]>();
const cards = new Map<string, any>();
let offUntil = 0;

export async function matchText(w: WorldClient, key: string, text: string): Promise<Match[]> {
  const hit = cache.get(key);
  if (hit) return hit;
  if (Date.now() < offUntil) return [];
  try {
    const r = await w.call<Match[] | { matches: Match[] }>('POST', '/compendium/match', { text, spoken: true });
    const list = (Array.isArray(r) ? r : r?.matches ?? []).filter((m) => m && Number.isInteger(m.start) && Number.isInteger(m.end) && m.end > m.start && m.end <= text.length);
    cache.set(key, list);
    if (cache.size > 800) cache.delete(cache.keys().next().value!);
    return list;
  } catch {
    offUntil = Date.now() + 5 * 60_000;
    return [];
  }
}

export async function loadCard(w: WorldClient, m: Match): Promise<any | null> {
  const k = `${m.source}/${m.id}`;
  if (cards.has(k)) return cards.get(k);
  try {
    const c = m.source === 'compendium'
      ? await w.call<any>('GET', `/compendium/entry/${encodeURIComponent(m.id)}`).then((e) => ({ ...e, title: e.name }))
      : await w.call('GET', `/modules/card/${encodeURIComponent(m.source)}/${encodeURIComponent(m.id)}`);
    cards.set(k, c);
    return c;
  } catch { return null; }
}

export function useMatches(w: WorldClient, id: string, rev: number, text: string): Match[] {
  const key = `${id}:${rev}`;
  const [list, setList] = useState<Match[]>(() => cache.get(key) ?? []);
  useEffect(() => {
    let alive = true;
    void matchText(w, key, text).then((m) => { if (alive) setList(m); });
    return () => { alive = false; };
  }, [w, key, text]);
  return list;
}

/** A said name or rules term, outlined in the line. Hover (or focus) previews its card; a click (or Enter) pins it beside the transcript. */
export function Highlighted({ text, matches, onHover, onPick }: { text: string; matches: Match[]; onHover: (m: Match | null, el?: HTMLElement) => void; onPick?: (m: Match) => void }) {
  if (!matches.length) return <>{text}</>;
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of [...matches].sort((a, b) => a.start - b.start)) {
    if (m.start < at) continue;
    if (m.start > at) out.push(text.slice(at, m.start));
    out.push(
      <mark key={m.start} className={`au-kw au-kw-${m.kind}`} tabIndex={0}
        onMouseEnter={(e) => onHover(m, e.currentTarget)} onMouseLeave={() => onHover(null)}
        onFocus={(e) => onHover(m, e.currentTarget)} onBlur={() => onHover(null)}
        onClick={onPick ? (e) => { e.stopPropagation(); onHover(null); onPick(m); } : undefined}
        onKeyDown={onPick ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onHover(null); onPick(m); } } : undefined}
        role={onPick ? 'button' : undefined} title={onPick ? `${m.term}: click to keep its card open` : undefined}>{text.slice(m.start, m.end)}</mark>,
    );
    at = m.end;
  }
  if (at < text.length) out.push(text.slice(at));
  return <>{out}</>;
}

/** Where a highlighted word leads: its Compendium entry, or the library page. */
export function useGoTo(): (m: Pick<Match, 'source' | 'id'>) => string {
  const { isGM } = useWorld();
  const { world = '' } = useParams();
  const base = `/w/${world}/${isGM ? 'gm/' : ''}`;
  return (m) => (m.source === 'library' ? `${base}library?page=${encodeURIComponent(m.id)}` : `${base}compendium?entry=${encodeURIComponent(m.id)}`);
}

/** The card for a word. `goTo`: show a "Go to" link (on a kept card; a hover card cannot be clicked). */
export function CardView({ card, m, goTo }: { card: any; m: Match; goTo?: boolean }) {
  const href = useGoTo();
  const title = card?.title ?? card?.name ?? m.term;
  const body = card?.markdown ?? card?.text ?? card?.summary ?? card?.body ?? card?.description ?? '';
  const from = card?.sourceName ?? card?.module;
  return (
    <div className="au-card" role={goTo ? undefined : 'tooltip'}>
      <strong>{String(title)}</strong> <span className="tiny faint">{m.kind}{from ? ` · ${from}` : ''}</span>
      {goTo && <div className="row" style={{ gap: 6 }}><Link className="btn small au-goto" to={href(m)} onClick={(e) => e.stopPropagation()} data-testid="au-goto">Go to {m.source === 'library' ? 'the page' : 'the Compendium'} <i className="fa-solid fa-arrow-right" aria-hidden="true" /></Link>{m.source !== 'library' && <ShareButton type="compendium" id={m.id} title={String(title)} label="Share" />}</div>}
      {typeof body === 'string' && body ? <Markdown text={body.slice(0, 900)} /> : null}
    </div>
  );
}
