// Party travel: where the party is, routes with terrain, proposals the party votes on, the travel log and points of
// interest (POIs). See store.ts for the shapes and docs/TRAVEL.md for how a table uses it.
//
// Who does what:
// - The GM moves the party, approves routes, presses Travel a day, and makes, hides and reveals POIs.
// - Players propose routes (travelPlayersPropose), vote on proposals, and write in the travel log. A player's entry that
//   would move the party (arrived, camped, moved, with a place) waits for the GM when travelPlayerLog is 'review'.
// - A proposal becomes the route the party travels when the GM approves it, or when enough players vote yes
//   (travelApprove: gm | any | majority | all). Most players voting no turns it down.
// - Travel plans: a trip for now or later (from, to). Routes are proposed for a plan; the approved one becomes that plan's
//   route ('chosen') without moving anyone. The GM makes one plan active: the party sets out on its route (or picks up
//   where they paused). Swap direction turns a plan and its routes around (river upstream becomes downstream).
// Live events: 'travel' (everyone: something in travel changed) and 'travel-near' (GM: the party came near POIs).
import { Router, type Response } from 'express';
import type { Feature, McpTool } from '../types.ts';
import type { Deps } from '../../app.ts';
import { all, hasTable, one, run, tx } from '../../core/db.ts';
import { isPartOn } from '../../core/liveparts.ts';
import { partOffIn } from '../../core/worldaddons.ts';
import { requireGM, requirePlayerOrGM } from '../../core/auth.ts';
import { everyone, gmOnly } from '../../core/events.ts';
import { chatJson, hasJob } from '../../core/ai.ts';
import { HttpError, id as newId, now, oneOf, parseJson, str } from '../../core/util.ts';
import { ctx, isGM, me, memberIds, names, settings } from '../../routes/_shared.ts';
import { advance, getClock } from '../clock/api.ts';
import { GM_SHELF, keepNote } from '../sessioncache/store.ts';
import { PLACES, PLACE_LABEL, type Place } from '../../core/places.ts';
import {
  CHECK_KINDS, LOG_KINDS, MOVES, POI_KINDS, SCHEMA, TERRAINS, TERRAIN_LABEL, TERRAIN_PLACE, TERRAIN_THROUGH, distBetween,
  distToPath, fmtDays, fmtDist, legsOf, partyWhere, planFor, planRow, poiRow, pointAt, pointsOf, reversed, routeRow, saveState, stateRow, stretch, travelSettings,
  type Leg, type LogKind, type PlanRow, type PoiRow, type Trigger, type Pt, type RouteRow, type Terrain,
} from './store.ts';

import { selfCall } from '../sculpt/outputs.ts';
import type { Request } from 'express';
import { LK_SCHEMA, lkLink, lkPull, lkPush, lkRow, lkUnlink, lkView } from './lk.ts';
import { arrive } from '../../core/arrivals.ts';

export { partyWhere, travelForLog } from './store.ts';

// Shops open where the party is: when the party's place changes, travel tells core/arrivals.ts, and the Shop addon
// (when it is here) opens the shops of a town matching its page or name, and closes the town they left.

const MAX_POINTS = 300;
const MAX_POIS = 500;
const MAX_ROUTES = 200;
const MAX_PLANS = 100;
const fmtHours = (h: number) => (h >= 24 && h % 24 === 0 ? `${h / 24} day${h === 24 ? '' : 's'}` : `${Math.round(h * 10) / 10} hour${h === 1 ? '' : 's'}`);
const enc = encodeURIComponent;
const S = (description: string) => ({ type: 'string', description });
const N = (description: string) => ({ type: 'number', description });

function routes(d: Deps) {
  const { db } = d;
  const r = Router();
  r.use(requirePlayerOrGM);
  const W = (res: Response) => ctx(res).world.id;
  const TS = (res: Response) => travelSettings(settings(res) as unknown as Record<string, unknown>);
  const S_ = (res: Response) => settings(res) as unknown as Record<string, unknown>;
  r.use((_req, res, next) => {
    if (S_(res).travelOn === false && !isGM(res)) throw new HttpError(403, 'Travel is turned off in this world');
    next();
  });
  const changed = (w: string, what: string) => d.hub.emit(w, 'travel', { what }, everyone);

  const num = (v: unknown, field: string, min: number, max: number, optional = false): number | null => {
    if ((v === undefined || v === null || v === '') && optional) return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n < min || n > max) throw new HttpError(400, `${field} must be a number from ${min} to ${max}`);
    return n;
  };
  const pt = (v: any, f: string): Pt => ({ x: num(v?.x, `${f}.x`, 0, 100)!, y: num(v?.y, `${f}.y`, 0, 100)! });
  const mapIdOf = (v: unknown) => {
    const m = str(v ?? 'world', 'mapId', { max: 60 }).trim() || 'world';
    if (!/^[\w:.-]{1,60}$/.test(m)) throw new HttpError(400, 'mapId has odd characters');
    return m;
  };
  /** A library page this viewer may open (players: one shared with them), as { id, title }; null when none is given. */
  const pageOf = (res: Response, v: unknown) => {
    if (v === undefined || v === null || v === '') return null;
    try { const p: any = d.library.get(W(res), str(v, 'pageId', { max: 300 }), ctx(res).viewer); return { id: String(p.id), title: String(p.title) }; } catch { throw new HttpError(400, 'Pick a library page of this world you can open'); }
  };
  /** The page as this viewer may see it, or null. */
  const pageView = (res: Response, pid: string | null) => {
    if (!pid) return null;
    try { const p: any = d.library.get(W(res), pid, ctx(res).viewer); return { id: String(p.id), title: String(p.title) }; } catch { return null; }
  };
  const legsIn = (v: unknown, n: number): Leg[] => {
    const arr = Array.isArray(v) ? v : [];
    const out: Leg[] = [];
    for (let i = 0; i < n; i++) {
      const l: any = arr[i] ?? {};
      const terrain = l.terrain === undefined ? 'road' : oneOf(l.terrain, `legs[${i}].terrain`, TERRAINS);
      const dist = num(l.dist, `legs[${i}].dist`, 0, 100000, true);
      out.push(dist == null ? { terrain } : { terrain, dist });
    }
    return out;
  };

  // ---- views ----

  const playersOf = (w: string) => memberIds(db, w, ['player']);
  const votesOf = (rt: RouteRow, w: string, viewer: string, mode: string) => {
    const rows = all<{ account_id: string; yes: number }>(db, 'SELECT account_id, yes FROM travel_votes WHERE route_id = ?', rt.id);
    const players = playersOf(w);
    const yes = rows.filter((v) => v.yes && players.includes(v.account_id)).length;
    const no = rows.filter((v) => !v.yes && players.includes(v.account_id)).length;
    const needed = mode === 'gm' ? null : mode === 'any' ? 1 : mode === 'all' ? players.length : Math.floor(players.length / 2) + 1;
    return { yes, no, needed, players: players.length, mine: rows.find((v) => v.account_id === viewer)?.yes ?? null };
  };
  const routeView = (res: Response, rt: RouteRow) => {
    const ts = TS(res);
    const plan = planFor(db, rt, ts);
    const pts = pointsOf(rt);
    const nm = names(db, W(res));
    const pos = rt.status === 'active' || (rt.status === 'chosen' && rt.progress > 0) ? pointAt(pts, plan, rt.progress) : null;
    return {
      id: rt.id, planId: rt.plan_id, name: rt.name, mapId: rt.map_id, pic: rt.pic, aspect: rt.aspect, points: pts, legs: plan.legs,
      dist: plan.dist, days: plan.days, unit: plan.unit, perDay: plan.perDay, scaled: plan.scaled,
      distText: fmtDist(plan.dist, plan.unit), daysText: fmtDays(plan.days),
      toLabel: rt.to_label, toPage: pageView(res, rt.to_page_id), status: rt.status, visibility: rt.visibility,
      progress: rt.progress, delay: rt.extra_days, at: pos?.at ?? null, leg: pos?.leg ?? null,
      left: plan.days == null ? null : Math.max(0, plan.days - rt.progress) + rt.extra_days,
      votes: votesOf(rt, W(res), me(res), String(S_(res).travelApprove ?? 'majority')),
      proposedBy: rt.proposed_by ? (rt.proposed_by === me(res) ? 'You' : nm[rt.proposed_by] ?? 'Someone') : null,
      mine: rt.proposed_by === me(res), note: rt.note, createdAt: rt.created_at,
      comments: all<any>(db, 'SELECT * FROM (SELECT *, rowid AS n FROM travel_comments WHERE route_id = ? ORDER BY at DESC, rowid DESC LIMIT 50) ORDER BY at, n', rt.id)
        .map((c) => ({ id: c.id, by: c.account_id === me(res) ? 'You' : nm[c.account_id] ?? 'GM', mine: c.account_id === me(res), text: c.text, at: c.at })),
    };
  };
  const canSeeRoute = (res: Response, rt: RouteRow) => isGM(res) || rt.visibility === 'party';
  const canSeePlan = (res: Response, p: PlanRow) => isGM(res) || p.visibility === 'party';
  const planView = (res: Response, p: PlanRow) => {
    const nm = names(db, W(res));
    const rts = all<RouteRow>(db, "SELECT * FROM travel_routes WHERE plan_id = ? AND status IN ('proposed', 'chosen', 'active')", p.id).filter((rt) => canSeeRoute(res, rt));
    const chosen = p.route_id ? rts.find((rt) => rt.id === p.route_id) ?? null : null;
    const plan = chosen ? planFor(db, chosen, TS(res)) : null;
    return {
      id: p.id, name: p.name, status: p.status, visibility: p.visibility, note: p.note,
      fromLabel: p.from_label || null, fromPage: pageView(res, p.from_page_id), toLabel: p.to_label || null, toPage: pageView(res, p.to_page_id),
      mapId: p.map_id, from: p.from_x != null ? { x: p.from_x, y: p.from_y } : null, to: p.to_x != null ? { x: p.to_x, y: p.to_y } : null,
      routeId: chosen?.id ?? null, proposals: rts.filter((rt) => rt.status === 'proposed').length,
      distText: plan ? fmtDist(plan.dist, plan.unit) : null, daysText: plan ? fmtDays(plan.days) : null,
      left: plan?.days == null || !chosen ? null : Math.max(0, plan.days - chosen.progress) + chosen.extra_days,
      started: !!chosen && chosen.progress > 0,
      createdBy: p.created_by ? (p.created_by === me(res) ? 'You' : nm[p.created_by] ?? 'GM') : null, mine: p.created_by === me(res), createdAt: p.created_at,
    };
  };
  const poiVisible = (res: Response, p: PoiRow) => isGM(res) || !p.hidden || !!p.found_at;
  const poiView = (res: Response, p: PoiRow) => {
    const gm = isGM(res);
    return {
      id: p.id, mapId: p.map_id, x: p.x, y: p.y, radius: p.radius, name: p.name, kind: p.kind, note: p.note,
      page: pageView(res, p.page_id), found: !!p.found_at, place: p.place || null,
      ...(gm ? { gmNote: p.gm_note, effect: p.effect, extraDays: p.extra_days, templateId: p.template_id, hidden: !!p.hidden, madeBy: p.made_by, trigger: trigOf(p), triggerText: trigOf(p) ? trigText(W(res), trigOf(p)!, p) : null, firedAt: p.fired_at } : {}),
    };
  };
  const whereView = (res: Response) => {
    const s = stateRow(db, W(res));
    const rt = s.route_id ? one<RouteRow>(db, "SELECT * FROM travel_routes WHERE id = ? AND world_id = ? AND status = 'active'", s.route_id, W(res)) : null;
    const ts = TS(res);
    const plan = rt ? planFor(db, rt, ts) : null;
    const pos = rt && plan ? pointAt(pointsOf(rt), plan, rt.progress) : null;
    const terrain = pos && plan ? plan.legs[pos.leg]?.terrain ?? null : null;
    return {
      placeLabel: s.place_label || null, placePage: pageView(res, s.place_page_id), mapId: s.map_id, x: s.x, y: s.y,
      route: rt ? { id: rt.id, name: rt.name, toLabel: rt.to_label, toPage: pageView(res, rt.to_page_id), dayOn: Math.floor(rt.progress) + 1, left: plan!.days == null ? null : Math.max(0, plan!.days - rt.progress) + rt.extra_days } : null,
      terrain, terrainLabel: terrain ? TERRAIN_LABEL[terrain as Terrain] : null, place: terrain ? TERRAIN_PLACE[terrain as Terrain] : null,
      plan: (() => { const p = one<PlanRow>(db, "SELECT * FROM travel_plans WHERE world_id = ? AND status = 'active'", W(res)); return p && canSeePlan(res, p) ? { id: p.id, name: p.name, fromLabel: p.from_label || null, toLabel: p.to_label || null } : null; })(),
      onTheRoad: !!rt && !s.place_label, updatedAt: s.updated_at || null,
      // An empty answer sent small models off (they answered "the party is in Saltmarsh" to a question about distance).
      ...(!s.place_label && !rt && s.x == null ? { note: 'Nothing is recorded for travel yet: no place, map spot or route. Distances and travel times between places are in the library pages (search_library).' } : {}),
    };
  };
  const logView = (res: Response, l: any, nm: Record<string, string>) => ({
    id: l.id, kind: l.kind, text: l.text, placeLabel: l.place_label || null, placePage: pageView(res, l.place_page_id), mapId: l.map_id, x: l.x, y: l.y,
    status: l.status, visibility: l.visibility, by: l.by ? (l.by === me(res) ? 'You' : nm[l.by] ?? 'GM') : 'Alexandria', mine: l.by === me(res), at: l.at,
    worldMinutes: l.world_minutes,
  });
  const logList = (res: Response, limit = 100) => {
    const nm = names(db, W(res));
    const rows = isGM(res)
      ? all<any>(db, "SELECT * FROM travel_log WHERE world_id = ? AND status != 'rejected' ORDER BY at DESC, rowid DESC LIMIT ?", W(res), limit)
      : all<any>(db, "SELECT * FROM travel_log WHERE world_id = ? AND visibility = 'party' AND (status = 'ok' OR by = ?) ORDER BY at DESC, rowid DESC LIMIT ?", W(res), me(res), limit);
    return rows.map((l) => logView(res, l, nm));
  };

  // ---- writes shared by routes, tools and the day step ----

  const addLog = (w: string, e: { kind: LogKind; text: string; placeLabel?: string; placePageId?: string | null; mapId?: string | null; x?: number | null; y?: number | null; routeId?: string | null; poiId?: string | null; status?: string; visibility?: string; by: string | null }) => {
    const lid = newId('tl_');
    let minutes: number | null = null;
    try { minutes = getClock(db, w).minutes; } catch { /* no clock yet */ }
    run(db, 'INSERT INTO travel_log (id, world_id, kind, text, place_label, place_page_id, map_id, x, y, route_id, poi_id, status, visibility, world_minutes, by, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      lid, w, e.kind, e.text.slice(0, 500), (e.placeLabel ?? '').slice(0, 120), e.placePageId ?? null, e.mapId ?? null, e.x ?? null, e.y ?? null, e.routeId ?? null, e.poiId ?? null, e.status ?? 'ok', e.visibility ?? 'party', minutes, e.by, now());
    return lid;
  };
  /** Keep "where the party is" on the assistants' session-cache shelves (the GM's, and each player's), so Minerva and every Squire know it. */
  const remember = (res: Response) => {
    const w = W(res);
    try {
      const v = whereView(res);
      const at = v.placeLabel ? `The party is at ${v.placeLabel}.` : v.route ? `The party is on the road to ${v.route.toLabel || v.route.name || 'somewhere'}, day ${v.route.dayOn}${v.terrainLabel ? `, in ${v.terrainLabel.toLowerCase()}` : ''}.` : '';
      if (!at) return;
      const left = v.route?.left != null ? ` About ${fmtDays(v.route.left)} of travel left.` : '';
      const text = `${at}${left} (Map: ${v.mapId}.)`;
      keepNote(db, w, GM_SHELF, { title: 'Where the party is', text, source: 'travel', by: 'auto' });
      for (const p of playersOf(w)) keepNote(db, w, p, { title: 'Where the party is', text, source: 'travel', by: 'auto' });
    } catch { /* the cache is a help, never a reason to fail */ }
  };
  const setPlace = (res: Response, p: { mapId?: string; x?: number | null; y?: number | null; placeLabel?: string; placePageId?: string | null; routeId?: string | null }) => {
    const cur = stateRow(db, W(res));
    saveState(db, W(res), {
      map_id: p.mapId ?? cur.map_id, x: p.x === undefined ? cur.x : p.x, y: p.y === undefined ? cur.y : p.y,
      place_label: p.placeLabel === undefined ? cur.place_label : p.placeLabel, place_page_id: p.placePageId === undefined ? cur.place_page_id : p.placePageId,
      route_id: p.routeId === undefined ? cur.route_id : p.routeId,
    }, now());
    // The party's pin on a linked LegendKeeper map follows.
    const s2 = stateRow(db, W(res));
    if (s2.x != null && s2.y != null && (s2.x !== cur.x || s2.y !== cur.y || s2.map_id !== cur.map_id)) lkPush(d, W(res), s2.map_id, { x: s2.x, y: s2.y });
  };
  /** After a change: if the party's place is not what it was, tell the shops (arrive in the new town, leave the old). */
  const tellShops = (res: Response, before: { place_label: string; place_page_id: string | null }) => {
    const now_ = stateRow(db, W(res));
    if (now_.place_label === before.place_label && now_.place_page_id === before.place_page_id) return;
    const o = { by: me(res), via: 'travel' };
    // A town that matches the new place's page, or else its name, opens; none (open country, a camp) leaves the old town.
    const hit = (now_.place_page_id && arrive(d, W(res), { pageId: now_.place_page_id }, o))
      || (now_.place_label && arrive(d, W(res), { name: now_.place_label }, o));
    if (!hit && (before.place_label || before.place_page_id)) arrive(d, W(res), null, o);
  };
  /** The party leaves the route they are on: a plan's route waits ('chosen', progress kept) to be picked up again. */
  const pauseActive = (w: string, except: string | null) => {
    run(db, "UPDATE travel_routes SET status = CASE WHEN plan_id IS NULL THEN 'replaced' ELSE 'chosen' END, updated_at = ? WHERE world_id = ? AND status = 'active' AND id != ?", now(), w, except ?? '');
    run(db, "UPDATE travel_plans SET status = 'open', updated_at = ? WHERE world_id = ? AND status = 'active' AND (route_id IS NULL OR route_id != ?)", now(), w, except ?? '');
  };
  const activate = (res: Response, rt: RouteRow) => {
    const before0 = stateRow(db, W(res));
    const w = W(res);
    // A paused plan route picks up where they stopped; anything else starts from its first point.
    const resume = rt.status === 'chosen' && rt.progress > 0;
    const plan = rt.plan_id ? one<PlanRow>(db, 'SELECT * FROM travel_plans WHERE id = ?', rt.plan_id) : null;
    tx(db, () => {
      pauseActive(w, rt.id);
      if (plan) {
        run(db, "UPDATE travel_routes SET status = 'proposed', updated_at = ? WHERE plan_id = ? AND status = 'chosen' AND id != ?", now(), plan.id, rt.id);
        run(db, "UPDATE travel_plans SET status = 'active', route_id = ?, updated_at = ? WHERE id = ?", rt.id, now(), plan.id);
      }
      run(db, `UPDATE travel_routes SET status = 'active', visibility = 'party'${resume ? '' : ", progress = 0, passed = '[]'"}, updated_at = ? WHERE id = ?`, now(), rt.id);
      const from = stateRow(db, w);
      const pts = pointsOf(rt);
      const at = resume ? pointAt(pts, planFor(db, rt, TS(res)), rt.progress).at : pts[0];
      const dest = rt.to_label || plan?.to_label || rt.name || 'the next stop';
      addLog(w, { kind: 'depart', text: resume ? `Back on the road to ${dest}.` : `Set out${from.place_label ? ` from ${from.place_label}` : ''} for ${dest}${rt.name && rt.to_label ? ` by ${rt.name}` : ''}.`, placeLabel: from.place_label, placePageId: from.place_page_id, mapId: rt.map_id, x: at.x, y: at.y, routeId: rt.id, by: me(res) });
      setPlace(res, { mapId: rt.map_id, x: at.x, y: at.y, placeLabel: '', placePageId: null, routeId: rt.id });
    });
    remember(res);
    tellShops(res, before0);
  };
  /** A route won its vote (or the GM approved it). On its own it is travelled now; in a plan it becomes that plan's
   * route and waits: the party sets out on it with Travel a day (or Set out) once the plan is the active one. */
  const choose = (res: Response, rt: RouteRow) => {
    const plan = rt.plan_id ? one<PlanRow>(db, 'SELECT * FROM travel_plans WHERE id = ?', rt.plan_id) : null;
    if (!plan) { activate(res, rt); return 'active'; }
    const pts = pointsOf(rt);
    const a = pts[0], b = pts[pts.length - 1];
    tx(db, () => {
      run(db, "UPDATE travel_routes SET status = 'proposed', updated_at = ? WHERE plan_id = ? AND status = 'chosen' AND id != ?", now(), plan.id, rt.id);
      run(db, "UPDATE travel_routes SET status = 'chosen', progress = 0, passed = '[]', updated_at = ? WHERE id = ?", now(), rt.id);
      run(db, 'UPDATE travel_plans SET route_id = ?, map_id = ?, from_x = ?, from_y = ?, to_x = ?, to_y = ?, status = ?, updated_at = ? WHERE id = ?',
        rt.id, rt.map_id, a.x, a.y, b.x, b.y, plan.status === 'done' ? 'open' : plan.status, now(), plan.id);
      // The active plan's marker waits at the start of its new route.
      if (plan.status === 'active' && !stateRow(db, W(res)).route_id) setPlace(res, { mapId: rt.map_id, x: a.x, y: a.y });
    });
    return 'chosen';
  };
  /** After a vote: on when enough players said yes, off when most said no. */
  const settleVotes = (res: Response, rt: RouteRow) => {
    const mode = String(S_(res).travelApprove ?? 'majority');
    const v = votesOf(rt, W(res), me(res), mode);
    if (v.needed != null && v.yes >= v.needed && v.players > 0) return choose(res, rt);
    if (v.players > 0 && v.no > v.players / 2) { run(db, "UPDATE travel_routes SET status = 'rejected', updated_at = ? WHERE id = ?", now(), rt.id); return 'rejected'; }
    return rt.status;
  };

  /** Move along the active route by `days` of travel: delays eat time first, POIs passed are found, arrival ends it. */
  const travelDays = (res: Response, days: number, clock: boolean) => {
    const before0 = stateRow(db, W(res));
    const w = W(res);
    const s = stateRow(db, w);
    let rt = s.route_id ? one<RouteRow>(db, "SELECT * FROM travel_routes WHERE id = ? AND world_id = ? AND status = 'active'", s.route_id, w) : null;
    // The active plan's chosen route: the first day sets out on it.
    if (!rt) {
      const ready = one<RouteRow>(db, "SELECT r.* FROM travel_plans p JOIN travel_routes r ON r.id = p.route_id WHERE p.world_id = ? AND p.status = 'active' AND r.status = 'chosen'", w);
      if (ready) { activate(res, ready); rt = routeRow(db, w, ready.id); }
    }
    if (!rt) throw new HttpError(400, 'The party has no route yet. Approve a route first');
    const ts = TS(res);
    const plan = planFor(db, rt, ts);
    if (plan.days == null) throw new HttpError(400, 'This route has no distance yet. Set the map scale with the ruler on the Map page, or type a distance for each leg');
    const total = plan.days;
    const pts = pointsOf(rt);
    const lost = Math.min(rt.extra_days, days);
    const move = days - lost;
    const before = rt.progress;
    const after = Math.min(total, before + move);
    const path = stretch(pts, plan, before, after);
    const passed = new Set(parseJson<string[]>(rt.passed, []));
    const near: PoiRow[] = all<PoiRow>(db, 'SELECT * FROM travel_pois WHERE world_id = ? AND map_id = ?', w, rt.map_id)
      .filter((p) => !passed.has(p.id) && distToPath(p, path, rt.aspect) <= p.radius / 100);
    let delay = rt.extra_days - lost;
    const pos = pointAt(pts, plan, after);
    const dayN = Math.max(1, Math.ceil(after - 1e-9));
    const walked = distBetween(plan, before, after);
    tx(db, () => {
      if (lost > 0) addLog(w, { kind: 'day', text: `Held up for ${fmtDays(lost)}.`, mapId: rt.map_id, x: pos.at.x, y: pos.at.y, routeId: rt.id, by: me(res) });
      if (after > before) addLog(w, { kind: 'day', text: `Day ${dayN} on the road${rt.to_label ? ` to ${rt.to_label}` : ''}: about ${fmtDist(walked.dist, plan.unit)}${walked.terrain ? ` ${TERRAIN_THROUGH[walked.terrain]}` : ''}.`, mapId: rt.map_id, x: pos.at.x, y: pos.at.y, routeId: rt.id, by: me(res) });
      for (const p of near) {
        passed.add(p.id);
        delay += p.extra_days;
        const seen = !p.hidden || !!p.found_at;
        addLog(w, { kind: 'poi', text: seen ? `Came near ${p.name}.${p.note ? ` ${p.note}` : ''}` : `Near the hidden ${p.name} (players do not know yet).`, mapId: p.map_id, x: p.x, y: p.y, routeId: rt.id, poiId: p.id, visibility: seen ? 'party' : 'gm', by: null });
      }
      const done = after >= total - 1e-9 && delay <= 1e-9;
      run(db, 'UPDATE travel_routes SET progress = ?, extra_days = ?, passed = ?, status = ?, updated_at = ? WHERE id = ?', after, Math.max(0, delay), JSON.stringify([...passed]), done ? 'done' : 'active', now(), rt.id);
      if (done) {
        addLog(w, { kind: 'arrive', text: `Arrived at ${rt.to_label || 'the end of the route'}.`, placeLabel: rt.to_label, placePageId: rt.to_page_id, mapId: rt.map_id, x: pos.at.x, y: pos.at.y, routeId: rt.id, by: me(res) });
        setPlace(res, { mapId: rt.map_id, x: pos.at.x, y: pos.at.y, placeLabel: rt.to_label || '', placePageId: rt.to_page_id, routeId: null });
        if (rt.plan_id) run(db, "UPDATE travel_plans SET status = 'done', updated_at = ? WHERE id = ?", now(), rt.plan_id);
      } else setPlace(res, { mapId: rt.map_id, x: pos.at.x, y: pos.at.y, ...(after > before ? { placeLabel: '', placePageId: null } : {}) });
    });
    // The clock keeps its own transaction (and log line).
    if (clock && S_(res).travelAdvanceClock !== false) {
      const minutes = Math.round(days * 1440);
      if (minutes >= 1) advance(db, d.hub, w, minutes, `Travel${rt.to_label ? ` to ${rt.to_label}` : ''}: ${fmtDays(days)}`, me(res));
    }
    remember(res);
    tellShops(res, before0);
    changed(w, 'day');
    if (near.length) d.hub.emit(w, 'travel-near', { pois: near.map((p) => p.id) }, gmOnly);
    return { where: whereView(res), route: routeView(res, routeRow(db, w, rt.id)), near: near.map((p) => poiView(res, p)), arrived: after >= total - 1e-9 && delay <= 1e-9, nearRows: near };
  };

  // ---- zone triggers: what starts when the party comes into a POI's reach ----

  const players = (w: string) => memberIds(db, w, ['player']);
  const inside = (p: PoiRow, at: { x: number | null; y: number | null }) => at.x != null && at.y != null && distToPath(p, [{ x: at.x, y: at.y! }], 1.6) <= p.radius / 100;
  const trigOf = (p: PoiRow): Trigger | null => (p.trig ? parseJson<Trigger | null>(p.trig, null) : null);
  function triggerIn(w: string, v: any): Trigger {
    if (!v || typeof v !== 'object') throw new HttpError(400, 'trigger must be an object');
    const what = oneOf(v.what, 'trigger.what', ['event', 'check'] as const);
    const who = v.who === undefined ? 'party' : oneOf(v.who, 'trigger.who', ['party', 'one', 'some', 'list'] as const);
    const out: Trigger = { what, mode: v.mode === 'ask' ? 'ask' : 'auto', who, once: v.once !== false };
    if (who === 'some') out.count = num(v.count ?? 2, 'trigger.count', 1, 20)!;
    if (who === 'list') {
      const ps = new Set(players(w));
      const ids = Array.isArray(v.ids) ? [...new Set(v.ids.map(String))] as string[] : [];
      if (!ids.length || ids.some((x) => !ps.has(x))) throw new HttpError(400, 'trigger.ids must be players in this world');
      out.ids = ids;
    }
    if (what === 'check') {
      const c = v.check ?? {};
      out.check = {
        kind: c.kind === undefined ? 'save' : oneOf(c.kind, 'trigger.check.kind', CHECK_KINDS), skill: str(c.skill ?? 'Dexterity', 'trigger.check.skill', { max: 40 }).trim() || 'Dexterity',
        dc: num(c.dc ?? 12, 'trigger.check.dc', 1, 40)!, prompt: str(c.prompt, 'trigger.check.prompt', { max: 500, optional: true }).trim(),
        ...(c.successText ? { successText: str(c.successText, 'trigger.check.successText', { max: 1000 }).trim() } : {}),
        ...(c.failText ? { failText: str(c.failText, 'trigger.check.failText', { max: 1000 }).trim() } : {}),
      };
    }
    return out;
  }
  /** "Dexterity save DC 13 for one player", for the GM. */
  const trigText = (w: string, t: Trigger, p: PoiRow) => {
    const nm = names(db, w);
    const whom = t.who === 'party' ? 'the whole party' : t.who === 'one' ? 'one player at random' : t.who === 'some' ? `${t.count} players at random` : (t.ids ?? []).map((x) => nm[x] ?? 'a player').join(', ');
    const what = t.what === 'check' && t.check ? `${t.check.skill} ${t.check.kind === 'save' ? 'save' : t.check.kind === 'passive' ? '(passive)' : t.check.kind === 'group' ? 'group check' : 'check'} DC ${t.check.dc}` : p.template_id ? 'its story event' : `a random ${p.place ? PLACE_LABEL[p.place as Place].toLowerCase() : 'story'} event`;
    return `${what} for ${whom}${t.mode === 'ask' ? ', after you say so' : ''}${t.once ? ', once' : ''}`;
  };
  const pick = <T,>(xs: T[], n: number) => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a.slice(0, n); };
  /** Send what the trigger says, as the GM (story events and quick checks keep their own rules and screens). */
  const fireOne = async (req: Request, res: Response, p: PoiRow, t: Trigger) => {
    const w = W(res);
    const all_ = players(w);
    const to = t.who === 'party' ? all_ : t.who === 'one' ? pick(all_, 1) : t.who === 'some' ? pick(all_, t.count ?? 2) : (t.ids ?? []).filter((x) => all_.includes(x));
    if (!to.length) throw new HttpError(400, 'No players to send it to');
    const terrain = whereView(res).place;
    // Players read the title and prompt: a place they have not found yet keeps its name.
    const label = p.hidden && !p.found_at ? 'Something nearby' : p.name;
    if (t.what === 'event') {
      if (!isPartOn('encounters') || partOffIn(db, w, 'encounters')) throw new HttpError(409, 'Story events need the Encounters addon, which is not on in this world');
      await selfCall(req, w, 'POST', '/encounters', p.template_id ? { accountIds: to, templateId: p.template_id } : { accountIds: to, place: p.place || terrain || 'road', from: 'any' });
    } else {
      const c = t.check!;
      await selfCall(req, w, 'POST', '/quick-events', {
        kind: c.kind, title: label, prompt: c.prompt || `${label}: make a ${c.skill} ${c.kind === 'save' ? 'saving throw' : 'check'}.`, skill: c.skill, dc: c.dc,
        ...(t.who === 'party' ? {} : { audience: to }), ...(c.successText ? { successText: c.successText } : {}), ...(c.failText ? { failText: c.failText } : {}),
      });
    }
    const nm = names(db, w);
    const text = `${p.name}: ${trigText(w, { ...t, mode: 'auto', once: false }, p).replace(/ for .*$/, '')} sent to ${t.who === 'party' ? 'the party' : to.map((x) => nm[x] ?? 'a player').join(', ')}.`;
    addLog(w, { kind: 'poi', text, mapId: p.map_id, x: p.x, y: p.y, poiId: p.id, visibility: 'gm', by: me(res) });
    return text;
  };
  /** The party came into these POIs' reach: run the automatic triggers, queue the ones that ask the GM first. */
  const zoneTriggers = async (req: Request, res: Response, pois: PoiRow[]) => {
    const w = W(res);
    const out: { poiId: string; name: string; status: 'sent' | 'waiting' | 'failed'; text: string }[] = [];
    for (const p of pois) {
      const t = trigOf(p);
      if (!t || (t.once && p.fired_at)) continue;
      run(db, 'UPDATE travel_pois SET fired_at = ? WHERE id = ?', now(), p.id);
      // Marked first, so a second move while it is being sent can't send it twice; taken back if the send fails.
      if (t.mode === 'ask') {
        run(db, 'INSERT INTO travel_triggers (id, world_id, poi_id, status, at) VALUES (?, ?, ?, ?, ?)', newId('tt_'), w, p.id, 'waiting', now());
        out.push({ poiId: p.id, name: p.name, status: 'waiting', text: trigText(w, t, p) });
        continue;
      }
      try { out.push({ poiId: p.id, name: p.name, status: 'sent', text: await fireOne(req, res, p, t) }); }
      catch (e: any) { run(db, 'UPDATE travel_pois SET fired_at = ? WHERE id = ?', p.fired_at, p.id); out.push({ poiId: p.id, name: p.name, status: 'failed', text: String(e?.message ?? e) }); }
    }
    if (out.length) { d.hub.emit(w, 'travel-trigger', { triggers: out }, gmOnly); changed(w, 'trigger'); }
    return out;
  };
  const waitingTriggers = (res: Response) => all<any>(db, "SELECT p.*, t.id AS tid, t.at AS tat FROM travel_triggers t JOIN travel_pois p ON p.id = t.poi_id WHERE t.world_id = ? AND t.status = 'waiting' ORDER BY t.at", W(res))
    .map((row) => { const t = trigOf(row); return { id: row.tid, poiId: row.id, name: row.name, text: t ? trigText(W(res), t, row) : '', at: row.tat }; });
  r.post('/triggers/:tid/run', requireGM, async (req, res) => {
    const w = W(res);
    const row = one<any>(db, "SELECT * FROM travel_triggers WHERE id = ? AND world_id = ? AND status = 'waiting'", String(req.params.tid), w);
    if (!row) throw new HttpError(404, 'Nothing waiting with that id');
    const p = poiRow(db, w, row.poi_id);
    const t = trigOf(p);
    if (!t) throw new HttpError(400, 'That point of interest has no trigger any more');
    const text = await fireOne(req, res, p, t);
    run(db, "UPDATE travel_triggers SET status = 'done', result = ? WHERE id = ?", text, row.id);
    changed(w, 'trigger');
    res.json({ ok: true, text });
  });
  r.post('/triggers/:tid/skip', requireGM, (req, res) => {
    const n = run(db, "UPDATE travel_triggers SET status = 'skipped' WHERE id = ? AND world_id = ? AND status = 'waiting'", String(req.params.tid), W(res));
    if (!n) throw new HttpError(404, 'Nothing waiting with that id');
    changed(W(res), 'trigger');
    res.json({ ok: true });
  });
  /** GM: run a POI's trigger now, wherever the party is (to try it, or because they came another way). */
  r.post('/pois/:pid/fire', requireGM, async (req, res) => {
    const p = poiRow(db, W(res), String(req.params.pid));
    const t = trigOf(p);
    if (!t) throw new HttpError(400, 'This point of interest has no trigger');
    const text = await fireOne(req, res, p, t);
    run(db, 'UPDATE travel_pois SET fired_at = ? WHERE id = ?', now(), p.id);
    changed(W(res), 'trigger');
    res.json({ ok: true, text });
  });

  // ---- read ----

  r.get('/', (_req, res) => {
    const w = W(res);
    const ts = TS(res);
    const s = S_(res);
    const rts = all<RouteRow>(db, "SELECT * FROM travel_routes WHERE world_id = ? AND (status IN ('proposed', 'chosen', 'active') OR updated_at > ?) ORDER BY status = 'active' DESC, created_at DESC LIMIT 60", w, new Date(Date.now() - 30 * 864e5).toISOString())
      .filter((rt) => canSeeRoute(res, rt));
    res.json({
      on: s.travelOn !== false,
      settings: {
        unit: ts.unit, perDay: ts.perDay, approve: s.travelApprove ?? 'majority', playerLog: s.travelPlayerLog ?? 'review', playersPropose: s.travelPlayersPropose !== false, advanceClock: s.travelAdvanceClock !== false,
        terrains: TERRAINS.map((t) => ({ id: t, label: TERRAIN_LABEL[t], factor: ts.factors[t] })),
        poiKinds: POI_KINDS, places: PLACES.map((p) => ({ id: p, label: PLACE_LABEL[p] })),
      },
      where: whereView(res),
      plans: all<PlanRow>(db, "SELECT * FROM travel_plans WHERE world_id = ? AND (status != 'done' OR updated_at > ?) ORDER BY status = 'active' DESC, created_at LIMIT ?", w, new Date(Date.now() - 30 * 864e5).toISOString(), MAX_PLANS)
        .filter((p) => canSeePlan(res, p)).map((p) => planView(res, p)),
      routes: rts.map((rt) => routeView(res, rt)),
      pois: all<PoiRow>(db, 'SELECT * FROM travel_pois WHERE world_id = ? ORDER BY name', w).filter((p) => poiVisible(res, p)).map((p) => poiView(res, p)),
      log: logList(res),
      pending: isGM(res) ? all<any>(db, "SELECT * FROM travel_log WHERE world_id = ? AND status = 'pending' ORDER BY at", w).map((l) => logView(res, l, names(db, w))) : [],
      ...(isGM(res) ? { legendKeeper: lkView(lkRow(db, w)), triggers: waitingTriggers(res) } : {}),
    });
    // The GM looking at travel reads the LegendKeeper pin back, at most once a minute, in the background.
    const l = isGM(res) ? lkRow(db, w) : null;
    if (l && (!l.pulled_at || Date.now() - Date.parse(l.pulled_at) > 60_000)) void pullLk(res).catch(() => {});
  });
  r.get('/where', (_req, res) => { res.json(whereView(res)); });
  /** What is around the party: the POIs near them (three times their radius), the terrain, and which story events fit. */
  r.get('/around', (_req, res) => {
    const w = W(res);
    const v = whereView(res);
    const s = stateRow(db, w);
    const rt = s.route_id ? one<RouteRow>(db, 'SELECT aspect FROM travel_routes WHERE id = ?', s.route_id) : null;
    const aspect = rt?.aspect ?? 1.6;
    const pois = s.x == null || s.y == null ? [] : all<PoiRow>(db, 'SELECT * FROM travel_pois WHERE world_id = ? AND map_id = ?', w, s.map_id)
      .filter((p) => poiVisible(res, p))
      .map((p) => ({ p, d: distToPath(p, [{ x: s.x!, y: s.y! }], aspect) }))
      .filter((x) => x.d <= (x.p.radius * 3) / 100)
      .sort((a, b) => a.d - b.d)
      .map((x) => ({ ...poiView(res, x.p), inside: x.d <= x.p.radius / 100 }));
    const places = [...new Set([v.place, ...pois.filter((p) => p.inside && p.place).map((p) => p.place)].filter(Boolean))] as Place[];
    res.json({ where: v, pois, places: places.map((p) => ({ id: p, label: PLACE_LABEL[p] })) });
  });
  r.get('/log', (req, res) => { res.json(logList(res, Math.min(500, Math.max(1, Number(req.query.limit) || 100)))); });

  // ---- the party's spot ----

  r.put('/where', requireGM, async (req, res) => {
    const before0 = stateRow(db, W(res));
    const b = req.body ?? {};
    const page = pageOf(res, b.placePageId);
    const placeLabel = str(b.placeLabel, 'placeLabel', { max: 120, optional: true }).trim() || page?.title || '';
    const hasSpot = b.x !== undefined && b.x !== null;
    const spot = hasSpot ? pt(b, 'where') : null;
    const mapId = b.mapId === undefined ? undefined : mapIdOf(b.mapId);
    // Moving by hand leaves the route (unless keepRoute): the party is wherever the GM put them.
    // keepPlace: only the marker moves (the GM dragging it on the map); the place name and the route stay.
    setPlace(res, { mapId, ...(spot ? spot : {}), ...(b.keepPlace === true ? {} : { placeLabel, placePageId: page?.id ?? null }), ...(b.keepRoute || b.keepPlace === true ? {} : { routeId: null }) });
    if (!b.keepRoute && b.keepPlace !== true) pauseActive(W(res), null);
    if (b.log !== false) addLog(W(res), { kind: placeLabel ? 'arrive' : 'move', text: placeLabel ? `The party is at ${placeLabel}.` : 'The party moved.', placeLabel, placePageId: page?.id ?? null, mapId: mapId ?? stateRow(db, W(res)).map_id, x: spot?.x ?? null, y: spot?.y ?? null, by: me(res) });
    remember(res);
    tellShops(res, before0);
    changed(W(res), 'where');
    // Coming into a POI's reach by hand (the Party tool, a drag) counts too.
    const after0 = stateRow(db, W(res));
    const entered = spot && after0.x != null ? all<PoiRow>(db, "SELECT * FROM travel_pois WHERE world_id = ? AND map_id = ? AND trig != ''", W(res), after0.map_id)
      .filter((p) => inside(p, after0) && !(before0.map_id === after0.map_id && before0.x != null && inside(p, before0))) : [];
    const triggers = entered.length ? await zoneTriggers(req, res, entered) : [];
    res.json({ ...whereView(res), ...(triggers.length ? { triggers } : {}) });
  });

  // ---- travel log ----

  r.post('/log', (req, res) => {
    const before0 = stateRow(db, W(res));
    const w = W(res);
    const b = req.body ?? {};
    const gm = isGM(res);
    const mode = String(S_(res).travelPlayerLog ?? 'review');
    if (!gm && mode === 'off') throw new HttpError(403, 'Only the GM writes the travel log in this world');
    const kind = b.kind === undefined ? 'note' : oneOf(b.kind, 'kind', LOG_KINDS);
    if (kind === 'day' || kind === 'poi' || kind === 'depart') if (!gm) throw new HttpError(403, 'Only the GM logs that');
    const text = str(b.text, 'text', { max: 500 }).trim();
    if (!text) throw new HttpError(400, 'text is required');
    const page = pageOf(res, b.placePageId);
    const placeLabel = str(b.placeLabel, 'placeLabel', { max: 120, optional: true }).trim() || page?.title || '';
    const spot = b.x !== undefined && b.x !== null ? pt(b, 'spot') : null;
    const mapId = b.mapId === undefined ? null : mapIdOf(b.mapId);
    const visibility = gm && b.visibility === 'gm' ? 'gm' : 'party';
    const moves = MOVES.includes(kind) && (!!placeLabel || !!spot);
    const status = !gm && moves && mode === 'review' ? 'pending' : 'ok';
    const lid = addLog(w, { kind, text, placeLabel, placePageId: page?.id ?? null, mapId, x: spot?.x ?? null, y: spot?.y ?? null, status, visibility, by: me(res) });
    if (status === 'ok' && moves && visibility === 'party') {
      setPlace(res, { ...(mapId ? { mapId } : {}), ...(spot ?? {}), ...(placeLabel ? { placeLabel, placePageId: page?.id ?? null } : {}) });
      remember(res);
      tellShops(res, before0);
    }
    changed(w, 'log');
    if (status === 'pending') d.hub.emit(w, 'travel-pending', { id: lid }, gmOnly);
    res.status(201).json(logView(res, one<any>(db, 'SELECT * FROM travel_log WHERE id = ?', lid), names(db, w)));
  });
  r.post('/log/:lid/accept', requireGM, (req, res) => {
    const before0 = stateRow(db, W(res));
    const w = W(res);
    const l = one<any>(db, "SELECT * FROM travel_log WHERE id = ? AND world_id = ? AND status = 'pending'", String(req.params.lid), w);
    if (!l) throw new HttpError(404, 'No such entry waiting');
    run(db, "UPDATE travel_log SET status = 'ok' WHERE id = ?", l.id);
    if (MOVES.includes(l.kind)) {
      setPlace(res, { ...(l.map_id ? { mapId: l.map_id } : {}), ...(l.x != null ? { x: l.x, y: l.y } : {}), ...(l.place_label ? { placeLabel: l.place_label, placePageId: l.place_page_id } : {}) });
      remember(res);
      tellShops(res, before0);
    }
    changed(w, 'log');
    res.json(logView(res, one<any>(db, 'SELECT * FROM travel_log WHERE id = ?', l.id), names(db, w)));
  });
  r.post('/log/:lid/reject', requireGM, (req, res) => {
    const n = run(db, "UPDATE travel_log SET status = 'rejected' WHERE id = ? AND world_id = ? AND status = 'pending'", String(req.params.lid), W(res));
    if (!n) throw new HttpError(404, 'No such entry waiting');
    changed(W(res), 'log');
    res.json({ ok: true });
  });
  /** Fix an entry's words or place name (the GM any entry, a player their own). It does not move the party again. */
  r.patch('/log/:lid', (req, res) => {
    const l = one<any>(db, 'SELECT * FROM travel_log WHERE id = ? AND world_id = ?', String(req.params.lid), W(res));
    if (!l || (!isGM(res) && (l.by !== me(res) || l.visibility !== 'party'))) throw new HttpError(404, 'No such entry of yours');
    const b = req.body ?? {};
    const text = b.text === undefined ? l.text : str(b.text, 'text', { max: 500 }).trim();
    if (!text) throw new HttpError(400, 'text is required');
    const placeLabel = b.placeLabel === undefined ? l.place_label : str(b.placeLabel, 'placeLabel', { max: 120, optional: true }).trim();
    const visibility = isGM(res) && (b.visibility === 'gm' || b.visibility === 'party') ? b.visibility : l.visibility;
    run(db, 'UPDATE travel_log SET text = ?, place_label = ?, visibility = ? WHERE id = ?', text, placeLabel, visibility, l.id);
    changed(W(res), 'log');
    res.json(logView(res, one<any>(db, 'SELECT * FROM travel_log WHERE id = ?', l.id), names(db, W(res))));
  });
  r.delete('/log/:lid', (req, res) => {
    const l = one<any>(db, 'SELECT * FROM travel_log WHERE id = ? AND world_id = ?', String(req.params.lid), W(res));
    if (!l || (!isGM(res) && (l.by !== me(res) || l.visibility !== 'party'))) throw new HttpError(404, 'No such entry of yours');
    run(db, 'DELETE FROM travel_log WHERE id = ?', l.id);
    changed(W(res), 'log');
    res.json({ ok: true });
  });

  // ---- routes ----

  r.post('/routes', (req, res) => {
    const w = W(res);
    const gm = isGM(res);
    if (!gm && S_(res).travelPlayersPropose === false) throw new HttpError(403, 'Only the GM plans routes in this world');
    const b = req.body ?? {};
    if (!Array.isArray(b.points) || b.points.length < 2 || b.points.length > MAX_POINTS) throw new HttpError(400, `A route needs 2 to ${MAX_POINTS} points`);
    // A double-click to finish lands two clicks on one spot: drop legs with no length (and their terrain).
    const raw: Pt[] = b.points.map((p: any, i: number) => pt(p, `points[${i}]`));
    const rawLegs = legsIn(b.legs, raw.length - 1);
    const points: Pt[] = [raw[0]];
    const legs: Leg[] = [];
    for (let i = 1; i < raw.length; i++) {
      const prev = points[points.length - 1];
      if (Math.abs(raw[i].x - prev.x) < 0.05 && Math.abs(raw[i].y - prev.y) < 0.05) continue;
      points.push(raw[i]); legs.push(rawLegs[i - 1]);
    }
    if (points.length < 2) throw new HttpError(400, 'A route needs two different points');
    const page = pageOf(res, b.toPageId);
    const plan = b.planId ? planRow(db, w, String(b.planId)) : null;
    if (plan && (!canSeePlan(res, plan) || plan.status === 'done')) throw new HttpError(400, 'That plan is not open for routes');
    if ((one<{ n: number }>(db, "SELECT COUNT(*) AS n FROM travel_routes WHERE world_id = ? AND status = 'proposed'", w)?.n ?? 0) >= MAX_ROUTES) throw new HttpError(400, 'Too many proposals waiting; settle some first');
    const rt: RouteRow = {
      id: newId('tr_'), world_id: w, map_id: mapIdOf(b.mapId), pic: str(b.pic ?? 'none', 'pic', { max: 200 }) || 'none', aspect: num(b.aspect ?? 1.6, 'aspect', 0.1, 10)!,
      name: str(b.name, 'name', { max: 120, optional: true }).trim(), points: JSON.stringify(points), legs: JSON.stringify(legs),
      to_label: str(b.toLabel, 'toLabel', { max: 120, optional: true }).trim() || page?.title || plan?.to_label || '', to_page_id: page?.id ?? plan?.to_page_id ?? null,
      status: 'proposed', visibility: gm && b.visibility === 'gm' ? 'gm' : plan?.visibility ?? 'party', plan_id: plan?.id ?? null, progress: 0, extra_days: 0, passed: '[]',
      note: str(b.note, 'note', { max: 500, optional: true }).trim(), proposed_by: me(res), created_at: now(), updated_at: now(),
    };
    run(db, 'INSERT INTO travel_routes (id, world_id, map_id, pic, aspect, name, points, legs, to_label, to_page_id, status, visibility, progress, extra_days, passed, note, proposed_by, created_at, updated_at, plan_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      rt.id, rt.world_id, rt.map_id, rt.pic, rt.aspect, rt.name, rt.points, rt.legs, rt.to_label, rt.to_page_id, rt.status, rt.visibility, 0, 0, '[]', rt.note, rt.proposed_by, rt.created_at, rt.updated_at, rt.plan_id);
    // A plan with no spots yet takes them from its first route, so its marker has somewhere to stand.
    if (plan && plan.from_x == null) run(db, 'UPDATE travel_plans SET map_id = ?, from_x = ?, from_y = ?, to_x = ?, to_y = ? WHERE id = ?', rt.map_id, points[0].x, points[0].y, points[points.length - 1].x, points[points.length - 1].y, plan.id);
    // A player's own proposal counts as their yes.
    if (!gm) { run(db, 'INSERT OR REPLACE INTO travel_votes (route_id, account_id, yes, at) VALUES (?, ?, 1, ?)', rt.id, me(res), now()); settleVotes(res, rt); }
    if (gm && b.activate === true) activate(res, routeRow(db, w, rt.id));
    else if (gm && b.choose === true) choose(res, routeRow(db, w, rt.id));
    changed(w, 'route');
    res.status(201).json(routeView(res, routeRow(db, w, rt.id)));
  });
  r.patch('/routes/:rid', (req, res) => {
    const w = W(res);
    const rt = routeRow(db, w, String(req.params.rid));
    if (!canSeeRoute(res, rt)) throw new HttpError(404, 'No such route');
    const gm = isGM(res);
    if (!gm && (rt.proposed_by !== me(res) || rt.status !== 'proposed')) throw new HttpError(403, 'Only the GM or whoever proposed it, while it is still a proposal');
    const b = req.body ?? {};
    const pts = b.points === undefined ? pointsOf(rt) : (() => {
      if (!Array.isArray(b.points) || b.points.length < 2 || b.points.length > MAX_POINTS) throw new HttpError(400, `A route needs 2 to ${MAX_POINTS} points`);
      return b.points.map((p: any, i: number) => pt(p, `points[${i}]`));
    })();
    const legs = b.legs === undefined && b.points === undefined ? legsOf(rt) : legsIn(b.legs ?? legsOf(rt), pts.length - 1);
    const page = b.toPageId === undefined ? undefined : pageOf(res, b.toPageId);
    run(db, 'UPDATE travel_routes SET name = ?, points = ?, legs = ?, to_label = ?, to_page_id = ?, note = ?, visibility = ?, updated_at = ? WHERE id = ?',
      b.name === undefined ? rt.name : str(b.name, 'name', { max: 120, optional: true }).trim(), JSON.stringify(pts), JSON.stringify(legs),
      b.toLabel === undefined ? (page ? page.title : rt.to_label) : str(b.toLabel, 'toLabel', { max: 120, optional: true }).trim(), page === undefined ? rt.to_page_id : page?.id ?? null,
      b.note === undefined ? rt.note : str(b.note, 'note', { max: 500, optional: true }).trim(), gm && (b.visibility === 'gm' || b.visibility === 'party') ? b.visibility : rt.visibility, now(), rt.id);
    // Changing a proposal's path starts its vote again: nobody voted for this one yet.
    if (b.points !== undefined && rt.status === 'proposed') run(db, 'DELETE FROM travel_votes WHERE route_id = ? AND account_id != ?', rt.id, rt.proposed_by ?? '');
    changed(w, 'route');
    res.json(routeView(res, routeRow(db, w, rt.id)));
  });
  r.post('/routes/:rid/vote', (req, res) => {
    const w = W(res);
    const rt = routeRow(db, w, String(req.params.rid));
    if (!canSeeRoute(res, rt) || rt.status !== 'proposed') throw new HttpError(400, 'That route is not up for a vote');
    if (isGM(res)) throw new HttpError(400, 'The GM approves or turns down a route instead of voting');
    if (typeof req.body?.yes !== 'boolean') throw new HttpError(400, 'yes must be true or false');
    run(db, 'INSERT OR REPLACE INTO travel_votes (route_id, account_id, yes, at) VALUES (?, ?, ?, ?)', rt.id, me(res), req.body.yes ? 1 : 0, now());
    settleVotes(res, rt);
    changed(w, 'route');
    res.json(routeView(res, routeRow(db, w, rt.id)));
  });
  r.post('/routes/:rid/approve', requireGM, (req, res) => {
    const rt = routeRow(db, W(res), String(req.params.rid));
    if (rt.status === 'active') throw new HttpError(400, 'The party is already on this route');
    // In a plan, approving a route makes it the plan's route; "go": true (or an active plan) sets out on it now.
    if (req.body?.go === true) activate(res, rt); else choose(res, rt);
    changed(W(res), 'route');
    res.json(routeView(res, routeRow(db, W(res), rt.id)));
  });
  r.post('/routes/:rid/reject', requireGM, (req, res) => {
    const rt = routeRow(db, W(res), String(req.params.rid));
    run(db, "UPDATE travel_routes SET status = 'rejected', updated_at = ? WHERE id = ?", now(), rt.id);
    run(db, 'UPDATE travel_plans SET route_id = NULL, updated_at = ? WHERE route_id = ?', now(), rt.id);
    if (rt.status === 'active') setPlace(res, { routeId: null });
    changed(W(res), 'route');
    res.json(routeView(res, routeRow(db, W(res), rt.id)));
  });
  r.delete('/routes/:rid', (req, res) => {
    const rt = routeRow(db, W(res), String(req.params.rid));
    if (!isGM(res) && (rt.proposed_by !== me(res) || rt.status !== 'proposed')) throw new HttpError(404, 'No such proposal of yours');
    run(db, 'DELETE FROM travel_routes WHERE id = ?', rt.id);
    run(db, 'UPDATE travel_plans SET route_id = NULL, updated_at = ? WHERE route_id = ?', now(), rt.id);
    if (stateRow(db, W(res)).route_id === rt.id) setPlace(res, { routeId: null });
    changed(W(res), 'route');
    res.json({ ok: true });
  });

  // ---- turning around ----

  /** Days of travel from the start that covers `dist` of a plan (null distances: by share of the legs). */
  const daysAtDist = (plan: ReturnType<typeof planFor>, dist: number) => {
    let left = dist, days = 0;
    for (const l of plan.legs) {
      if (l.dist == null || l.days == null) return null;
      if (left <= l.dist) return days + (l.dist > 0 ? (left / l.dist) * l.days : 0);
      left -= l.dist; days += l.days;
    }
    return days;
  };
  /** Walk a route the other way. A route under way keeps the party's spot: the distance left becomes the distance done. */
  const reverseRoute = (res: Response, rt: RouteRow, labels?: { to: string; toPage: string | null }) => {
    const ts = TS(res);
    const old = planFor(db, rt, ts);
    const r2 = reversed(pointsOf(rt), legsOf(rt));
    const flipped: RouteRow = { ...rt, points: JSON.stringify(r2.points), legs: JSON.stringify(r2.legs) };
    let progress = 0;
    if (rt.progress > 0 && old.dist != null) {
      const done = distBetween(old, 0, rt.progress).dist ?? 0;
      progress = daysAtDist(planFor(db, flipped, ts), Math.max(0, old.dist - done)) ?? 0;
    }
    run(db, 'UPDATE travel_routes SET points = ?, legs = ?, progress = ?, to_label = ?, to_page_id = ?, updated_at = ? WHERE id = ?',
      flipped.points, flipped.legs, progress, labels ? labels.to : rt.to_label, labels ? labels.toPage : rt.to_page_id, now(), rt.id);
    return routeRow(db, rt.world_id, rt.id);
  };
  r.post('/routes/:rid/reverse', (req, res) => {
    const w = W(res);
    const rt = routeRow(db, w, String(req.params.rid));
    if (!canSeeRoute(res, rt)) throw new HttpError(404, 'No such route');
    if (!isGM(res) && (rt.proposed_by !== me(res) || rt.status !== 'proposed')) throw new HttpError(403, 'Only the GM or whoever proposed it, while it is still a proposal');
    const plan = rt.plan_id ? one<PlanRow>(db, 'SELECT * FROM travel_plans WHERE id = ?', rt.plan_id) : null;
    const toLabel = req.body?.toLabel === undefined ? (plan ? (rt.to_label === plan.to_label ? plan.from_label : plan.to_label) : rt.to_label) : str(req.body.toLabel, 'toLabel', { max: 120, optional: true }).trim();
    const after = reverseRoute(res, rt, { to: toLabel, toPage: toLabel === plan?.from_label ? plan?.from_page_id ?? null : toLabel === plan?.to_label ? plan?.to_page_id ?? null : rt.to_page_id });
    if (rt.status === 'active') { addLog(w, { kind: 'move', text: `Turned around, now heading for ${after.to_label || 'where they came from'}.`, mapId: rt.map_id, routeId: rt.id, by: me(res) }); remember(res); }
    changed(w, 'route');
    res.json(routeView(res, after));
  });

  // ---- travel plans: trips for now or later, each with routes proposed for it ----

  const planFields = (res: Response, b: any, cur?: PlanRow) => {
    const fromPage = b.fromPageId === undefined ? undefined : pageOf(res, b.fromPageId);
    const toPage = b.toPageId === undefined ? undefined : pageOf(res, b.toPageId);
    const fromLabel = b.fromLabel === undefined ? (fromPage ? fromPage.title : cur?.from_label ?? '') : str(b.fromLabel, 'fromLabel', { max: 120, optional: true }).trim() || fromPage?.title || '';
    const toLabel = b.toLabel === undefined ? (toPage ? toPage.title : cur?.to_label ?? '') : str(b.toLabel, 'toLabel', { max: 120, optional: true }).trim() || toPage?.title || '';
    const name = b.name === undefined ? cur?.name ?? '' : str(b.name, 'name', { max: 120, optional: true }).trim();
    if (!name && !toLabel) throw new HttpError(400, 'Give the plan a name or where it goes');
    const spot = (k: 'from' | 'to') => b[k] === undefined ? (cur ? { x: cur[`${k}_x`], y: cur[`${k}_y`] } : { x: null, y: null }) : b[k] === null ? { x: null, y: null } : pt(b[k], k);
    return {
      name: name || `To ${toLabel}`, from_label: fromLabel, from_page_id: fromPage === undefined ? cur?.from_page_id ?? null : fromPage?.id ?? null,
      to_label: toLabel, to_page_id: toPage === undefined ? cur?.to_page_id ?? null : toPage?.id ?? null,
      map_id: b.mapId === undefined ? cur?.map_id ?? null : mapIdOf(b.mapId), from: spot('from'), to: spot('to'),
      note: b.note === undefined ? cur?.note ?? '' : str(b.note, 'note', { max: 500, optional: true }).trim(),
      visibility: isGM(res) && (b.visibility === 'gm' || b.visibility === 'party') ? b.visibility : cur?.visibility ?? 'party',
    };
  };
  const mayEditPlan = (res: Response, p: PlanRow) => isGM(res) || (p.created_by === me(res) && p.status === 'open' && !p.route_id);
  r.get('/plans', (_req, res) => {
    res.json(all<PlanRow>(db, "SELECT * FROM travel_plans WHERE world_id = ? ORDER BY status = 'active' DESC, created_at", W(res)).filter((p) => canSeePlan(res, p)).map((p) => planView(res, p)));
  });
  r.post('/plans', (req, res) => {
    const w = W(res);
    if (!isGM(res) && S_(res).travelPlayersPropose === false) throw new HttpError(403, 'Only the GM plans travel in this world');
    if ((one<{ n: number }>(db, "SELECT COUNT(*) AS n FROM travel_plans WHERE world_id = ? AND status != 'done'", w)?.n ?? 0) >= MAX_PLANS) throw new HttpError(400, `A world keeps at most ${MAX_PLANS} open plans`);
    const f = planFields(res, req.body ?? {});
    const pid = newId('tp_');
    run(db, 'INSERT INTO travel_plans (id, world_id, name, from_label, from_page_id, to_label, to_page_id, map_id, from_x, from_y, to_x, to_y, status, visibility, note, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      pid, w, f.name, f.from_label, f.from_page_id, f.to_label, f.to_page_id, f.map_id, f.from.x, f.from.y, f.to.x, f.to.y, 'open', f.visibility, f.note, me(res), now(), now());
    changed(w, 'plan');
    res.status(201).json(planView(res, planRow(db, w, pid)));
  });
  r.patch('/plans/:pid', (req, res) => {
    const w = W(res);
    const p = planRow(db, w, String(req.params.pid));
    if (!canSeePlan(res, p) || !mayEditPlan(res, p)) throw new HttpError(403, 'Only the GM, or whoever made it before a route is chosen');
    const f = planFields(res, req.body ?? {}, p);
    run(db, 'UPDATE travel_plans SET name = ?, from_label = ?, from_page_id = ?, to_label = ?, to_page_id = ?, map_id = ?, from_x = ?, from_y = ?, to_x = ?, to_y = ?, note = ?, visibility = ?, updated_at = ? WHERE id = ?',
      f.name, f.from_label, f.from_page_id, f.to_label, f.to_page_id, f.map_id, f.from.x, f.from.y, f.to.x, f.to.y, f.note, f.visibility, now(), p.id);
    changed(w, 'plan');
    res.json(planView(res, planRow(db, w, p.id)));
  });
  /** Make this the trip the party is on. The party marker goes to where the plan's route starts (or where they paused
   * on it); Travel a day, or Set out, starts them walking. Any other trip under way is paused, keeping its progress. */
  r.post('/plans/:pid/activate', requireGM, (req, res) => {
    const w = W(res);
    const p = planRow(db, w, String(req.params.pid));
    if (p.status === 'active') throw new HttpError(400, 'This plan is already the active one');
    const rt = p.route_id ? one<RouteRow>(db, "SELECT * FROM travel_routes WHERE id = ? AND status = 'chosen'", p.route_id) : null;
    const at = rt && rt.progress > 0 ? pointAt(pointsOf(rt), planFor(db, rt, TS(res)), rt.progress).at : rt ? pointsOf(rt)[0] : p.from_x != null ? { x: p.from_x, y: p.from_y! } : null;
    const before0 = stateRow(db, w);
    tx(db, () => {
      pauseActive(w, null);
      run(db, "UPDATE travel_plans SET status = 'active', updated_at = ? WHERE id = ?", now(), p.id);
      const mid = rt && rt.progress > 0;
      setPlace(res, {
        ...(rt ? { mapId: rt.map_id } : p.map_id ? { mapId: p.map_id } : {}), ...(at ?? {}), routeId: null,
        ...(mid ? { placeLabel: '', placePageId: null } : p.from_label ? { placeLabel: p.from_label, placePageId: p.from_page_id } : {}),
      });
    });
    remember(res);
    tellShops(res, before0);
    changed(w, 'plan');
    res.json(planView(res, planRow(db, w, p.id)));
  });
  /** Stop for now: the plan goes back on the list and its route keeps how far they got. */
  r.post('/plans/:pid/pause', requireGM, (req, res) => {
    const w = W(res);
    const p = planRow(db, w, String(req.params.pid));
    if (p.status !== 'active') throw new HttpError(400, 'That plan is not the active one');
    tx(db, () => {
      pauseActive(w, null);
      if (stateRow(db, w).route_id === p.route_id) setPlace(res, { routeId: null });
    });
    remember(res);
    changed(w, 'plan');
    res.json(planView(res, planRow(db, w, p.id)));
  });
  /** Swap direction: from and to trade places, and every route of the plan is walked the other way. */
  r.post('/plans/:pid/reverse', (req, res) => {
    const w = W(res);
    const p = planRow(db, w, String(req.params.pid));
    if (!canSeePlan(res, p) || !mayEditPlan(res, p)) throw new HttpError(403, 'Only the GM, or whoever made it before a route is chosen');
    const rts = all<RouteRow>(db, "SELECT * FROM travel_routes WHERE plan_id = ? AND status IN ('proposed', 'chosen', 'active')", p.id);
    tx(db, () => {
      run(db, 'UPDATE travel_plans SET from_label = ?, from_page_id = ?, to_label = ?, to_page_id = ?, from_x = ?, from_y = ?, to_x = ?, to_y = ?, name = ?, updated_at = ? WHERE id = ?',
        p.to_label, p.to_page_id, p.from_label, p.from_page_id, p.to_x, p.to_y, p.from_x, p.from_y,
        p.name === `To ${p.to_label}` && p.from_label ? `To ${p.from_label}` : p.name, now(), p.id);
      for (const rt of rts) reverseRoute(res, rt, { to: p.from_label || (rt.to_label === p.to_label ? '' : rt.to_label), toPage: p.from_page_id });
      const act = rts.find((rt) => rt.status === 'active');
      if (act) addLog(w, { kind: 'move', text: `Turned around, now heading for ${p.from_label || 'where they came from'}.`, mapId: act.map_id, routeId: act.id, by: me(res) });
      // Not set out yet: the marker stands at the new start.
      else if (p.status === 'active' && p.to_x != null) setPlace(res, { x: p.to_x, y: p.to_y, ...(p.to_label ? { placeLabel: p.to_label, placePageId: p.to_page_id } : {}) });
    });
    if (p.status === 'active') remember(res);
    changed(w, 'plan');
    res.json(planView(res, planRow(db, w, p.id)));
  });
  r.delete('/plans/:pid', (req, res) => {
    const w = W(res);
    const p = planRow(db, w, String(req.params.pid));
    if (!canSeePlan(res, p) || !mayEditPlan(res, p)) throw new HttpError(403, 'Only the GM, or whoever made it before a route is chosen');
    tx(db, () => {
      if (all(db, "SELECT 1 FROM travel_routes WHERE plan_id = ? AND status = 'active'", p.id).length) {
        run(db, "UPDATE travel_routes SET status = 'replaced' WHERE plan_id = ? AND status = 'active'", p.id);
        setPlace(res, { routeId: null });
      }
      run(db, "DELETE FROM travel_routes WHERE plan_id = ? AND status IN ('proposed', 'chosen')", p.id);
      run(db, 'UPDATE travel_routes SET plan_id = NULL WHERE plan_id = ?', p.id);
      run(db, 'DELETE FROM travel_plans WHERE id = ?', p.id);
    });
    changed(w, 'plan');
    res.json({ ok: true });
  });

  // ---- comments on a route (a proposal's talk: "too close to the orc camp", "the river is faster") ----

  r.post('/routes/:rid/comments', (req, res) => {
    const w = W(res);
    const rt = routeRow(db, w, String(req.params.rid));
    if (!canSeeRoute(res, rt)) throw new HttpError(404, 'No such route');
    const text = str(req.body?.text, 'text', { max: 300 }).trim();
    if (!text) throw new HttpError(400, 'text is required');
    if ((one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM travel_comments WHERE route_id = ?', rt.id)?.n ?? 0) >= 200) throw new HttpError(400, 'This route has 200 comments already');
    run(db, 'INSERT INTO travel_comments (id, world_id, route_id, account_id, text, at) VALUES (?, ?, ?, ?, ?, ?)', newId('tc_'), w, rt.id, me(res), text, now());
    d.hub.emit(w, 'travel', { what: 'comment' }, rt.visibility === 'gm' ? gmOnly : everyone);
    res.status(201).json(routeView(res, routeRow(db, w, rt.id)));
  });
  r.delete('/routes/:rid/comments/:cid', (req, res) => {
    const w = W(res);
    const c = one<any>(db, 'SELECT * FROM travel_comments WHERE id = ? AND world_id = ? AND route_id = ?', String(req.params.cid), w, String(req.params.rid));
    if (!c || (!isGM(res) && c.account_id !== me(res))) throw new HttpError(404, 'No such comment of yours');
    run(db, 'DELETE FROM travel_comments WHERE id = ?', c.id);
    changed(w, 'comment');
    res.json({ ok: true });
  });

  // ---- live: where each person's pointer is and the route they are drawing, while they use the Travel tool ----
  // Nothing is stored. A player's goes to everyone; the GM's only to the GM unless they share it (their plans stay theirs).
  r.post('/presence', (req, res) => {
    const w = W(res);
    const b = req.body ?? {};
    const gone = b.gone === true;
    const cur = !gone && b.x !== undefined && b.x !== null ? pt(b, 'presence') : null;
    const draft = !gone && Array.isArray(b.draft) ? b.draft.slice(0, MAX_POINTS).map((p: any, i: number) => pt(p, `draft[${i}]`)) : [];
    const legs = !gone && Array.isArray(b.legs) ? b.legs.slice(0, MAX_POINTS).map((t: unknown, i: number) => oneOf(t, `legs[${i}]`, TERRAINS)) : [];
    const who = me(res);
    const data = { id: who, name: isGM(res) ? 'GM' : names(db, w)[who] ?? 'Someone', mapId: mapIdOf(b.mapId), gone, x: cur?.x ?? null, y: cur?.y ?? null, draft, legs, gm: isGM(res) };
    d.hub.emit(w, 'travel-presence', data, (v) => v.accountId !== who && (!isGM(res) || b.share === true || v.role === 'gm'));
    res.json({ ok: true });
  });

  // ---- the party's pin on a LegendKeeper map ----

  /** Read the pin; when someone moved it in LegendKeeper, the party marker goes there (place name and route stay). */
  const pullLk = async (res: Response) => {
    const got = await lkPull(d, W(res));
    if (!got) return null;
    const s = stateRow(db, W(res));
    const differs = s.map_id !== got.mapId || s.x == null || Math.abs(s.x - got.at.x) > 0.05 || Math.abs((s.y ?? 0) - got.at.y) > 0.05;
    if (got.moved && differs) {
      setPlace(res, { mapId: got.mapId, x: got.at.x, y: got.at.y });
      remember(res);
      changed(W(res), 'where');
    }
    return { ...got, applied: got.moved && differs };
  };
  r.get('/lk', requireGM, (_req, res) => { res.json(lkView(lkRow(db, W(res)))); });
  r.post('/lk', requireGM, async (req, res) => {
    const b = req.body ?? {};
    const mapId = mapIdOf(b.mapId);
    const pic = str(b.pic, 'pic', { max: 200 });
    const s = stateRow(db, W(res));
    const row = await lkLink(d, W(res), { mapId, pic, featureId: b.featureId ? str(b.featureId, 'featureId', { max: 64 }) : null, at: s.map_id === mapId && s.x != null && s.y != null ? { x: s.x, y: s.y } : null });
    changed(W(res), 'lk');
    res.status(201).json(lkView(row));
  });
  r.post('/lk/pull', requireGM, async (_req, res) => {
    if (!lkRow(db, W(res))) throw new HttpError(400, 'No LegendKeeper pin is linked');
    const got = await pullLk(res);
    res.json({ ...got, where: whereView(res), legendKeeper: lkView(lkRow(db, W(res))) });
  });
  r.delete('/lk', requireGM, (_req, res) => { lkUnlink(db, W(res)); changed(W(res), 'lk'); res.json({ ok: true }); });

  // ---- travelling ----

  r.post('/day', requireGM, async (req, res) => {
    const days = num(req.body?.days ?? 1, 'days', 0.05, 30)!;
    const { nearRows, ...out } = travelDays(res, days, req.body?.clock !== false);
    res.json({ ...out, triggers: await zoneTriggers(req, res, nearRows) });
  });
  /**
   * Time passes (hours), and some of it was travel: the world clock moves the whole time once, and the party moves as
   * far along its route as that many hours of travel take them (a travel day is travelHoursPerDay hours, 8 by default).
   */
  r.post('/time', requireGM, async (req, res) => {
    const hours = num(req.body?.hours, 'hours', 0, 24 * 30)!;
    const travelHours = num(req.body?.travelHours ?? 0, 'travelHours', 0, hours)!;
    const perDay = Number(S_(res).travelHoursPerDay) > 0 ? Number(S_(res).travelHoursPerDay) : 8;
    const w = W(res);
    let moved: any = null;
    if (travelHours > 0) {
      const { nearRows, ...out } = travelDays(res, Math.min(30, travelHours / perDay), false);
      moved = { ...out, triggers: await zoneTriggers(req, res, nearRows) };
    }
    const minutes = Math.round(hours * 60);
    if (minutes >= 1 && S_(res).travelAdvanceClock !== false) advance(db, d.hub, w, minutes, travelHours > 0 ? `Time passes: ${fmtHours(hours)}, ${fmtHours(travelHours)} of it on the road` : `Time passes: ${fmtHours(hours)}`, me(res));
    res.json({ where: whereView(res), moved });
  });

  // ---- points of interest ----

  const poiFields = (res: Response, b: any, cur?: PoiRow) => {
    const pos = b.x === undefined && cur ? { x: cur.x, y: cur.y } : pt(b, 'poi');
    const name = b.name === undefined && cur ? cur.name : str(b.name, 'name', { max: 120 }).trim();
    if (!name) throw new HttpError(400, 'name is required');
    const place = b.place === undefined ? cur?.place ?? '' : b.place === null || b.place === '' ? '' : oneOf(b.place, 'place', PLACES);
    const templateId = b.templateId === undefined ? cur?.template_id ?? null : str(b.templateId, 'templateId', { max: 60, optional: true }) || null;
    if (templateId && templateId !== cur?.template_id && !(hasTable(db, 'encounter_templates') && one(db, 'SELECT 1 FROM encounter_templates WHERE id = ? AND world_id = ?', templateId, W(res)))) throw new HttpError(400, 'templateId is not a story event or encounter of this world');
    return {
      map_id: b.mapId === undefined ? cur?.map_id ?? 'world' : mapIdOf(b.mapId), x: pos.x, y: pos.y,
      radius: b.radius === undefined ? cur?.radius ?? 4 : num(b.radius, 'radius', 0.5, 50)!, name,
      kind: b.kind === undefined ? cur?.kind ?? 'landmark' : oneOf(b.kind, 'kind', POI_KINDS),
      note: b.note === undefined ? cur?.note ?? '' : str(b.note, 'note', { max: 1000, optional: true }).trim(),
      gm_note: b.gmNote === undefined ? cur?.gm_note ?? '' : str(b.gmNote, 'gmNote', { max: 2000, optional: true }).trim(),
      effect: b.effect === undefined ? cur?.effect ?? '' : str(b.effect, 'effect', { max: 500, optional: true }).trim(),
      extra_days: b.extraDays === undefined ? cur?.extra_days ?? 0 : num(b.extraDays, 'extraDays', 0, 30)!,
      place, template_id: templateId,
      page_id: b.pageId === undefined ? cur?.page_id ?? null : pageOf(res, b.pageId)?.id ?? null,
      hidden: b.hidden === undefined ? cur?.hidden ?? 0 : b.hidden ? 1 : 0,
      trig: b.trigger === undefined ? cur?.trig ?? '' : b.trigger === null || b.trigger === '' ? '' : JSON.stringify(triggerIn(W(res), b.trigger)),
    };
  };
  r.get('/pois', (req, res) => {
    const map = req.query.mapId ? mapIdOf(req.query.mapId) : null;
    res.json(all<PoiRow>(db, `SELECT * FROM travel_pois WHERE world_id = ?${map ? ' AND map_id = ?' : ''} ORDER BY name`, ...(map ? [W(res), map] : [W(res)])).filter((p) => poiVisible(res, p)).map((p) => poiView(res, p)));
  });
  const insertPoi = (res: Response, b: any, madeBy: string) => {
    const w = W(res);
    if ((one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM travel_pois WHERE world_id = ?', w)?.n ?? 0) >= MAX_POIS) throw new HttpError(400, `A world holds at most ${MAX_POIS} points of interest`);
    const f = poiFields(res, b);
    const pid = newId('poi_');
    run(db, 'INSERT INTO travel_pois (id, world_id, map_id, x, y, radius, name, kind, note, gm_note, effect, extra_days, place, template_id, page_id, hidden, made_by, created_at, updated_at, trig) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      pid, w, f.map_id, f.x, f.y, f.radius, f.name, f.kind, f.note, f.gm_note, f.effect, f.extra_days, f.place, f.template_id, f.page_id, f.hidden, madeBy, now(), now(), f.trig);
    return poiRow(db, w, pid);
  };
  r.post('/pois', requireGM, (req, res) => {
    const list = Array.isArray(req.body?.pois) ? req.body.pois : [req.body ?? {}];
    if (list.length > 20) throw new HttpError(400, 'At most 20 at a time');
    const madeBy = req.body?.madeBy === 'agent' || ctx(res).viewer.accountId === 'agent' ? 'agent' : 'gm';
    const made = tx(db, () => list.map((b: any) => insertPoi(res, b, b?.madeBy === 'agent' ? 'agent' : madeBy)));
    changed(W(res), 'poi');
    res.status(201).json(Array.isArray(req.body?.pois) ? made.map((p: PoiRow) => poiView(res, p)) : poiView(res, made[0]));
  });
  r.patch('/pois/:pid', requireGM, (req, res) => {
    const cur = poiRow(db, W(res), String(req.params.pid));
    const f = poiFields(res, req.body ?? {}, cur);
    // A changed trigger is armed again.
    run(db, `UPDATE travel_pois SET map_id = ?, x = ?, y = ?, radius = ?, name = ?, kind = ?, note = ?, gm_note = ?, effect = ?, extra_days = ?, place = ?, template_id = ?, page_id = ?, hidden = ?, trig = ?, updated_at = ?${f.trig !== cur.trig || req.body?.rearm === true ? ', fired_at = NULL' : ''} WHERE id = ?`,
      f.map_id, f.x, f.y, f.radius, f.name, f.kind, f.note, f.gm_note, f.effect, f.extra_days, f.place, f.template_id, f.page_id, f.hidden, f.trig, now(), cur.id);
    changed(W(res), 'poi');
    res.json(poiView(res, poiRow(db, W(res), cur.id)));
  });
  /** The party found it: players see it from now on, and the log says so. */
  r.post('/pois/:pid/reveal', requireGM, (req, res) => {
    const p = poiRow(db, W(res), String(req.params.pid));
    if (!p.found_at) {
      run(db, 'UPDATE travel_pois SET found_at = ?, updated_at = ? WHERE id = ?', now(), now(), p.id);
      addLog(W(res), { kind: 'poi', text: `Found ${p.name}.${p.note ? ` ${p.note}` : ''}`, mapId: p.map_id, x: p.x, y: p.y, poiId: p.id, by: me(res) });
    }
    changed(W(res), 'poi');
    res.json(poiView(res, poiRow(db, W(res), p.id)));
  });
  r.delete('/pois/:pid', requireGM, (req, res) => {
    const p = poiRow(db, W(res), String(req.params.pid));
    run(db, 'DELETE FROM travel_pois WHERE id = ?', p.id);
    changed(W(res), 'poi');
    res.json({ ok: true });
  });
  /** Minerva makes POIs on the spot: along a route, or around the party. Drafts only; the GM saves the ones they like. */
  r.post('/pois/suggest', requireGM, async (req, res) => {
    const w = W(res);
    const b = req.body ?? {};
    const count = Math.max(1, Math.min(8, Number(b.count) || 3));
    const prompt = str(b.prompt, 'prompt', { max: 500, optional: true }).trim();
    const s = stateRow(db, w);
    const rid = b.routeId ? String(b.routeId) : s.route_id;
    const rt = rid ? routeRow(db, w, rid) : null;
    const ts = TS(res);
    const plan = rt ? planFor(db, rt, ts) : null;
    const pts = rt ? pointsOf(rt) : [];
    const legsText = rt && plan ? plan.legs.map((l, i) => `leg ${i}: ${l.label}${l.dist != null ? `, ${fmtDist(l.dist, plan.unit)}` : ''}`).join('\n') : '';
    const around = !rt ? `around the party${s.place_label ? ` at ${s.place_label}` : ''}` : `along the route${rt.name ? ` "${rt.name}"` : ''}${rt.to_label ? ` to ${rt.to_label}` : ''}`;
    let drafts: any[] = [];
    let usedModel = false;
    if (hasJob(d, 'chat')) {
      const j: any = await chatJson(d, 'chat', [
        { role: 'system', content: `You invent points of interest for a tabletop role-playing game GM, ${around}. Answer with JSON only: {"pois": [{"name": "short name", "kind": one of ${POI_KINDS.join('|')}, "note": "what the players see, one or two sentences", "gmNote": "the secret or the hook, for the GM only", "effect": "how it changes travel or what happens nearby, short", "extraDays": number of days it delays the party if they stop or get held up (0 if none), "place": one of ${PLACES.join('|')} (which kind of story event fits there), "hidden": true if the party must find it, "leg": ${rt ? `which leg it sits by (0 to ${Math.max(0, pts.length - 2)})` : '0'}, "t": 0 to 1, how far along that leg, "reach": how near counts, in % of the map width (1 to 10, 4 is a few miles), "trigger": optional, what starts when the party comes within reach: {"what": "check", "who": "party"|"one"|"some", "count": 2, "mode": "auto"|"ask", "check": {"kind": "save"|"notice"|"group"|"passive", "skill": "Dexterity" or a skill like "Perception", "dc": 10 to 20, "prompt": "what the players read"}} or {"what": "event", "who": "party", "mode": "ask"} for a story event of its place; leave it out when nothing should happen by itself}]}. Make ${count}. Fit each to its leg's terrain. Give dangers a check or an event.` },
        { role: 'user', content: `${legsText ? `The route:\n${legsText}\n` : ''}${prompt ? `The GM asks: ${prompt}` : 'Make them varied: something useful, something dangerous, something strange.'}` },
      ], undefined, { maxTokens: 1800, noThink: true }).catch(() => null);
      if (j && Array.isArray(j.pois)) { drafts = j.pois.slice(0, count); usedModel = true; }
    }
    if (!drafts.length) drafts = fallbackPois(count, plan?.legs.map((l) => l.terrain) ?? ['road']);
    const center = s.x != null && s.y != null ? { x: s.x, y: s.y } : { x: 50, y: 50 };
    const out = drafts.map((p: any, i: number) => {
      let at = center;
      if (rt && pts.length >= 2) {
        const leg = Math.max(0, Math.min(pts.length - 2, Math.round(Number(p.leg) || 0)));
        const t = Math.max(0, Math.min(1, Number.isFinite(Number(p.t)) ? Number(p.t) : (i + 1) / (drafts.length + 1)));
        at = { x: pts[leg].x + (pts[leg + 1].x - pts[leg].x) * t, y: pts[leg].y + (pts[leg + 1].y - pts[leg].y) * t };
      }
      // A step off the path, so the pin does not sit right on the line.
      const ang = (i * 2.4) % (Math.PI * 2);
      const off = rt ? 2 : 6;
      const clamp = (v: number) => Math.max(0, Math.min(100, Math.round(v * 100) / 100));
      return {
        name: String(p.name ?? 'Something on the way').slice(0, 120), kind: (POI_KINDS as readonly string[]).includes(p.kind) ? p.kind : 'landmark',
        note: String(p.note ?? '').slice(0, 1000), gmNote: String(p.gmNote ?? '').slice(0, 2000), effect: String(p.effect ?? '').slice(0, 500),
        extraDays: Math.max(0, Math.min(30, Number(p.extraDays) || 0)), place: (PLACES as readonly string[]).includes(p.place) ? p.place : null,
        hidden: p.hidden === true, mapId: rt?.map_id ?? s.map_id, x: clamp(at.x + Math.cos(ang) * off), y: clamp(at.y + Math.sin(ang) * off),
        radius: Math.max(1, Math.min(10, Number(p.reach) || 4)), madeBy: 'agent',
        // A trigger the model got wrong is dropped, not fatal: the GM can add one.
        ...(p.trigger ? (() => { try { const t = triggerIn(w, { ...p.trigger, who: p.trigger.who === 'list' ? 'party' : p.trigger.who }); return { trigger: t, triggerText: trigText(w, t, { template_id: null, place: p.place ?? '' } as any) }; } catch { return {}; } })() : {}),
      };
    });
    res.json({ drafts: out, usedModel });
  });

  return r;
}

/** POIs without a model: a few per terrain, so the button always gives something. */
const FALLBACK: Partial<Record<Terrain, [string, string, string, string][]>> = {
  road: [['Broken milestone', 'landmark', 'A milestone split in two; someone scratched a warning on it.', 'road'], ['Wayside shrine', 'camp', 'A little shrine with a dry lean-to beside it.', 'road'], ['Toll chain', 'danger', 'A chain across the road and three bored guards.', 'road']],
  forest: [['Hollow oak', 'mystery', 'An oak so old a person could stand inside it. Fresh candle wax on the roots.', 'woods'], ['Woodcutters’ camp', 'settlement', 'Smoke and the sound of axes. They trade.', 'woods'], ['Webbed hollow', 'danger', 'Thick webs between the trees, too big for normal spiders.', 'woods']],
  hills: [['Barrow mound', 'ruin', 'A grassy mound with a stone door half buried.', 'ruins'], ['Shepherd’s cairn', 'landmark', 'A cairn you can see for miles.', 'road']],
  mountains: [['Rockslide', 'danger', 'Fresh rubble across the path. Climbing round takes time.', 'mountains'], ['Hermit’s cave', 'mystery', 'A cave mouth with a curtain of beads.', 'cave'], ['High pass hut', 'camp', 'A stone hut for travellers, with firewood stacked.', 'mountains']],
  swamp: [['Sunken chapel', 'ruin', 'A bell tower leaning out of the black water.', 'swamp'], ['Will-o’-wisp lights', 'danger', 'Pale lights that drift ahead, then wait.', 'swamp']],
  'river-up': [['Rapids', 'danger', 'White water. Boats must be carried round.', 'coast'], ['Ferry landing', 'settlement', 'A ferryman who hears everything.', 'coast']],
  'river-down': [['Fishing village', 'settlement', 'Stilt houses and nets drying in the sun.', 'village'], ['Old weir', 'landmark', 'A broken weir the current pulls hard over.', 'coast']],
  sea: [['Wreck on the shoals', 'ruin', 'A mast sticking out of the water.', 'coast'], ['Gull island', 'resource', 'Fresh water and eggs, if you can stand the gulls.', 'coast']],
  desert: [['Oasis', 'resource', 'Palm trees and a pool, and footprints around it.', 'road'], ['Half-buried statue', 'ruin', 'A giant stone face looking up out of the sand.', 'ruins']],
  snow: [['Frozen waterfall', 'landmark', 'A waterfall caught mid-fall. Something is frozen inside.', 'mountains']],
};
function fallbackPois(count: number, terrains: Terrain[]): any[] {
  const out: any[] = [];
  const pool = terrains.flatMap((t, leg) => (FALLBACK[t] ?? FALLBACK.road!).map((f) => ({ f, leg })));
  for (let i = 0; i < count && pool.length; i++) {
    const { f, leg } = pool.splice((i * 7) % pool.length, 1)[0];
    // Dangers ask one player for a save; mysteries let the party notice something (the GM says when).
    const trigger = f[1] === 'danger' ? { what: 'check', who: 'one', mode: 'auto', check: { kind: 'save', skill: /web|lights/i.test(f[2]) ? 'Wisdom' : 'Dexterity', dc: 12, prompt: f[2] } }
      : f[1] === 'mystery' ? { what: 'check', who: 'party', mode: 'ask', check: { kind: 'notice', skill: 'Perception', dc: 13, prompt: f[2] } } : undefined;
    out.push({ name: f[0], kind: f[1], note: f[2], place: f[3], leg, t: 0.5, hidden: f[1] === 'mystery', extraDays: f[1] === 'danger' && /rubble|rapids/i.test(f[2]) ? 0.5 : 0, ...(trigger ? { trigger } : {}) });
  }
  return out;
}

const tools: McpTool[] = [
  { name: 'travel_where', description: 'Where the party is right now: the place (and its library page), the map spot, the route they are on, the terrain and how many days are left.', props: {}, call: () => ({ method: 'GET', path: '/travel/where' }) },
  { name: 'travel_overview', description: 'Travel in this world: where the party is, the active route and proposals (with distance and days per leg), points of interest you may see, and the travel log.', props: {}, call: () => ({ method: 'GET', path: '/travel' }) },
  { name: 'travel_around', description: 'What is around the party: nearby points of interest, the terrain they are in, and which kinds of story event fit (place tags for send_encounter).', props: {}, call: () => ({ method: 'GET', path: '/travel/around' }) },
  {
    name: 'travel_log_add', write: true, description: 'GM: write in the travel log. kind arrive/camp/move with a placeLabel (or a spot) also moves the party there. visibility "gm" keeps it from players.',
    props: { kind: { type: 'string', enum: [...LOG_KINDS] }, text: S('What happened, one line'), placeLabel: S('Where (a place name)'), placePageId: S('Library page id of the place'), mapId: S('Map id'), x: N('0-100 across the map'), y: N('0-100 down the map'), visibility: { type: 'string', enum: ['party', 'gm'] } },
    required: ['text'], call: (a) => ({ method: 'POST', path: '/travel/log', body: a }),
  },
  {
    name: 'travel_move_party', write: true, description: 'GM: put the party somewhere (a place name or library page, and/or a map spot). Leaves the current route unless keepRoute.',
    props: { placeLabel: S('Place name'), placePageId: S('Library page id'), mapId: S('Map id'), x: N('0-100'), y: N('0-100'), keepRoute: { type: 'boolean' } },
    call: (a) => ({ method: 'PUT', path: '/travel/where', body: a }),
  },
  {
    name: 'travel_day', write: true, description: 'GM: the party travels along its route for some days (default 1): moves them on the map, moves the world clock, logs it, lists points of interest they came near, and runs their zone triggers (story events or checks; ones set to ask wait for the GM).',
    props: { days: N('Days of travel, e.g. 1 or 0.5'), clock: { type: 'boolean', description: 'Move the world clock too (default true)' } }, call: (a) => ({ method: 'POST', path: '/travel/day', body: a }),
  },
  { name: 'poi_list', description: 'Points of interest on the maps that you may see (the GM sees hidden ones and their secrets).', props: { mapId: S('Only this map') }, call: (a) => ({ method: 'GET', path: `/travel/pois${a.mapId ? `?mapId=${enc(a.mapId)}` : ''}` }) },
  {
    name: 'poi_add', write: true, description: 'GM: add a point of interest on a map. It changes what happens near it: effect (text), extraDays (delay when the party passes), place (which story events fit there), templateId (a story event to run). hidden: players only see it once revealed.',
    props: { name: S('Name'), mapId: S('Map id (default world)'), x: N('0-100 across'), y: N('0-100 down'), radius: N('How near counts, in % of the map width (default 4)'), kind: { type: 'string', enum: [...POI_KINDS] }, note: S('What players see'), gmNote: S('GM only'), effect: S('What changes nearby'), extraDays: N('Delay in days'), place: { type: 'string', enum: [...PLACES] }, templateId: S('Story event / encounter template id'), hidden: { type: 'boolean' },
      trigger: { type: 'object', description: 'What starts when the party comes into its reach: { what: "event" (its templateId, or a random event for its place) | "check", mode: "auto" | "ask" (the GM presses Run), who: "party" | "one" | "some" (with count) | "list" (with ids), once: true, check: { kind: "save" | "notice" | "group" | "passive", skill: "Dexterity", dc: 13, prompt } }' } },
    required: ['name', 'x', 'y'], call: (a) => ({ method: 'POST', path: '/travel/pois', body: { ...a, madeBy: 'agent' } }),
  },
  {
    name: 'poi_update', write: true, description: 'GM: change a point of interest (any field of poi_add).',
    props: { poiId: S('POI id'), name: S('Name'), note: S('What players see'), gmNote: S('GM only'), effect: S('What changes nearby'), extraDays: N('Delay in days'), hidden: { type: 'boolean' }, x: N('0-100'), y: N('0-100'), radius: N('Radius'), trigger: { type: 'object', description: 'Same as poi_add; null removes it' } },
    required: ['poiId'], call: (a) => { const { poiId, ...rest } = a; return { method: 'PATCH', path: `/travel/pois/${enc(poiId)}`, body: rest }; },
  },
  { name: 'poi_reveal', write: true, description: 'GM: the party found this point of interest; players see it from now on.', props: { poiId: S('POI id') }, required: ['poiId'], call: (a) => ({ method: 'POST', path: `/travel/pois/${enc(a.poiId)}/reveal` }) },
];

const feature: Feature = {
  id: 'travel',
  schema: SCHEMA + LK_SCHEMA,
  migrate(db) {
    const cols = all<{ name: string }>(db, 'PRAGMA table_info(travel_routes)').map((c) => c.name);
    if (!cols.includes('plan_id')) db.exec('ALTER TABLE travel_routes ADD COLUMN plan_id TEXT');
    db.exec('CREATE INDEX IF NOT EXISTS travel_routes_plan ON travel_routes (plan_id)');
    const pcols = all<{ name: string }>(db, 'PRAGMA table_info(travel_pois)').map((c) => c.name);
    if (!pcols.includes('trig')) db.exec("ALTER TABLE travel_pois ADD COLUMN trig TEXT NOT NULL DEFAULT ''");
    if (!pcols.includes('fired_at')) db.exec('ALTER TABLE travel_pois ADD COLUMN fired_at TEXT');
  },
  settings: {
    travelOn: { type: 'boolean', default: true },
    travelUnit: { type: 'enum', values: ['miles', 'km'], default: 'miles' },
    travelPace: { type: 'enum', values: ['slow', 'normal', 'fast'], default: 'normal' },
    travelPerDay: { type: 'int', default: null, min: 1, max: 1000, nullable: true },
    travelTerrain: {
      type: 'json', default: {},
      validate: (v) => {
        if (!v || typeof v !== 'object' || Array.isArray(v)) throw new HttpError(400, 'travelTerrain must be an object of terrain: factor');
        for (const [k, f] of Object.entries(v as Record<string, unknown>)) {
          if (!(TERRAINS as readonly string[]).includes(k)) throw new HttpError(400, `travelTerrain: unknown terrain ${k}`);
          if (typeof f !== 'number' || !(f > 0) || f > 10) throw new HttpError(400, `travelTerrain.${k} must be a number above 0, up to 10`);
        }
      },
    },
    travelApprove: { type: 'enum', values: ['gm', 'any', 'majority', 'all'], default: 'majority' },
    travelPlayerLog: { type: 'enum', values: ['review', 'free', 'off'], default: 'review' },
    travelPlayersPropose: { type: 'boolean', default: true },
    travelAdvanceClock: { type: 'boolean', default: true },
    travelHoursPerDay: { type: 'int', default: 8, min: 1, max: 24 },
  },
  worldMount: 'travel',
  worldRoutes: routes,
  mcpTools: tools,
};

export default feature;
