// The Session block while a session runs: one look at how the night is going. How long it has run and whether it is
// recording, who is here, the fight, what is playing, what Minerva is set to and has done, and the last line heard.
// Outside a session the Session block shows the next game night instead (TableBlocks.tsx).
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { TableCard } from '../../ui/TableCard.tsx';
import { useWorld, useLoad } from '../../lib/world.tsx';
import { useActive, type LogRow } from '../../features/active/shared.tsx';

const since = (iso: string) => { const m = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 60000)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
const clock = (iso: string) => { const t = new Date(iso); return Number.isNaN(t.getTime()) ? '' : t.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); };

function Tile({ icon, label, children, to, testId, tone }: { icon: string; label: string; children: React.ReactNode; to?: string; testId: string; tone?: string }) {
  const { info } = useWorld();
  const body = <><span className="so-label"><i className={`fa-solid ${icon}`} aria-hidden="true" /> {label}</span><span className="so-value">{children}</span></>;
  return to
    ? <Link to={`/w/${info.slug}/gm/${to}`} className={`so-tile${tone ? ` ${tone}` : ''}`} data-testid={testId}>{body}</Link>
    : <div className={`so-tile${tone ? ` ${tone}` : ''}`} data-testid={testId}>{body}</div>;
}

export function SessionOverview({ title, started, recording }: { title: string; started: string | null; recording: boolean }) {
  const { w, on } = useWorld();
  const live = useLoad<any>(() => w.live(), [w], ['presence', 'combat']);
  const sound = useLoad<any>(() => w.call('GET', '/sound/now'), [w], ['sound']);
  const st = useActive();
  const log = useLoad<{ log: LogRow[] }>(() => w.call('GET', '/active/log?limit=200'), [w], ['active']);
  const [heard, setHeard] = useState<{ at: string; text: string } | null>(null);
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 30_000); return () => clearInterval(t); }, []);
  useEffect(() => { void w.call<any>('GET', '/active/thoughts?limit=1').then((r) => setHeard(r?.heard ?? null)).catch(() => {}); }, [w]);
  useEffect(() => on(['thought'], (e) => { const t = e.data as any; if (t?.kind === 'heard') setHeard(t); }), [on]);

  const L = live.data;
  const combat = L?.combat?.active ? L.combat : null;
  const list: any[] = combat?.combatants ?? [];
  const turnOf = list.length ? list[combat.turn % list.length] : null;
  const foes = list.filter((c) => !c.is_pc && !c.account_id && (c.hp === null || c.hp === undefined || c.hp > 0)).length;
  const music = sound.data?.music, amb = sound.data?.ambience;
  const s = st.data;
  const mode = s ? (s.takeoverOn ? 'Takeover' : s.effective === 'active' ? 'Active' : 'Assistant') : '…';
  const sinceStart = (r: LogRow) => !started || r.at >= started;
  const rows = (log.data?.log ?? []).filter(sinceStart);
  const done = rows.filter((r) => r.status === 'done').length;
  const waiting = s?.cards.length ?? 0;

  return (
    <TableCard id="session" title="Session" icon="fa-dice-d20" link={['recordings', 'Recordings']} tone="live" badge={started ? since(started) : undefined}>
      <div className="tb-big" data-testid="tb-session-live">
        <div className="tb-live"><span className={recording ? 'au-rec-dot' : 'live-dot'} /><b>{recording ? 'Recording' : 'In session'}</b>{started && <span className="muted small">since {clock(started)}</span>}</div>
        {title && <div className="small muted tb-ellipsis">{title}</div>}
      </div>
      <div className="so-grid" data-testid="session-overview">
        <Tile icon="fa-users" label="At the table" to="party" testId="so-here">{L ? `${L.here.length} of ${L.members} here` : '…'}</Tile>
        <Tile icon="fa-khanda" label="Combat" to="combat" testId="so-combat" tone={combat ? 'red' : undefined}>
          {combat ? <>Round {combat.round} · <b>{turnOf?.name ?? '—'}</b>{foes ? <span className="faint"> · {foes} foe{foes === 1 ? '' : 's'} up</span> : null}</> : 'No fight'}
        </Tile>
        <Tile icon="fa-brain" label="Minerva" to="active" testId="so-minerva" tone={waiting ? 'gold' : undefined}>
          {mode}{waiting ? <b> · {waiting} waiting</b> : ''}<span className="faint"> · {done} done</span>
        </Tile>
        <Tile icon="fa-music" label="Sound" to="sound" testId="so-sound">{music?.title ?? amb?.title ?? (music || amb ? 'Playing' : 'Quiet')}</Tile>
      </div>
      {heard && <div className="so-heard small" data-testid="so-heard"><span className="faint">Last heard {clock(heard.at)}</span> <span className="tb-ellipsis">“{heard.text.replace(/^[^:]{0,40}:\s*/, '').slice(0, 140)}”</span></div>}
    </TableCard>
  );
}
