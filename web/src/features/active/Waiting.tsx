// What waits for the GM: Active-mode cards (creature turns included) and the assistant's proposals, with their buttons.
// Shared by Minerva's thoughts window and the Minerva block on the Table, so a decision never needs another page.
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { useWorld } from '../../lib/world.tsx';
import { useAction } from '../../ui/index.tsx';
import { ACTIONS_CHANGED, announceActions } from '../agent/Chat.tsx';
import { seesText, type LogRow } from './shared.tsx';
import { TurnCardBody, TurnCardButtons, isTurnCard } from './TurnCard.tsx';

export interface Pending { id: string; chatId: string; tool: string; summary: string; createdAt: string; alwaysAsk?: boolean }

const clock = (iso: string) => { const t = new Date(iso); return Number.isNaN(t.getTime()) ? '' : t.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' }); };
const left = (iso: string | null) => { if (!iso) return ''; const s = Math.round((Date.parse(iso) - Date.now()) / 1000); return s <= 0 ? 'expiring' : s < 60 ? `${s} s left` : `${Math.round(s / 60)} min left`; };

/** The assistant's pending proposals, kept live by the 'agent' event and the chat's own changes. */
export function usePending() {
  const { w, on } = useWorld();
  const [pending, setPending] = useState<Pending[]>([]);
  const load = useCallback(() => { void w.call<{ actions: Pending[] }>('GET', '/agent/actions?status=pending').then((r) => setPending((r.actions ?? []).sort((a, b) => a.createdAt.localeCompare(b.createdAt)))).catch(() => {}); }, [w]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => on(['agent'], (e) => { const k = (e.data as any)?.kind; if (k === 'action' || k === 'message') load(); }), [on, load]);
  useEffect(() => { window.addEventListener(ACTIONS_CHANGED, load); return () => window.removeEventListener(ACTIONS_CHANGED, load); }, [load]);
  return { pending, load };
}

/** Active-mode cards that are the assistant's own proposals are shown once, as the proposal. */
export const ownCards = (cards: LogRow[]) => cards.filter((c) => !c.ruleKey?.startsWith('agent:'));

export function WaitingList({ cards, pending, reloadCards, reloadPending, testId = 'thoughts-waiting', itemId = 'thoughts', compact = false }: { cards: LogRow[]; pending: Pending[]; reloadCards: () => unknown; reloadPending: () => void; testId?: string; itemId?: string; compact?: boolean }) {
  const { w } = useWorld();
  const act = useAction();
  const decideCard = (c: LogRow, verb: 'approve' | 'dismiss' | 'reject' | 'reroll') => act.run(async () => { await w.call('POST', `/active/log/${c.id}/${verb}`, {}); await reloadCards(); });
  const decideAction = (a: Pending, decision: 'approve' | 'reject') => act.run(async () => {
    try { await w.call('POST', `/agent/actions/${a.id}`, { decision }); } finally { reloadPending(); announceActions(); }
  });
  const waiting = cards.length + pending.length;
  if (!waiting) return null;
  return (
    <section className={`th-waiting${compact ? ' compact' : ''}`} aria-label="Waiting for you" data-testid={testId}>
      {!compact && <div className="tiny muted">Waiting for you ({waiting})</div>}
      {cards.map((c) => (
        <div key={c.id} className="th-card" data-testid={`${itemId}-card`}>
          <div className="row" style={{ justifyContent: 'space-between' }}><span className="chip gold">{isTurnCard(c) ? 'Turn' : 'Active'}</span><span className="tiny muted">{seesText(c.visible)}{c.expiresAt ? ` · ${left(c.expiresAt)}` : ''}</span></div>
          {isTurnCard(c) && compact ? <><strong className="mv-card-sum">{c.summary}</strong><details className="tiny muted"><summary>Dice and details</summary><TurnCardBody c={c} /></details><TurnCardButtons c={c} busy={act.busy} decide={(x, v) => void decideCard(x, v)} /></> : isTurnCard(c) ? <><TurnCardBody c={c} /><TurnCardButtons c={c} busy={act.busy} decide={(x, v) => void decideCard(x, v)} /></> : <>
          <strong>{c.summary}</strong>
          {c.cue && <div className="tiny muted">{c.trigger === 'line' ? `${c.speaker || 'Table'} said: ` : ''}“{c.cue.slice(0, 110)}”</div>}
          <div className="row">
            <button type="button" className="btn small primary" disabled={act.busy} onClick={() => void decideCard(c, 'approve')}>Do it</button>
            <button type="button" className="btn small" disabled={act.busy} onClick={() => void decideCard(c, 'dismiss')}>Dismiss</button>
            <button type="button" className="btn small ghost" disabled={act.busy} title="Dismiss and never do this for that cue again" onClick={() => void decideCard(c, 'reject')}>Not this</button>
          </div></>}
        </div>
      ))}
      {pending.map((a) => (
        <div key={a.id} className="th-card" data-testid={`${itemId}-action`}>
          <div className="row" style={{ justifyContent: 'space-between' }}><span className="chip teal">Chat</span><span className="tiny muted">{a.alwaysAsk ? 'always asks first' : clock(a.createdAt)}</span></div>
          <strong>{a.summary}</strong>
          <div className="row">
            <button type="button" className="btn small primary" disabled={act.busy} onClick={() => void decideAction(a, 'approve')}>Approve</button>
            <button type="button" className="btn small" disabled={act.busy} onClick={() => void decideAction(a, 'reject')}>Reject</button>
          </div>
        </div>
      ))}
      {act.error && <div className="tiny" style={{ color: 'var(--danger-text)' }}>{act.error}</div>}
    </section>
  );
}

/** What Minerva did: actions that ran (by Active mode, a turn, Auto or an approval), newest first, with Undo where it can. */
export function DoneList({ rows, reload, limit = 6, testId = 'minerva-done' }: { rows: LogRow[]; reload: () => unknown; limit?: number; testId?: string }) {
  const { w } = useWorld();
  const act = useAction();
  const shown = rows.filter((r) => r.status === 'done' || r.status === 'failed' || r.status === 'undone').slice(0, limit);
  if (!shown.length) return <p className="tiny muted" data-testid={`${testId}-empty`}>Nothing done yet this session. What Minerva runs shows here, with an Undo.</p>;
  return (
    <ol className="mv-done" data-testid={testId}>
      {shown.map((r) => (
        <li key={r.id} className={`mv-done-row s-${r.status}`}>
          <i className={`fa-solid ${r.status === 'done' ? 'fa-circle-check' : r.status === 'failed' ? 'fa-triangle-exclamation' : 'fa-rotate-left'}`} aria-hidden="true" />
          <span className="mv-done-text"><span className="tiny faint">{clock(r.at)} · {r.trigger === 'turn' ? 'Turn' : r.trigger === 'line' ? 'Heard' : r.trigger === 'wake' ? 'Spoken' : 'Chat'}{r.status === 'undone' ? ' · undone' : r.status === 'failed' ? ' · did not work' : ''}</span> {r.summary}</span>
          {r.status === 'done' && r.reversible && <button type="button" className="btn small ghost" disabled={act.busy} onClick={() => void act.run(async () => { await w.call('POST', `/active/log/${r.id}/undo`, {}); await reload(); })}>Undo</button>}
        </li>
      ))}
    </ol>
  );
}

// While the Table's Minerva block is on screen it holds the waiting cards, so the floating cards stay away (not twice).
let blocks = 0;
const blockSubs = new Set<() => void>();
export function useMinervaBlockMounted() {
  useEffect(() => { blocks++; blockSubs.forEach((f) => f()); return () => { blocks--; blockSubs.forEach((f) => f()); }; }, []);
}
export const useMinervaBlockShown = () => useSyncExternalStore((f) => { blockSubs.add(f); return () => { blockSubs.delete(f); }; }, () => blocks > 0);
