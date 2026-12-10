// Travel on the Map page: the party's marker, routes coloured by terrain (active solid, proposals dashed), points of
// interest, and three map tools: Travel (draw a route leg by leg, picking the terrain of each), POI (GM: drop a point of
// interest) and Party (GM: put the party here). MapBoard calls useTravelOnMap and places what it returns.
import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useWorld } from '../../lib/world.tsx';
import { ErrorBox, Field, useAction } from '../../ui/index.tsx';
import { PagePicker } from '../itemcards/PagePicker.tsx';
import { POI_GLYPH, TERRAIN_COLOR, TERRAIN_GLYPH, fmtDays, fmtDist, useTravel, type Overview, type Poi, type Pt, type Route, type Terrain } from './api.ts';

export type TravelTool = 'travel' | 'poi' | 'party';
export const TRAVEL_TOOLS: [TravelTool, string, string][] = [['travel', '🧭', 'Travel'], ['poi', '✦', 'POI'], ['party', '🛡', 'Party']];
export const TRAVEL_HINT: Record<TravelTool, string> = {
  travel: 'Click point by point along the way you would go; pick the terrain before each leg. Double-click or Enter to finish.',
  poi: 'Click the map to add a point of interest.',
  party: 'Click the map to put the party there.',
};

/** Length of a leg in picture widths (the ruler's way). */
const widths = (a: Pt, b: Pt, aspect: number) => Math.hypot((b.x - a.x) / 100, (b.y - a.y) / 100 / aspect);

export function TravelLayer({ data, mapId, aspect, draft, draftLegs, selRoute, selPoi, onRoute, onPoi, poiActive }: {
  data: Overview | null; mapId: string; aspect: number; draft: Pt[]; draftLegs: Terrain[]; selRoute: string | null; selPoi: string | null;
  onRoute: (r: Route) => void; onPoi: (p: Poi) => void; poiActive: boolean;
}) {
  if (!data?.on) return null;
  const routes = data.routes.filter((r) => r.mapId === mapId && (r.status === 'active' || r.status === 'proposed'));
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
                  strokeDasharray={r.status === 'proposed' ? '7 5' : undefined} strokeLinecap="round" vectorEffect="non-scaling-stroke" opacity={r.visibility === 'gm' ? 0.6 : 0.95} />
              </g>
            ))}
            <circle cx={r.points[r.points.length - 1].x} cy={r.points[r.points.length - 1].y} r={0.8} fill={r.status === 'active' ? '#F5E6B8' : '#D9B26A'} />
          </g>
        ))}
        {draft.length > 0 && draft.slice(1).map((b, i) => <line key={i} {...line(draft[i], b)} stroke={TERRAIN_COLOR[draftLegs[i] ?? 'road']} strokeWidth={4} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />)}
        {draft.map((p, i) => <circle key={`d${i}`} cx={p.x} cy={p.y} r={0.6} fill="#F5E6B8" />)}
      </svg>
      {pois.map((p) => (
        <button key={p.id} type="button" data-mark={poiActive ? p.id : undefined} className="travel-poi" data-testid="travel-poi" aria-pressed={selPoi === p.id}
          title={`${p.name}${p.hidden && !p.found ? ' (hidden from players)' : ''}`} aria-label={`Point of interest: ${p.name}`}
          style={{ left: `${p.x}%`, top: `${p.y}%`, opacity: p.hidden && !p.found ? 0.55 : 1, pointerEvents: poiActive ? 'auto' : 'none', outline: selPoi === p.id ? '2px solid var(--accent)' : undefined }}
          onClick={(e) => { e.stopPropagation(); onPoi(p); }}>
          <span aria-hidden="true">{POI_GLYPH[p.kind] ?? '•'}</span><span className="travel-poi-name">{p.name}</span>
        </button>
      ))}
      {w.mapId === mapId && w.x != null && w.y != null && (
        <span className="travel-party" data-testid="travel-party" style={{ left: `${w.x}%`, top: `${w.y}%` }} title={w.placeLabel ?? (w.route ? `On the road to ${w.route.toLabel || w.route.name}` : 'The party')}>
          <span aria-hidden="true">🛡</span><span className="sr-only">The party is here</span>
        </span>
      )}
    </>
  );
}

export const TRAVEL_CSS = `
.travel-poi { position: absolute; transform: translate(-50%, -50%); display: inline-flex; align-items: center; gap: 4px; padding: 2px 7px 2px 4px; border-radius: 999px; background: rgba(18,22,31,.85); border: 1px solid rgba(217,178,106,.6); color: #F5E6B8; font-size: 12px; cursor: pointer; z-index: 2; white-space: nowrap; }
.travel-poi-name { max-width: 14ch; overflow: hidden; text-overflow: ellipsis; }
.travel-party { position: absolute; transform: translate(-50%, -60%); font-size: 26px; filter: drop-shadow(0 2px 3px rgba(0,0,0,.7)); pointer-events: none; z-index: 4; animation: travel-bob 2.4s ease-in-out infinite; }
@keyframes travel-bob { 50% { transform: translate(-50%, -72%); } }
@media (prefers-reduced-motion: reduce) { .travel-party { animation: none; } }
.travel-legs { display: grid; gap: 4px; }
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
  const canPropose = isGM || !!data?.settings.playersPropose;
  const allowed: Record<TravelTool, boolean> = { travel: !!data?.on && canPropose, poi: isGM, party: isGM };

  const click = (p: Pt): boolean => {
    if (tool === 'travel') {
      if (drawn) return true;
      setDraft((d) => { if (d.length) setLegs((l) => [...l, terrain]); return [...d, p]; });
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
    <TravelLayer data={data} mapId={mapId} aspect={aspect} draft={draft} draftLegs={legs} selRoute={selRoute} selPoi={selPoi}
      poiActive={tool === 'select'} onRoute={(r) => { setSelPoi(null); setSelRoute(r.id); }} onPoi={(p) => { setSelRoute(null); setSelPoi(p.id); }} />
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
        <p className="tiny muted">{draft.length < 2 ? 'Click the map to start. Each click adds a bend: follow the road, go round the mountains, up or down the river.' : drawn ? 'Name it and say where it goes.' : 'Double-click or press Enter when you get there.'} Distance uses the map scale ({unit}).</p>
        {drawn ? (
          <RouteForm busy={act.busy} isGM={isGM} onCancel={cancel} onSave={(f) => void act.run(async () => {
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
  } else if (route) {
    panel = <RouteCard r={route} onClose={() => setSelRoute(null)} reload={() => void travel.reload()} />;
  } else if (poi) {
    panel = <PoiCard p={poi} onClose={() => setSelPoi(null)} reload={() => void travel.reload()} />;
  }
  return { data, allowed, click, finish, cancel, layer, panel, drawing: tool === 'travel' && draft.length > 0 && !drawn };
}

function RouteForm({ busy, isGM, onSave, onCancel }: { busy: boolean; isGM: boolean; onSave: (f: Record<string, unknown>) => void; onCancel: () => void }) {
  const [name, setName] = useState('');
  const [toLabel, setTo] = useState('');
  const [toPageId, setPage] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [mode, setMode] = useState<'propose' | 'activate' | 'draft'>('propose');
  return (
    <form className="stack tight" onSubmit={(e) => { e.preventDefault(); onSave({ name, toLabel, toPageId, note, ...(isGM ? { activate: mode === 'activate', visibility: mode === 'draft' ? 'gm' : 'party' } : {}) }); }}>
      <Field label="Name (optional)"><input maxLength={120} value={name} onChange={(e) => setName(e.target.value)} placeholder="The river road" /></Field>
      <Field label="Going to"><input maxLength={120} value={toLabel} onChange={(e) => setTo(e.target.value)} placeholder="Greystone" /></Field>
      <PagePicker value={toPageId} onChange={setPage} label="Its page (optional)" help="Shops and Minerva use it to know where the party arrives" onPick={(p) => { if (!toLabel) setTo(p.title); }} />
      <Field label="Why this way (optional)"><input maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      {isGM && (
        <div className="row" role="radiogroup" aria-label="What to do with it">
          {([['propose', 'Put to the party'], ['activate', 'Travel it now'], ['draft', 'Keep it to myself']] as const).map(([v, l]) => (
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
  const [f, setF] = useState({ name: start?.name ?? '', kind: start?.kind ?? 'landmark', note: start?.note ?? '', gmNote: start?.gmNote ?? '', effect: start?.effect ?? '', extraDays: start?.extraDays ?? 0, place: start?.place ?? '', hidden: start?.hidden ?? false, radius: start?.radius ?? 4 });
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
        <label className="row small" style={{ gap: 6 }}>Reach <input className="input" style={{ width: 64, minHeight: 30 }} type="number" min={0.5} max={50} step={0.5} value={f.radius} onChange={(e) => up({ radius: Number(e.target.value) || 4 })} /> %</label>
      </div>
      <Field label="Story events that fit here">
        <select value={f.place} onChange={(e) => up({ place: e.target.value })}><option value="">Same as the terrain</option>{places.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select>
      </Field>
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

export function RouteCard({ r, onClose, reload }: { r: Route; onClose?: () => void; reload: () => void }) {
  const { w, isGM, info } = useWorld();
  const act = useAction();
  const go = (fn: () => Promise<unknown>) => void act.run(async () => { await fn(); reload(); });
  const pct = r.days ? Math.min(100, Math.round((r.progress / r.days) * 100)) : 0;
  return (
    <section className="card" aria-label={`Route ${r.name || r.toLabel}`} data-testid="travel-route">
      <div className="card-head">
        <h3>{r.name || (r.toLabel ? `To ${r.toLabel}` : 'A route')}</h3>
        <span className={`chip${r.status === 'active' ? ' gold' : ''}`}>{r.status === 'active' ? 'Travelling' : r.status === 'proposed' ? (r.visibility === 'gm' ? 'GM draft' : 'Proposed') : r.status}</span>
      </div>
      <span className="small">{r.toLabel && <>To <b>{r.toPage ? <Link to={`/w/${info.slug}/${isGM ? 'gm/' : ''}library?page=${encodeURIComponent(r.toPage.id)}`}>{r.toLabel}</Link> : r.toLabel}</b> · </>}{r.distText} · {r.daysText}{r.delay > 0 ? ` (+${fmtDays(r.delay)} held up)` : ''}</span>
      {!r.scaled && r.dist == null && <span className="tiny muted">No distance yet: {isGM ? 'set the map scale with the Ruler.' : 'the GM sets the map scale.'}</span>}
      <div className="travel-legs">
        {r.legs.map((l, i) => (
          <div key={i} className="travel-leg"><span><span className="travel-chip" style={{ background: TERRAIN_COLOR[l.terrain] }} />{TERRAIN_GLYPH[l.terrain]} {l.label}</span><span className="tiny muted">{fmtDist(l.dist, r.unit)} · {fmtDays(l.days)}</span></div>
        ))}
      </div>
      {r.status === 'active' && r.days != null && <div className="small" aria-label="Progress">Day {Math.floor(r.progress) + 1}. {pct}% of the way{r.left != null ? `, about ${fmtDays(r.left)} left` : ''}.</div>}
      {r.note && <p className="small muted">{r.note}</p>}
      {r.status === 'proposed' && r.visibility === 'party' && (
        <span className="small">Votes: {r.votes.yes} yes, {r.votes.no} no{r.votes.needed != null ? ` (${r.votes.needed} of ${r.votes.players} needed)` : ' (the GM decides)'}{r.proposedBy ? ` · proposed by ${r.proposedBy}` : ''}</span>
      )}
      <div className="row">
        {!isGM && r.status === 'proposed' && <>
          <button type="button" className={`btn small${r.votes.mine === 1 ? ' on' : ''}`} disabled={act.busy} onClick={() => go(() => w.call('POST', `/travel/routes/${r.id}/vote`, { yes: true }))}>👍 Go this way</button>
          <button type="button" className={`btn small${r.votes.mine === 0 ? ' on' : ''}`} disabled={act.busy} onClick={() => go(() => w.call('POST', `/travel/routes/${r.id}/vote`, { yes: false }))}>👎 Not this way</button>
        </>}
        {isGM && r.status === 'proposed' && <button type="button" className="btn small primary" disabled={act.busy} onClick={() => go(() => w.call('POST', `/travel/routes/${r.id}/approve`))}>Travel this route</button>}
        {isGM && r.status === 'active' && <button type="button" className="btn small primary" disabled={act.busy || r.days == null} data-testid="travel-day" onClick={() => go(() => w.call('POST', '/travel/day', {}))}>Travel a day</button>}
        {isGM && (r.status === 'proposed' || r.status === 'active') && <button type="button" className="btn small" disabled={act.busy} onClick={() => go(() => w.call('POST', `/travel/routes/${r.id}/reject`))}>{r.status === 'active' ? 'Stop' : 'Turn down'}</button>}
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
      {isGM && (
        <div className="row">
          {p.hidden && !p.found && <button type="button" className="btn small primary" disabled={act.busy} onClick={() => go(() => w.call('POST', `/travel/pois/${p.id}/reveal`))}>The party found it</button>}
          {(p.templateId || p.place) && <button type="button" className="btn small" disabled={act.busy} onClick={() => go(() => w.call('POST', '/encounters', { accountIds: 'party', ...(p.templateId ? { templateId: p.templateId } : { place: p.place }) }))}>Run a story event here</button>}
          <button type="button" className="btn small" onClick={() => setEdit(true)}>Edit</button>
          <button type="button" className="btn small danger" disabled={act.busy} onClick={() => go(async () => { await w.call('DELETE', `/travel/pois/${p.id}`); onClose?.(); })}>Delete</button>
        </div>
      )}
      {onClose && <button type="button" className="btn small ghost" onClick={onClose}>Close</button>}
      <ErrorBox error={act.error} />
    </section>
  );
}
