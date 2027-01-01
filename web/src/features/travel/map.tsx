// Travel on the Map page: the party's marker, routes coloured by terrain (active solid, proposals dashed), points of
// interest, and three map tools: Travel (draw a route leg by leg, picking the terrain of each), POI (GM: drop a point of
// interest) and Party (GM: put the party here). MapBoard calls useTravelOnMap and places what it returns.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useWorld } from '../../lib/world.tsx';
import { hasFeature } from '../registry.ts';
import { ErrorBox, Field, useAction } from '../../ui/index.tsx';
import { PagePicker } from '../itemcards/PagePicker.tsx';
import { TriggerForm } from './TriggerForm.tsx';
import { POI_GLYPH, TERRAIN_COLOR, TERRAIN_GLYPH, fmtDays, fmtDist, personColor, useTravel, type Overview, type Plan, type Poi, type Presence, type Pt, type Route, type Terrain } from './api.ts';

export type TravelTool = 'travel' | 'poi' | 'party';
export const TRAVEL_TOOLS: [TravelTool, string, string][] = [['travel', '🧭', 'Travel'], ['poi', '✦', 'POI'], ['party', '🛡', 'Party']];
export const TRAVEL_HINT: Record<TravelTool, string> = {
  travel: 'Click point by point along the way you would go; pick the terrain before each leg. Double-click or Enter to finish.',
  poi: 'Click the map to add a point of interest.',
  party: 'Click the map to put the party there.',
};

/** Length of a leg in picture widths (the ruler's way). */
const widths = (a: Pt, b: Pt, aspect: number) => Math.hypot((b.x - a.x) / 100, (b.y - a.y) / 100 / aspect);

/** Where a label for a route goes: halfway along it, on the line. */
function midOf(pts: Pt[]): Pt {
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  let left = total / 2;
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    if (left <= d && d > 0) return { x: pts[i - 1].x + ((pts[i].x - pts[i - 1].x) * left) / d, y: pts[i - 1].y + ((pts[i].y - pts[i - 1].y) * left) / d };
    left -= d;
  }
  return pts[0];
}

/** Where on a path a spot sits: the leg and how far along it (0-1), and how far off the line it is. */
function onPath(pts: Pt[], p: Pt) {
  let best = { leg: 0, t: 0, d: Infinity };
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const dx = b.x - a.x, dy = b.y - a.y, len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0;
    const d = Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
    if (d < best.d) best = { leg: i, t, d };
  }
  return best;
}
/**
 * The party marker's shown spot: when it moves along the route it is on, it walks the line, bends and all, instead of
 * jumping (about a second, longer for a long way). Anything else (a new place, a drag) moves straight there.
 */
function useSlide(target: Pt | null, route: Pt[] | null): Pt | null {
  const [shown, setShown] = useState<Pt | null>(target);
  const last = useRef<Pt | null>(target);
  useEffect(() => {
    const from = last.current;
    last.current = target;
    if (!target || !from || !route || route.length < 2 || (from.x === target.x && from.y === target.y)
      || (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)) { setShown(target); return; }
    const a = onPath(route, from), b = onPath(route, target);
    if (a.d > 0.5 || b.d > 0.5 || b.leg < a.leg || (b.leg === a.leg && b.t < a.t)) { setShown(target); return; }
    const path = [from, ...route.slice(a.leg + 1, b.leg + 1), target];
    const lens = path.slice(1).map((q, i) => Math.hypot(q.x - path[i].x, q.y - path[i].y));
    const total = lens.reduce((x, y) => x + y, 0);
    if (!(total > 0)) { setShown(target); return; }
    const ms = Math.min(2500, 700 + total * 40);
    const t0 = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / ms);
      const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
      let left = e * total, i = 0;
      while (i < lens.length - 1 && left > lens[i]) { left -= lens[i]; i++; }
      const f = lens[i] ? Math.min(1, left / lens[i]) : 1;
      setShown({ x: path[i].x + (path[i + 1].x - path[i].x) * f, y: path[i].y + (path[i + 1].y - path[i].y) * f });
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target?.x, target?.y]); // eslint-disable-line react-hooks/exhaustive-deps
  return shown;
}

const planName = (data: Overview, r: Route) => { const p = r.planId ? data.plans.find((x) => x.id === r.planId) : null; return p ? p.name : null; };

export function TravelLayer({ data, mapId, aspect, draft, draftLegs, selRoute, selPoi, onRoute, onPoi, poiActive, others = [], onPartyDrop }: {
  data: Overview | null; mapId: string; aspect: number; draft: Pt[]; draftLegs: Terrain[]; selRoute: string | null; selPoi: string | null;
  onRoute: (r: Route) => void; onPoi: (p: Poi) => void; poiActive: boolean; others?: Presence[];
  /** GM: drag the party marker (Select tool); called with the spot it was dropped on. */
  onPartyDrop?: (p: Pt) => void;
}) {
  const [drag, setDrag] = useState<Pt | null>(null);
  const wh = data?.where;
  // The route they are on, or the one they just finished (the last day ends on it too).
  const walking = data?.routes.find((r) => r.status === 'active' && r.mapId === mapId) ?? data?.routes.find((r) => r.status === 'done' && r.mapId === mapId) ?? null;
  const slid = useSlide(wh && wh.mapId === mapId && wh.x != null && wh.y != null ? { x: wh.x, y: wh.y } : null, walking?.points ?? null);
  if (!data?.on) return null;
  // The active trip and the routes proposed or chosen for open plans (a later plan's route shows thin, so the table sees it).
  const routes = data.routes.filter((r) => r.mapId === mapId && (r.status === 'active' || r.status === 'proposed' || r.status === 'chosen'));
  const pois = data.pois.filter((p) => p.mapId === mapId);
  const w = data.where;
  const line = (a: Pt, b: Pt) => ({ x1: a.x, y1: a.y, x2: b.x, y2: b.y });
  return (
    <>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }} data-testid="travel-layer">
        {pois.map((p) => <ellipse key={p.id} cx={p.x} cy={p.y} rx={p.radius} ry={p.radius * aspect} fill="rgba(217,178,106,0.07)" stroke="rgba(217,178,106,0.35)" strokeDasharray="2 2" vectorEffect="non-scaling-stroke" />)}
        {routes.map((r) => (
          <g key={r.id} style={{ pointerEvents: poiActive ? 'stroke' : 'none', cursor: 'pointer' }} onClick={(e) => { e.stopPropagation(); onRoute(r); }} data-mark={poiActive ? r.id : undefined} data-testid="travel-line">
            {r.points.slice(1).map((b, i) => (
              <g key={i}>
                <line {...line(r.points[i], b)} stroke="transparent" strokeWidth={14} vectorEffect="non-scaling-stroke" />
                <line {...line(r.points[i], b)} stroke={TERRAIN_COLOR[r.legs[i]?.terrain ?? 'road']} strokeWidth={r.status === 'active' ? (selRoute === r.id ? 6 : 5) : selRoute === r.id ? 4 : 3}
                  strokeDasharray={r.status === 'proposed' ? '7 5' : r.status === 'chosen' ? '1 4' : undefined} strokeLinecap="round" vectorEffect="non-scaling-stroke" opacity={r.visibility === 'gm' ? 0.6 : 0.95} />
              </g>
            ))}
            <circle cx={r.points[r.points.length - 1].x} cy={r.points[r.points.length - 1].y} r={0.8} fill={r.status === 'active' ? '#F5E6B8' : '#D9B26A'} />
          </g>
        ))}
        {draft.length > 0 && draft.slice(1).map((b, i) => <line key={i} {...line(draft[i], b)} stroke={TERRAIN_COLOR[draftLegs[i] ?? 'road']} strokeWidth={4} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />)}
        {draft.map((p, i) => <circle key={`d${i}`} cx={p.x} cy={p.y} r={0.6} fill="#F5E6B8" />)}
        {others.filter((o) => o.mapId === mapId && o.draft.length > 1).map((o) => (
          <g key={`o${o.id}`} data-testid="travel-other-draft" opacity={0.85}>
            {o.draft.slice(1).map((b, i) => (
              <g key={i}>
                <line {...line(o.draft[i], b)} stroke={personColor(o.id)} strokeWidth={7} strokeLinecap="round" vectorEffect="non-scaling-stroke" opacity={0.35} />
                <line {...line(o.draft[i], b)} stroke={TERRAIN_COLOR[o.legs[i] ?? 'road']} strokeWidth={3} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
              </g>
            ))}
          </g>
        ))}
      </svg>
      {pois.map((p) => (
        <button key={p.id} type="button" data-mark={poiActive ? p.id : undefined} className="travel-poi" data-testid="travel-poi" aria-pressed={selPoi === p.id}
          title={`${p.name}${p.hidden && !p.found ? ' (hidden from players)' : ''}`} aria-label={`Point of interest: ${p.name}`}
          style={{ left: `${p.x}%`, top: `${p.y}%`, opacity: p.hidden && !p.found ? 0.55 : 1, pointerEvents: poiActive ? 'auto' : 'none', outline: selPoi === p.id ? '2px solid var(--accent)' : undefined }}
          onClick={(e) => { e.stopPropagation(); onPoi(p); }}>
          <span aria-hidden="true">{POI_GLYPH[p.kind] ?? '•'}</span><span className="travel-poi-name">{p.name}</span>
        </button>
      ))}
      {routes.map((r) => {
        const at = midOf(r.points);
        const color = r.status === 'active' ? '#F5E6B8' : '#D9B26A';
        return (
          <button key={`lbl${r.id}`} type="button" className={`travel-label${selRoute === r.id ? ' on' : ''}`} data-testid="travel-label" data-mark={poiActive ? r.id : undefined}
            style={{ left: `${at.x}%`, top: `${at.y}%`, borderColor: color, pointerEvents: poiActive ? 'auto' : 'none' }} onClick={(e) => { e.stopPropagation(); onRoute(r); }}
            aria-label={`${r.name || r.toLabel || 'Route'}: ${r.status === 'proposed' ? `${r.votes.yes} yes, ${r.votes.no} no` : r.status === 'chosen' ? 'planned' : 'travelling'}, ${r.comments.length} comments`}>
            {r.status === 'active'
              ? <><span aria-hidden="true">🛡</span> {r.toLabel || r.name || 'Route'}{r.left != null ? ` · ${fmtDays(r.left)}` : ''}</>
              : r.status === 'chosen'
              ? <><span aria-hidden="true">📌</span> {planName(data, r) ?? r.toLabel ?? 'Planned'}{r.left != null ? ` · ${fmtDays(r.left)}` : ''}</>
              : <>{r.proposedBy && <b>{r.proposedBy}</b>} {r.toLabel && <span>→ {r.toLabel}</span>} <span>👍{r.votes.yes}</span> <span>👎{r.votes.no}</span>{r.votes.needed != null && <span className="faint">/{r.votes.needed}</span>}</>}
            {r.comments.length > 0 && <span title={r.comments[r.comments.length - 1].text}> 💬{r.comments.length}</span>}
          </button>
        );
      })}
      {others.filter((o) => o.mapId === mapId && o.x != null && o.y != null).map((o) => (
        <span key={`c${o.id}`} className="travel-cursor" data-testid="travel-cursor" style={{ left: `${o.x}%`, top: `${o.y}%`, color: personColor(o.id) }}>
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M1 1 L14 7 L8 9 L6 15 Z" fill="currentColor" stroke="#12161F" strokeWidth="1.2" /></svg>
          <span className="travel-cursor-name" style={{ background: personColor(o.id) }}>{o.name}{o.draft.length > 1 ? ' ✎' : ''}</span>
        </span>
      ))}
      {w.mapId === mapId && w.x != null && w.y != null && (
        <span className={`travel-party${onPartyDrop ? ' drag' : ''}${drag ? ' dragging' : ''}`} data-testid="travel-party" style={{ left: `${(drag ?? slid ?? w).x}%`, top: `${(drag ?? slid ?? w).y}%` }}
          title={onPartyDrop ? 'Drag to move the party marker' : w.placeLabel ?? (w.route ? `On the road to ${w.route.toLabel || w.route.name}` : 'The party')}
          onPointerDown={onPartyDrop ? (e) => { e.stopPropagation(); e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); setDrag({ x: w.x!, y: w.y! }); } : undefined}
          onPointerMove={onPartyDrop ? (e) => {
            if (!drag) return;
            const r = e.currentTarget.parentElement!.getBoundingClientRect();
            setDrag({ x: Math.min(100, Math.max(0, ((e.clientX - r.left) / r.width) * 100)), y: Math.min(100, Math.max(0, ((e.clientY - r.top) / r.height) * 100)) });
          } : undefined}
          onPointerUp={onPartyDrop ? (e) => { e.stopPropagation(); if (drag && (Math.abs(drag.x - w.x!) > 0.2 || Math.abs(drag.y - w.y!) > 0.2)) onPartyDrop({ x: Math.round(drag.x * 100) / 100, y: Math.round(drag.y * 100) / 100 }); setDrag(null); } : undefined}
          onClick={onPartyDrop ? (e) => e.stopPropagation() : undefined}>
          <span aria-hidden="true">🛡</span><span className="sr-only">The party is here</span>
        </span>
      )}
    </>
  );
}

export const TRAVEL_CSS = `
.travel-poi { position: absolute; transform: translate(-50%, -50%); display: inline-flex; align-items: center; gap: 4px; padding: 2px 7px 2px 4px; border-radius: 999px; background: rgba(18,22,31,.85); border: 1px solid rgba(217,178,106,.6); color: #F5E6B8; font-size: 12px; cursor: pointer; z-index: 2; white-space: nowrap; }
.travel-poi-name { max-width: 14ch; overflow: hidden; text-overflow: ellipsis; }
.travel-party.drag { pointer-events: auto; cursor: grab; touch-action: none; }
.travel-party.dragging { cursor: grabbing; animation: none; transform: translate(-50%, -60%) scale(1.15); }
.travel-party { position: absolute; transform: translate(-50%, -60%); font-size: 26px; filter: drop-shadow(0 2px 3px rgba(0,0,0,.7)); pointer-events: none; z-index: 4; animation: travel-bob 2.4s ease-in-out infinite; }
.travel-label { position: absolute; transform: translate(-50%, -135%); display: inline-flex; gap: 5px; align-items: center; padding: 2px 8px; border-radius: 8px; background: rgba(18,22,31,.88); border: 1px solid; color: #F5E6B8; font-size: 12px; white-space: nowrap; cursor: pointer; z-index: 3; }
.travel-label.on { box-shadow: 0 0 0 2px var(--accent); }
.travel-label b { font-weight: 600; }
.travel-cursor { position: absolute; pointer-events: none; z-index: 5; transition: left .25s linear, top .25s linear; }
.travel-cursor svg { display: block; filter: drop-shadow(0 1px 2px rgba(0,0,0,.6)); }
.travel-cursor-name { position: absolute; left: 14px; top: 12px; padding: 1px 6px; border-radius: 6px; color: #12161F; font-size: 11px; font-weight: 600; white-space: nowrap; }
@media (prefers-reduced-motion: reduce) { .travel-cursor { transition: none; } }
@keyframes travel-bob { 50% { transform: translate(-50%, -72%); } }
@media (prefers-reduced-motion: reduce) { .travel-party { animation: none; } }
.travel-legs { display: grid; gap: 4px; }
.travel-trigger { border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; margin: 0; }
.travel-trigger legend { padding: 0 4px; }
.travel-sub { padding: 10px 0; border-top: 1px solid var(--line); }
.travel-sub h3 { font-size: 15px; }
.travel-leg { display: grid; grid-template-columns: 1fr auto; gap: 10px; align-items: center; font-size: 13px; }
.travel-leg > span:first-child { display: inline-flex; gap: 6px; align-items: center; }
.travel-chip { display: inline-block; width: 10px; height: 10px; border-radius: 3px; margin-right: 6px; vertical-align: middle; }
`;

/** Everything travel adds to the Map page, as pieces MapBoard places: the layer, the click handler and the side panel. */
export function useTravelOnMap({ mapId, picKey, aspect, tool, onDone }: { mapId: string; picKey: string; aspect: number; tool: string; onDone: () => void }) {
  const { w, isGM } = useWorld();
  const travel = useTravel();
  const data = travel.data;
  const act = useAction();
  const [draft, setDraft] = useState<Pt[]>([]);
  const [legs, setLegs] = useState<Terrain[]>([]);
  const [terrain, setTerrain] = useState<Terrain>('road');
  const [drawn, setDrawn] = useState(false);
  const [pending, setPending] = useState<{ kind: 'poi' | 'party'; at: Pt } | null>(null);
  const [selRoute, setSelRoute] = useState<string | null>(null);
  const [selPoi, setSelPoi] = useState<string | null>(null);
  useEffect(() => { setDraft([]); setLegs([]); setDrawn(false); setPending(null); }, [tool, mapId]);
  // "Propose a route" on a plan opens the map with ?plan=<id>: new routes go to that plan.
  const planPick = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('plan');

  // Live: everyone else's pointer and drawing while they use the Travel tool (gone after 8 s of quiet).
  const { on } = useWorld();
  const [others, setOthers] = useState<Record<string, Presence>>({});
  useEffect(() => on(['travel-presence'], (e) => {
    const p = e.data as Presence;
    if (!p?.id) return;
    setOthers((o) => { const n = { ...o }; if (p.gone) delete n[p.id]; else n[p.id] = { ...p, seen: Date.now() }; return n; });
  }), [on]);
  useEffect(() => {
    const t = setInterval(() => setOthers((o) => { const cut = Date.now() - 8000; const keep = Object.values(o).filter((p) => p.seen > cut); return keep.length === Object.keys(o).length ? o : Object.fromEntries(keep.map((p) => [p.id, p])); }), 2000);
    return () => clearInterval(t);
  }, []);
  // Sending: at most every 0.6 s, only with the Travel tool; the GM's own only when they choose to share it.
  const [share, setShare] = useState(false);
  const sendAt = useRef(0);
  const last = useRef<{ x: number; y: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const live = tool === 'travel' && (!isGM || share);
  const send = (gone = false) => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    const go = () => { sendAt.current = Date.now(); void w.call('POST', '/travel/presence', gone ? { mapId, gone: true } : { mapId, ...(last.current ?? {}), draft: draftRef.current, legs: legsRef.current, share }).catch(() => {}); };
    const wait = 600 - (Date.now() - sendAt.current);
    if (gone || wait <= 0) go(); else timer.current = setTimeout(go, wait);
  };
  const draftRef = useRef<Pt[]>([]); draftRef.current = draft;
  const legsRef = useRef<Terrain[]>([]); legsRef.current = legs;
  const wasLive = useRef(false);
  useEffect(() => {
    if (live) { wasLive.current = true; send(); }
    else if (wasLive.current) { wasLive.current = false; send(true); }
  }, [live, draft.length, legs.join(','), mapId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { if (wasLive.current) void w.call('POST', '/travel/presence', { mapId, gone: true }).catch(() => {}); }, [w, mapId]);
  const move = (p: Pt) => { if (!live) return; last.current = { x: Math.round(p.x * 100) / 100, y: Math.round(p.y * 100) / 100 }; send(); };
  const canPropose = isGM || !!data?.settings.playersPropose;
  const allowed: Record<TravelTool, boolean> = { travel: !!data?.on && canPropose, poi: isGM, party: isGM };

  const click = (p: Pt): boolean => {
    if (tool === 'travel') {
      if (drawn) return true;
      setDraft((d) => {
        const last = d[d.length - 1];
        if (last && Math.abs(last.x - p.x) < 0.3 && Math.abs(last.y - p.y) < 0.3) return d; // a double-click's second click
        if (d.length) setLegs((l) => [...l, terrain]);
        return [...d, p];
      });
      return true;
    }
    if (tool === 'poi' || tool === 'party') { setPending({ kind: tool, at: p }); return true; }
    return false;
  };
  const finish = () => { if (tool === 'travel' && draft.length >= 2) setDrawn(true); };
  const cancel = () => { setDraft([]); setLegs([]); setDrawn(false); setPending(null); };

  const route = data?.routes.find((r) => r.id === selRoute) ?? null;
  const poi = data?.pois.find((p) => p.id === selPoi) ?? null;

  const layer = (
    <TravelLayer data={data} mapId={mapId} aspect={aspect} draft={draft} draftLegs={legs} selRoute={selRoute} selPoi={selPoi} others={Object.values(others)}
      poiActive={tool === 'select'} onRoute={(r) => { setSelPoi(null); setSelRoute(r.id); }} onPoi={(p) => { setSelRoute(null); setSelPoi(p.id); }}
      onPartyDrop={isGM && tool === 'select' ? (p) => void act.run(async () => { await w.call('PUT', '/travel/where', { mapId, x: p.x, y: p.y, keepPlace: true, log: false }); await travel.reload(); }) : undefined} />
  );

  let panel: ReactNode = null;
  if (tool === 'travel' && data) {
    const unit = data.settings.unit;
    panel = (
      <section className="card gold" aria-label="Plan a route" data-testid="travel-draw">
        <h3>Plan a route</h3>
        <Field label="Terrain of the next leg">
          <select value={terrain} onChange={(e) => setTerrain(e.target.value as Terrain)} aria-label="Terrain of the next leg">
            {data.settings.terrains.map((t) => <option key={t.id} value={t.id}>{TERRAIN_GLYPH[t.id]} {t.label} (×{t.factor})</option>)}
          </select>
        </Field>
        {draft.length > 1 && (
          <div className="travel-legs">
            {legs.map((t, i) => (
              <div key={i} className="travel-leg">
                <select value={t} aria-label={`Leg ${i + 1} terrain`} onChange={(e) => setLegs(legs.map((x, j) => (j === i ? e.target.value as Terrain : x)))}>
                  {data.settings.terrains.map((o) => <option key={o.id} value={o.id}>{TERRAIN_GLYPH[o.id]} {o.label}</option>)}
                </select>
                <span className="tiny muted">{(widths(draft[i], draft[i + 1], aspect) * 100).toFixed(1)}% wide</span>
              </div>
            ))}
          </div>
        )}
        {isGM && <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} /> Players see my pointer and drawing</label>}
        {Object.values(others).filter((o) => o.mapId === mapId).length > 0 && <span className="tiny muted" data-testid="travel-others">Also planning: {Object.values(others).filter((o) => o.mapId === mapId).map((o) => o.name).join(', ')}</span>}
        <p className="tiny muted">{draft.length < 2 ? 'Click the map to start. Each click adds a bend: follow the road, go round the mountains, up or down the river.' : drawn ? 'Name it and say where it goes.' : 'Double-click or press Enter when you get there.'} Distance uses the map scale ({unit}).</p>
        {drawn ? (
          <RouteForm busy={act.busy} isGM={isGM} plans={data.plans.filter((p) => p.status !== 'done')} startPlan={planPick ?? data.where.plan?.id ?? ''} onCancel={cancel} onSave={(f) => void act.run(async () => {
            await w.call('POST', '/travel/routes', { ...f, mapId, pic: picKey, aspect, points: draft, legs: legs.map((t) => ({ terrain: t })) });
            cancel(); await travel.reload(); onDone();
          })} />
        ) : (
          <div className="row">
            <button type="button" className="btn small primary" disabled={draft.length < 2} onClick={finish}>Done drawing</button>
            <button type="button" className="btn small" disabled={!draft.length} onClick={() => { setDraft(draft.slice(0, -1)); setLegs(legs.slice(0, -1)); }}>Undo point</button>
            <button type="button" className="btn small ghost" disabled={!draft.length} onClick={cancel}>Clear</button>
          </div>
        )}
        <ErrorBox error={act.error} />
      </section>
    );
  } else if (pending?.kind === 'poi') {
    panel = <PoiForm key={`${pending.at.x},${pending.at.y}`} kinds={data?.settings.poiKinds ?? []} places={data?.settings.places ?? []} busy={act.busy} onCancel={cancel}
      onSave={(f) => void act.run(async () => { await w.call('POST', '/travel/pois', { ...f, mapId, x: pending.at.x, y: pending.at.y }); cancel(); await travel.reload(); })} error={act.error} />;
  } else if (pending?.kind === 'party') {
    panel = <PartyForm busy={act.busy} onCancel={cancel} error={act.error}
      onSave={(f) => void act.run(async () => { await w.call('PUT', '/travel/where', { ...f, mapId, x: pending.at.x, y: pending.at.y }); cancel(); await travel.reload(); })} />;
  } else if (tool === 'party' && isGM && data) {
    panel = <LkPanel data={data} mapId={mapId} picKey={picKey} reload={() => void travel.reload()} />;
  } else if (route) {
    panel = <RouteCard r={route} onClose={() => setSelRoute(null)} reload={() => void travel.reload()} />;
  } else if (poi) {
    panel = <PoiCard p={poi} onClose={() => setSelPoi(null)} reload={() => void travel.reload()} />;
  }
  return { data, allowed, click, finish, cancel, layer, panel, move, drawing: tool === 'travel' && draft.length > 0 && !drawn };
}

/** GM, Party tool: the party's pin on the LegendKeeper map this picture came from, kept in step both ways. */
export function LkPanel({ data, mapId, picKey, reload }: { data: Overview; mapId: string; picKey: string; reload: () => void }) {
  const { w } = useWorld();
  const act = useAction();
  const [pinId, setPinId] = useState('');
  const l = data.legendKeeper ?? null;
  const here = l && l.mapId === mapId;
  const fromSource = picKey.startsWith('imp:');
  return (
    <section className="card stack tight" aria-label="The party on LegendKeeper" data-testid="travel-lk">
      <h3>🛡 The party on LegendKeeper</h3>
      {here ? <>
        <span className="small">A shield pin “The party” on the LegendKeeper map follows the marker here. When someone moves it there, Pull brings the marker back here (Travel also checks once a minute).</span>
        {l!.error && <span className="small" style={{ color: 'var(--red, #e88)' }}>Last try: {l!.error}</span>}
        <span className="tiny muted">{l!.pushedAt ? `Sent ${new Date(l!.pushedAt).toLocaleTimeString()}. ` : ''}{l!.pulledAt ? `Read ${new Date(l!.pulledAt).toLocaleTimeString()}.` : ''}</span>
        <div className="row">
          <button type="button" className="btn small primary" disabled={act.busy} onClick={() => void act.run(async () => { await w.call('POST', '/travel/lk/pull'); reload(); })}>Pull from LegendKeeper</button>
          <button type="button" className="btn small" disabled={act.busy} onClick={() => void act.run(async () => { await w.call('DELETE', '/travel/lk'); reload(); })}>Unlink</button>
        </div>
      </> : fromSource ? <>
        <span className="small">This map came from a source. If it is a LegendKeeper map (API key), Alexandria can keep a pin for the party there, moving it both ways.</span>
        {l && <span className="tiny muted">Linking here replaces the link on map “{l.mapId}”.</span>}
        <input className="input" aria-label="Use an existing pin (its id, optional)" maxLength={64} value={pinId} onChange={(e) => setPinId(e.target.value.trim())} placeholder="Existing pin id (optional; else a new one)" />
        <button type="button" className="btn small primary" disabled={act.busy} onClick={() => void act.run(async () => { await w.call('POST', '/travel/lk', { mapId, pic: picKey, featureId: pinId || undefined }); reload(); })}>Show the party on LegendKeeper</button>
      </> : <span className="small muted">Pick this map’s picture from a LegendKeeper source to mirror the party there.</span>}
      <ErrorBox error={act.error} />
    </section>
  );
}

function RouteForm({ busy, isGM, plans, startPlan, onSave, onCancel }: { busy: boolean; isGM: boolean; plans: Plan[]; startPlan: string; onSave: (f: Record<string, unknown>) => void; onCancel: () => void }) {
  const [planId, setPlan] = useState(plans.some((p) => p.id === startPlan) ? startPlan : '');
  const plan = plans.find((p) => p.id === planId) ?? null;
  const [name, setName] = useState('');
  const [toLabel, setTo] = useState('');
  const [toPageId, setPage] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [mode, setMode] = useState<'propose' | 'activate' | 'draft'>('propose');
  const modes = ([['propose', 'Put to the party'], ['activate', plan ? 'Make it the plan’s route' : 'Travel it now'], ['draft', 'Keep it to myself']] as const);
  return (
    <form className="stack tight" onSubmit={(e) => {
      e.preventDefault();
      onSave({ name, toLabel: toLabel || undefined, toPageId, note, planId: planId || undefined, ...(isGM ? { [plan ? 'choose' : 'activate']: mode === 'activate', visibility: mode === 'draft' ? 'gm' : 'party' } : {}) });
    }}>
      {plans.length > 0 && (
        <Field label="For which trip">
          <select value={planId} onChange={(e) => setPlan(e.target.value)} aria-label="For which trip" data-testid="route-plan">
            <option value="">No plan (a route on its own)</option>
            {plans.map((p) => <option key={p.id} value={p.id}>{p.status === 'active' ? '▶ ' : ''}{p.name}{p.fromLabel ? ` (from ${p.fromLabel})` : ''}</option>)}
          </select>
        </Field>
      )}
      <Field label="Name (optional)"><input maxLength={120} value={name} onChange={(e) => setName(e.target.value)} placeholder="The river road" /></Field>
      {!plan && <>
        <Field label="Going to"><input maxLength={120} value={toLabel} onChange={(e) => setTo(e.target.value)} placeholder="Greystone" /></Field>
        <PagePicker value={toPageId} onChange={setPage} label="Its page (optional)" help="Shops and Minerva use it to know where the party arrives" onPick={(p) => { if (!toLabel) setTo(p.title); }} />
      </>}
      {plan && <span className="small muted">Going to {plan.toLabel || 'the plan’s end'}. Once approved it becomes this plan’s route; nobody moves until the GM sets out.</span>}
      <Field label="Why this way (optional)"><input maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      {isGM && (
        <div className="row" role="radiogroup" aria-label="What to do with it">
          {modes.map(([v, l]) => (
            <button key={v} type="button" role="radio" aria-checked={mode === v} className={`btn small${mode === v ? ' on' : ''}`} onClick={() => setMode(v)}>{l}</button>
          ))}
        </div>
      )}
      <div className="row end">
        <button type="button" className="btn small" onClick={onCancel}>Cancel</button>
        <button type="submit" className="btn small primary" disabled={busy}>{isGM ? 'Save route' : 'Propose to the party'}</button>
      </div>
    </form>
  );
}

export function PoiForm({ kinds, places, busy, onSave, onCancel, error, start }: { kinds: string[]; places: { id: string; label: string }[]; busy: boolean; onSave: (f: Record<string, unknown>) => void; onCancel: () => void; error: string | null; start?: Partial<Poi> }) {
  const [f, setF] = useState({ name: start?.name ?? '', kind: start?.kind ?? 'landmark', note: start?.note ?? '', gmNote: start?.gmNote ?? '', effect: start?.effect ?? '', extraDays: start?.extraDays ?? 0, place: start?.place ?? '', hidden: start?.hidden ?? false, radius: start?.radius ?? 4, trigger: (start?.trigger ?? null) as Poi['trigger'] });
  const up = (p: Partial<typeof f>) => setF({ ...f, ...p });
  return (
    <form className="card gold stack tight" onSubmit={(e) => { e.preventDefault(); if (f.name.trim()) onSave({ ...f, place: f.place || null }); }} data-testid="poi-form">
      <h3>{start?.id ? 'Change point of interest' : 'New point of interest'}</h3>
      <Field label="Name"><input autoFocus maxLength={120} value={f.name} onChange={(e) => up({ name: e.target.value })} placeholder="Old watchtower" /></Field>
      <div className="row">
        <select aria-label="Kind" value={f.kind} onChange={(e) => up({ kind: e.target.value })}>{kinds.map((k) => <option key={k} value={k}>{POI_GLYPH[k] ?? '•'} {k}</option>)}</select>
        <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={f.hidden} onChange={(e) => up({ hidden: e.target.checked })} /> Hidden until found</label>
      </div>
      <Field label="What players see"><textarea rows={2} maxLength={1000} value={f.note} onChange={(e) => up({ note: e.target.value })} /></Field>
      <Field label="GM note (secret)"><textarea rows={2} maxLength={2000} value={f.gmNote} onChange={(e) => up({ gmNote: e.target.value })} /></Field>
      <Field label="What changes nearby" help="E.g. the ford is flooded, wolves hunt here, prices are doubled"><input maxLength={500} value={f.effect} onChange={(e) => up({ effect: e.target.value })} /></Field>
      <div className="row">
        <label className="row small" style={{ gap: 6 }}>Holds them up <input className="input" style={{ width: 64, minHeight: 30 }} type="number" min={0} max={30} step={0.25} value={f.extraDays} onChange={(e) => up({ extraDays: Number(e.target.value) || 0 })} /> days</label>
        <label className="row small" style={{ gap: 6 }} title="The zone around it (the dashed circle): coming this near counts, for delays and triggers">Reach <input className="input" style={{ width: 64, minHeight: 30 }} type="number" min={0.5} max={50} step={0.5} value={f.radius} onChange={(e) => up({ radius: Number(e.target.value) || 4 })} /> %</label>
      </div>
      <Field label="Story events that fit here">
        <select value={f.place} onChange={(e) => up({ place: e.target.value })}><option value="">Same as the terrain</option>{places.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select>
      </Field>
      <TriggerForm value={f.trigger ?? null} onChange={(t) => up({ trigger: t })} />
      <ErrorBox error={error} />
      <div className="row end">
        <button type="button" className="btn small" onClick={onCancel}>Cancel</button>
        <button type="submit" className="btn small primary" disabled={busy || !f.name.trim()}>Save</button>
      </div>
    </form>
  );
}

function PartyForm({ busy, onSave, onCancel, error }: { busy: boolean; onSave: (f: Record<string, unknown>) => void; onCancel: () => void; error: string | null }) {
  const [placeLabel, setLabel] = useState('');
  const [placePageId, setPage] = useState<string | null>(null);
  return (
    <form className="card gold stack tight" onSubmit={(e) => { e.preventDefault(); onSave({ placeLabel, placePageId }); }}>
      <h3>Put the party here</h3>
      <Field label="Place (optional)"><input autoFocus maxLength={120} value={placeLabel} onChange={(e) => setLabel(e.target.value)} placeholder="Leave empty for open country" /></Field>
      <PagePicker value={placePageId} onChange={setPage} label="Its page (optional)" help="Shops bound to this page open for the party" onPick={(p) => { if (!placeLabel) setLabel(p.title); }} />
      <p className="tiny muted">This leaves the route they were on, and goes in the travel log.</p>
      <ErrorBox error={error} />
      <div className="row end"><button type="button" className="btn small" onClick={onCancel}>Cancel</button><button type="submit" className="btn small primary" disabled={busy}>Move the party</button></div>
    </form>
  );
}

export function RouteCard({ r, onClose, reload, flat = false }: { r: Route; onClose?: () => void; reload: () => void; flat?: boolean }) {
  const { w, isGM, info } = useWorld();
  const act = useAction();
  const go = (fn: () => Promise<unknown>) => void act.run(async () => { await fn(); reload(); });
  const pct = r.days ? Math.min(100, Math.round((r.progress / r.days) * 100)) : 0;
  return (
    <section className={flat ? 'travel-sub stack tight' : 'card'} aria-label={`Route ${r.name || r.toLabel}`} data-testid="travel-route">
      <div className="card-head">
        <h3>{r.name || (r.toLabel ? `To ${r.toLabel}` : 'A route')}</h3>
        <span className={`chip${r.status === 'active' ? ' gold' : ''}`}>{r.status === 'active' ? 'Travelling' : r.status === 'chosen' ? (r.progress > 0 ? 'Paused' : 'The plan’s route') : r.status === 'proposed' ? (r.visibility === 'gm' ? 'GM draft' : 'Proposed') : r.status}</span>
      </div>
      <span className="small">{r.toLabel && <>To <b>{r.toPage ? <Link to={`/w/${info.slug}/${isGM ? 'gm/' : ''}library?page=${encodeURIComponent(r.toPage.id)}`}>{r.toLabel}</Link> : r.toLabel}</b> · </>}{r.distText} · {r.daysText}{r.delay > 0 ? ` (+${fmtDays(r.delay)} held up)` : ''}</span>
      {!r.scaled && r.dist == null && <span className="tiny muted">No distance yet: {isGM ? 'set the map scale with the Ruler.' : 'the GM sets the map scale.'}</span>}
      <div className="travel-legs">
        {r.legs.map((l, i) => (
          <div key={i} className="travel-leg"><span><span className="travel-chip" style={{ background: TERRAIN_COLOR[l.terrain] }} />{TERRAIN_GLYPH[l.terrain]} {l.label}</span><span className="tiny muted">{fmtDist(l.dist, r.unit)} · {fmtDays(l.days)}</span></div>
        ))}
      </div>
      {(r.status === 'active' || (r.status === 'chosen' && r.progress > 0)) && r.days != null && <div className="small" aria-label="Progress">Day {Math.floor(r.progress) + 1}. {pct}% of the way{r.left != null ? `, about ${fmtDays(r.left)} left` : ''}.</div>}
      {r.note && <p className="small muted">{r.note}</p>}
      <RouteComments r={r} reload={reload} />
      {r.status === 'proposed' && r.visibility === 'party' && (
        <span className="small">Votes: {r.votes.yes} yes, {r.votes.no} no{r.votes.needed != null ? ` (${r.votes.needed} of ${r.votes.players} needed)` : ' (the GM decides)'}{r.proposedBy ? ` · proposed by ${r.proposedBy}` : ''}</span>
      )}
      <div className="row">
        {!isGM && r.status === 'proposed' && <>
          <button type="button" className={`btn small${r.votes.mine === 1 ? ' on' : ''}`} disabled={act.busy} onClick={() => go(() => w.call('POST', `/travel/routes/${r.id}/vote`, { yes: true }))}>👍 Go this way</button>
          <button type="button" className={`btn small${r.votes.mine === 0 ? ' on' : ''}`} disabled={act.busy} onClick={() => go(() => w.call('POST', `/travel/routes/${r.id}/vote`, { yes: false }))}>👎 Not this way</button>
        </>}
        {isGM && r.status === 'proposed' && <button type="button" className="btn small primary" disabled={act.busy} onClick={() => go(() => w.call('POST', `/travel/routes/${r.id}/approve`))}>{r.planId ? 'Choose for this trip' : 'Travel this route'}</button>}
        {isGM && r.status === 'chosen' && <button type="button" className="btn small primary" disabled={act.busy} onClick={() => go(() => w.call('POST', `/travel/routes/${r.id}/approve`, { go: true }))}>{r.progress > 0 ? 'Back on the road' : 'Set out now'}</button>}
        {!r.planId && (isGM || (r.mine && r.status === 'proposed')) && ['proposed', 'chosen', 'active'].includes(r.status) && <button type="button" className="btn small" disabled={act.busy} title="Walk it the other way (river upstream becomes downstream)" onClick={() => go(() => w.call('POST', `/travel/routes/${r.id}/reverse`))}>⇄ Swap direction</button>}
        {isGM && !flat && r.status === 'active' && <button type="button" className="btn small primary" disabled={act.busy || r.days == null} data-testid="travel-day" onClick={() => go(() => w.call('POST', '/travel/day', {}))}>Travel a day</button>}
        {isGM && (r.status === 'proposed' || r.status === 'active' || r.status === 'chosen') && <button type="button" className="btn small" disabled={act.busy} onClick={() => go(() => w.call('POST', `/travel/routes/${r.id}/reject`))}>{r.status === 'active' ? 'Stop' : 'Turn down'}</button>}
        {(isGM || (r.mine && r.status === 'proposed')) && <button type="button" className="btn small danger" disabled={act.busy} onClick={() => go(async () => { await w.call('DELETE', `/travel/routes/${r.id}`); onClose?.(); })}>Delete</button>}
        {onClose && <button type="button" className="btn small ghost" onClick={onClose}>Close</button>}
      </div>
      <ErrorBox error={act.error} />
    </section>
  );
}

export function PoiCard({ p, onClose, reload }: { p: Poi; onClose?: () => void; reload: () => void }) {
  const { w, isGM, info } = useWorld();
  const act = useAction();
  const [edit, setEdit] = useState(false);
  const travel = useTravel();
  const go = (fn: () => Promise<unknown>) => void act.run(async () => { await fn(); reload(); });
  if (edit) return <PoiForm start={p} kinds={travel.data?.settings.poiKinds ?? []} places={travel.data?.settings.places ?? []} busy={act.busy} error={act.error} onCancel={() => setEdit(false)}
    onSave={(f) => go(async () => { await w.call('PATCH', `/travel/pois/${p.id}`, f); setEdit(false); })} />;
  return (
    <section className="card" aria-label={`Point of interest ${p.name}`}>
      <div className="card-head"><h3>{POI_GLYPH[p.kind] ?? '•'} {p.name}</h3>{isGM && p.hidden && <span className="chip red">{p.found ? 'Found' : 'Hidden'}</span>}</div>
      {p.note && <p className="small">{p.note}</p>}
      {isGM && p.gmNote && <p className="small muted"><b>GM:</b> {p.gmNote}</p>}
      {isGM && p.effect && <p className="small"><b>Nearby:</b> {p.effect}{p.extraDays ? ` (holds them up ${fmtDays(p.extraDays)})` : ''}</p>}
      {p.page && <Link className="small" to={`/w/${info.slug}/${isGM ? 'gm/' : ''}library?page=${encodeURIComponent(p.page.id)}`}>Open {p.page.title}</Link>}
      {isGM && p.triggerText && <p className="small" data-testid="poi-trigger">⚡ <b>When they come near:</b> {p.triggerText}{p.firedAt && p.trigger?.once ? ' (done)' : ''}</p>}
      {isGM && (
        <div className="row">
          {p.trigger && <button type="button" className="btn small" disabled={act.busy} title="Send it now, wherever the party is" onClick={() => go(() => w.call('POST', `/travel/pois/${p.id}/fire`))}>⚡ Run now</button>}
          {p.trigger?.once && p.firedAt && <button type="button" className="btn small" disabled={act.busy} title="Let it go off again next time they come near" onClick={() => go(() => w.call('PATCH', `/travel/pois/${p.id}`, { rearm: true }))}>Arm again</button>}
          {p.hidden && !p.found && <button type="button" className="btn small primary" disabled={act.busy} onClick={() => go(() => w.call('POST', `/travel/pois/${p.id}/reveal`))}>The party found it</button>}
          {hasFeature('encounters') && (p.templateId || p.place) && <button type="button" className="btn small" disabled={act.busy} onClick={() => go(() => w.call('POST', '/encounters', { accountIds: 'party', ...(p.templateId ? { templateId: p.templateId } : { place: p.place }) }))}>Run a story event here</button>}
          <button type="button" className="btn small" onClick={() => setEdit(true)}>Edit</button>
          <button type="button" className="btn small danger" disabled={act.busy} onClick={() => go(async () => { await w.call('DELETE', `/travel/pois/${p.id}`); onClose?.(); })}>Delete</button>
        </div>
      )}
      {onClose && <button type="button" className="btn small ghost" onClick={onClose}>Close</button>}
      <ErrorBox error={act.error} />
    </section>
  );
}

/** The talk under a route: short comments from anyone who can see it; your own can be taken back. */
function RouteComments({ r, reload }: { r: Route; reload: () => void }) {
  const { w, isGM } = useWorld();
  const act = useAction();
  const [text, setText] = useState('');
  return (
    <div className="stack tight" data-testid="travel-comments">
      {r.comments.map((c) => (
        <div key={c.id} className="row between small" style={{ gap: 6 }}>
          <span><b>{c.by}:</b> {c.text}</span>
          {(c.mine || isGM) && <button type="button" className="btn small ghost" aria-label={`Take back: ${c.text}`} disabled={act.busy} onClick={() => void act.run(async () => { await w.call('DELETE', `/travel/routes/${r.id}/comments/${c.id}`); reload(); })}>×</button>}
        </div>
      ))}
      {(r.status === 'proposed' || r.status === 'active') && (
        <form className="row" onSubmit={(e) => { e.preventDefault(); if (text.trim()) void act.run(async () => { await w.call('POST', `/travel/routes/${r.id}/comments`, { text }); setText(''); reload(); }); }}>
          <input className="input grow" style={{ minHeight: 30 }} maxLength={300} value={text} onChange={(e) => setText(e.target.value)} aria-label="Comment on this route" placeholder={r.status === 'proposed' ? 'Why this way, or why not…' : 'A note on the road…'} />
          <button type="submit" className="btn small" disabled={act.busy || !text.trim()}>Say</button>
        </form>
      )}
      <ErrorBox error={act.error} />
    </div>
  );
}
