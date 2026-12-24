// The pieces of the assistant chat that both layouts draw: the chat switcher, the messages with their approval cards
// and sources, and the dictation button. `phone` swaps the desktop classes for the GM phone's big-target ones; the
// state and behaviour live in Chat.tsx, so there is one chat, not a desktop one and a phone copy.
import type { WorldClient } from '@alx/client';
import { SentPictures } from './pictures.tsx';
import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Markdown } from '../../ui/index.tsx';
import { ShareButton } from '../sessionchat/shared.tsx';
import { RecallExact } from './RecallExact.tsx';
import { useAuth } from '../../lib/auth.tsx';
import { useWorld } from '../../lib/world.tsx';

export interface Citation { kind: string; id: string; title: string; path?: string; snippet?: string; /** A moment the Squire recalled: its exact words are a History check (RecallExact). */ recall?: boolean }
export interface Timings { totalMs: number; firstTokenMs?: number; modelMs: number; toolMs: number; gatewayMs: number; rounds: number; toolCalls: number; fast?: boolean }
export interface GuideStep { kind: string; label: string; status: 'done' | 'waiting' | 'skipped' | 'blocked'; detail?: string }
export interface GuideNote { id: string; name: string; version: number; why: string; steps: GuideStep[] }
export interface Msg { id: string; role: 'user' | 'assistant'; text: string; status: 'done' | 'working' | 'error'; citations: Citation[]; at: string; timings?: Timings | null; guides?: GuideNote[]; /** Sent to (user) or written by (assistant) the GM's ALT model: its name. */ alt?: string; /** Pictures sent with this message (ids). */ pictures?: string[] }

const STEP_ICON: Record<GuideStep['status'], string> = { done: 'fa-circle-check', waiting: 'fa-hourglass-half', skipped: 'fa-circle-minus', blocked: 'fa-ban' };
/** "Using guide: Towns" above a reply, with what each of the guide's steps did. */
export function GuideBox({ guides, phone }: { guides: GuideNote[]; phone?: boolean }) {
  return (
    <div className={`ag-guide${phone ? ' phone' : ''}`} data-testid="ag-guide">
      <strong><i className="fa-solid fa-compass" aria-hidden="true" /> Using guide: {guides.map((g) => g.name).join(', ')}</strong>
      {guides.map((g) => g.steps.length > 0 && (
        <ul key={g.id} aria-label={`Steps of the guide ${g.name}`}>
          {g.steps.map((s, i) => (
            <li key={i} data-status={s.status} data-kind={s.kind}><i className={`fa-solid ${STEP_ICON[s.status] ?? 'fa-circle'}`} aria-hidden="true" /> {s.label}{s.detail ? <span className="muted">: {s.detail}</span> : null}</li>
          ))}
        </ul>
      ))}
    </div>
  );
}
export interface Act { id: string; tool: string; summary: string; call: unknown; args?: Record<string, unknown>; status: string; result: string | null; createdAt: string; auto?: boolean; alwaysAsk?: boolean; decidedAt?: string | null }
/** `incognito`: not saved; never listed, and deleted when it is left. */
export interface ChatState { id: string; messages: Msg[]; actions: Act[]; busy: boolean; incognito?: boolean; quick?: boolean }
export interface Live { text: string; status: string; queue?: string }
/** A chat in the list: `folder` is its path ('' = top level), `template` the template it was started from ('' = a main chat). */
export interface ChatRow { id: string; title: string; updatedAt: string; folder?: string; template?: string }
export type Item = { t: 'msg'; m: Msg } | { t: 'act'; a: Act };

/** A source from the Compendium: a click shows the entry here, and "Go to" opens it on the Compendium page. */
function EntryLink({ c, href, onNavigate }: { c: Citation; href: string; onNavigate: (href: string) => void }) {
  const { w } = useWorld();
  const [open, setOpen] = useState(false);
  const [e, setE] = useState<any>(null);
  const [gone, setGone] = useState(false);
  const toggle = () => {
    setOpen((v) => !v);
    if (!e && !gone) void w.call<any>('GET', `/compendium/entry/${encodeURIComponent(c.id)}`).then(setE).catch(() => setGone(true));
  };
  return (
    <>
      <button type="button" className="ag-entry-link wikilink" aria-expanded={open} onClick={(ev) => { ev.stopPropagation(); toggle(); }} data-testid="ag-entry-link"><i className="fa-solid fa-book-atlas" aria-hidden="true" /> {c.title}</button>
      {open && (
        <div className="ag-entry" data-testid="ag-entry">
          {gone ? <span className="muted">Not in this world’s Compendium any more.</span> : !e ? <span className="muted">Loading…</span> : (
            <>
              <strong>{e.name}</strong> <span className="tiny faint">{e.kind}{e.type ? ` · ${e.type}` : ''} · {e.sourceName}</span>
              <Markdown text={String(e.text ?? '').slice(0, 900)} />
            </>
          )}
          <a href={href} className="btn small" onClick={(ev) => { ev.preventDefault(); ev.stopPropagation(); onNavigate(href); }} data-testid="ag-entry-goto">Go to the Compendium <i className="fa-solid fa-arrow-right" aria-hidden="true" /></a>
        </div>
      )}
    </>
  );
}

/** Citations that open a Compendium entry: a module term or a Compendium entry. */
export const isEntry = (c: Citation) => c.kind === 'term' || c.kind === 'compendium';

/** [Title] in a reply becomes a [[wikilink]] when it names a page or a Compendium entry the reply drew on. */
export function linkCitations(text: string, cites: Citation[]): string {
  const pages = new Set(cites.filter((c) => c.kind === 'page' || isEntry(c)).map((c) => c.title.toLowerCase()));
  if (!pages.size) return text;
  return text.replace(/\[([^\][\n]{2,120})\](?![(:[])/g, (m, t: string) => (pages.has(t.trim().toLowerCase()) ? `[[${t.trim()}]]` : m));
}

const seconds = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);
export const timingText = (t: Timings) => `${seconds(t.totalMs)}${t.fast ? ' (no model)' : t.firstTokenMs !== undefined ? `, first text ${seconds(t.firstTokenMs)}` : ''}${t.toolCalls ? `, ${t.toolCalls} tool call${t.toolCalls === 1 ? '' : 's'}` : ''}`;
export const timingTitle = (t: Timings) => `Total ${t.totalMs} ms: model ${t.modelMs} ms, tools ${t.toolMs} ms, Alexandria ${t.gatewayMs} ms, ${t.rounds} model round${t.rounds === 1 ? '' : 's'}`;

export interface Switcher {
  chat: ChatState | null; list: ChatRow[]; busy: boolean;
  renaming: string | null; setRenaming: (v: string | null) => void;
  confirmDel: boolean; setConfirmDel: (v: boolean) => void;
  open: (id: string) => void; fresh?: () => void; rename: (id: string, title: string) => void; remove: () => void;
  /** The open chat's title, wherever it is listed (main or template chats). */
  titleOf?: (id: string) => string;
}

/** How many chats the recent dropdown lists. */
export const RECENT = 15;

/** Switch between recent chats; rename or delete the open one. */
export function ChatSwitcher({ phone, s }: { phone?: boolean; s: Switcher }) {
  const { chat, list, busy, renaming, setRenaming, confirmDel, setConfirmDel } = s;
  const btn = (extra: string) => (phone ? `b ${extra}`.trim() : `btn small ${extra}`.trim());
  // The dropdown is for a session: the most recent chats only (the tree has them all).
  const recent = list.slice(0, RECENT);
  return (
    <div className={phone ? 'row ag-chats ask-chats' : 'row ag-chats'} aria-label="Your chats" data-testid="ag-chats">
      {renaming !== null && chat ? (
        <form className="row grow" style={{ flexWrap: 'nowrap' }} onSubmit={(e) => { e.preventDefault(); if (renaming.trim()) s.rename(chat.id, renaming.trim()); }}>
          <label className="grow" style={{ flex: 1 }}><span className="sr-only">Chat name</span><input style={{ width: '100%' }} value={renaming} maxLength={120} autoFocus onChange={(e) => setRenaming(e.target.value)} /></label>
          <button type="submit" className={phone ? 'b primary' : 'btn small primary'} disabled={busy || !renaming.trim()}>Save</button>
          <button type="button" className={btn('')} onClick={() => setRenaming(null)}>Cancel</button>
        </form>
      ) : (
        <>
          <label className="grow" style={{ flex: 1, minWidth: 0 }}><span className="sr-only">Switch chat</span>
            <select style={{ width: '100%' }} value={chat?.id ?? ''} onChange={(e) => { if (e.target.value) s.open(e.target.value); }} data-testid="ag-chat-select">
              {!chat && <option value="">New chat</option>}
              {recent.map((c) => <option key={c.id} value={c.id}>{c.title || 'New chat'}{c.folder ? ` (${c.folder})` : ''} · {new Date(c.updatedAt).toLocaleDateString()}</option>)}
              {chat && !recent.some((c) => c.id === chat.id) && <option value={chat.id}>{chat.incognito ? 'Incognito chat' : s.titleOf?.(chat.id) || 'New chat'}</option>}
            </select>
          </label>
          {chat && !confirmDel && !chat.incognito && <>
            {phone && s.fresh && <button type="button" className="b" aria-label="New chat" title="New chat" disabled={busy} onClick={() => s.fresh?.()} data-testid="ag-new"><i className="fa-solid fa-plus" aria-hidden="true" /></button>}
            <button type="button" className={btn('ghost')} aria-label="Rename this chat" title="Rename this chat" onClick={() => setRenaming(s.titleOf?.(chat.id) ?? list.find((c) => c.id === chat.id)?.title ?? '')}><i className="fa-solid fa-pen" aria-hidden="true" /></button>
            <button type="button" className={btn('ghost')} aria-label="Delete this chat" title="Delete this chat" onClick={() => setConfirmDel(true)}><i className="fa-solid fa-trash" aria-hidden="true" /></button>
          </>}
          {chat && confirmDel && <>
            <span className="tiny">Delete this chat?</span>
            <button type="button" className={btn('danger')} disabled={busy} onClick={() => s.remove()}>Delete</button>
            <button type="button" className={btn('')} onClick={() => setConfirmDel(false)}>Keep</button>
          </>}
        </>
      )}
    </div>
  );
}

const clock = (iso: string) => { const t = new Date(iso); return Number.isNaN(t.getTime()) ? '' : t.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); };

/** What the assistant is doing while no text has come yet: waiting in the model's queue, using a tool, or thinking (with the seconds so far). */
function WorkingNote({ live, since, className }: { live: Live | null; since: string; className?: string }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, []);
  const secs = Math.max(0, Math.round((Date.now() - new Date(since).getTime()) / 1000));
  const what = live?.queue ? live.queue : live?.status ? `Using ${live.status}` : 'Thinking';
  return <span className={className} role="status" data-testid="ag-working">{what}…{secs >= 3 ? ` ${secs} s` : ''}</span>;
}

/**
 * One change the assistant proposed or made. Waiting: what will change, with Approve and Reject. After that the same card
 * shows the outcome (applying, done, did not work, rejected), so the chat reads as a record of what happened.
 */
export interface CardTools {
  /** Change the card's arguments before deciding it. Throws with the reason when they are refused. */
  edit?: (a: Act, args: Record<string, unknown>) => Promise<void>;
  /** Approve this card and let this tool run without asking from now on. */
  trust?: (a: Act) => void;
}

/** The card's arguments as editable JSON, checked by the server against the tool's own schema. */
function EditArgs({ a, phone, edit, done }: { a: Act; phone?: boolean; edit: NonNullable<CardTools['edit']>; done: () => void }) {
  const [text, setText] = useState(() => JSON.stringify(a.args ?? {}, null, 2));
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    let args: unknown;
    try { args = JSON.parse(text); } catch { setErr('That is not valid JSON.'); return; }
    if (!args || typeof args !== 'object' || Array.isArray(args)) { setErr('Give one JSON object.'); return; }
    setBusy(true); setErr('');
    try { await edit(a, args as Record<string, unknown>); done(); } catch (e: any) { setErr(e?.message ?? 'Could not change it'); } finally { setBusy(false); }
  };
  return (
    <div className="stack tight" data-testid="action-edit">
      <label className={phone ? 'sub' : 'tiny muted'}>What it will do (the tool's arguments)
        <textarea rows={Math.min(10, text.split('\n').length + 1)} style={{ width: '100%', fontFamily: 'monospace', fontSize: 12 }} value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} />
      </label>
      {err && <div className="tiny" role="alert" style={{ color: 'var(--danger-text)' }}>{err}</div>}
      <div className="row">
        <button type="button" className={phone ? 'b ok' : 'btn small primary'} disabled={busy} onClick={() => void save()}>Save changes</button>
        <button type="button" className={phone ? 'b' : 'btn small'} disabled={busy} onClick={done}>Cancel</button>
      </div>
    </div>
  );
}

export function ActionCard({ a, phone, auto, decide, tools = {} }: { a: Act; phone?: boolean; auto?: boolean; decide: (a: Act, d: 'approve' | 'reject') => void; tools?: CardTools }) {
  const [editing, setEditing] = useState(false);
  const title = a.summary.replace(/\s*·\s*Visible to players.*$/, '');
  const visible = /Visible to players/.test(a.summary) ? a.summary.slice(a.summary.indexOf('Visible to players')) : '';
  const exact = <details className={phone ? 'tiny' : 'tiny muted'}><summary style={phone ? { minHeight: 32 } : undefined}>Exact call</summary><code style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>{a.tool} {JSON.stringify(a.call)}</code></details>;
  if (a.status === 'pending') {
    const edit = tools.edit && editing ? <EditArgs a={a} phone={phone} edit={tools.edit} done={() => setEditing(false)} /> : null;
    const extra = !editing && (
      <>
        {tools.edit && <button type="button" className={phone ? 'b' : 'btn small ghost'} onClick={() => setEditing(true)} data-testid="action-edit-open" title="Change what it will do before you approve it"><i className="fa-solid fa-pen" aria-hidden="true" /> Edit</button>}
        {tools.trust && !a.alwaysAsk && <button type="button" className={phone ? 'b' : 'btn small ghost'} onClick={() => tools.trust?.(a)} data-testid="action-trust" title={`Approve this, and let ${a.tool.replace(/_/g, ' ')} run without asking from now on (undo it under Ask first / Auto)`}><i className="fa-solid fa-shield-halved" aria-hidden="true" /> Always allow</button>}
      </>
    );
    return phone ? (
      <div className="c" style={{ borderColor: 'var(--accent)' }} role="group" aria-label="Waiting for your approval" data-testid="action-card" data-status="pending">
        <b className="tx">{title}</b>
        {visible && <span className="pill red" role="status">{visible}</span>}
        {a.alwaysAsk && auto && <span className="sub">Always asks first, even in Auto</span>}
        {exact}
        {edit}
        {!editing && <div className="grid g2">
          <button type="button" className="b ok big" onClick={() => decide(a, 'approve')}>Approve</button>
          <button type="button" className="b danger big" onClick={() => decide(a, 'reject')}>Reject</button>
        </div>}
        {extra && <div className="row">{extra}</div>}
      </div>
    ) : (
      <div className="card gold" style={{ padding: '10px 12px' }} role="group" aria-label="Waiting for your approval" data-testid="action-card" data-status="pending">
        <strong>{title}</strong>
        {visible && <span className="chip red" role="status">{visible}</span>}
        {a.alwaysAsk && auto && <div className="tiny muted">Always asks first, even in Auto</div>}
        {exact}
        {edit}
        {!editing && <div className="row"><button type="button" className="btn small primary" onClick={() => decide(a, 'approve')}>Approve</button><button type="button" className="btn small" onClick={() => decide(a, 'reject')}>Reject</button>{extra}</div>}
      </div>
    );
  }
  const st = a.status;
  const label = st === 'done' ? (a.auto ? 'Applied automatically' : 'Done') : st === 'running' ? 'Applying…' : st === 'failed' ? 'That did not work' : 'Rejected';
  const icon = st === 'done' ? 'fa-circle-check' : st === 'running' ? 'fa-spinner fa-spin' : st === 'failed' ? 'fa-triangle-exclamation' : 'fa-ban';
  const result = a.result && a.result !== '{}' ? a.result : '';
  return (
    <div className={phone ? 'c' : 'card'} style={{ padding: phone ? undefined : '8px 12px', minWidth: 0, opacity: st === 'rejected' ? 0.7 : 1, borderColor: st === 'failed' ? 'var(--danger-text)' : undefined }} role="group" aria-label={`Action ${st}`} data-testid="action-card" data-status={st}>
      <div className={phone ? 'tx' : undefined} style={phone ? undefined : { minWidth: 0, overflowWrap: 'anywhere' }}><i className={`fa-solid ${icon}`} aria-hidden="true" /> <strong>{label}</strong> <span className="muted">· {title}</span></div>
      {visible && <span className={phone ? 'pill red' : 'chip red'}>{visible}</span>}
      {(result || st === 'failed') && st !== 'running' && <details className={phone ? 'tiny' : 'tiny muted'} open={st === 'failed' && result.length < 200}><summary>Result</summary><pre className="ag-result">{result.slice(0, 1500) || 'No details.'}</pre></details>}
    </div>
  );
}

/** Say a tool name the way the GM would ("lore_delete" -> "lore delete", "publish_*" -> "publish"). */
const plain = (t: string) => t.replace(/[_*]+$/, '').replace(/_/g, ' ');

/** The chat's mode: "Ask first" (every change waits for a card) or "Auto" (changes are applied at once, except the tools that always ask). */
export function AutoSwitch({ phone, on, saving, onToggle, alwaysAsk, trusted = [], untrust }: { phone?: boolean; on: boolean; saving: boolean; onToggle: () => void; alwaysAsk: string[]; trusted?: string[]; untrust?: (tool: string) => void }) {
  return (
    <div className={`ag-mode${on ? ' on' : ''}`} data-testid="ag-mode" data-mode={on ? 'auto' : 'ask'}>
      <button type="button" role="switch" aria-checked={on} aria-label="Auto mode" className={`${phone ? 'b chip' : 'btn small'}${on ? ' on' : ''}`} disabled={saving} onClick={onToggle} data-testid="ag-auto"
        title={on ? 'Auto: the assistant applies its changes without asking. Tap to ask first again.' : 'Ask first: every change waits for your Approve. Tap to let the assistant apply changes itself.'}>
        <i className={`fa-solid ${on ? 'fa-bolt' : 'fa-hand'}`} aria-hidden="true" /> {on ? 'Auto' : 'Ask first'}
      </button>
      <span className={phone ? 'sub' : 'tiny muted'} role="status">{on ? 'Changes are applied without asking.' : 'Changes wait for your approval.'}</span>
      {on && alwaysAsk.length > 0 && <details className={phone ? 'sub' : 'tiny muted'}><summary>Always asks first</summary>{[...new Set(alwaysAsk.map(plain))].join(', ')}.</details>}
      {!on && trusted.length > 0 && (
        <details className={phone ? 'sub' : 'tiny muted'} data-testid="ag-trusted"><summary>Runs without asking ({trusted.length})</summary>
          <span className="row" style={{ flexWrap: 'wrap', gap: 4 }}>{trusted.map((t) => (untrust
            // The whole chip is the button, so it is a real touch target on the phone.
            ? <button key={t} type="button" className={phone ? 'b chip' : 'chip'} aria-label={`Ask first for ${plain(t)} again`} title="Ask first again" onClick={() => untrust(t)}>{plain(t)} <i className="fa-solid fa-xmark" aria-hidden="true" /></button>
            : <span key={t} className="chip">{plain(t)}</span>))}</span>
        </details>
      )}
    </div>
  );
}

/** Messages and the actions waiting on the GM, in the order they happened. */
export function ChatMessages({ phone, items, live, isGM, auto, libraryHref, compendiumHref, onLink, onNavigate, decide, retry, cardTools, pictures }: {
  /** Shows the pictures a message carries: the chat they are in, and the world to fetch them from. */
  pictures?: { w: WorldClient; chatId: string };
  phone?: boolean; items: Item[]; live: Live | null; isGM: boolean; auto?: boolean; retry?: () => void; cardTools?: CardTools;
  libraryHref: (id: string) => string; compendiumHref?: (id: string) => string; onLink: (e: React.MouseEvent) => void; onNavigate: (href: string) => void;
  decide: (a: Act, d: 'approve' | 'reject') => void;
}) {
  const lastAssistant = [...items].reverse().find((x): x is { t: 'msg'; m: Msg } => x.t === 'msg' && x.m.role === 'assistant');
  const lastErr = lastAssistant?.m.status === 'error' ? lastAssistant.m.id : '';
  return (
    <>
      {items.map((it) => {
        if (it.t === 'act') return <ActionCard key={it.a.id} a={it.a} phone={phone} auto={auto} decide={decide} tools={cardTools} />;
        const m = it.m;
        const shown = m.status === 'working' ? (live && live.text.length >= m.text.length ? live.text : m.text) : m.text;
        const body = m.status === 'working' && !shown ? <WorkingNote live={live} since={m.at} className={phone ? 'sub' : 'muted'} />
          : m.role === 'assistant' ? <><Markdown text={linkCitations(shown, m.citations)} linkTo={(title) => { const t = title.toLowerCase(); const c = m.citations.find((x) => x.kind === 'page' && x.title.toLowerCase() === t); if (c) return libraryHref(c.id); const e = compendiumHref && m.citations.find((x) => isEntry(x) && x.title.toLowerCase() === t); return e ? compendiumHref!(e.id) : '#'; }} />{m.status === 'working' && <span className="ag-cursor" aria-hidden="true" />}</>
            : <span style={{ whiteSpace: 'pre-wrap' }}>{m.text}</span>;
        const sources = m.citations.length > 0 && m.status !== 'working' && (
          <ul className={`tiny ${phone ? '' : 'muted '}ag-sources`} aria-label="Sources">
            {m.citations.map((c) => (
              <li key={`${c.kind}${c.id}`}>
                {c.kind === 'page' ? <a href={libraryHref(c.id)} className="wikilink" onClick={(e) => { e.preventDefault(); onNavigate(libraryHref(c.id)); }}>{c.title}</a>
                  : isEntry(c) && compendiumHref ? <EntryLink c={c} href={compendiumHref(c.id)} onNavigate={onNavigate} />
                  : c.kind === 'web' && /^https?:\/\//.test(c.path ?? '') ? <a href={c.path} target="_blank" rel="noopener noreferrer"><i className="fa-solid fa-globe" aria-hidden="true" /> {c.title}</a> : <strong>{c.kind === 'transcript' ? `Transcript, ${c.title}` : c.title}</strong>}
                {c.snippet ? `: ${c.snippet}` : ''}
              </li>
            ))}
          </ul>
        );
        // The Squire's recall answers: the exact words of each moment, for a History roll (players only).
        const recalled = !isGM && m.role === 'assistant' && m.status === 'done' ? m.citations.filter((c) => c.recall).slice(0, 2) : [];
        const exact = recalled.length > 0 && <div className="ag-recall">{recalled.map((c) => <RecallExact key={c.id} id={c.id} title={c.title} />)}</div>;
        const timing = isGM && m.role === 'assistant' && m.timings && m.status !== 'working' ? <span title={timingTitle(m.timings)}>{timingText(m.timings)}</span> : null;
        const share = m.role === 'assistant' && m.status === 'done' && m.text.trim() ? <ShareButton type="assistant" id={m.id} title="the assistant’s reply" className={phone ? 'b ag-share' : 'btn ghost small ag-share'} label="Share" /> : null;
        const altTag = m.alt ? <span className="ag-alt-tag" title={m.role === 'user' ? `Sent to the ALT model (${m.alt})` : `Written by the ALT model (${m.alt}); no tools ran`} data-testid="ag-alt-tag"><i className="fa-solid fa-bolt" aria-hidden="true" /> ALT{m.role === 'assistant' ? ` · ${m.alt}` : ''}</span> : null;
        const pics = pictures && m.pictures?.length ? <SentPictures w={pictures.w} chatId={pictures.chatId} ids={m.pictures} /> : null;
        const stamp = m.status === 'working' ? null : <time dateTime={m.at} title={new Date(m.at).toLocaleString()} className={phone ? 'sub' : undefined}>{clock(m.at)}</time>;
        if (phone) {
          return (
            <div key={m.id} className={`msg ag-msg${m.role === 'user' ? ' me' : ''}${m.alt ? ' ag-alt' : ''}`} onClick={onLink}>
              {m.guides?.length ? <GuideBox guides={m.guides} phone /> : null}
              {pics}
              {body}
              {m.status === 'working' && shown && live?.status && <span className="sub"> Using {live.status}…</span>}
              {m.status === 'error' && retry && it.m.id === lastErr && <div><button type="button" className="b" onClick={retry} data-testid="ag-retry"><i className="fa-solid fa-rotate-right" aria-hidden="true" /> Try again</button></div>}
              {sources}
              {exact}
              <div className="sub ag-stamp">{altTag}{altTag && stamp ? ' · ' : null}{stamp}{timing ? <> · {timing}</> : null}{share}</div>
            </div>
          );
        }
        return (
          <div key={m.id} className="stack tight" style={{ alignItems: m.role === 'user' ? 'flex-end' : 'flex-start' }}>
            <div className={`card ag-msg${m.alt ? ' ag-alt' : ''}`} style={{ padding: '8px 12px', maxWidth: '92%', borderColor: m.role === 'user' ? 'var(--accent)' : undefined }} onClick={onLink}>
              {m.guides?.length ? <GuideBox guides={m.guides} /> : null}
              {pics}
              {body}
              {m.status === 'working' && shown && live?.status && <span className="tiny muted"> Using {live.status}…</span>}
              {m.status === 'error' && retry && it.m.id === lastErr && <div><button type="button" className="btn small" onClick={retry} data-testid="ag-retry"><i className="fa-solid fa-rotate-right" aria-hidden="true" /> Try again</button></div>}
            </div>
            {sources}
            {exact}
            <span className="tiny muted">{altTag}{altTag && stamp ? ' · ' : null}{stamp}{timing ? <> · {timing}</> : null}{share}</span>
          </div>
        );
      })}
    </>
  );
}

// A press shorter than this is a tap (record until the next tap); a longer one is push-to-talk (stop on release).
const HOLD_MS = 450;
interface Press { at: number; upAt: number }

/**
 * Talk instead of type. On the desktop, tap to record and tap again to stop. On the phone (`hold`) press and hold to
 * talk and let go to stop, or tap once to keep recording hands-free until the next tap. The recording is turned into
 * text by the world's own speech model (the audio job on the server, never a browser dictation service) and put in the
 * box to check and send.
 */
const MIC_KEY = 'alx.dictation.mic';
const savedMic = (): string => { try { return localStorage.getItem(MIC_KEY) || ''; } catch { return ''; } };

/** The microphones this browser lists, with the saved choice (kept on this browser only). */
function MicPicker() {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<{ id: string; label: string }[]>([]);
  const [pick, setPick] = useState(savedMic);
  const load = async () => {
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      setList(all.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'communications').map((d, i) => ({ id: d.deviceId, label: d.label || `Microphone ${i + 1}` })));
    } catch { setList([]); }
  };
  return (
    <>
      <button type="button" className="btn small ghost" aria-label="Choose the microphone" aria-expanded={open} title="Choose the microphone" data-testid="ag-mic-pick"
        onClick={() => { setOpen((o) => !o); void load(); }}><i className="fa-solid fa-sliders" aria-hidden="true" /></button>
      {open && (
        <select className="input" aria-label="Microphone for dictation" value={pick} style={{ width: 'auto', maxWidth: 220 }} data-testid="ag-mic-select"
          onChange={(e) => { setPick(e.target.value); try { localStorage.setItem(MIC_KEY, e.target.value); } catch { /* ignore */ } }}>
          <option value="">Default microphone</option>
          {list.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
        </select>
      )}
    </>
  );
}

export function MicButton({ onText, onError, disabled, hold }: { onText: (t: string) => void; onError?: (m: string) => void; disabled?: boolean; hold?: boolean }) {
  const { world } = useParams();
  const { client } = useAuth();
  const [state, setState] = useState<'idle' | 'rec' | 'busy'>('idle');
  const [err, setErr] = useState('');
  const rec = useRef<MediaRecorder | null>(null);
  const down = useRef<Press | null>(null);
  const can = typeof window !== 'undefined' && typeof (window as any).MediaRecorder !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
  if (!can) return null;
  const stopRec = () => { if (rec.current?.state === 'recording') rec.current.stop(); };
  const start = async (press?: Press) => {
    setErr('');
    try {
      const want = savedMic();
      // A saved microphone that was unplugged falls back to the default one.
      const stream = await (want ? navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: want } } }).catch(() => navigator.mediaDevices.getUserMedia({ audio: true })) : navigator.mediaDevices.getUserMedia({ audio: true }));
      const mr = new MediaRecorder(stream);
      const parts: Blob[] = [];
      mr.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
      mr.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        setState('busy');
        try {
          const blob = new Blob(parts, { type: mr.mimeType || 'audio/webm' });
          const r = await fetch(`${window.location.origin}/api/worlds/${encodeURIComponent(world ?? '')}/agent/dictate`, { method: 'POST', headers: { Authorization: `Bearer ${client.token ?? ''}`, 'Content-Type': blob.type }, body: blob });
          const j = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(j.error ?? `Dictation failed (${r.status})`);
          if (j.text) onText(j.text);
        } catch (e: any) { const m = e.message ?? 'Dictation failed'; setErr(m); onError?.(m); } finally { setState('idle'); }
      };
      rec.current = mr;
      mr.start();
      setState('rec');
      // Let go (after a hold) before the microphone was ready: stop now.
      if (press?.upAt && press.upAt - press.at >= HOLD_MS) stopRec();
      // A minute at most: this is for a request, not a monologue.
      setTimeout(() => { if (mr.state === 'recording') mr.stop(); }, 60_000);
    } catch { setErr('No microphone (or permission refused)'); onError?.('No microphone (or permission refused)'); setState('idle'); }
  };
  const label = state === 'rec' ? 'Stop recording' : 'Talk to the assistant';
  const icon = <i className={`fa-solid ${state === 'busy' ? 'fa-spinner fa-spin' : state === 'rec' ? 'fa-stop' : 'fa-microphone'}`} aria-hidden="true" />;
  const title = err || (state === 'rec' ? 'Stop and turn it into text' : hold ? 'Hold to talk, let go to send it to the box' : 'Talk to the assistant');
  if (!hold) {
    return (
      <>
        <button type="button" className={`btn small${state === 'rec' ? ' danger' : ''}`} disabled={disabled || state === 'busy'} title={title} aria-label={label} onClick={() => (state === 'rec' ? stopRec() : void start())} data-testid="ag-mic">{icon}</button>
        <MicPicker />
      </>
    );
  }
  return (
    <button type="button" className={`b mic${state === 'rec' ? ' danger' : ''}`} disabled={disabled || state === 'busy'} title={title} aria-label={label} data-testid="ag-mic" data-state={state}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        if (e.button) return;
        e.currentTarget.setPointerCapture?.(e.pointerId);
        if (state === 'rec') { down.current = null; stopRec(); return; }
        const press = { at: Date.now(), upAt: 0 };
        down.current = press;
        void start(press);
      }}
      onPointerUp={() => {
        const d = down.current;
        down.current = null;
        if (!d) return;
        d.upAt = Date.now();
        if (d.upAt - d.at >= HOLD_MS) stopRec();
      }}
      onPointerCancel={() => { down.current = null; stopRec(); }}
      // A keyboard press arrives as a click with no pointer: toggle, as on the desktop.
      onClick={(e) => { if (e.detail === 0) { if (state === 'rec') stopRec(); else void start(); } }}>
      {icon}
    </button>
  );
}
