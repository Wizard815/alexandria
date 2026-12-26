// Weather and Sky (librarian/src/features/weather). Today's weather in each region, what it does at the table and
// to travel, and any omen; the party's region shows in the top bar. The GM sets each region's climate and places,
// locks, nudges, sets or re-rolls the weather, and can start the matching ambience on the sound board.
import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import type { WebFeature } from '../registry.ts';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { Empty, ErrorBox, Field, Loading, Modal, PageHead, Switch, useAction } from '../../ui/index.tsx';
import { Chip } from '../../ui/blocks.tsx';
import { askAssistant } from '../agent/prefill.ts';

interface Today { label: string; icon: string; effects: string; travel: 'normal' | 'slow' | 'halt'; color: string; ambience: string | null; severe: boolean; omen: string }
interface Region { id: string; name: string; climate: string; climateLabel: string; places: string[]; season: string; today: Today; locked?: boolean; ladder?: { label: string; icon: string; now: boolean }[] }
interface Data { climates: { key: string; label: string; about: string }[]; season: string; here: string; regions: Region[]; source?: 'dice' | 'auto-life'; autoLife?: { linked: boolean; error: string | null } }

const TRAVEL: Record<Today['travel'], string> = { normal: 'Travel as usual', slow: 'Travel at half pace', halt: 'Travel stops: find shelter' };
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function WeatherPage() {
  const { w, isGM } = useWorld();
  const data = useLoad<Data>(() => w.call('GET', '/weather'), [w], ['weather', 'clock']);
  const [editing, setEditing] = useState<Partial<Region> | null>(null);
  if (data.error) return <div className="page"><ErrorBox error={data.error} /></div>;
  if (!data.data) return <div className="page"><Loading /></div>;
  const d = data.data;
  const regions = [...d.regions].sort((a, b) => (a.id === d.here ? -1 : b.id === d.here ? 1 : a.name.localeCompare(b.name)));
  return (
    <div className="page">
      <PageHead title="Weather" lead={`${cap(d.season)}. The weather changes each new day on the world clock, following on from the day before.`}>
        {isGM && <button type="button" className="btn primary" onClick={() => setEditing({ name: '', climate: 'temperate', places: [] })}>New region</button>}
        {isGM && <button type="button" className="btn ghost" onClick={() => askAssistant('Describe today\'s weather where the party is (get_weather) as a short read-aloud line, and how it could change the plan: ')}>Ask Minerva</button>}
      </PageHead>
      {isGM && <SourceCard d={d} />}
      {!regions.length && <Empty>No regions.</Empty>}
      {regions.map((r) => <RegionCard key={r.id} r={r} here={r.id === d.here} onEdit={() => setEditing(r)} />)}
      {editing && <RegionEditor r={editing} climates={d.climates} onClose={() => setEditing(null)} />}
    </div>
  );
}

/** Where the weather comes from: the dice, or the Auto-Life living world (regions named like the sim's regions follow it). */
function SourceCard({ d }: { d: Data }) {
  const { w } = useWorld();
  const act = useAction();
  const [msg, setMsg] = useState('');
  const src = d.source ?? 'dice';
  const set = (source: string) => act.run(async () => { await w.call('PUT', '/weather/source', { source }); setMsg(''); });
  return (
    <div className="card stack tight" data-testid="weather-source">
      <div className="row wrap" style={{ gap: 8 }}>
        <b>Weather comes from</b>
        <div className="tabs" role="radiogroup" aria-label="Weather comes from">
          <button type="button" role="radio" aria-checked={src === 'dice'} className={`btn small${src === 'dice' ? ' on' : ''}`} disabled={act.busy} onClick={() => void set('dice')}>The dice</button>
          <button type="button" role="radio" aria-checked={src === 'auto-life'} className={`btn small${src === 'auto-life' ? ' on' : ''}`} disabled={act.busy || !d.autoLife?.linked} title={d.autoLife?.linked ? '' : 'Link this world to an Auto-Life living world first'} onClick={() => void set('auto-life')}>Auto-Life</button>
        </div>
        {src === 'auto-life' && <button type="button" className="btn small ghost" disabled={act.busy} onClick={() => void act.run(async () => { const r = await w.call<{ ok: boolean; error: string | null }>('POST', '/weather/source/pull'); setMsg(r.ok ? 'Today now follows the living world.' : r.error ?? ''); })}>Ask Auto-Life again</button>}
      </div>
      <span className="small muted">{src === 'auto-life'
        ? 'Each new day the living world decides. A region named like one of its regions follows it, and the party\'s region follows the weather at the party\'s town. Other regions, and locked ones, keep the dice.'
        : d.autoLife?.linked ? 'Each region walks its ladder with 2d6. You can switch to the Auto-Life living world\'s weather.' : 'Each region walks its ladder with 2d6.'}</span>
      {src === 'auto-life' && d.autoLife?.error && <span className="small" style={{ color: 'var(--danger-text)' }}>Last try: {d.autoLife.error}{/not reached today/.test(d.autoLife.error) ? '' : '. The dice stood in.'}</span>}
      {msg && <span className="small" role="status">{msg}</span>}
      <ErrorBox error={act.error} />
    </div>
  );
}

function RegionCard({ r, here, onEdit }: { r: Region; here: boolean; onEdit: () => void }) {
  const { w, isGM } = useWorld();
  const act = useAction();
  const [days, setDays] = useState<{ day: number; label: string; omen: string; how?: string }[] | null>(null);
  const post = (path: string, body: object = {}) => act.run(() => w.call('POST', `/weather/regions/${r.id}${path}`, body));
  const t = r.today;
  return (
    <div className="card stack" data-testid="weather-region" style={{ borderLeft: `4px solid ${t.color}` }}>
      <div className="row between wrap">
        <div><b>{r.name}</b>{here && <> <Chip tone="teal" icon="fa-location-dot">The party is here</Chip></>} <span className="muted small">{r.climateLabel} · {cap(r.season)}</span></div>
        {isGM && (
          <div className="row">
            <Switch checked={!!r.locked} onChange={(v) => void act.run(() => w.call('PATCH', `/weather/regions/${r.id}`, { locked: v }))} label="Lock" />
            <button type="button" className="btn small ghost" onClick={onEdit}>Edit</button>
          </div>
        )}
      </div>
      <div className="row" style={{ fontSize: '1.15em' }}><i className={`fa-solid ${t.icon}`} aria-hidden="true" /> <b>{t.label}</b>{t.severe && <Chip tone="red">Severe</Chip>}</div>
      <p>{t.effects}</p>
      <span className="muted">{TRAVEL[t.travel]}.</span>
      {t.omen && <p><i className="fa-solid fa-eye" /> <i>{t.omen}</i></p>}
      {isGM && r.ladder && (
        <div className="stack" style={{ gap: 4 }}>
          <div className="row wrap" role="group" aria-label={`${r.name}: set the weather`}>
            {r.ladder.map((s) => <button key={s.label} type="button" className={`btn small${s.now ? ' on' : ''}`} disabled={act.busy} title="Set today to this" onClick={() => void post('/set', { label: s.label })}><i className={`fa-solid ${s.icon}`} /> {s.label}</button>)}
          </div>
          <div className="row wrap">
            <button type="button" className="btn small" disabled={act.busy} onClick={() => void post('/nudge', { dir: -1 })}>Milder</button>
            <button type="button" className="btn small" disabled={act.busy} onClick={() => void post('/nudge', { dir: 1 })}>Worse</button>
            <button type="button" className="btn small" disabled={act.busy} onClick={() => void post('/roll')}>Re-roll today</button>
            {t.ambience && <button type="button" className="btn small ghost" disabled={act.busy} onClick={() => void act.run(() => w.call('POST', '/sound/ambience/scene', { layers: [{ kind: t.ambience, volume: 0.5 }] }))}><i className="fa-solid fa-volume-high" /> Play {t.ambience} ambience</button>}
          </div>
        </div>
      )}
      <ErrorBox error={act.error} />
      <button type="button" className="btn small ghost" style={{ alignSelf: 'flex-start' }} onClick={() => void (days ? setDays(null) : w.call<any>('GET', `/weather/regions/${r.id}/days`).then(setDays))}>{days ? 'Hide the past days' : 'Past days'}</button>
      {days && (days.length ? days.map((x, i) => <div key={i} className="small muted">Day {x.day}: {x.label}{x.omen ? ` · ${x.omen}` : ''}{x.how ? ` (${x.how})` : ''}</div>) : <span className="muted small">No days yet.</span>)}
    </div>
  );
}

function RegionEditor({ r, climates, onClose }: { r: Partial<Region>; climates: Data['climates']; onClose: () => void }) {
  const { w } = useWorld();
  const act = useAction();
  const [name, setName] = useState(r.name ?? '');
  const [climate, setClimate] = useState(r.climate ?? 'temperate');
  const [places, setPlaces] = useState((r.places ?? []).join(', '));
  const save = () => act.run(async () => {
    const body = { name, climate, places: places.split(',').map((p) => p.trim()).filter(Boolean) };
    if (r.id) await w.call('PATCH', `/weather/regions/${r.id}`, body);
    else await w.call('POST', '/weather/regions', body);
    onClose();
  });
  return (
    <Modal title={r.id ? `Edit ${r.name}` : 'New region'} onClose={onClose}>
      <div className="stack">
        <Field label="Name"><input className="input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Climate" help={climates.find((c) => c.key === climate)?.about}>
          <select className="input" value={climate} onChange={(e) => setClimate(e.target.value)}>{climates.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</select>
        </Field>
        <Field label="Places in it" help="Comma separated, as Party travel names them. When the party is at one, this region's weather is theirs.">
          <input className="input" value={places} onChange={(e) => setPlaces(e.target.value)} placeholder="Sandport, The Glass Oasis" />
        </Field>
        <ErrorBox error={act.error} />
        <div className="row between">
          <button type="button" className="btn primary" disabled={act.busy || !name.trim()} onClick={() => void save()}>Save</button>
          {r.id && <button type="button" className="btn danger" disabled={act.busy} onClick={() => void act.run(async () => { await w.call('DELETE', `/weather/regions/${r.id}`); onClose(); })}>Delete</button>}
        </div>
      </div>
    </Modal>
  );
}

/** In the top bar: the weather where the party is. */
function WeatherChip() {
  const { w } = useWorld();
  const loc = useLocation();
  const data = useLoad<Data>(() => w.call('GET', '/weather'), [w], ['weather', 'clock']);
  const here = data.data?.regions.find((r) => r.id === data.data!.here);
  if (!here) return null;
  // /w/<world>/gm/... or /w/<world>/...: the weather page sits beside the page we are on.
  const m = /^(\/w\/[^/]+\/(?:gm\/)?)/.exec(loc.pathname);
  return (
    <Link to={`${m?.[1] ?? ''}weather`} className="chip weather-chip" data-testid="weather-chip" title={`${here.name}: ${here.today.label}. ${here.today.effects}`} aria-label={`Weather: ${here.today.label}`} style={{ textDecoration: 'none' }}>
      <i className={`fa-solid ${here.today.icon}`} aria-hidden="true" /> <span className="hide-narrow">{here.today.label}</span>
    </Link>
  );
}

const feature: WebFeature = {
  id: 'weather',
  gmRoutes: [{ path: 'weather', element: <WeatherPage /> }],
  playerRoutes: [{ path: 'weather', element: <WeatherPage /> }],
  gmNav: [{ to: 'weather' }],
  playerNav: [{ to: 'weather', label: 'Weather', icon: 'fa-cloud-sun' }],
  topbar: WeatherChip,
};

export default feature;
