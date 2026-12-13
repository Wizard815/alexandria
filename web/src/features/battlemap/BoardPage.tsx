// GM → Battle board: the board Minerva reads for creature turns. Which map it is (the one whose tokens moved last, or
// one the GM pins), a small drawing of where everyone stands, which token is which combatant, and the words Minerva
// gets. Positions come from Foundry VTT, Roll20, Owlbear Rodeo or Table Link (Arkenforge and real minis).
import { gridPath } from '../../lib/mapGrid.tsx';
import { useState } from 'react';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { Empty, ErrorBox, Field, Loading, PageHead, Switch, useAction } from '../../ui/index.tsx';

interface Tok { id: string; name: string; x: number; y: number; w: number; h: number; hidden: boolean }
interface View {
  boards: { key: string; label: string; name: string; tokens: number; at: string; canMove: boolean }[];
  pinned: string;
  current: { key: string; name: string; label: string; feet: number; cols: number | null; rows: number | null; canMove: boolean; tokens: Tok[]; grid?: 'square' | 'hex-pointy' | 'hex-flat' } | null;
  placed: { combatant: string; name: string; token: string; tokenName: string; x: number; y: number }[];
  loose: { id: string; name: string; key: string }[];
  diagonals: 'five' | 'alternate' | 'euclid';
}
interface Combatant { id: string; name: string; isPc?: boolean; is_pc?: boolean }

const RULES: [View['diagonals'], string][] = [['five', 'Every diagonal 5 ft'], ['alternate', '5-10-5'], ['euclid', 'Straight line']];

export default function BoardPage() {
  const { w, info } = useWorld();
  const v = useLoad<View>(() => w.call('GET', '/battlemap'), [w], ['battlemap', 'map-mark', 'map-mark-removed', 'combat', 'settings']);
  const read = useLoad<{ text: string }>(() => w.call('GET', '/battlemap/read'), [w], ['battlemap', 'map-mark', 'combat', 'settings']);
  const combat = useLoad<{ combatants: Combatant[] }>(() => w.call('GET', '/live/combat'), [w], ['combat']);
  const act = useAction();
  const setWorld = (body: Record<string, unknown>) => act.run(async () => { await w.call('PATCH', '/settings', body); await v.reload(); await read.reload(); });
  const link = (combatant: string, token: string | null) => act.run(async () => { await w.call('PUT', `/battlemap/links/${encodeURIComponent(combatant)}`, { token }); await v.reload(); await read.reload(); });
  if (!v.data) return <div className="stack loose"><PageHead title="Battle board" /><ErrorBox error={v.error} />{!v.error && <Loading />}</div>;
  const s = v.data;
  const placed = new Set(s.placed.map((p) => p.combatant));
  const unplaced = (combat.data?.combatants ?? []).filter((c) => !placed.has(c.id));
  const moveTokens = (info.settings as any).boardMoveTokens === true;
  return (
    <div className="stack loose" data-testid="board-page">
      <PageHead title="Battle board" lead="Where every token stands on the map you fight on. Minerva reads it for creature turns: who it can reach, how far it moves, who has a friend next to them." />
      <ErrorBox error={act.error} />
      <div className="card stack">
        <Field label="Board in use" help="Automatic: the map whose tokens moved last.">
          <select value={s.pinned} disabled={act.busy} onChange={(e) => void setWorld({ battleBoard: e.target.value })}>
            <option value="">Automatic{s.current && !s.pinned ? ` (now ${s.current.name})` : ''}</option>
            {s.boards.map((b) => <option key={b.key} value={b.key}>{b.name} · {b.label} · {b.tokens} token{b.tokens === 1 ? '' : 's'}</option>)}
          </select>
        </Field>
        <div className="row wrap" role="group" aria-label="Diagonals">
          <span className="small">Diagonals:</span>
          {RULES.map(([k, label]) => <button key={k} type="button" className="btn small" aria-pressed={s.diagonals === k} disabled={act.busy} onClick={() => void setWorld({ boardDiagonals: k })}>{label}</button>)}
        </div>
        <label className="row"><Switch checked={moveTokens} label="Creature turn cards move the token" onChange={(on) => void setWorld({ boardMoveTokens: on })} /> Creature turn cards also move the creature's token (Foundry, Roll20 with the Mod script, Owlbear). Real minis and Arkenforge: the card says where.</label>
      </div>
      {!s.current ? (
        <Empty>No board yet. Link a map with tokens in Foundry VTT, Roll20 or Owlbear Rodeo, or start Table Link for Arkenforge and real minis (Setup).</Empty>
      ) : (
        <>
          <div className="card stack">
            <div className="row between"><strong>{s.current.name}</strong><span className="small muted">{s.current.label} · {s.current.feet} ft squares</span></div>
            <Drawing board={s.current} placed={new Set(s.placed.map((p) => p.token))} />
          </div>
          {unplaced.length > 0 && (
            <div className="card stack">
              <strong>Not on the board yet</strong>
              <p className="small muted" style={{ margin: 0 }}>Names that do not match a token: say which token each one is.</p>
              {unplaced.map((c) => (
                <Field key={c.id} label={c.name}>
                  <select value="" disabled={act.busy || !s.loose.length} onChange={(e) => e.target.value && void link(c.id, e.target.value)}>
                    <option value="">{s.loose.length ? 'Pick a token…' : 'No free tokens'}</option>
                    {s.loose.map((t) => <option key={t.id} value={t.key}>{t.name}</option>)}
                  </select>
                </Field>
              ))}
            </div>
          )}
          <div className="card stack">
            <strong>What Minerva reads</strong>
            <pre className="small" style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{read.data?.text ?? '…'}</pre>
          </div>
        </>
      )}
    </div>
  );
}

/** A plain drawing of the board: one circle per token, the fighters filled. */
function Drawing({ board, placed }: { board: NonNullable<View['current']>; placed: Set<string> }) {
  const [hover, setHover] = useState<string | null>(null);
  const t = board.tokens;
  const minX = Math.floor(Math.min(...t.map((x) => x.x - x.w / 2), 0)), minY = Math.floor(Math.min(...t.map((x) => x.y - x.h / 2), 0));
  const maxX = Math.ceil(Math.max(...t.map((x) => x.x + x.w / 2), board.cols ?? 0, minX + 8)), maxY = Math.ceil(Math.max(...t.map((x) => x.y + x.h / 2), board.rows ?? 0, minY + 6));
  const W = Math.min(80, maxX - minX), H = Math.min(60, maxY - minY);
  const hex = board.grid === 'hex-pointy' || board.grid === 'hex-flat' ? board.grid : null;
  const lines = [];
  if (hex) lines.push(<path key="hex" fill="none" d={gridPath({ kind: hex, cols: maxX + 1, aspect: (maxX + 1) / (maxY + 1) })} />);
  else {
    for (let i = 0; i <= W; i++) lines.push(<line key={`v${i}`} x1={minX + i} y1={minY} x2={minX + i} y2={minY + H} />);
    for (let i = 0; i <= H; i++) lines.push(<line key={`h${i}`} x1={minX} y1={minY + i} x2={minX + W} y2={minY + i} />);
  }
  return (
    <svg viewBox={`${minX} ${minY} ${W} ${H}`} style={{ width: '100%', maxHeight: 420, background: 'var(--panel, #1c1c22)', borderRadius: 8 }} role="img" aria-label={`Battle board: ${t.map((x) => x.name).join(', ')}`}>
      <g stroke="currentColor" strokeOpacity={0.15} strokeWidth={0.03}>{lines}</g>
      {t.map((x) => (
        <g key={x.id} onMouseEnter={() => setHover(x.id)} onMouseLeave={() => setHover(null)}>
          <circle cx={x.x} cy={x.y} r={Math.max(0.3, x.w / 2 - 0.05)} fill={placed.has(x.id) ? 'var(--gold, #c9a227)' : 'transparent'} fillOpacity={x.hidden ? 0.35 : 0.8} stroke="currentColor" strokeWidth={0.06} strokeDasharray={x.hidden ? '0.15 0.1' : undefined} />
          <text x={x.x} y={x.y + Math.max(0.3, x.w / 2) + 0.45} fontSize={hover === x.id ? 0.55 : 0.4} textAnchor="middle" fill="currentColor">{x.name}</text>
        </g>
      ))}
    </svg>
  );
}
