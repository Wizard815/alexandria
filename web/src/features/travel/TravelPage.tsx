// The Travel page (GM and players): where the party is, the route they are on and the ones proposed, the travel log
// (write in it during the session), and the points of interest. The map itself is on the Map page (Travel, POI and
// Party tools); this page links there.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useWorld } from '../../lib/world.tsx';
import { when } from '../../lib/format.ts';
import { Empty, ErrorBox, Field, Loading, PageHead, useAction, useToast } from '../../ui/index.tsx';
import { PagePicker } from '../itemcards/PagePicker.tsx';
import { LOG_LABEL, POI_GLYPH, fmtDays, useTravel, type Overview, type Where } from './api.ts';
import { PoiCard, RouteCard, TRAVEL_CSS } from './map.tsx';

export function whereText(v: Where): string {
  if (v.placeLabel) return v.placeLabel;
  if (v.route) return `On the road to ${v.route.toLabel || v.route.name || 'somewhere'}, day ${v.route.dayOn}`;
  return 'Nowhere yet';
}

/** Where the party is, in one card (also on the GM's Table and the player home page). */
export function WhereCard({ data, reload, compact = false }: { data: Overview; reload: () => void; compact?: boolean }) {
  const { w, isGM, info } = useWorld();
  const act = useAction();
  const v = data.where;
  const active = data.routes.find((r) => r.status === 'active') ?? null;
  const base = `/w/${info.slug}/${isGM ? 'gm/' : ''}`;
  return (
    <section className="card gold" aria-labelledby="travel-where-h" data-testid="travel-where">
      <div className="card-head"><h3 id="travel-where-h">🛡 Where the party is</h3>{compact && <Link className="small" to={`${base}travel`}>Travel →</Link>}</div>
      <b style={{ fontSize: 20 }}>{v.placePage ? <Link to={`${base}library?page=${encodeURIComponent(v.placePage.id)}`}>{whereText(v)}</Link> : whereText(v)}</b>
      {v.route && <span className="small muted">{v.terrainLabel ? `${v.terrainLabel}. ` : ''}{v.route.left != null ? `About ${fmtDays(v.route.left)} to go.` : ''}</span>}
      <div className="row">
        {isGM && active && <button type="button" className="btn small primary" disabled={act.busy || active.days == null} data-testid="travel-day"
          title={active.days == null ? 'Set the map scale with the Ruler first' : 'Move the party a day along the route, move the clock, log it'}
          onClick={() => void act.run(async () => { await w.call('POST', '/travel/day', {}); reload(); })}>Travel a day</button>}
        {isGM && active && <button type="button" className="btn small" disabled={act.busy || active.days == null} onClick={() => void act.run(async () => { await w.call('POST', '/travel/day', { days: 0.5 }); reload(); })}>Half a day</button>}
        <Link className="btn small" to={`${base}map?map=${encodeURIComponent(v.mapId)}`}>Show on the map</Link>
      </div>
      <ErrorBox error={act.error} />
    </section>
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
              <span className="small"><b>{POI_GLYPH[p.kind] ?? '•'} {p.name}</b>{p.hidden ? ' (hidden)' : ''}. {p.note} {p.gmNote && <span className="muted">GM: {p.gmNote}</span>}</span>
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
  const d = travel.data;
  if (!d) return <div className="page"><PageHead title="Travel" /><ErrorBox error={travel.error} />{travel.loading && <Loading />}</div>;
  const active = d.routes.filter((r) => r.status === 'active');
  const proposed = d.routes.filter((r) => r.status === 'proposed');
  const base = `/w/${info.slug}/${isGM ? 'gm/' : ''}`;
  return (
    <div className="page wide">
      <style>{TRAVEL_CSS}</style>
      <PageHead title="Travel" lead={isGM ? 'Where the party is, the road ahead, and what they find along the way. Draw routes and points of interest on the Map.' : 'Where the party is, the road ahead and the travel log. Propose a route on the Map.'} />
      <ErrorBox error={travel.error ?? act.error} />
      {!d.on && <p className="small muted">Travel is off for players. Turn it on in World settings → Travel.</p>}
      <div className="cols">
        <div className="col-2 stack loose">
          <WhereCard data={d} reload={reload} />
          {isGM && d.pending.length > 0 && (
            <section className="card" aria-labelledby="travel-pending-h">
              <h3 id="travel-pending-h">Waiting for you</h3>
              {d.pending.map((l) => (
                <div key={l.id} className="row between">
                  <span className="small"><b>{l.by}</b>: {l.text}{l.placeLabel ? ` (${l.placeLabel})` : ''}</span>
                  <span className="row" style={{ gap: 4 }}>
                    <button type="button" className="btn small primary" disabled={act.busy} onClick={() => void act.run(async () => { await w.call('POST', `/travel/log/${l.id}/accept`); reload(); })}>Accept</button>
                    <button type="button" className="btn small" disabled={act.busy} onClick={() => void act.run(async () => { await w.call('POST', `/travel/log/${l.id}/reject`); reload(); })}>No</button>
                  </span>
                </div>
              ))}
            </section>
          )}
          <section className="card" aria-labelledby="travel-log-h">
            <h3 id="travel-log-h">Travel log</h3>
            <p className="tiny muted">Goes into the session notes, the recap and the assistants’ memory of where you are.</p>
            <LogForm data={d} reload={reload} />
            {d.log.length ? (
              <ol className="stack tight" style={{ listStyle: 'none', padding: 0, margin: 0 }} data-testid="travel-log">
                {d.log.map((l) => <LogRow key={l.id} l={l} reload={reload} />)}
              </ol>
            ) : <Empty>Nothing logged yet.</Empty>}
          </section>
        </div>
        <aside className="col-1 stack loose">
          {active.map((r) => <RouteCard key={r.id} r={r} reload={reload} />)}
          <section className="stack tight" aria-labelledby="travel-prop-h">
            <h3 id="travel-prop-h">Proposed routes</h3>
            {proposed.length ? proposed.map((r) => <RouteCard key={r.id} r={r} reload={reload} />) : <span className="small muted">None. <Link to={`${base}map?map=${encodeURIComponent(d.where.mapId)}`}>Draw one on the map</Link> with the 🧭 Travel tool.</span>}
          </section>
          <section className="card" aria-labelledby="travel-poi-h">
            <h3 id="travel-poi-h">Points of interest</h3>
            {isGM && <PoiDrafts reload={reload} />}
            {d.pois.length ? d.pois.map((p) => <PoiCard key={p.id} p={p} reload={reload} />) : <span className="small muted">{isGM ? 'Add them on the map with the ✦ POI tool, or ask Minerva.' : 'None found yet.'}</span>}
          </section>
          {isGM && <TravelSettingsHint />}
        </aside>
      </div>
    </div>
  );
}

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
