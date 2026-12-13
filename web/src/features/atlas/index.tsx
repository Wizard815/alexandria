// Atlas import (librarian/src/features/atlas): the GM picks a map file from Azgaar's Fantasy Map Generator or Watabou's
// city generator, reads what it would make, and presses Import. Shown while the house rule atlas-import is on.
import { useState } from 'react';
import type { WebFeature } from '../registry.ts';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { Empty, ErrorBox, Field, Loading, PageHead, Switch, useAction } from '../../ui/index.tsx';

interface Status {
  on: boolean; shopsInstalled: boolean;
  imports: { id: string; map: string; source: string; mapId: string; made: Made; at: string }[];
  regions: { id: string; kind: string; name: string; form: string; capital: string; parent: string; places: number; population: number | null; map: string }[];
}
interface Made { places: number; routes: number; regions: number; shops: number }
interface Preview {
  map: string; source: string; mapId: string; unit: string; scale: number | null; distanceUnit: string;
  found: Made;
  places: { new: { name: string; size: string; population: number | null; region: string; market: boolean }[]; skipped: string[]; leftOut: number };
  routes: { new: { name: string; group: string; distance: number | null; legs: number; terrains: string[] }[]; skipped: string[] };
  regions: { new: { kind: string; name: string; places: number }[]; skipped: string[] };
  shops: { new: string[]; skipped: string[] };
  warnings: string[];
  made?: Made;
}

const CSS = `
.atl-box { display: grid; gap: 10px; max-width: 760px; }
.atl-opts { display: grid; gap: 6px; }
.atl-list { max-height: 220px; overflow: auto; margin: 4px 0 0; padding-left: 18px; }
.atl-warn { color: var(--warn, #b8860b); }
.atl-sum { display: flex; flex-wrap: wrap; gap: 6px 16px; }
`;

function AtlasPage() {
  const { w } = useWorld();
  const st = useLoad<Status>(() => w.call('GET', '/atlas'), [w], ['atlas', 'mods']);
  const act = useAction();
  const [text, setText] = useState<string | null>(null);
  const [fileName, setFileName] = useState('');
  const [mapId, setMapId] = useState('world');
  const [minPop, setMinPop] = useState('0');
  const [on, setOn] = useState({ places: true, routes: true, regions: true, shops: true, seaRoutes: true, reveal: false, party: false });
  const [prev, setPrev] = useState<Preview | null>(null);
  const [done, setDone] = useState<Made | null>(null);

  const query = () => {
    const q = new URLSearchParams({ filename: fileName, mapId: mapId.trim() || 'world', minPopulation: minPop || '0', places: on.places ? '1' : '0', routes: on.routes ? '1' : '0', regions: on.regions ? '1' : '0', shops: on.shops ? '1' : '0', seaRoutes: on.seaRoutes ? '1' : '0', reveal: on.reveal ? '1' : '0', routeVisibility: on.party ? 'party' : 'gm' });
    return q.toString();
  };
  // The file goes as plain text: a full map export is far bigger than a JSON body may be.
  async function send(path: string): Promise<Preview> {
    const c = w.client;
    const r = await fetch(`${c.baseUrl}${w.path(`/atlas/${path}?${query()}`)}`, { method: 'POST', headers: { 'Content-Type': 'text/plain', ...(c.token ? { Authorization: `Bearer ${c.token}` } : {}) }, body: text! });
    const j = await r.json().catch(() => null);
    if (!r.ok) throw new Error(j?.error ?? (r.status === 413 ? 'That file is too big' : `Failed (${r.status})`));
    return j as Preview;
  }
  const pick = async (f: File | undefined) => {
    setPrev(null); setDone(null);
    if (!f) { setText(null); return; }
    setFileName(f.name); setText(await f.text());
  };

  if (!st.data) return <div className="page"><PageHead title="Atlas import" /><ErrorBox error={st.error} />{st.loading && <Loading />}</div>;
  if (!st.data.on) return <div className="page"><PageHead title="Atlas import" /><Empty>Turn on Atlas import under Mods to bring in maps from Azgaar or Watabou.</Empty></div>;
  const total = prev ? prev.places.new.length + prev.routes.new.length + prev.regions.new.length + prev.shops.new.length : 0;
  return (
    <div className="page">
      <style>{CSS}</style>
      <PageHead title="Atlas import" lead="Bring a fantasy map into Travel: towns become places, roads and trails become routes with distances and terrain, states become regions, market towns become shop places." />
      <div className="atl-box">
        <Field label="Map file" help="Azgaar's Fantasy Map Generator: Export → JSON (the full one) or the .map file. Watabou's city or village generator: the JSON export. Only the file is read.">
          <input type="file" accept=".json,.map,.geojson,application/json,text/plain" onChange={(e) => void pick(e.target.files?.[0])} />
        </Field>
        <div className="atl-opts">
          <Switch checked={on.places} onChange={(v) => setOn({ ...on, places: v })} label="Towns as places" />
          <Switch checked={on.routes} onChange={(v) => setOn({ ...on, routes: v })} label="Roads and trails as routes" />
          <Switch checked={on.seaRoutes} onChange={(v) => setOn({ ...on, seaRoutes: v })} label="Include sea routes" />
          <Switch checked={on.regions} onChange={(v) => setOn({ ...on, regions: v })} label="States and provinces as regions" />
          <Switch checked={on.shops && st.data.shopsInstalled} onChange={(v) => setOn({ ...on, shops: v })} label="Towns with a market as shop places" />
          <Switch checked={on.reveal} onChange={(v) => setOn({ ...on, reveal: v })} label="Show the new places to players now" />
          <Switch checked={on.party} onChange={(v) => setOn({ ...on, party: v })} label="Put the new routes to the party now" />
        </div>
        <Field label="Map" help="The map the places and routes sit on. The Map page's world map is “world”."><input value={mapId} onChange={(e) => { setMapId(e.target.value); setPrev(null); }} /></Field>
        <Field label="Smallest place (people)" help="Leave out towns with fewer people than this."><input type="number" min={0} value={minPop} onChange={(e) => { setMinPop(e.target.value); setPrev(null); }} /></Field>
        <div className="row">
          <button disabled={!text || act.busy} onClick={() => void act.run(async () => { setDone(null); setPrev(await send('preview')); })}>Preview</button>
          <button className="primary" disabled={!prev || act.busy || total === 0} onClick={() => void act.run(async () => { const r = await send('import'); setDone(r.made ?? null); setPrev(r); void st.reload(); })}>Import{prev ? ` (${total})` : ''}</button>
        </div>
        <ErrorBox error={act.error} />
        {done && <p role="status"><strong>Imported:</strong> {done.places} places, {done.routes} routes, {done.regions} regions, {done.shops} shop places. Places are hidden from players until you reveal them on the Map page; routes are GM-only drafts until you put them to the party.</p>}
        {prev && (
          <section>
            <h3>{prev.map} <small>({prev.source})</small></h3>
            <p className="atl-sum">
              <span>Places: {prev.places.new.length} new, {prev.places.skipped.length} already here</span>
              <span>Routes: {prev.routes.new.length} new, {prev.routes.skipped.length} already here</span>
              <span>Regions: {prev.regions.new.length} new, {prev.regions.skipped.length} already here</span>
              <span>Shop places: {prev.shops.new.length} new, {prev.shops.skipped.length} already here</span>
            </p>
            {prev.warnings.map((m) => <p key={m} className="atl-warn">{m}</p>)}
            {prev.places.new.length > 0 && <details><summary>New places</summary><ul className="atl-list">{prev.places.new.map((p) => <li key={p.name}>{p.name}, {p.size}{p.population ? `, about ${p.population.toLocaleString()} people` : ''}{p.region ? `, ${p.region}` : ''}{p.market ? ', market' : ''}</li>)}</ul></details>}
            {prev.routes.new.length > 0 && <details><summary>New routes</summary><ul className="atl-list">{prev.routes.new.map((r) => <li key={r.name}>{r.name}{r.distance != null ? `, ${r.distance.toLocaleString()} ${prev.distanceUnit}` : ', no distance'} ({r.terrains.join(', ')})</li>)}</ul></details>}
            {prev.regions.new.length > 0 && <details><summary>New regions</summary><ul className="atl-list">{prev.regions.new.map((r) => <li key={r.kind + r.name}>{r.name} ({r.kind}, {r.places} places)</li>)}</ul></details>}
            {prev.shops.new.length > 0 && <details><summary>New shop places</summary><ul className="atl-list">{prev.shops.new.map((n) => <li key={n}>{n}</li>)}</ul></details>}
          </section>
        )}
        {st.data.imports.length > 0 && (
          <section>
            <h3>Earlier imports</h3>
            <ul>{st.data.imports.map((i) => <li key={i.id}>{i.map} ({i.source}): {i.made.places} places, {i.made.routes} routes, {i.made.regions} regions, {i.made.shops} shop places, {new Date(i.at).toLocaleString()}</li>)}</ul>
          </section>
        )}
        {st.data.regions.length > 0 && (
          <section>
            <h3>Regions</h3>
            <ul className="atl-list">{st.data.regions.map((r) => <li key={r.id}>{r.name}{r.parent ? `, in ${r.parent}` : ''}{r.capital ? `, capital ${r.capital}` : ''}, {r.places} places</li>)}</ul>
          </section>
        )}
      </div>
    </div>
  );
}

const feature: WebFeature = {
  id: 'atlas',
  gmRoutes: [{ path: 'atlas', element: <AtlasPage /> }],
  gmNav: [{ to: 'atlas', group: 'world', label: 'Atlas import', icon: 'fa-map', desc: 'Bring in a map from Azgaar or Watabou: places, routes, regions and shop places' }],
};
export default feature;
