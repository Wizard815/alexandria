// The map, for players and the GM: pins, sticky notes, routes with arrows,
// numbered stops and icons, drawn over an optional map image.
// Players' tools follow World settings; the GM can hide or erase any mark.
// Coordinates are 0–100 on both axes, so marks stay put at any size.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { useWorld, useLoad } from '../../lib/world.tsx';
import { when } from '../../lib/format.ts';
import { PageHead, ErrorBox, Field, VisChip, useAction, useToast } from '../../ui/index.tsx';
import { ICONS, MarkLayer, RouteLayer, type Mark, type Pt } from '../player/mapParts.tsx';
import { MAP_CSS, Ruler, SourcePins, distanceText, lengthOf, type Scale, type SourcePin } from './mapExtras.tsx';
import { Link, useSearchParams } from 'react-router-dom';
import { PinButton } from '../../features/clueboard/index.tsx';
import { NO_DOCK } from '../../ui/Dock.tsx';
import { FogCanvas, FogDraw, FogToolbar, pictureStyle, useFog, useFogEditor, useTableDisplay } from '../../features/screens/fog.tsx';
import { rememberMapIds } from '../../lib/mapTabs.ts';
import { GRID_KINDS, GridLayer, GridPanel, SIDE_LABEL, SIZES, pieceOf, useMapGrid, withPieces, type MapGrid, type Side } from '../../lib/mapGrid.tsx';
import { TRAVEL_CSS, TRAVEL_HINT, TRAVEL_TOOLS, useTravelOnMap } from '../../features/travel/map.tsx';

interface ImportedMap { id: string; name: string; url: string; page: { id: string; title: string } | null }
type Tool = 'select' | 'ruler' | 'pin' | 'token' | 'note' | 'route' | 'stop' | 'icon' | 'erase' | 'fog' | 'travel' | 'poi' | 'party';
const TOOLS: [Tool, string, string][] = [
  ['select', '➤', 'Select'], ['ruler', '📏', 'Ruler'], ['pin', '📍', 'Pin'], ['token', '♟', 'Token'], ['note', '🗒', 'Note'], ['route', '✎', 'Route'],
  ['stop', '①', 'Stop'], ['icon', '⛺', 'Icon'], ['erase', '⌫', 'Erase'], ['fog', '☁', 'Fog'],
  // Party travel (features/travel): plan a route with terrain, drop a point of interest, put the party somewhere.
  ...TRAVEL_TOOLS,
];
const HINT: Record<Tool, string> = {
  select: 'Click a mark to see it.',
  ruler: 'Click from place to place; pins snap. Press Esc to start again.',
  pin: 'Click the map to drop a pin.',
  token: 'Click a cell to put a token there. Drag a token to move it; it snaps to the grid.',
  note: 'Click the map to stick a note.',
  route: 'Click to add points. Double-click or press Enter to finish, Esc to cancel.',
  stop: 'Click to place the next numbered stop.',
  icon: 'Pick an icon, then click the map.',
  erase: 'Click a mark to erase it.',
  fog: 'Drag to uncover or cover the map. The fog is a tint for you and solid for players.',
  ...TRAVEL_HINT,
};

function store<T>(key: string, fallback: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => {
    try { const s = localStorage.getItem(key); return s ? JSON.parse(s) : fallback; } catch { return fallback; }
  });
  return [v, (x: T) => { setV(x); try { localStorage.setItem(key, JSON.stringify(x)); } catch { /* ignore */ } }];
}

export default function MapBoard() {
  const { w, info, isGM, me, nameOf } = useWorld();
  const s = info.settings;
  const [maps, setMaps] = store<string[]>(`alx.maps.${info.id}`, ['world']);
  const [mapId, setMapId] = store<string>(`alx.map.${info.id}`, maps[0] ?? 'world');
  const [bgs, setBgs] = store<Record<string, string>>(`alx.mapbg.${info.id}`, {});
  // Maps this world already has on the server (another device, or before a reinstall) join the tabs.
  useEffect(() => {
    let on = true;
    w.mapIds().then((r) => { if (on) { const merged = rememberMapIds(info.id, r.ids ?? []); if (merged) setMaps(merged); } }).catch(() => {});
    return () => { on = false; };
  }, [w, info.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // Maps uploaded to the library (kind "map") that this viewer may see. A chosen one is kept as lib:<file id> and its ticket is looked up fresh.
  const libMaps = useLoad<{ id: string; name: string; url: string; pageTitle?: string }[]>(() => w.call('GET', '/files/maps').catch(() => []), [w], ['libfile']);
  // Maps imported from the world's sources (Kanka, LegendKeeper, a JSON API): the list the viewer may open, each with a fresh signed address.
  const imported = useLoad(() => w.call('GET', '/intake/map-images').catch(() => []) as Promise<ImportedMap[]>, [w], ['page']);
  const [picked] = store<Record<string, string>>(`alx.mapimport.${info.id}`, {});
  // Maps linked to Foundry scenes (features/foundry): offered in the map list, each with its picture.
  const linked = useLoad<{ mapId: string; pic: string; name: string }[]>(() => w.call('GET', '/foundry/maps').catch(() => []), [w], ['foundry', 'libfile']);
  const linkedPic = (id: string) => linked.data?.find((l) => l.mapId === id)?.pic ?? '';
  const mapList = [...maps, ...(linked.data ?? []).map((l) => l.mapId).filter((id, i, all) => !maps.includes(id) && all.indexOf(id) === i)];
  // One list of every map picture this viewer may use: the world's sources, then files in the library (generated maps are saved there too).
  const options = useMemo(() => [
    ...(imported.data ?? []).map((m) => ({ value: `imp:${m.id}`, group: 'source', label: `${m.name || 'Map'}${m.page ? ` (${m.page.title})` : ''}`, url: m.url })),
    ...(libMaps.data ?? []).map((f) => ({ value: `lib:${f.id}`, group: 'library', label: `${f.name}${f.pageTitle ? ` (${f.pageTitle})` : ''}`, url: f.url })),
  ], [imported.data, libMaps.data]);
  const sourceImage = (v: string) => (v.startsWith('imp:') ? v.slice(4) : null);
  const loadingPictures = imported.loading || libMaps.loading;
  // Nothing chosen yet: the first map there is. The blank placeholder is only for a world with no map pictures at all, or when "Blank" is chosen.
  const stored = bgs[mapId] ?? (picked[mapId] ? `imp:${picked[mapId]}` : linkedPic(mapId));
  const choice = stored === '' && options.length ? options[0].value : stored;
  const chosenOption = options.find((o) => o.value === choice) ?? null;
  const bg = chosenOption?.url ?? (/^(https?:|\/)/.test(choice) ? choice : '');
  const setChoice = (v: string) => setBgs({ ...bgs, [mapId]: v });
  const marks = useLoad(() => w.marks(mapId) as Promise<Mark[]>, [w, mapId], ['map-mark', 'map-mark-removed', 'fog']);
  // Fog belongs to the map picture. Everyone reads it; the GM edits it (and sees it as a tint).
  const picKey = chosenOption?.value ?? 'none';
  const fog = useFog(mapId, picKey);
  const table = useTableDisplay();
  const fogEd = useFogEditor(mapId, picKey, fog);
  // The square or hex grid of this picture (features/battlemap): the GM edits it, everyone sees it unless the GM keeps it.
  const grid = useMapGrid(mapId, picKey);
  const [gridDraft, setGridDraft] = useState<MapGrid | null>(null);
  const shownGrid = gridDraft ?? grid.data;
  const hasGrid = !!shownGrid && shownGrid.kind !== 'none';
  const [tool, setTool] = useState<Tool>('select');
  // The picture's own shape: the map is drawn in it, not stretched.
  const [aspect, setAspect] = useState(16 / 10);
  // Which picture `aspect` was measured from, so the grid is never saved with the shape of the last one.
  const [aspectOf, setAspectOf] = useState('');
  useEffect(() => {
    if (!bg) { setAspect(16 / 10); setAspectOf(''); return; }
    const im = new Image();
    let on = true;
    im.onload = () => { if (on && im.naturalWidth && im.naturalHeight) { setAspect(im.naturalWidth / im.naturalHeight); setAspectOf(bg); } };
    im.src = bg;
    return () => { on = false; };
  }, [bg]);
  // The grid keeps the picture's shape (rows come from it): a GM opening the map fixes a shape saved from another picture.
  useEffect(() => {
    const g = grid.data;
    if (!isGM || !g || g.kind === 'none' || (bg && aspectOf !== bg) || (!bg && aspect !== 16 / 10)) return;
    if (Math.abs(g.aspect - aspect) / aspect > 0.01) void w.call('PUT', '/battlemap/grid', { map: mapId, pic: picKey, aspect }).then(() => grid.reload()).catch(() => {});
  }, [grid.data, aspect, aspectOf, bg]); // eslint-disable-line react-hooks/exhaustive-deps
  const [zoom, setZoom] = useState(1);
  const tv = useTravelOnMap({ mapId, picKey, aspect, tool, onDone: () => setTool('select') });
  // The pins this picture has in its source, and the scale for the ruler.
  const img = chosenOption ? sourceImage(chosenOption.value) : null;
  const srcPins = useLoad<{ page: { id: string; title: string } | null; pins: SourcePin[] }>(() => (img ? w.call('GET', `/map/imported/${encodeURIComponent(img)}/pins`, undefined, { map: mapId }) : Promise.resolve({ page: null, pins: [] })), [w, img, mapId], ['page', 'fog']);
  const scale = useLoad<Scale | null>(() => w.call('GET', '/map/scale', undefined, { pic: picKey }), [w, picKey], ['map-scale']);
  const [spin, setSpin] = useState<SourcePin | null>(null);
  const [labels, setLabels] = store<boolean>(`alx.map.labels.${info.id}`, false);
  const [showSource, setShowSource] = useState(true);
  const pins = showSource ? srcPins.data?.pins ?? [] : [];
  const [ruler, setRuler] = useState<Pt[]>([]);
  const [hover, setHover] = useState<Pt | null>(null);
  useEffect(() => { setSpin(null); setRuler([]); }, [picKey]);
  /** A press close to a pin measures from the pin. */
  const snap = (p: Pt): Pt => {
    let best: Pt | null = null, bd = 1.6;
    for (const q of [...pins, ...shownRef.current.filter((m) => m.data.x !== undefined).map((m) => ({ x: m.data.x!, y: m.data.y! }))]) { const d = Math.hypot(q.x - p.x, (q.y - p.y) / aspect); if (d < bd) { bd = d; best = { x: q.x, y: q.y }; } }
    return best ?? p;
  };
  const shownRef = useRef<Mark[]>([]);
  const [icon, setIcon] = useState(ICONS[0][0]);
  const [vis, setVis] = useState<'party' | 'me' | 'gm'>('party');
  const [plan, setPlan] = useState('route');
  const [layers, setLayers] = useState({ party: true, mine: true, gm: true, hidden: true });
  const [sel, setSel] = useState<string | null>(null);
  // ?map=<id>&mark=<id> (from a Biblio article's "On the map"): open that map with that mark picked.
  const [params] = useSearchParams();
  useEffect(() => {
    const m = params.get('map');
    if (m && /^[\w:.-]{1,60}$/.test(m)) { if (!maps.includes(m)) setMaps([...maps, m]); if (m !== mapId) setMapId(m); }
    const k = params.get('mark');
    if (k) { setSel(k); setTool('select'); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params]);
  const [draft, setDraft] = useState<Pt[]>([]);
  const [pending, setPending] = useState<{ kind: 'pin' | 'note' | 'icon' | 'token'; x: number; y: number } | null>(null);
  const [cursor, setCursor] = useState<Pt>({ x: 50, y: 50 });
  const [focused, setFocused] = useState(false);
  const act = useAction();
  const { toast, toastNode } = useToast();
  const area = useRef<HTMLDivElement>(null);

  const allowed: Record<Tool, boolean> = {
    select: true, erase: true, ruler: true,
    fog: isGM,
    pin: isGM || s.mapPins, token: hasGrid && (isGM || s.mapPins), note: isGM || s.mapPins, icon: isGM || s.mapPins,
    route: isGM || s.mapDraw, stop: isGM || s.mapStops,
    ...tv.allowed,
  };
  useEffect(() => { if (!allowed[tool]) setTool('select'); }, [allowed, tool]);
  useEffect(() => { setDraft([]); setPending(null); if (tool !== 'ruler') { setRuler([]); setHover(null); } }, [tool, mapId]);

  const shown = useMemo(() => (marks.data ?? []).filter((m) => {
    if (m.hidden_by_gm && !layers.hidden) return false;
    if (m.visibility === 'me') return layers.mine;
    if (m.visibility === 'gm') return layers.gm;
    return layers.party;
  }), [marks.data, layers]);
  shownRef.current = shown;
  const selected = (marks.data ?? []).find((m) => m.id === sel) ?? null;

  const point = (e: { clientX: number; clientY: number }): Pt => {
    const r = area.current!.getBoundingClientRect();
    return { x: Math.min(100, Math.max(0, ((e.clientX - r.left) / r.width) * 100)), y: Math.min(100, Math.max(0, ((e.clientY - r.top) / r.height) * 100)) };
  };

  const create = (body: Record<string, unknown>) => act.run(async () => {
    const m = await w.addMark(mapId, { visibility: vis, ...body }) as Mark;
    await marks.reload();
    setSel(m.id);
    return m;
  });

  const placeAt = (p: Pt) => {
    if (tv.click(p)) return;
    if (tool === 'ruler') { setRuler((r) => [...r, snap(p)]); return; }
    if (tool === 'pin' || tool === 'note' || tool === 'icon' || tool === 'token') setPending({ kind: tool, ...p });
    else if (tool === 'stop') void create({ kind: 'stop', x: p.x, y: p.y, plan });
    else if (tool === 'route') setDraft((d) => [...d, p]);
  };
  const finishRoute = () => {
    if (draft.length >= 2) void create({ kind: 'route', points: draft, arrow: true }).then(() => setDraft([]));
    else setDraft([]);
  };

  const onAreaClick = (e: MouseEvent) => {
    if ((e.target as HTMLElement).closest('[data-mark]')) return;
    if (tool === 'select' || tool === 'erase') { setSel(null); setSpin(null); return; }
    if (tool === 'fog') return;
    placeAt(point(e));
  };
  const onKey = (e: KeyboardEvent) => {
    const step = e.shiftKey ? 10 : 2;
    const mv: Record<string, Pt> = { ArrowLeft: { x: -step, y: 0 }, ArrowRight: { x: step, y: 0 }, ArrowUp: { x: 0, y: -step }, ArrowDown: { x: 0, y: step } };
    if (mv[e.key]) {
      e.preventDefault();
      setCursor((c) => ({ x: Math.min(100, Math.max(0, c.x + mv[e.key].x)), y: Math.min(100, Math.max(0, c.y + mv[e.key].y)) }));
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (tool === 'route' && e.key === 'Enter' && draft.length >= 2 && !e.shiftKey) finishRoute();
      else if (tool === 'travel' && e.key === 'Enter' && !e.shiftKey && tv.drawing) tv.finish();
      else if (tool !== 'select' && tool !== 'erase' && tool !== 'fog') placeAt(cursor);
    } else if (e.key === 'Escape') { setDraft([]); setPending(null); setRuler([]); tv.cancel(); }
  };

  const canErase = (m: Mark) => isGM || m.author_id === me;
  const onMark = (m: Mark) => {
    if (tool === 'erase') {
      if (!canErase(m)) { toast('You can only erase your own marks'); return; }
      void act.run(async () => { await w.removeMark(mapId, m.id); await marks.reload(); if (sel === m.id) setSel(null); });
    } else setSel(m.id);
  };

  const switchMap = (id: string) => {
    const clean = id.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
    if (!clean) return;
    if (!maps.includes(clean)) setMaps([...maps, clean]);
    setMapId(clean);
    setSel(null);
  };

  return (
    <div className="page wide">
      <style>{MAP_CSS + TRAVEL_CSS}</style>
      <PageHead title="Map" lead={isGM ? 'Everyone\'s marks. Hide any mark from players, or erase it.' : 'Leave pins, notes and routes for the party, or private marks just for you.'} />
      <ErrorBox error={marks.error ?? act.error} />

      <div className="row" role="toolbar" aria-label="Map tools" style={{ padding: '8px 10px', borderRadius: 10, background: 'var(--side)', border: '1px solid var(--line)' }}>
        {TOOLS.filter(([k]) => (k !== 'fog' && k !== 'poi' && k !== 'party') || isGM).filter(([k]) => k !== 'token' || hasGrid).filter(([k]) => k !== 'travel' || allowed.travel).map(([k, glyph, label]) => (
          <button key={k} type="button" className={`btn small${tool === k ? ' on' : ''}`} aria-pressed={tool === k} disabled={!allowed[k]}
            title={allowed[k] ? HINT[k] : 'Turned off by the GM in World settings'} onClick={() => setTool(k)}>
            <span aria-hidden="true">{glyph}</span> {label}
          </button>
        ))}
        {tool === 'icon' && (
          <span className="row" role="radiogroup" aria-label="Icon" style={{ gap: 2 }}>
            {ICONS.map(([k, g, l]) => <button key={k} type="button" role="radio" aria-checked={icon === k} aria-label={l} title={l} className={`btn small${icon === k ? ' on' : ''}`} onClick={() => setIcon(k)}>{g}</button>)}
          </span>
        )}
        {tool === 'stop' && (
          <label className="row small" style={{ gap: 6 }}>Plan <input className="input" style={{ width: 120, minHeight: 30 }} value={plan} onChange={(e) => setPlan(e.target.value.slice(0, 60))} /></label>
        )}
        {isGM && (
          <label className="row small" style={{ marginLeft: 'auto', gap: 6 }}>Grid
            <select className="input" data-testid="toolbar-grid" style={{ width: 'auto', minHeight: 30 }} value={grid.data?.kind ?? 'none'} aria-label="Grid on this map picture"
              onChange={(e) => void act.run(async () => { await w.call('PUT', '/battlemap/grid', { map: mapId, pic: picKey, kind: e.target.value, aspect }); await grid.reload(); setGridDraft(null); toast(e.target.value === 'none' ? 'Grid off' : 'Grid on: size and shift it in the Grid card'); })}>
              {GRID_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </label>
        )}
        <span className="row" style={{ marginLeft: isGM ? undefined : 'auto', gap: 6 }}>
          <span className="small muted">New marks:</span>
          <select className="input" style={{ width: 'auto', minHeight: 30 }} value={vis} onChange={(e) => setVis(e.target.value as any)} aria-label="Who sees new marks">
            <option value="party">Party</option><option value="me">Only me</option>{isGM && <option value="gm">GM only</option>}
          </select>
        </span>
      </div>

      <div className="cols">
        <div className="col-3 stack">
          <div className="map-zoom"><div ref={area} {...NO_DOCK} onPointerMove={(e) => { if (tool === 'ruler' && ruler.length) setHover(snap(point(e))); else if (tool === 'travel') tv.move(point(e)); }} onPointerLeave={() => setHover(null)} role="application" aria-label={`Map ${mapId}. ${HINT[tool]} Arrow keys move the cursor, Enter places.`} tabIndex={0}
            onClick={onAreaClick} onDoubleClick={(e) => { if (tool === 'route') { e.preventDefault(); finishRoute(); } else if (tool === 'travel') { e.preventDefault(); tv.finish(); } }} onKeyDown={onKey}
            onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
            style={{
              position: 'relative', width: `${zoom * 100}%`, aspectRatio: String(aspect), containerType: 'inline-size', borderRadius: 10, border: '1px solid var(--line-strong)', overflow: 'hidden',
              cursor: tool === 'select' ? 'default' : tool === 'erase' ? 'not-allowed' : 'crosshair', userSelect: 'none',
              // The picture waits for its fog state, so a fogged map is never seen uncovered first.
              background: bg ? (fog.ready ? `center / 100% 100% no-repeat url("${bg.replace(/"/g, '%22')}"), #15212D` : '#15212D') : 'radial-gradient(ellipse 40% 32% at 30% 42%, #4B4632 0 60%, transparent 61%), radial-gradient(ellipse 30% 40% at 64% 56%, #47432F 0 62%, transparent 63%), linear-gradient(160deg, #1A2A38, #15212D)',
            }}>
            <GridLayer grid={shownGrid} />
            {fog.ready && fog.state && <FogCanvas state={fog.state} extra={fogEd.pending} tint={isGM} />}
            <RouteLayer marks={shown} draft={draft} selected={sel} onPick={onMark} />
            {tv.layer}
            <SourcePins pins={pins} selected={spin?.id ?? null} labels={labels} active={tool === 'select'} onPick={(p) => { setSel(null); setSpin(p); }} />
            <MarkLayer marks={withPieces(shown, shownGrid)} selected={sel} onPick={onMark} me={me}
              canMove={(m) => (tool === 'select' || tool === 'token') && !!m.data.token && (pieceOf(m) ? isGM || pieceOf(m)!.account === me : isGM || ((s as unknown as Record<string, unknown>).foundryPlayersMove !== false && m.data.token.account === me))}
              onMove={(m, p) => void act.run(async () => {
                if (pieceOf(m)) await w.call('PUT', `/battlemap/pieces/${encodeURIComponent(m.id)}`, { pic: picKey, ...p });
                else await w.call('PUT', `/foundry/tokens/${encodeURIComponent(m.id)}`, p);
                await marks.reload();
              })} />
            <Ruler points={ruler} cursor={hover} aspect={aspect} scale={scale.data} />
            <FogDraw ed={fogEd} active={isGM && tool === 'fog' && fogEd.enabled} />
            {pending && <span aria-hidden="true" style={{ position: 'absolute', left: `${pending.x}%`, top: `${pending.y}%`, transform: 'translate(-50%,-50%)', width: 16, height: 16, borderRadius: '50%', border: '2px dashed var(--accent)' }} />}
            {focused && tool !== 'select' && <span aria-hidden="true" style={{ position: 'absolute', left: `${cursor.x}%`, top: `${cursor.y}%`, transform: 'translate(-50%,-50%)', width: 22, height: 22, borderRadius: '50%', border: '2px solid var(--teal)', boxShadow: '0 0 0 3px rgba(0,0,0,0.4)' }} />}
            <span style={{ position: 'absolute', left: 10, bottom: 8, padding: '3px 9px', borderRadius: 6, background: 'rgba(18,22,31,0.85)', fontSize: 13, color: '#D8CFB9', pointerEvents: 'none' }}>{HINT[tool]}</span>
          </div></div>
          <div className="row small map-tools-row">
            <label className="row" style={{ gap: 6 }}>Zoom <input type="range" min={1} max={5} step={0.25} value={zoom} aria-label="Zoom" onChange={(e) => setZoom(Number(e.target.value))} /></label>
            {(srcPins.data?.pins.length ?? 0) > 0 && <><label className="row" style={{ gap: 6 }}><input type="checkbox" checked={showSource} onChange={(e) => setShowSource(e.target.checked)} /> Places ({srcPins.data!.pins.length})</label><label className="row" style={{ gap: 6 }}><input type="checkbox" checked={labels} onChange={(e) => setLabels(e.target.checked)} /> Names</label></>}
            {srcPins.data?.page && <Link to={`/w/${info.slug}/${isGM ? 'gm/' : ''}library?page=${encodeURIComponent(srcPins.data.page.id)}`}>Open the map’s page →</Link>}
          </div>
          {!marks.loading && !(marks.data ?? []).length && <p className="muted small">No marks on this map yet.</p>}
        </div>

        <aside className="col-1 stack loose">
          {pending?.kind === 'token' && <TokenForm key={`${pending.x},${pending.y}`} isGM={isGM} busy={act.busy} onCancel={() => setPending(null)}
            onPlace={(b) => act.run(async () => { const m = await w.call('POST', '/battlemap/pieces', { map: mapId, pic: picKey, x: pending.x, y: pending.y, ...b }) as Mark; await marks.reload(); setSel(m.id); setPending(null); })} />}
          {tv.panel}
          {pending && pending.kind !== 'token' && <PendingForm key={`${pending.x},${pending.y}`} p={pending as { kind: 'pin' | 'note' | 'icon'; x: number; y: number }} icon={icon} busy={act.busy} onCancel={() => setPending(null)}
            onPlace={async (label, text) => { const m = await create({ kind: pending.kind, x: pending.x, y: pending.y, label, ...(pending.kind === 'note' ? { text } : {}), ...(pending.kind === 'icon' ? { icon } : {}) }); if (m) setPending(null); }} />}

          {spin && (
            <section className="card gold" aria-label="Place">
              <div className="card-head"><h3>{spin.name}</h3>{spin.gm && <span className="chip red">GM only</span>}</div>
              <div className="row">
                {spin.pageId && <Link className="btn small primary" to={`/w/${info.slug}/${isGM ? 'gm/' : ''}library?page=${encodeURIComponent(spin.pageId)}`}>Open its page</Link>}
                <button type="button" className="btn small" onClick={() => { setTool('ruler'); setTimeout(() => setRuler([{ x: spin.x, y: spin.y }]), 0); }}>Measure from here</button>
                <button type="button" className="btn small ghost" onClick={() => setSpin(null)}>Close</button>
              </div>
            </section>
          )}
          {tool === 'ruler' && <RulerPanel key={picKey} points={ruler} aspect={aspect} scale={scale.data} canSet={isGM} onClear={() => setRuler([])}
            onSet={(width, unit) => act.run(async () => { await w.call('PUT', '/map/scale', { pic: picKey, width, unit }); await scale.reload(); toast('Scale saved'); })} />}
          {selected ? (
            <MarkPanel m={selected} author={selected.author_id === me ? 'You' : nameOf(selected.author_id)} canEdit={selected.author_id === me} canErase={canErase(selected)} isGM={isGM} slug={info.slug}
              onSave={(patch) => act.run(async () => { await w.call('PATCH', `/map/${encodeURIComponent(mapId)}/marks/${selected.id}`, patch); await marks.reload(); toast('Saved'); })}
              onErase={() => act.run(async () => { await w.removeMark(mapId, selected.id); setSel(null); await marks.reload(); })} />
          ) : null}
          {selected && isGM && pieceOf(selected) && <PieceCard m={selected} busy={act.busy} onSave={(patch) => act.run(async () => { await w.call('PATCH', `/battlemap/pieces/${encodeURIComponent(selected.id)}`, patch); await marks.reload(); toast('Token saved'); })} />}

          {isGM && <GridPanel grid={grid.data} aspect={aspect} busy={act.busy} onDraft={setGridDraft}
            onSave={(g) => act.run(async () => { await w.call('PUT', '/battlemap/grid', { ...g, map: mapId, pic: picKey }); await grid.reload(); setGridDraft(null); toast('Grid saved'); })} />}

          {isGM && (
            <section className="card" aria-labelledby="fog-h" data-testid="map-fog">
              <h3 id="fog-h">Fog of war</h3>
              <p className="small muted">Per map picture. Off until you turn it on, then the whole map starts fogged. Pins and routes under fog are not sent to players.</p>
              <FogToolbar ed={fogEd} />
              <div className="row">
                <button type="button" className="btn small" data-testid="show-on-table" disabled={table.display?.mapId === mapId && table.display?.pic === picKey}
                  onClick={() => void table.set({ mapId, pic: picKey })}>
                  {table.display?.mapId === mapId && table.display?.pic === picKey ? 'On the table screen' : 'Show on the table screen'}
                </button>
              </div>
            </section>
          )}

          <section className="card" aria-labelledby="layers-h">
            <h3 id="layers-h">Layers</h3>
            {([['party', 'Party marks'], ['mine', 'Only-me marks'], ...(isGM ? [['gm', 'GM marks'], ['hidden', 'Marks hidden from players']] : [])] as [keyof typeof layers, string][]).map(([k, l]) => (
              <label key={k} className="row small" style={{ gap: 8 }}><input type="checkbox" checked={layers[k]} onChange={(e) => setLayers({ ...layers, [k]: e.target.checked })} /> {l}</label>
            ))}
          </section>

          <section className="card" aria-labelledby="maps-h">
            <h3 id="maps-h">Which map</h3>
            <div className="row" style={{ gap: 4 }}>
              {mapList.map((m) => <button key={m} type="button" className={`btn small${m === mapId ? ' on' : ''}`} aria-pressed={m === mapId} onClick={() => switchMap(m)} title={linked.data?.find((l) => l.mapId === m) ? `Linked to the Foundry scene ${linked.data.find((l) => l.mapId === m)!.name}` : undefined}>{m}</button>)}
            </div>
            <form className="row" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); switchMap(String(f.get('map') ?? '')); e.currentTarget.reset(); }}>
              <label className="sr-only" htmlFor="map-new">New map name</label>
              <input id="map-new" name="map" className="input grow" placeholder="Another map, e.g. old-kesh" style={{ minHeight: 32 }} />
              <button type="submit" className="btn small">Open</button>
            </form>
            {isGM && <MapsFromSource onDone={() => void imported.reload()} />}
            <Field label="Map picture" help={options.length ? 'Maps from this world\'s sources and library, as far as your level allows. The marks are shared; which picture you look at is only your choice.' : undefined}>
              {options.length ? (
                <select value={options.some((o) => o.value === choice) ? choice : choice === 'none' ? 'none' : ''} onChange={(e) => setChoice(e.target.value)} aria-label="Map picture">
                  {choice !== 'none' && !chosenOption && <option value="">Pick a map</option>}
                  {options.some((o) => o.group === 'source') && <optgroup label="From your sources">{options.filter((o) => o.group === 'source').map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</optgroup>}
                  {options.some((o) => o.group === 'library') && <optgroup label="Library files and generated maps">{options.filter((o) => o.group === 'library').map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</optgroup>}
                  <option value="none">Blank map</option>
                </select>
              ) : <span className="small muted">{loadingPictures ? 'Looking for maps…' : 'No map pictures yet. Import a map from a source, add one to the library, or generate one; until then the map is blank.'}</span>}
            </Field>
            <Field label="Or an image address (this browser only)" help="Paste an image URL to draw over. Marks are shared; the image is not.">
              <input value={/^https?:/.test(stored) ? stored : ''} onChange={(e) => setChoice(e.target.value.trim())} placeholder="https://…/map.jpg" />
            </Field>
          </section>
        </aside>
      </div>
      {toastNode}
    </div>
  );
}

/** Distance so far, and (GM) how big the map is: the whole width, or worked out from a distance you know. */
function RulerPanel({ points, aspect, scale, canSet, onSet, onClear }: { points: Pt[]; aspect: number; scale: Scale | null; canSet: boolean; onSet: (width: number, unit: string) => void; onClear: () => void }) {
  const [known, setKnown] = useState('');
  const [unit, setUnit] = useState(scale?.unit ?? 'miles');
  const [pace, setPace] = useState('24');
  useEffect(() => { if (scale) setUnit(scale.unit); }, [scale]);
  const part = points.length > 1 ? lengthPart(points, aspect) : 0;
  const n = Number(known);
  const days = scale && Number(pace) > 0 ? (part * scale.width) / Number(pace) : 0;
  return (
    <section className="card gold" aria-label="Ruler">
      <div className="card-head"><h3>Ruler</h3><button type="button" className="btn small" disabled={!points.length} onClick={onClear}>Start again</button></div>
      <b style={{ fontSize: 22, color: 'var(--accent-strong)' }}>{points.length > 1 ? distanceText(points, aspect, scale) : 'Click two places'}</b>
      {scale && points.length > 1 && <label className="row small" style={{ gap: 6 }}>At <input className="input" style={{ width: 64, minHeight: 30 }} inputMode="decimal" aria-label="Distance a day" value={pace} onChange={(e) => setPace(e.target.value)} /> {scale.unit} a day: <b>{days < 10 ? days.toFixed(1) : Math.round(days)} days</b></label>}
      {canSet && (
        <form className="stack tight" onSubmit={(e) => { e.preventDefault(); if (n > 0 && part > 0) { onSet(n / part, unit.trim() || 'miles'); setKnown(''); } }}>
          <span className="small muted">{scale ? `The whole map is ${Math.round(scale.width).toLocaleString()} ${scale.unit} wide.` : 'No scale yet.'} Measure something you know, type how far it really is:</span>
          <div className="row"><input className="input" style={{ width: 90, minHeight: 32 }} inputMode="decimal" placeholder="300" aria-label="Real distance" value={known} onChange={(e) => setKnown(e.target.value)} /><input className="input" style={{ width: 90, minHeight: 32 }} aria-label="Unit" value={unit} maxLength={20} onChange={(e) => setUnit(e.target.value)} /><button type="submit" className="btn small primary" disabled={!(n > 0) || points.length < 2}>Set scale</button></div>
        </form>
      )}
    </section>
  );
}
const lengthPart = lengthOf;

/** Maps in LegendKeeper (or another source) are only listed until they are read: one press reads them. */
function MapsFromSource({ onDone }: { onDone: () => void }) {
  const { w } = useWorld();
  const act = useAction();
  const [note, setNote] = useState('');
  return (
    <div className="stack tight">
      <button type="button" className="btn small" disabled={act.busy} data-testid="maps-read" onClick={() => void act.run(async () => { const r = await w.call<{ read: number; left: number }>('POST', '/map/imported/read'); setNote(r.read ? `Read ${r.read} map${r.read === 1 ? '' : 's'}.${r.left ? ` ${r.left} still to read.` : ''}` : r.left ? `${r.left} could not be read just now; try again in a minute.` : 'Every map has been read.'); onDone(); })}>{act.busy ? 'Reading…' : 'Get maps from your sources'}</button>
      {note && <span className="tiny muted" role="status">{note}</span>}
      <ErrorBox error={act.error} />
    </div>
  );
}

function PendingForm({ p, icon, busy, onPlace, onCancel }: { p: { kind: 'pin' | 'note' | 'icon' }; icon: string; busy: boolean; onPlace: (label: string, text: string) => void; onCancel: () => void }) {
  const [label, setLabel] = useState('');
  const [text, setText] = useState('');
  const ref = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  const title = p.kind === 'note' ? 'New sticky note' : p.kind === 'icon' ? `New ${ICONS.find((i) => i[0] === icon)?.[2] ?? 'icon'}` : 'New pin';
  return (
    <form className="card gold" onSubmit={(e) => { e.preventDefault(); if (p.kind !== 'note' || text.trim()) onPlace(label.trim(), text.trim()); }}>
      <h3>{title}</h3>
      {p.kind === 'note' ? (
        <Field label="Note"><textarea ref={ref as any} rows={3} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} /></Field>
      ) : (
        <Field label="Label (optional)"><input ref={ref as any} maxLength={120} value={label} onChange={(e) => setLabel(e.target.value)} /></Field>
      )}
      <div className="row end">
        <button type="button" className="btn small" onClick={onCancel}>Cancel</button>
        <button type="submit" className="btn small primary" disabled={busy || (p.kind === 'note' && !text.trim())}>Place</button>
      </div>
    </form>
  );
}

function MarkPanel({ m, author, canEdit, canErase, isGM, slug, onSave, onErase }: { m: Mark; author: string; canEdit: boolean; canErase: boolean; isGM: boolean; slug: string; onSave: (p: Record<string, unknown>) => void; onErase: () => void }) {
  const [label, setLabel] = useState(m.data.label ?? '');
  const [text, setText] = useState(m.data.text ?? '');
  useEffect(() => { setLabel(m.data.label ?? ''); setText(m.data.text ?? ''); }, [m.id, m.data.label, m.data.text]);
  const kind = (m.data as any).piece ? 'Token' : m.kind === 'stop' ? `Stop ${m.data.n ?? ''}` : m.kind === 'icon' ? (ICONS.find((i) => i[0] === m.data.icon)?.[2] ?? 'Icon') : m.kind[0].toUpperCase() + m.kind.slice(1);
  return (
    <section className="card" aria-label="Selected mark">
      <div className="card-head"><h3>{kind}</h3><span className="row" style={{ gap: 4 }}><VisChip v={m.visibility} />{m.hidden_by_gm && <span className="chip red">Hidden</span>}</span></div>
      <span className="tiny faint">{author} · {when(m.created_at)}{m.kind === 'stop' && m.data.plan ? ` · plan “${m.data.plan}”` : ''}</span>
      {canEdit && m.kind !== 'route' ? (
        <>
          {m.kind === 'note' && <Field label="Note"><textarea rows={3} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} /></Field>}
          <Field label="Label"><input maxLength={120} value={label} onChange={(e) => setLabel(e.target.value)} /></Field>
          <button type="button" className="btn small" onClick={() => onSave(m.kind === 'note' ? { label, text } : { label })}>Save</button>
        </>
      ) : (
        <>
          {m.data.text && <p className="read" style={{ fontSize: 16, whiteSpace: 'pre-line' }}>{m.data.text}</p>}
          {m.data.label && <p className="small">{m.data.label}</p>}
          {m.kind === 'route' && <p className="small muted">{m.data.points?.length ?? 0} points</p>}
        </>
      )}
      {m.data.page && (
        <Link className="btn small primary" to={m.data.page.articleId ? `/w/${slug}/${isGM ? 'gm/' : ''}biblio?a=${encodeURIComponent(m.data.page.articleId)}` : `/w/${slug}/${isGM ? 'gm/' : ''}library?page=${encodeURIComponent(m.data.page.id)}`}>
          <i className="fa-solid fa-book-atlas" aria-hidden="true" /> Open {m.data.page.title}
        </Link>
      )}
      {(canEdit || isGM) && m.kind !== 'route' && <LinkPicker current={m.data.page?.articleId ?? ''} onPick={(articleId) => onSave(articleId ? { articleId } : { pageId: null })} />}
      {/* Pin it to a clue board: the card opens the map at this mark. */}
      {m.kind !== 'route' && <div className="row"><PinButton link={{ kind: 'mark', id: m.id }} title={String(m.data.label || m.data.text || kind).slice(0, 120)} text={m.data.label && m.data.text ? String(m.data.text) : ''} kind="place" /></div>}
      <div className="row">
        {isGM && m.visibility !== 'me' && <button type="button" className="btn small" onClick={() => onSave({ hidden: !m.hidden_by_gm })}>{m.hidden_by_gm ? 'Show to players' : 'Hide from players'}</button>}
        {canErase && <button type="button" className="btn small danger" onClick={onErase}>Erase</button>}
      </div>
    </section>
  );
}

/** Which Biblio article a pin opens: the articles this viewer may read. */
function LinkPicker({ current, onPick }: { current: string; onPick: (articleId: string) => void }) {
  const { w } = useWorld();
  const tree = useLoad<{ articles: { id: string; title: string }[] }>(() => w.call('GET', '/biblio').catch(() => ({ articles: [] })), [w], ['biblio']);
  const list = [...(tree.data?.articles ?? [])].sort((a, b) => a.title.localeCompare(b.title));
  if (!list.length) return null;
  return (
    <Field label="Opens a Biblio article">
      <select className="input" value={current} onChange={(e) => onPick(e.target.value)} aria-label="Biblio article this mark opens">
        <option value="">Nothing</option>
        {list.map((a) => <option key={a.id} value={a.id}>{a.title}</option>)}
      </select>
    </Field>
  );
}

function TokenForm({ isGM, busy, onPlace, onCancel }: { isGM: boolean; busy: boolean; onPlace: (b: { label: string; side: Side; size: number; account: string | null; visibility: 'party' | 'gm' }) => void; onCancel: () => void }) {
  const { members } = useWorld();
  const players = members.filter((m) => m.role === 'player');
  const [label, setLabel] = useState('');
  const [side, setSide] = useState<Side>('foe');
  const [size, setSize] = useState(1);
  const [account, setAccount] = useState('');
  const [hidden, setHidden] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  return (
    <form className="card gold" data-testid="token-form" onSubmit={(e) => { e.preventDefault(); onPlace({ label: label.trim() || 'Token', side: isGM ? side : 'friend', size, account: account || null, visibility: hidden ? 'gm' : 'party' }); }}>
      <h3>New token</h3>
      <Field label="Name" help="Name it like the combatant (Goblin 2) so Minerva knows who it is."><input ref={ref} maxLength={80} value={label} onChange={(e) => setLabel(e.target.value)} /></Field>
      {isGM && (
        <>
          <Field label="Side"><select value={side} onChange={(e) => setSide(e.target.value as Side)}>{(Object.keys(SIDE_LABEL) as Side[]).map((k) => <option key={k} value={k}>{SIDE_LABEL[k]}</option>)}</select></Field>
          <Field label="Size"><select value={size} onChange={(e) => setSize(Number(e.target.value))}>{SIZES.map(([n, l]) => <option key={n} value={n}>{l}</option>)}</select></Field>
          <Field label="Player who moves it"><select value={account} onChange={(e) => { setAccount(e.target.value); if (e.target.value) setSide('friend'); }}><option value="">Only the GM</option>{players.map((p) => <option key={p.id} value={p.id}>{p.character_name || p.display_name}</option>)}</select></Field>
          <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={hidden} onChange={(e) => setHidden(e.target.checked)} /> Hidden from players</label>
        </>
      )}
      {!isGM && <p className="small muted">Your own token, on the party's side. You can drag it; the GM can too.</p>}
      <div className="row end">
        <button type="button" className="btn small" onClick={onCancel}>Cancel</button>
        <button type="submit" className="btn small primary" disabled={busy}>Place</button>
      </div>
    </form>
  );
}

function PieceCard({ m, busy, onSave }: { m: Mark; busy: boolean; onSave: (p: Record<string, unknown>) => void }) {
  const { members } = useWorld();
  const p = pieceOf(m)!;
  const players = members.filter((x) => x.role === 'player');
  return (
    <section className="card" aria-label="Token" data-testid="piece-card">
      <h3>Token</h3>
      <Field label="Side"><select disabled={busy} value={p.side} onChange={(e) => onSave({ side: e.target.value })}>{(Object.keys(SIDE_LABEL) as Side[]).map((k) => <option key={k} value={k}>{SIDE_LABEL[k]}</option>)}</select></Field>
      <Field label="Size"><select disabled={busy} value={p.size} onChange={(e) => onSave({ size: Number(e.target.value) })}>{SIZES.map(([n, l]) => <option key={n} value={n}>{l}</option>)}</select></Field>
      <Field label="Player who moves it"><select disabled={busy} value={p.account ?? ''} onChange={(e) => onSave({ account: e.target.value || null })}><option value="">Only the GM</option>{players.map((x) => <option key={x.id} value={x.id}>{x.character_name || x.display_name}</option>)}</select></Field>
    </section>
  );
}
