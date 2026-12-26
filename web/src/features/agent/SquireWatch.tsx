// The Squire watching the table for one player (librarian playerhelp/watch.ts): their switch, and what it noticed in
// the transcript (a roll's bonus, a name from the library, a change to their sheet or purse). A change runs through the
// player's own route (sheet vitals, the purse) only when they press it.
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { Markdown } from '../../ui/index.tsx';

export interface NudgeAction { label: string; method: 'POST'; path: string; body: Record<string, unknown> }
export interface Nudge { id: string; kind: 'roll' | 'hp' | 'coin' | 'lore'; text: string; action: NudgeAction | null; created_at: string }
export interface WatchView { allowed: boolean; on: boolean; nudges: Nudge[]; /** The GM's mic names no speaker: roll calls, damage and coin are missed. */ gmUnknown?: boolean }

/** The player's watch state, reloaded when a nudge arrives or the recording starts or stops. */
export function useSquireWatch() {
  const { w, isGM } = useWorld();
  return useLoad<WatchView | null>(() => (isGM ? Promise.resolve(null) : w.call<WatchView>('GET', '/helper/watch').catch(() => null)), [w, isGM], ['squire-nudge', 'recording']);
}

const ICON: Record<Nudge['kind'], string> = { roll: 'fa-dice-d20', hp: 'fa-heart-pulse', coin: 'fa-coins', lore: 'fa-book-open' };

export default function SquireWatch({ name, watch }: { name: string; watch: ReturnType<typeof useSquireWatch> }) {
  const { w, info } = useWorld();
  const navigate = useNavigate();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const v = watch.data;
  if (!v?.allowed) return null;
  const linkTo = (id: string) => `/w/${info.slug}/library?page=${encodeURIComponent(id)}`;
  const goLink = (e: React.MouseEvent) => {
    const href = ((e.target as HTMLElement).closest?.('a.wikilink') as HTMLAnchorElement | null)?.getAttribute('href');
    if (href?.startsWith('/')) { e.preventDefault(); navigate(href); }
  };
  const act = async (key: string, f: () => Promise<unknown>) => {
    setBusy(key); setError('');
    try { await f(); await watch.reload(); } catch (e: any) { setError(e?.message ?? String(e)); } finally { setBusy(''); }
  };
  const toggle = () => act('toggle', () => w.call('PUT', '/helper/watch', { on: !v.on }));
  const decide = (n: Nudge, status: 'done' | 'dismissed') => w.call('POST', `/helper/watch/${n.id}`, { status });
  const approve = (n: Nudge) => act(n.id, async () => { if (n.action) await w.call(n.action.method, n.action.path, n.action.body); await decide(n, 'done'); });
  return (
    <div className="squire-watch stack tight" data-testid="squire-watch">
      <label className="row small" style={{ gap: 8 }}>
        <input type="checkbox" checked={v.on} disabled={busy === 'toggle'} onChange={() => void toggle()} data-testid="squire-watch-toggle" />
        <span>{name} watches the table for me</span>
      </label>
      {v.on && !v.nudges.length && <p className="tiny muted">While a session records, {name} points out your rolls, names you can look up, and changes to your HP or purse for you to approve.</p>}
      {v.on && v.gmUnknown && <p className="tiny" data-testid="squire-gm-unknown">{name} cannot tell when the GM speaks, so only names and what you say count. The GM can fix it on their Table: “It's my own mic”.</p>}
      {error && <p className="tiny" style={{ color: 'var(--danger-text)' }}>{error}</p>}
      {v.nudges.length > 0 && (
        <ul className="squire-nudges stack tight" aria-label={`${name} noticed`} onClick={goLink}>
          {v.nudges.map((n) => (
            <li key={n.id} className="squire-nudge row" data-kind={n.kind} data-testid="squire-nudge">
              <i className={`fa-solid ${ICON[n.kind]}`} aria-hidden="true" />
              <div className="grow small"><Markdown text={n.text} linkTo={linkTo} /></div>
              {n.action && <button type="button" className="btn small primary" disabled={!!busy} onClick={() => void approve(n)}>{n.action.label}</button>}
              <button type="button" className="btn small ghost" disabled={!!busy} aria-label="Dismiss" title="Dismiss" onClick={() => void act(n.id, () => decide(n, 'dismissed'))}>✕</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
