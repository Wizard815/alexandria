// Types and small helpers for session chat.
import { Fragment, useEffect, useRef, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useWorld, useLoad } from '../../lib/world.tsx';
import { Markdown } from '../../ui/index.tsx';

export type Channel = 'table' | 'party';
export interface ChatSession { id: string; title: string; startedAt: string; endedAt: string | null; open: boolean; source: string }
export interface CurrentChat { session: ChatSession | null; channels: { channel: Channel; canWrite: boolean; unread: number }[]; /** GM: the session whose recap waits, and the part that comes next. */ waiting?: { title: string; nextPart: number } | null }
export interface RollTerm { term: string; dice: number[]; kept?: number[]; sum: number }
export interface ChatMessage {
  id: string; sessionId: string; channel: Channel; authorId: string; at: string; kind: 'text' | 'roll' | 'share'; body: string;
  share: Share | null;
  roll: { expr: string; terms: RollTerm[]; total: number; note: string } | null;
  replyTo: { id: string; authorId: string; snippet: string } | null;
  mentions: string[]; mentionsMe: boolean; editedAt: string | null; deleted: boolean; hidden: boolean;
  reactions: { emoji: string; count: number; mine: boolean }[];
}
/** A thing shared into chat, as the server snapshot it when it was shared (what the sharer could see then). */
export type ShareType = 'compendium' | 'transcript' | 'assistant' | 'combatant';
export interface Share {
  type: ShareType; id: string; title: string; kind: string; sub: string; text: string;
  go: { page: 'compendium' | 'audio' | 'combat'; query: Record<string, string> } | null;
}
export interface Trade {
  id: string; from: string; to: string; status: 'open' | 'accepted' | 'declined' | 'cancelled'; note: string;
  offer: { itemId: string | null; item: string | null; qty: number; cp: number };
  want: { item: string | null; qty: number; cp: number };
  /** Asks for nothing back: the other side only accepts or declines. */
  gift?: boolean;
  reason?: string | null; at?: string; decidedAt?: string | null;
}

/** The current session and my unread counts, live. */
export function useCurrent() {
  const { w } = useWorld();
  return useLoad(() => w.call<CurrentChat>('GET', '/sessionchat/current'), [w], ['chat', 'chat-session', 'session-closing', 'settings']);
}
export const totalUnread = (c: CurrentChat | null | undefined) => (c ? c.channels.reduce((n, x) => n + x.unread, 0) : 0);

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Message text: page links become links, @names are highlighted. */
export function Body({ text, slug }: { text: string; slug: string }): ReactNode {
  const { members } = useWorld();
  const names = members.flatMap((m) => [m.character_name, m.display_name]).filter((n): n is string => !!n).sort((a, b) => b.length - a.length);
  const mention = names.length ? new RegExp(`@(?:${names.map(esc).join('|')})(?![\\p{L}\\p{N}_])`, 'giu') : null;
  const parts = text.split(/(\[\[page:[^|\]]+\|[^\]]*\]\])/g);
  return parts.map((p, i) => {
    const m = /^\[\[page:([^|\]]+)\|([^\]]*)\]\]$/.exec(p);
    if (m) return <Link key={i} to={`/w/${slug}/library?page=${encodeURIComponent(m[1])}`}>{m[2]}</Link>;
    if (!mention) return <Fragment key={i}>{p}</Fragment>;
    const bits = p.split(mention);
    const hits = p.match(mention) ?? [];
    return <Fragment key={i}>{bits.map((b, j) => <Fragment key={j}>{b}{hits[j] && <span className="sc-mention">{hits[j]}</span>}</Fragment>)}</Fragment>;
  });
}

/** Where a shared card's Go to leads for me: the GM's pages sit under gm/, a player follows a fight on Live. */
export function shareHref(slug: string, isGM: boolean, go: Share['go']): string | null {
  if (!go) return null;
  const page = go.page === 'combat' ? (isGM ? 'gm/combat' : 'live') : `${isGM ? 'gm/' : ''}${go.page}`;
  const q = new URLSearchParams(go.query).toString();
  return `/w/${slug}/${page}${q ? `?${q}` : ''}`;
}

export const SHARE_ICON: Record<ShareType, string> = { compendium: 'fa-book-open', transcript: 'fa-quote-left', assistant: 'fa-wand-magic-sparkles', combatant: 'fa-khanda' };
const SHARE_KIND: Record<string, string> = { transcript: 'Transcript', assistant: 'Assistant', combat: 'Combat' };

/** A shared thing in chat: title, a small label, a short preview and Go to. */
export function ShareCard({ share }: { share: Share }) {
  const { info, isGM } = useWorld();
  const href = shareHref(info.slug, isGM, share.go);
  return (
    <div className="sc-share" data-testid="sc-share">
      <div className="sc-share-head">
        <i className={`fa-solid ${SHARE_ICON[share.type] ?? 'fa-share'}`} aria-hidden="true" />
        <strong>{share.title}</strong>
        <span className="chip">{SHARE_KIND[share.kind] ?? share.kind}</span>
      </div>
      {share.sub && <div className="tiny muted">{share.sub}</div>}
      {share.text && <div className="sc-share-text"><Markdown text={share.text} /></div>}
      {href && <Link className="sc-share-go" to={href} data-testid="sc-share-go">Go to <i className="fa-solid fa-arrow-right" aria-hidden="true" /></Link>}
    </div>
  );
}

/** A thing on its way into chat: what the server reads (type, id) and a short name for the chip by the message box. */
export interface ShareRef { type: ShareType; id: string; title: string }

// Share works like tapping a name in the turn order: the thing goes to the chat box that is open (Table or Party,
// whichever tab it is on), as a chip; the person adds a note if they like and presses Send. When no chat box is
// on screen the chat drawer opens and takes it.
let pending: ShareRef | null = null;
let panels = 0;
export const SHARE_EVENT = 'alx-chat-share';
/** Text for the chat box (a name tapped in the turn order) that came while no box was open; the drawer's box takes it when it opens. */
let pendingText = '';
export function holdInsert(t: string) { pendingText = t; }
export function takeInsert() { const t = pendingText; pendingText = ''; return t; }
export function offerShare(s: ShareRef) { pending = s; window.dispatchEvent(new CustomEvent(SHARE_EVENT)); }
/** How many chat boxes are on screen (the drawer opens when none is). */
export const chatBoxesOpen = () => panels;
/** A chat box takes what was shared: now (if it was offered before the box opened) and on each later share. */
export function useShareInbox(take: (s: ShareRef) => void) {
  const ref = useRef(take);
  ref.current = take;
  useEffect(() => {
    panels++;
    const grab = () => { if (pending) { const s = pending; pending = null; ref.current(s); } };
    grab();
    window.addEventListener(SHARE_EVENT, grab);
    return () => { panels--; window.removeEventListener(SHARE_EVENT, grab); };
  }, []);
}

/** "Share to chat": puts the thing in the open chat box (or opens the chat), ready to send to Table or Party. */
export function ShareButton({ type, id, title, className = 'btn small', label = 'Share to chat' }: { type: ShareType; id: string; title: string; className?: string; label?: string }) {
  return (
    <button type="button" className={className} data-testid="share-btn" title="Put it in the chat" aria-label={`Share ${title} to chat`}
      onClick={(e) => { e.stopPropagation(); offerShare({ type, id, title }); }}>
      <i className="fa-solid fa-share" aria-hidden="true" /> {label}
    </button>
  );
}
