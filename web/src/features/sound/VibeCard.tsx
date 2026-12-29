// The music picker's card (Sound → Tags → Music by mood): in Half mode it offers one track with Play and Skip, in
// Manual mode the top five. It sits on every GM page, like the sound player itself, and follows `vibetag` events.
import { useEffect, useState } from 'react';
import { useWorld } from '../../lib/world.tsx';
import { useAction } from '../../ui/index.tsx';

interface Pick { id: string; title: string; path: string; why?: string[] }
interface Suggestion { id: string; mode: 'half' | 'manual'; why: string; picks: Pick[] }

// Phones need 40 px touch targets (gmmobile e2e).
const TAP = { minHeight: 40, minWidth: 40 };

export default function VibeCard() {
  const { w, on } = useWorld();
  const act = useAction();
  const [s, setS] = useState<Suggestion | null>(null);
  useEffect(() => {
    let live = true;
    // The open one, if any (a world with the tagger off answers 404: no card).
    w.call<{ suggestion: Suggestion | null }>('GET', '/vibetag/picker').then((p) => { if (live) setS(p.suggestion); }).catch(() => {});
    const off = on(['vibetag'], (m) => {
      const d = m.data as { what: string; suggestion?: Suggestion; id?: string };
      if (d.what === 'offer' && d.suggestion) setS(d.suggestion);
      if (d.what === 'closed') setS((cur) => (cur && cur.id === d.id ? null : cur));
    });
    return () => { live = false; off(); };
  }, [w, on]);
  if (!s || !s.picks.length) return null;
  const go = (path: string, body: unknown = {}) => act.run(async () => {
    const r = await w.call<any>('POST', `/vibetag/suggestions/${s.id}/${path}`, body);
    setS(path === 'skip' && r?.suggestion?.state === 'open' ? r.suggestion : null);
  });
  const top = s.picks[0];
  return (
    <div role="dialog" aria-label="Music suggestion" data-testid="vibe-card" style={{ position: 'fixed', right: 16, bottom: 88, zIndex: 60, maxWidth: 340, background: 'var(--panel)', border: '1px solid var(--line)', borderRadius: 12, padding: 12, boxShadow: '0 6px 24px rgba(0,0,0,.25)' }}>
      <div className="row" style={{ alignItems: 'center', gap: 8 }}>
        <i className="fa-solid fa-music" aria-hidden />
        <strong style={{ flex: 1 }}>{s.why}</strong>
        <button type="button" style={TAP} className="btn small ghost" aria-label="Dismiss music suggestion" disabled={act.busy} onClick={() => go('dismiss')}>×</button>
      </div>
      {s.mode === 'half' ? (
        <>
          <p style={{ margin: '6px 0' }}>{top.title}<br /><span className="tiny muted">{top.why?.join(', ') || top.path}</span></p>
          <div className="row" style={{ gap: 6 }}>
            <button type="button" style={TAP} className="btn primary small" disabled={act.busy} onClick={() => go('play', { trackId: top.id })}>Play</button>
            <button type="button" style={TAP} className="btn small" disabled={act.busy} onClick={() => go('skip', { trackId: top.id })} title="Not this one: the next pick, and this track goes down the list for this mood">Skip</button>
          </div>
        </>
      ) : (
        <ul style={{ listStyle: 'none', padding: 0, margin: '6px 0 0' }}>
          {s.picks.map((p) => (
            <li key={p.id} className="row" style={{ gap: 6, alignItems: 'center', marginTop: 4 }}>
              <button type="button" style={TAP} className="btn small" disabled={act.busy} onClick={() => go('play', { trackId: p.id })}>Play</button>
              <span title={p.why?.join(', ') || p.path}>{p.title}</span>
            </li>
          ))}
        </ul>
      )}
      {act.error && <p className="tiny" role="alert">{act.error}</p>}
    </div>
  );
}
