// Casinos on the House screen: make one from six answers (people, high rollers, the town's money, size, legal or not),
// watch its crowd and bank, run the simulation (every table plays itself; a player sitting down makes that table live),
// play an hour at once, call a raid on an illegal den, and change its rules.
import { useState } from 'react';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { Empty, ErrorBox, Field, Loading, Modal, Switch, useAction, useToast } from '../../ui/index.tsx';
import { MoreMenu } from '../../ui/MoreMenu.tsx';
import { HoursField, type Hours } from '../../ui/HoursField.tsx';
import { STATUS_LABEL, money } from './Dice.tsx';
import type { Casino, Config } from './types.ts';

export function Casinos({ config }: { config: Config }) {
  const { w } = useWorld();
  const list = useLoad<{ casinos: Casino[] }>(() => w.call('GET', '/tavern/casinos'), [w], ['tavern', 'tavern-gm', 'coin']);
  const [making, setMaking] = useState(false);
  return (
    <div className="stack">
      <div className="row between">
        <button type="button" className="btn primary" onClick={() => setMaking(true)} data-testid="tavern-new-casino">＋ New casino</button>
        <span className="small muted">A casino is a place with its own crowd and tables. Simulate it and the tables play themselves.</span>
      </div>
      <ErrorBox error={list.error} />
      {!list.data ? <Loading /> : !list.data.casinos.length ? <Empty>No casinos yet. Make one: say how many people come, how rich the town is, how big the place is, and whether the watch would close it down.</Empty>
        : list.data.casinos.map((c) => <CasinoCard key={c.id} casino={c} reload={list.reload} />)}
      {making && <NewCasino config={config} onClose={() => setMaking(false)} done={() => { setMaking(false); void list.reload(); }} />}
    </div>
  );
}

function CasinoCard({ casino: c, reload }: { casino: Casino; reload: () => Promise<void> }) {
  const { w } = useWorld();
  const act = useAction();
  const { toast, toastNode } = useToast();
  const [summary, setSummary] = useState('');
  const [editing, setEditing] = useState(false);
  const base = `/tavern/casinos/${c.id}`;
  const call = (method: string, path: string, body?: unknown, msg?: string) => act.run(async () => { await w.call(method as any, `${base}${path}`, body); if (msg) toast(msg); await reload(); });
  const net = c.bankCp - c.startCp;
  return (
    <section className={`card stack tv-casino${c.sim ? ' sim' : ''}`} aria-label={c.name} data-testid="tavern-casino">
      {toastNode}
      <div className="card-head">
        <div className="stack tight">
          <h2 style={{ margin: 0 }}>{c.name}</h2>
          <span className="small muted">{c.town ? `${c.town} · ` : c.place ? `${c.place} · ` : ''}{c.hoursLabel} · {c.sizeLabel} · {c.people} people · town average {c.townGp} gp</span>
        </div>
        <div className="row">
          <span className={`chip${c.legal ? ' gold' : ' red'}`}>{c.legal ? `Legal${c.taxPct ? ` · ${c.taxPct}% tax` : ''}` : `Illegal${c.raidPct ? ` · ${c.raidPct}% raid an hour` : ''}`}</span>
          <div className="tv-pot"><span className="tiny muted">House bank</span><b>{money(c.bankCp)}</b><span className={`tiny ${net >= 0 ? 'pos' : 'neg'}`}>{net >= 0 ? '+' : '−'}{money(Math.abs(net))}</span></div>
        </div>
      </div>
      <ErrorBox error={act.error} />
      <div className="row between">
        <span className="small" data-testid="tavern-casino-state">
          {c.sim ? <><i className="fa-solid fa-circle-play" aria-hidden="true" /> Simulating: the tables play themselves.</> : c.busy ? 'Playing ahead…' : 'Stopped.'} {!c.open ? 'Hidden from players.' : c.playersCanJoin ? 'Open to players now.' : !c.inHours ? `Open to players, but ${c.sign ?? 'closed now'}` : `Open to players once the party is in ${c.town ?? 'its location'}.`}
        </span>
        <MoreMenu label={c.name} testid="tavern-casino-more" items={[
          { label: 'Simulate', icon: 'fa-play', outside: true, tone: 'primary', hidden: c.sim, disabled: act.busy, run: () => void call('POST', '/sim', { on: true }, 'Simulating') },
          { label: 'Stop', icon: 'fa-stop', outside: true, hidden: !c.sim, disabled: act.busy, run: () => void call('POST', '/sim', { on: false }, 'Stopped') },
          { label: 'Play an hour now', icon: 'fa-forward', outside: true, disabled: act.busy || c.busy, run: () => void act.run(async () => { const r: any = await w.call('POST', `${base}/fast`, { minutes: 60 }); setSummary(r.text); await reload(); }) },
          { label: 'The watch raids it now', icon: 'fa-shield-halved', hidden: c.legal, disabled: act.busy, run: () => void act.run(async () => { const r: any = await w.call('POST', `${base}/raid`); setSummary(r.text); await reload(); }) },
          { label: c.open ? 'Close to players' : 'Open to players', icon: 'fa-door-open', outside: !c.open, run: () => void call('PATCH', '', { open: !c.open }, c.open ? 'Players no longer see it' : 'Players can see it and join') },
          { label: 'Change the rules…', icon: 'fa-pen', run: () => setEditing(true) },
          { label: 'Remove casino', danger: true, disabled: act.busy, run: () => void call('DELETE', '', undefined, 'Removed') },
        ]} />
      </div>
      {summary && <p className="tv-result" data-testid="tavern-casino-summary">{summary}</p>}
      <div className="tv-casino-crowd small">
        <span><b>{c.crowd.total}</b> in the crowd</span>
        <span><b>{c.crowd.seated}</b> at tables</span>
        <span><b>{c.crowd.high}</b> high rollers</span>
        <span><b>{c.crowd.broke}</b> broke</span>
        <span>carrying <b>{money(c.crowd.purseCp)}</b></span>
      </div>
      <div className="tv-grid-wrap">
        <table className="tv-grid">
          <thead><tr><th>Table</th><th>Game</th><th>Now</th><th>Seated</th><th>Players</th></tr></thead>
          <tbody>
            {c.tables.map((t) => (
              <tr key={t.id}>
                <td><b>{t.name}</b>{t.highLimit && <span className="chip gold tiny"> high limit</span>}{t.onScreen && <i className="fa-solid fa-tv faint" aria-label="On the players' screen" />}</td>
                <td className="small">{t.game}</td>
                <td className="small">{STATUS_LABEL[t.status]}{t.status === 'playing' ? `, round ${t.round} of ${t.rounds}` : ''}</td>
                <td className="small">{t.seated}</td>
                <td className="small">{t.players.join(', ') || <span className="faint">none</span>}{t.waiting ? ` (+${t.waiting} waiting)` : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {c.richest.length > 0 && <p className="tiny muted">Deepest purses: {c.richest.map((n) => `${n.name} ${money(n.purseCp)}`).join(' · ')}. Each table is on the Tables tab, where you can fix purses and hands or undo a round.</p>}
      {editing && <EditCasino casino={c} onClose={() => setEditing(false)} done={() => { setEditing(false); void reload(); }} />}
    </section>
  );
}


/** A place from the Shops page's Locations: the casino opens to players only while the party is there. */
function PlaceField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { w } = useWorld();
  const towns = useLoad<{ towns: { id: string; name: string }[] }>(() => w.call('GET', '/shop/towns').catch(() => ({ towns: [] })), [w], ['shop-towns']);
  const list = towns.data?.towns ?? [];
  return (
    <Field label="Location" help={list.length ? 'Players find it only while the party is in this place (Shops page, Party is here).' : 'Add places on the Shops page (Locations) to tie a casino to one.'}>
      <select className="input" value={value} onChange={(e) => onChange(e.target.value)} data-testid="casino-location">
        <option value="">Anywhere (no location)</option>
        {list.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
      </select>
    </Field>
  );
}

function NewCasino({ config, onClose, done }: { config: Config; onClose: () => void; done: () => void }) {
  const { w } = useWorld();
  const act = useAction();
  // Only the crowd's size is asked; anything left blank is rolled, and everything can be changed afterwards.
  const [f, setF] = useState({ people: '30', name: '', place: '', highPct: '', townGp: '', size: '', legal: '' as '' | 'yes' | 'no' });
  const [games, setGames] = useState<string[]>(config.games.map((g) => g.id));
  const [townId, setTownId] = useState('');
  const [hours, setHours] = useState<Hours | null>(null);
  const set = (k: keyof typeof f, v: string) => setF((x) => ({ ...x, [k]: v }));
  const body = () => ({ townId: townId || undefined, hours: hours ?? undefined, people: Number(f.people), name: f.name || undefined, place: f.place || undefined, highPct: f.highPct === '' ? undefined : Number(f.highPct), townGp: f.townGp === '' ? undefined : Number(f.townGp), size: f.size || undefined, legal: f.legal === '' ? undefined : f.legal === 'yes', games });
  return (
    <Modal title="New casino" onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void act.run(async () => { await w.call('POST', '/tavern/casinos', body()); done(); }); }}>
        <Field label="How many people come" help="The rest is rolled at random: a name, how rich they are, how big the place is, legal or not. You can change any of it after."><input className="input" inputMode="numeric" value={f.people} onChange={(e) => set('people', e.target.value)} data-testid="casino-people" /></Field>
        <details>
          <summary className="small">Choose more yourself</summary>
          <div className="stack">
            <div className="cols">
              <Field label="Name"><input className="input" value={f.name} placeholder="random" onChange={(e) => set('name', e.target.value)} data-testid="casino-name" /></Field>
              <Field label="Where"><input className="input" value={f.place} placeholder="Saltreach, the docks" onChange={(e) => set('place', e.target.value)} /></Field>
            </div>
            <div className="cols">
              <PlaceField value={townId} onChange={setTownId} />
              <HoursField value={hours} onChange={setHours} allowRandom testid="casino-hours" />
            </div>
            <div className="cols">
              <Field label="Average money in town (gp)" help="Low rollers carry about this; high rollers 10 to 50 times it."><input className="input" inputMode="numeric" value={f.townGp} placeholder="random" onChange={(e) => set('townGp', e.target.value)} data-testid="casino-town" /></Field>
              <Field label="High rollers (%)"><input className="input" inputMode="numeric" value={f.highPct} placeholder="random" onChange={(e) => set('highPct', e.target.value)} data-testid="casino-high" /></Field>
            </div>
            <div className="cols">
              <Field label="How big"><select className="input" value={f.size} onChange={(e) => set('size', e.target.value)} data-testid="casino-size"><option value="">From the crowd</option><option value="den">Den (1 to 2 tables)</option><option value="hall">Hall (3 to 5, high-limit room)</option><option value="grand">Grand (6 to 10, high-limit room)</option></select></Field>
              <Field label="Legal or illegal"><select className="input" value={f.legal} onChange={(e) => set('legal', e.target.value)} data-testid="casino-legal"><option value="">Random</option><option value="yes">Legal: limits, guards, a town tax</option><option value="no">Illegal: no limits, cheats, raids</option></select></Field>
            </div>
            <div className="row">{config.games.map((g) => <label key={g.id} className="small"><input type="checkbox" checked={games.includes(g.id)} onChange={(e) => setGames((x) => (e.target.checked ? [...x, g.id] : x.filter((y) => y !== g.id)))} /> {g.name}</label>)}</div>
          </div>
        </details>
        <ErrorBox error={act.error} />
        <button type="submit" className="btn primary" disabled={act.busy || !Number(f.people) || !games.length} data-testid="casino-generate">Make the casino</button>
      </form>
    </Modal>
  );
}

function EditCasino({ casino: c, onClose, done }: { casino: Casino; onClose: () => void; done: () => void }) {
  const { w } = useWorld();
  const act = useAction();
  const [f, setF] = useState({ name: c.name, place: c.place, legal: c.legal, taxPct: String(c.taxPct), raidPct: String(c.raidPct), townGp: String(c.townGp), simple: c.simple, townId: c.townId ?? '', hours: c.hours as Hours | null });
  return (
    <Modal title={`Rules of ${c.name}`} onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void act.run(async () => { await w.call('PATCH', `/tavern/casinos/${c.id}`, { ...f, townId: f.townId || null, taxPct: Number(f.taxPct), raidPct: Number(f.raidPct), townGp: Number(f.townGp) }); done(); }); }}>
        <div className="cols">
          <Field label="Name"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Where"><input className="input" value={f.place} onChange={(e) => setF({ ...f, place: e.target.value })} /></Field>
        </div>
        <div className="cols">
          <PlaceField value={f.townId} onChange={(v) => setF({ ...f, townId: v })} />
          <HoursField value={f.hours} onChange={(v) => setF({ ...f, hours: v })} testid="casino-hours" />
        </div>
        <Switch checked={f.legal} onChange={(v) => setF({ ...f, legal: v })} label={f.legal ? 'Legal house' : 'Illegal den'} />
        <div className="cols">
          {f.legal ? <Field label="Town tax on big wins (%)"><input className="input" inputMode="numeric" value={f.taxPct} onChange={(e) => setF({ ...f, taxPct: e.target.value })} /></Field>
            : <Field label="Chance of a raid in an hour (%)"><input className="input" inputMode="numeric" value={f.raidPct} onChange={(e) => setF({ ...f, raidPct: e.target.value })} /></Field>}
          <Field label="Average money in town (gp)" help="For new tables and the crowd's next visit."><input className="input" inputMode="numeric" value={f.townGp} onChange={(e) => setF({ ...f, townGp: e.target.value })} /></Field>
        </div>
        <Switch checked={f.simple} onChange={(v) => setF({ ...f, simple: v })} label={f.simple ? 'NPCs stay Simple at every table, even with a player (free)' : 'NPCs go Advanced at a table once a player sits down'} />
        <ErrorBox error={act.error} />
        <button type="submit" className="btn primary" disabled={act.busy}>Save</button>
      </form>
    </Modal>
  );
}
