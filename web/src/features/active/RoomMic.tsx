// The GM's mic hears the whole table, so nothing can tell that the GM is speaking: Active mode, the wake word and the
// players' watching Squires skip what the GM says. Says so where the GM looks, with the two ways to fix it.
import { useAction } from '../../ui/index.tsx';
import { useWorld } from '../../lib/world.tsx';
import type { ActiveState } from './shared.tsx';

export function RoomMicCard({ s, reload, compact }: { s: ActiveState; reload: () => Promise<unknown> | unknown; compact?: boolean }) {
  const { w } = useWorld();
  const act = useAction();
  const active = (s.mode === 'active' || s.effective === 'active') && s.listen.gm;
  if (!s.gmUnknown || !s.gmMics.length || !(active || s.squires)) return null;
  const squires = s.squires ? (s.squires === 1 ? "a player's Squire" : `${s.squires} players' Squires`) : '';
  const miss = [active ? 'Active mode and the wake word' : '', squires].filter(Boolean).join(', and ');
  const mics = s.gmMics.filter((m) => m.room);
  return (
    <div className={compact ? 'mv-roommic stack tight' : 'card'} role="alert" data-testid="active-room-mic">
      <strong>{active ? "Active mode can't hear you yet" : "The Squires can't hear you yet"}</strong>
      <p className="small">{mics.length === 1 ? `Your mic (${mics[0].label}) is set` : 'Your mics are set'} as a room mic: it hears the whole table and names no speaker, so {miss} skip your roll calls, damage and coin.</p>
      <div className="row">
        {mics.map((m) => <button key={m.id} type="button" className="btn small primary" disabled={act.busy} onClick={() => void act.run(async () => { await w.call('PATCH', `/audio/mics/${m.id}`, { room: false }); await reload(); })}>{mics.length === 1 ? "It's my own mic" : `${m.label} is my own mic`}</button>)}
        <button type="button" className="btn small" disabled={act.busy} onClick={() => void act.run(async () => { await w.call('PUT', '/active', { listen: { ...s.listen, room: true } }); await reload(); })}>The room mic counts as my voice</button>
      </div>
      {!compact && <p className="tiny muted">With the room mic as your voice, players' words it picks up can set things off too, and the wake word still needs your own mic.</p>}
      {act.error && <p className="tiny" style={{ color: 'var(--danger-text)' }}>{act.error}</p>}
    </div>
  );
}
