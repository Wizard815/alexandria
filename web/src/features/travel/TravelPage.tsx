// The Travel page (GM and players): where the party is, the route they are on and the ones proposed, the travel log
// (write in it during the session), and the points of interest. The map itself is on the Map page (Travel, POI and
// Party tools); this page links there.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useWorld } from '../../lib/world.tsx';
import { when } from '../../lib/format.ts';
import { ErrorBox, Field, Loading, PageHead, useAction, useToast } from '../../ui/index.tsx';
import { PagePicker } from '../itemcards/PagePicker.tsx';
import { LOG_LABEL, POI_GLYPH, fmtDays, useTravel, type Overview, type Plan, type Where } from './api.ts';
import { PoiCard, RouteCard, TRAVEL_CSS } from './map.tsx';

export function whereText(v: Where): string {
  if (v.placeLabel) return v.placeLabel;
  if (v.route) return `On the road to ${v.route.toLabel || v.route.name || 'somewhere'}, day ${v.route.dayOn}`;
  return 'Nowhere yet';
}

/** Where the party is: the place, the trip, days left and the GM's travel buttons. */
function WhereBody({ data, reload }: { data: Overview; reload: () => void }) {
  const { w, isGM, info } = useWorld();
  const act = useAction();
  const v = data.where;
  const active = data.routes.find((r) => r.status === 'active') ?? null;
  // The active plan's route waiting to set out: Travel a day starts them on it.
  const ready = !active && v.plan ? data.routes.find((r) => r.status === 'chosen' && r.planId === v.plan!.id) ?? null : null;
  const road = active ?? ready;
  const base = `/w/${info.slug}/${isGM ? 'gm/' : ''}`;
  const [sent, setSent] = useState<{ name: string; status: string; text: string }[]>([]);
  const travel = (body: Record<string, unknown>, path = '/travel/day') => void act.run(async () => {
    const r = await w.call<any>('POST', path, body);
    setSent(r.triggers ?? r.moved?.triggers ?? []);
    reload();
  });
  return (
    <>
      <b style={{ fontSize: 20 }}>{v.placePage ? <Link to={`${base}library?page=${encodeURIComponent(v.placePage.id)}`}>{whereText(v)}</Link> : whereText(v)}</b>
      {v.plan && <span className="small" data-testid="travel-trip">Trip: <b>{v.plan.name}</b>{v.plan.fromLabel || v.plan.toLabel ? ` (${v.plan.fromLabel ?? '?'} → ${v.plan.toLabel ?? '?'})` : ''}{ready ? `, ${ready.distText}, ${ready.daysText}. Not set out yet.` : !active ? '. No route chosen yet.' : ''}</span>}
      {v.route && <span className="small muted">{v.terrainLabel ? `${v.terrainLabel}. ` : ''}{v.route.left != null ? `About ${fmtDays(v.route.left)} to go.` : ''}</span>}
      {active?.days != null && <div className="travel-bar" role="progressbar" aria-label="Of the way there" aria-valuenow={Math.round((active.progress / active.days) * 100)} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${Math.min(100, (active.progress / active.days) * 100)}%` }} /></div>}
      <div className="row">
        {isGM && road && <button type="button" className="btn small primary" disabled={act.busy || road.days == null} data-testid="travel-day"
          title={road.days == null ? 'Set the map scale with the Ruler first' : 'Move the party a day along the route, move the clock, log it'}
          onClick={() => travel({})}>{ready ? 'Set out: travel a day' : 'Travel a day'}</button>}
        {isGM && road && <button type="button" className="btn small" disabled={act.busy || road.days == null} onClick={() => travel({ days: 0.5 })}>Half a day</button>}
        <Link className="btn small" to={`${base}map?map=${encodeURIComponent(v.mapId)}`}>Show on the map</Link>
        {isGM && data.legendKeeper && <button type="button" className="btn small" disabled={act.busy} title={data.legendKeeper.error ?? 'Read the party pin from LegendKeeper'} onClick={() => void act.run(async () => { await w.call('POST', '/travel/lk/pull'); reload(); })}>Pull from LegendKeeper</button>}
      </div>
      {sent.length > 0 && (
        <div className="stack tight" data-testid="travel-sent" role="status">
          {sent.map((x, i) => <span key={i} className="small">⚡ <b>{x.name}</b>: {x.status === 'waiting' ? `waiting for you (${x.text})` : x.status === 'failed' ? `could not send: ${x.text}` : x.text.replace(/^[^:]*: /, '')}</span>)}
        </div>
      )}
      {isGM && <TimeAndPace data={data} busy={act.busy} onTime={(hours, travelHours) => travel({ hours, travelHours }, '/travel/time')} />}
      <ErrorBox error={act.error} />
    </>
  );
}

/** GM: the pace (here, not only in settings) and "time passes, part of it on the road". */
function TimeAndPace({ data, busy, onTime }: { data: Overview; busy: boolean; onTime: (hours: number, travelHours: number) => void }) {
  const { w, info, reloadInfo } = useWorld();
  const act = useAction();
  const s = info.settings as unknown as Record<string, unknown>;
  const [open, setOpen] = useState(false);
  const [hours, setHours] = useState('8');
  const [road, setRoad] = useState('8');
  const [own, setOwn] = useState(s.travelPerDay == null ? '' : String(s.travelPerDay));
  const pace = s.travelPerDay != null ? 'own' : String(s.travelPace ?? 'normal');
  const unit = data.settings.unit;
  const per = { miles: { slow: 18, normal: 24, fast: 30 }, km: { slow: 30, normal: 40, fast: 50 } }[unit === 'km' ? 'km' : 'miles'];
  const hoursPerDay = Number(s.travelHoursPerDay) > 0 ? Number(s.travelHoursPerDay) : 8;
  const set = (patch: Record<string, unknown>) => act.run(async () => { await w.updateSettings(patch as any); await reloadInfo(); });
  const h = Number(hours), t = Number(road);
  return (
    <details className="travel-part" open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)} data-testid="travel-time">
      <summary><h4 style={{ display: 'inline' }}>Pace and time</h4> <span className="small muted">· {data.settings.perDay} {unit} a day</span></summary>
      <div className="tabs" role="radiogroup" aria-label="Pace">
        {(['slow', 'normal', 'fast'] as const).map((k) => (
          <button key={k} type="button" role="radio" aria-checked={pace === k} className={`btn small${pace === k ? ' on' : ''}`} disabled={act.busy}
            onClick={() => void set({ travelPace: k, travelPerDay: null })}>{k[0].toUpperCase() + k.slice(1)} ({per[k]})</button>
        ))}
      </div>
      <form className="row" style={{ gap: 6 }} onSubmit={(e) => { e.preventDefault(); const n = Math.round(Number(own)); if (n > 0) void set({ travelPerDay: n }); }}>
        <label className="row small" style={{ gap: 6 }}>Our own: <input className="input" style={{ width: 70, minHeight: 34 }} inputMode="numeric" aria-label="Distance a day" value={own} onChange={(e) => setOwn(e.target.value)} placeholder={String(per.normal)} /> {unit} a day</label>
        <button type="submit" className="btn small" disabled={act.busy || !(Number(own) > 0)}>Use it</button>
      </form>
      <form className="stack tight" onSubmit={(e) => { e.preventDefault(); if (h > 0 && t >= 0 && t <= h) onTime(h, t); }}>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          <label className="row small" style={{ gap: 6 }}>Time passes <input className="input" style={{ width: 64, minHeight: 34 }} inputMode="decimal" aria-label="Hours that pass" value={hours} onChange={(e) => setHours(e.target.value)} /> h,</label>
          <label className="row small" style={{ gap: 6 }}>on the road <input className="input" style={{ width: 64, minHeight: 34 }} inputMode="decimal" aria-label="Hours of travel" value={road} onChange={(e) => setRoad(e.target.value)} /> h</label>
          <button type="submit" className="btn small primary" disabled={busy || !(h > 0) || !(t >= 0) || t > h}>Go</button>
        </div>
        <span className="tiny muted">The clock moves {h > 0 ? h : '?'} h. {t > 0 ? `The party moves ${Math.round((t / hoursPerDay) * data.settings.perDay * 10) / 10} ${unit} along the route (${hoursPerDay} h of travel is a day's ${data.settings.perDay} ${unit}).` : 'Nobody moves.'}</span>
      </form>
      <ErrorBox error={act.error} />
    </details>
  );
}

/** Where the party is, in one card (on the GM's Table and the player home page). */
export function WhereCard({ data, reload, compact = false }: { data: Overview; reload: () => void; compact?: boolean }) {
  const { isGM, info } = useWorld();
  const base = `/w/${info.slug}/${isGM ? 'gm/' : ''}`;
  return (
    <section className="card gold" aria-labelledby="travel-where-h" data-testid="travel-where">
      <div className="card-head"><h3 id="travel-where-h">🛡 Where the party is</h3>{compact && <Link className="small" to={`${base}travel`}>Travel →</Link>}</div>
      <WhereBody data={data} reload={reload} />
    </section>
  );
}

/** One trip plan: where from and to, its chosen route or how many are proposed, and what the GM can do with it. */
function PlanRow({ p, data, reload }: { p: Plan; data: Overview; reload: () => void }) {
  const { w, isGM, info } = useWorld();
  const act = useAction();
  const [open, setOpen] = useState(p.status === 'active');
  const rts = data.routes.filter((r) => r.planId === p.id && ['proposed', 'chosen', 'active'].includes(r.status));
  const go = (fn: () => Promise<unknown>) => void act.run(async () => { await fn(); reload(); });
  const canEdit = isGM || (p.mine && p.status === 'open' && !p.routeId);
  const base = `/w/${info.slug}/${isGM ? 'gm/' : ''}`;
  const mapHref = `${base}map?map=${encodeURIComponent(p.mapId ?? data.where.mapId)}&plan=${encodeURIComponent(p.id)}`;
  return (
    <li className="travel-plan" data-testid="travel-plan">
      <div className="travel-plan-top">
        <button type="button" className="travel-plan-head" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span aria-hidden="true">{open ? '▾' : '▸'}</span> <b>{p.name}</b>
          {(p.fromLabel || p.toLabel) && <span className="small muted"> {p.fromLabel ?? '?'} → {p.toLabel ?? '?'}</span>}
        </button>
        <span className={`chip${p.status === 'active' ? ' gold' : ''}`}>{p.status === 'active' ? 'Active' : p.status === 'done' ? 'Done' : p.started ? 'Paused' : 'Later'}</span>
      </div>
      <span className="small muted">{p.routeId ? `${p.distText} · ${p.daysText}${p.left != null && p.started ? ` · ${fmtDays(p.left)} left` : ''}` : p.proposals ? `${p.proposals} route${p.proposals === 1 ? '' : 's'} proposed` : 'No routes yet'}{p.createdBy ? ` · by ${p.createdBy}` : ''}{p.visibility === 'gm' ? ' · GM only' : ''}{p.note ? ` · ${p.note}` : ''}</span>
      {open && (
        <div className="stack tight">
          <div className="travel-acts">
            {p.status !== 'done' && <Link className="btn small" to={mapHref}>🧭 Propose a route</Link>}
            {isGM && p.status === 'open' && <button type="button" className="btn small primary" disabled={act.busy} onClick={() => go(() => w.call('POST', `/travel/plans/${p.id}/activate`))}>Make active</button>}
            {isGM && p.status === 'active' && <button type="button" className="btn small" disabled={act.busy} onClick={() => go(() => w.call('POST', `/travel/plans/${p.id}/pause`))}>Pause</button>}
            {canEdit && p.status !== 'done' && <button type="button" className="btn small" disabled={act.busy} title="From and to trade places; routes are walked the other way" onClick={() => go(() => w.call('POST', `/travel/plans/${p.id}/reverse`))}>⇄ Swap</button>}
            {canEdit && <button type="button" className="btn small danger" disabled={act.busy} onClick={() => go(() => w.call('DELETE', `/travel/plans/${p.id}`))}>Delete</button>}
          </div>
          {rts.map((r) => <RouteCard key={r.id} r={r} reload={reload} flat />)}
          <ErrorBox error={act.error} />
        </div>
      )}
    </li>
  );
}

function PlanForm({ reload, done }: { reload: () => void; done: () => void }) {
  const { w, isGM } = useWorld();
  const act = useAction();
  const [f, setF] = useState({ name: '', fromLabel: '', fromPageId: null as string | null, toLabel: '', toPageId: null as string | null, note: '', gmOnly: false });
  const up = (p: Partial<typeof f>) => setF({ ...f, ...p });
  return (
    <form className="stack tight" data-testid="plan-form" onSubmit={(e) => {
      e.preventDefault();
      void act.run(async () => {
        await w.call('POST', '/travel/plans', { name: f.name, fromLabel: f.fromLabel, fromPageId: f.fromPageId, toLabel: f.toLabel, toPageId: f.toPageId, note: f.note, ...(isGM ? { visibility: f.gmOnly ? 'gm' : 'party' } : {}) });
        setF({ name: '', fromLabel: '', fromPageId: null, toLabel: '', toPageId: null, note: '', gmOnly: false });
        reload(); done();
      });
    }}>
      <div className="row">
        <input className="input grow" aria-label="From" maxLength={120} value={f.fromLabel} onChange={(e) => up({ fromLabel: e.target.value })} placeholder="From (e.g. Riverford)" />
        <input className="input grow" aria-label="To" maxLength={120} value={f.toLabel} onChange={(e) => up({ toLabel: e.target.value })} placeholder="To (e.g. Saltmarsh)" />
      </div>
      <div className="row">
        <PagePicker value={f.toPageId} onChange={(id) => up({ toPageId: id })} label="Destination page (optional)" help="" onPick={(p) => { if (!f.toLabel) up({ toLabel: p.title, toPageId: p.id }); }} />
      </div>
      <input className="input" aria-label="Name" maxLength={120} value={f.name} onChange={(e) => up({ name: e.target.value })} placeholder="Name (optional), e.g. After the festival" />
      <input className="input" aria-label="Why" maxLength={500} value={f.note} onChange={(e) => up({ note: e.target.value })} placeholder="Why go (optional)" />
      {isGM && <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={f.gmOnly} onChange={(e) => up({ gmOnly: e.target.checked })} /> GM only for now</label>}
      <span className="tiny muted">A plan can wait for later. Everyone proposes routes for it on the map; the approved one becomes its route. {isGM ? 'Make it active when the party sets off.' : 'The GM makes it active when the party sets off.'}</span>
      <div className="row"><button type="submit" className="btn small primary" disabled={act.busy || (!f.toLabel.trim() && !f.name.trim())}>Save plan</button></div>
      <ErrorBox error={act.error} />
    </form>
  );
}

function LogForm({ data, reload }: { data: Overview; reload: () => void }) {
  const { w, isGM } = useWorld();
  const act = useAction();
  const { toast, toastNode } = useToast();
  const [kind, setKind] = useState('note');
  const [text, setText] = useState('');
  const [placeLabel, setPlace] = useState('');
  const [placePageId, setPage] = useState<string | null>(null);
  const [gmOnly, setGmOnly] = useState(false);
  if (!isGM && data.settings.playerLog === 'off') return null;
  const moves = kind === 'arrive' || kind === 'camp' || kind === 'move';
  return (
    <form className="stack tight" onSubmit={(e) => {
      e.preventDefault();
      if (!text.trim()) return;
      void act.run(async () => {
        const r = await w.call<{ status: string }>('POST', '/travel/log', { kind, text, placeLabel: moves ? placeLabel : undefined, placePageId: moves ? placePageId : undefined, visibility: gmOnly ? 'gm' : 'party' });
        setText(''); setPlace(''); setPage(null);
        toast(r.status === 'pending' ? 'Sent to the GM to accept' : 'Logged');
        reload();
      });
    }}>
      <div className="row">
        <select className="input" aria-label="What happened" value={kind} onChange={(e) => setKind(e.target.value)} style={{ width: 'auto', minHeight: 36 }}>
          <option value="note">Note</option><option value="arrive">We arrived</option><option value="camp">We camped</option>{isGM && <option value="move">Moved</option>}
        </select>
        <input className="input grow" aria-label="Travel log entry" maxLength={500} value={text} onChange={(e) => setText(e.target.value)} placeholder={kind === 'arrive' ? 'Reached the ferry at dusk' : kind === 'camp' ? 'Camped under the old bridge' : 'Saw smoke to the north'} />
        <button type="submit" className="btn small primary" disabled={act.busy || !text.trim()}>Add</button>
      </div>
      {moves && (
        <div className="row">
          <input className="input grow" aria-label="Where" maxLength={120} value={placeLabel} onChange={(e) => setPlace(e.target.value)} placeholder="Where (the party moves there)" />
          <PagePicker value={placePageId} onChange={setPage} label="Its page (optional)" help="" onPick={(p) => { if (!placeLabel) setPlace(p.title); }} />
        </div>
      )}
      {isGM && <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={gmOnly} onChange={(e) => setGmOnly(e.target.checked)} /> GM only</label>}
      {!isGM && moves && data.settings.playerLog === 'review' && <span className="tiny muted">The GM accepts arrivals before the party moves.</span>}
      <ErrorBox error={act.error} />
      {toastNode}
    </form>
  );
}

/** One log line; the GM edits any, a player their own. */
function LogRow({ l, reload }: { l: Overview['log'][number]; reload: () => void }) {
  const { w, isGM } = useWorld();
  const act = useAction();
  const [edit, setEdit] = useState<{ text: string; placeLabel: string } | null>(null);
  const canEdit = isGM || l.mine;
  if (edit) return (
    <li>
      <form className="row" onSubmit={(e) => { e.preventDefault(); if (edit.text.trim()) void act.run(async () => { await w.call('PATCH', `/travel/log/${l.id}`, edit); setEdit(null); reload(); }); }}>
        <input className="input grow" aria-label="Entry" maxLength={500} value={edit.text} onChange={(e) => setEdit({ ...edit, text: e.target.value })} autoFocus />
        {(l.placeLabel || l.kind === 'arrive' || l.kind === 'camp') && <input className="input" style={{ width: 160 }} aria-label="Place" maxLength={120} value={edit.placeLabel} onChange={(e) => setEdit({ ...edit, placeLabel: e.target.value })} />}
        <button type="submit" className="btn small primary" disabled={act.busy || !edit.text.trim()}>Save</button>
        <button type="button" className="btn small" onClick={() => setEdit(null)}>Cancel</button>
      </form>
      <ErrorBox error={act.error} />
    </li>
  );
  return (
    <li className="row between" style={{ opacity: l.status === 'pending' ? 0.6 : 1 }}>
      <span className="small"><span className="chip">{LOG_LABEL[l.kind] ?? l.kind}</span> {l.text}{l.visibility === 'gm' && <span className="chip red" style={{ marginLeft: 6 }}>GM only</span>}{l.status === 'pending' && <span className="chip" style={{ marginLeft: 6 }}>Waiting for the GM</span>}</span>
      <span className="row tiny faint" style={{ gap: 6 }}>{l.by} · {when(l.at)}{canEdit && <button type="button" className="btn small ghost" aria-label={`Edit: ${l.text}`} onClick={() => setEdit({ text: l.text, placeLabel: l.placeLabel ?? '' })}>✎</button>}</span>
    </li>
  );
}

function PoiDrafts({ reload }: { reload: () => void }) {
  const { w } = useWorld();
  const act = useAction();
  const [prompt, setPrompt] = useState('');
  const [drafts, setDrafts] = useState<any[] | null>(null);
  const [used, setUsed] = useState(false);
  return (
    <div className="stack tight" data-testid="poi-suggest">
      <div className="row">
        <input className="input grow" maxLength={500} value={prompt} onChange={(e) => setPrompt(e.target.value)} aria-label="What kind of points of interest" placeholder="Ask Minerva: e.g. something to do with the missing caravan" />
        <button type="button" className="btn small primary" disabled={act.busy} onClick={() => void act.run(async () => { const r = await w.call<{ drafts: any[]; usedModel: boolean }>('POST', '/travel/pois/suggest', { prompt, count: 3 }); setDrafts(r.drafts); setUsed(r.usedModel); })}>{act.busy ? 'Thinking…' : 'Minerva: make POIs'}</button>
      </div>
      {drafts && (
        <div className="stack tight">
          <span className="tiny muted">{used ? 'Made by Minerva along the route.' : 'No model set up, so these come from the built-in lists.'} Keep the ones you like.</span>
          {drafts.map((p, i) => (
            <div key={i} className="row between card flush" style={{ padding: '6px 10px' }}>
              <span className="small"><b>{POI_GLYPH[p.kind] ?? '•'} {p.name}</b>{p.hidden ? ' (hidden)' : ''}. {p.note} {p.gmNote && <span className="muted">GM: {p.gmNote}</span>}{p.triggerText && <span className="small"> ⚡ {p.triggerText}</span>}</span>
              <button type="button" className="btn small" disabled={act.busy} onClick={() => void act.run(async () => { await w.call('POST', '/travel/pois', p); setDrafts(drafts.filter((_, j) => j !== i)); reload(); })}>Keep</button>
            </div>
          ))}
          {drafts.length > 1 && <button type="button" className="btn small" disabled={act.busy} onClick={() => void act.run(async () => { await w.call('POST', '/travel/pois', { pois: drafts }); setDrafts(null); reload(); })}>Keep all</button>}
        </div>
      )}
      <ErrorBox error={act.error} />
    </div>
  );
}

export default function TravelPage() {
  const { w, isGM, info } = useWorld();
  const travel = useTravel();
  const act = useAction();
  const reload = () => void travel.reload();
  const [add, setAdd] = useState<'log' | 'plan' | 'poi'>('log');
  const d = travel.data;
  if (!d) return <div className="page"><PageHead title="Travel" /><ErrorBox error={travel.error} />{travel.loading && <Loading />}</div>;
  const loose = d.routes.filter((r) => !r.planId && (r.status === 'proposed' || r.status === 'active'));
  const plans = d.plans.filter((p) => p.status !== 'done');
  const base = `/w/${info.slug}/${isGM ? 'gm/' : ''}`;
  const canLog = isGM || d.settings.playerLog !== 'off';
  const canPlan = isGM || d.settings.playersPropose;
  const tabs: ['log' | 'plan' | 'poi', string][] = [...(canLog ? [['log', '✎ Log entry'] as ['log', string]] : []), ...(canPlan ? [['plan', '🗺 Trip plan'] as ['plan', string]] : []), ...(isGM ? [['poi', '✦ Point of interest'] as ['poi', string]] : [])];
  const tab = tabs.some(([k]) => k === add) ? add : tabs[0]?.[0];
  return (
    <div className="page wide travel-page">
      <style>{TRAVEL_CSS}{PAGE_CSS}</style>
      <PageHead title="Travel" lead={isGM ? 'Where the party is, the trips ahead and what they find on the way.' : 'Where the party is, the trips ahead and the travel log.'} />
      <ErrorBox error={travel.error ?? act.error} />
      {!d.on && <p className="small muted">Travel is off for players. Turn it on in World settings → Travel.</p>}
      <div className="travel-panels">
        {/* Now: where the party is, what waits for the GM, and the log. */}
        <section className="card gold stack travel-now" aria-labelledby="travel-where-h" data-testid="travel-where">
          <h3 id="travel-where-h">🛡 Where the party is</h3>
          <WhereBody data={d} reload={reload} />
          {isGM && (d.triggers?.length ?? 0) > 0 && (
            <div className="travel-part" aria-labelledby="travel-trig-h" data-testid="travel-triggers">
              <h4 id="travel-trig-h">⚡ The party came near</h4>
              {d.triggers!.map((t) => (
                <div key={t.id} className="row between">
                  <span className="small"><b>{t.name}</b>: {t.text}</span>
                  <span className="row" style={{ gap: 4 }}>
                    <button type="button" className="btn small primary" disabled={act.busy} onClick={() => void act.run(async () => { await w.call('POST', `/travel/triggers/${t.id}/run`); reload(); })}>Run</button>
                    <button type="button" className="btn small" disabled={act.busy} onClick={() => void act.run(async () => { await w.call('POST', `/travel/triggers/${t.id}/skip`); reload(); })}>Skip</button>
                  </span>
                </div>
              ))}
            </div>
          )}
          {isGM && d.pending.length > 0 && (
            <div className="travel-part" aria-labelledby="travel-pending-h">
              <h4 id="travel-pending-h">Waiting for you</h4>
              {d.pending.map((l) => (
                <div key={l.id} className="row between">
                  <span className="small"><b>{l.by}</b>: {l.text}{l.placeLabel ? ` (${l.placeLabel})` : ''}</span>
                  <span className="row" style={{ gap: 4 }}>
                    <button type="button" className="btn small primary" disabled={act.busy} onClick={() => void act.run(async () => { await w.call('POST', `/travel/log/${l.id}/accept`); reload(); })}>Accept</button>
                    <button type="button" className="btn small" disabled={act.busy} onClick={() => void act.run(async () => { await w.call('POST', `/travel/log/${l.id}/reject`); reload(); })}>No</button>
                  </span>
                </div>
              ))}
            </div>
          )}
          <div className="travel-part" aria-labelledby="travel-log-h">
            <h4 id="travel-log-h">Travel log</h4>
            {d.log.length ? (
              <ol className="stack tight" style={{ listStyle: 'none', padding: 0, margin: 0 }} data-testid="travel-log">
                {d.log.slice(0, 30).map((l) => <LogRow key={l.id} l={l} reload={reload} />)}
              </ol>
            ) : <span className="small muted">Nothing logged yet.</span>}
          </div>
        </section>
        {/* Everything to add, in the other. */}
        {tabs.length > 0 && (
          <section className="card stack travel-add" aria-labelledby="travel-add-h" data-testid="travel-add">
            <h3 id="travel-add-h">Add</h3>
            <div className="tabs" role="tablist" aria-label="What to add">
              {tabs.map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={`btn small${tab === k ? ' on' : ''}`} onClick={() => setAdd(k)}>{l}</button>)}
            </div>
            {tab === 'log' && <><LogForm data={d} reload={reload} /><span className="tiny muted">Goes into the session notes, the recap and the assistants’ memory of where you are.</span></>}
            {tab === 'plan' && <PlanForm reload={reload} done={() => setAdd('log')} />}
            {tab === 'poi' && <><PoiDrafts reload={reload} /><span className="tiny muted">Or place one by hand on the <Link to={`${base}map?map=${encodeURIComponent(d.where.mapId)}`}>map</Link> with the ✦ POI tool.</span></>}
            {isGM && <TravelSettingsHint />}
          </section>
        )}
        {/* Later: trips and proposed routes, and the points of interest. */}
        <section className="card stack travel-later" aria-labelledby="travel-later-h" data-testid="travel-later">
          <h3 id="travel-later-h">Trips and proposed routes</h3>
          <div className="stack tight" aria-labelledby="travel-later-h">
            {plans.length ? <ul className="travel-plans">{plans.map((p) => <PlanRow key={p.id} p={p} data={d} reload={reload} />)}</ul>
              : <span className="small muted">No trips planned. {canPlan ? 'Add one below; it can wait for later.' : ''}</span>}
            {loose.map((r) => <RouteCard key={r.id} r={r} reload={reload} flat />)}
          </div>
          <details className="travel-part" open={!isGM ? undefined : d.pois.length < 6}>
            <summary><h4 style={{ display: 'inline' }}>Points of interest ({d.pois.length})</h4></summary>
            {d.pois.length ? d.pois.map((p) => <PoiCard key={p.id} p={p} reload={reload} />) : <span className="small muted">{isGM ? 'Add them on the map with the ✦ POI tool, or ask Minerva below.' : 'None found yet.'}</span>}
          </details>
        </section>
      </div>
    </div>
  );
}

const PAGE_CSS = `
.travel-panels { display: grid; gap: 16px; grid-template-columns: minmax(0, 1fr); align-items: start; grid-template-areas: 'now' 'add' 'later'; }
.travel-now { grid-area: now; } .travel-add { grid-area: add; } .travel-later { grid-area: later; }
@media (min-width: 1000px) { .travel-panels { grid-template-columns: minmax(0, 2fr) minmax(320px, 1fr); grid-template-areas: 'now add' 'later add'; } .travel-add { position: sticky; top: 12px; } }
.travel-part { border-top: 1px solid var(--line); padding-top: 10px; display: grid; gap: 6px; }
.travel-part h4 { margin: 0; font-size: 13px; text-transform: uppercase; letter-spacing: .06em; color: var(--muted, #9aa3b5); }
.travel-part summary { cursor: pointer; }
.travel-plans { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
.travel-plan { display: grid; gap: 4px; padding: 8px 10px; border: 1px solid var(--line); border-radius: 10px; }
.travel-plan-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
.travel-plan-head { flex: 1; min-width: 0; padding: 2px 0; margin: 0; background: none; border: 0; color: inherit; font: inherit; text-align: left; cursor: pointer; line-height: 1.35; }
.travel-plan-top .chip { flex-shrink: 0; }
.travel-acts { display: flex; flex-wrap: wrap; gap: 6px; }
.travel-acts .btn { min-height: 36px; padding: 4px 10px; }
.travel-plan .travel-sub { padding: 8px 0 0; }
.travel-plan .travel-sub h3 { font-size: 14px; }
.travel-page .travel-sub .row .btn { min-height: 36px; padding: 4px 10px; }
.travel-page .travel-sub .row { gap: 6px; }
.travel-bar { height: 6px; border-radius: 3px; background: rgba(255,255,255,.08); overflow: hidden; }
.travel-bar > span { display: block; height: 100%; background: var(--accent, #D9B26A); }
.travel-page .tabs { flex-wrap: wrap; }
`;

function TravelSettingsHint() {
  const { info } = useWorld();
  return <p className="tiny muted">Miles or km, pace, terrain speeds and who approves routes: <Link to={`/w/${info.slug}/gm/settings`}>World settings → Travel</Link>.</p>;
}

/** World settings → Travel. */
export function TravelSettings() {
  const { w, info, reloadInfo } = useWorld();
  const act = useAction();
  const { toast, toastNode } = useToast();
  const s = info.settings as unknown as Record<string, unknown>;
  const set = (patch: Record<string, unknown>) => act.run(async () => { await w.updateSettings(patch as any); await reloadInfo(); toast('Saved'); });
  const radio = (key: string, cur: unknown, opts: [string, string][]) => (
    <div className="tabs" role="radiogroup" aria-label={key}>
      {opts.map(([v, l]) => <button key={v} type="button" role="radio" aria-checked={cur === v} disabled={act.busy} className={`btn small${cur === v ? ' on' : ''}`} onClick={() => void set({ [key]: v })}>{l}</button>)}
    </div>
  );
  const row = (title: string, help: string, control: React.ReactNode) => (
    <div className="row between" style={{ padding: '12px 18px', borderTop: '1px solid var(--line)' }}>
      <div className="stack tight" style={{ flex: '1 1 300px' }}><strong style={{ fontWeight: 500 }}>{title}</strong><span className="small muted">{help}</span></div>
      {control}
    </div>
  );
  return (
    <section className="card flush" data-testid="travel-settings">
      <ErrorBox error={act.error} />
      {row('Travel for players', 'Players see where the party is, the travel log and routes.', <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={s.travelOn !== false} onChange={(e) => void set({ travelOn: e.target.checked })} /> On</label>)}
      {row('Distance in', 'The world’s unit. A map scale set in the other unit is converted.', radio('travelUnit', s.travelUnit ?? 'miles', [['miles', 'Miles'], ['km', 'Kilometres']]))}
      {row('Travel pace', '5e: slow 18, normal 24, fast 30 miles a day (30, 40, 50 km).', radio('travelPace', s.travelPace ?? 'normal', [['slow', 'Slow'], ['normal', 'Normal'], ['fast', 'Fast']]))}
      {row('Or a day’s travel of', 'Leave empty to use the pace.', (
        <form className="row" onSubmit={(e) => { e.preventDefault(); const v = String(new FormData(e.currentTarget).get('per') ?? '').trim(); void set({ travelPerDay: v ? Math.round(Number(v)) : null }); }}>
          <input name="per" className="input" style={{ width: 80, minHeight: 30 }} inputMode="numeric" defaultValue={s.travelPerDay == null ? '' : String(s.travelPerDay)} aria-label="Distance a day" />
          <button type="submit" className="btn small">Save</button>
        </form>
      ))}
      {row('A route becomes the party’s when', 'Players vote on routes proposed on the map. The GM can always approve.', radio('travelApprove', s.travelApprove ?? 'majority', [['gm', 'GM approves'], ['any', 'Anyone agrees'], ['majority', 'Most players'], ['all', 'Every player']]))}
      {row('Players propose routes', 'Draw a route on the map and put it to the party.', <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={s.travelPlayersPropose !== false} onChange={(e) => void set({ travelPlayersPropose: e.target.checked })} /> On</label>)}
      {row('Players’ travel log', 'Arrivals and camps from players move the party. Review: you accept them first.', radio('travelPlayerLog', s.travelPlayerLog ?? 'review', [['review', 'Review'], ['free', 'Free'], ['off', 'Off']]))}
      {row('Travel a day moves the world clock', 'One day per day of travel.', <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={s.travelAdvanceClock !== false} onChange={(e) => void set({ travelAdvanceClock: e.target.checked })} /> On</label>)}
      <TerrainFactors current={(s.travelTerrain ?? {}) as Record<string, number>} busy={act.busy} onSave={(v) => void set({ travelTerrain: v })} />
      {toastNode}
    </section>
  );
}

function TerrainFactors({ current, busy, onSave }: { current: Record<string, number>; busy: boolean; onSave: (v: Record<string, number>) => void }) {
  const travel = useTravel();
  const [v, setV] = useState<Record<string, string>>({});
  const list = travel.data?.settings.terrains ?? [];
  if (!list.length) return null;
  return (
    <form className="stack tight" style={{ padding: '12px 18px', borderTop: '1px solid var(--line)' }} onSubmit={(e) => {
      e.preventDefault();
      const out: Record<string, number> = { ...current };
      for (const [k, s] of Object.entries(v)) { const n = Number(s); if (s.trim() === '') delete out[k]; else if (n > 0 && n <= 10) out[k] = n; }
      onSave(out);
    }}>
      <strong style={{ fontWeight: 500 }}>Terrain speeds</strong>
      <span className="small muted">How many times longer a mile takes than on a road. Mountains 2 means twice as slow; a river downstream 0.75 is faster.</span>
      <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
        {list.map((t) => (
          <Field key={t.id} label={t.label}><input style={{ width: 70 }} inputMode="decimal" value={v[t.id] ?? String(current[t.id] ?? t.factor)} onChange={(e) => setV({ ...v, [t.id]: e.target.value })} /></Field>
        ))}
      </div>
      <div className="row"><button type="submit" className="btn small primary" disabled={busy}>Save speeds</button><button type="button" className="btn small" disabled={busy} onClick={() => { setV({}); onSave({}); }}>Back to 5e defaults</button></div>
    </form>
  );
}
