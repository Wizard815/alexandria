// Buildings on the House screen (casinos, taverns, inns, gambling dens): make one from a ready-made building (its own
// tables and games), from a list of tables you set, or from six answers (people, high rollers, the town's money, size,
// legal or not) with tables rolled from its size. Change its tables, save it as a ready-made building, watch its crowd and bank, run the simulation (every table plays itself; a player sitting down makes that table live),
// play an hour at once, call a raid on an illegal den, and change its rules.
import { useState } from 'react';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { Empty, ErrorBox, Field, Loading, Modal, useAction, useToast } from '../../ui/index.tsx';
import { Toggle } from './Toggle.tsx';
import { MoreMenu } from '../../ui/MoreMenu.tsx';
import { HoursField, type Hours } from '../../ui/HoursField.tsx';
import { STATUS_LABEL, money } from './Dice.tsx';
import type { Building, Casino, Config, LayoutTable } from './types.ts';

export function Casinos({ config }: { config: Config }) {
  const { w } = useWorld();
  const list = useLoad<{ casinos: Casino[] }>(() => w.call('GET', '/tavern/casinos'), [w], ['tavern', 'tavern-gm', 'coin']);
  const [making, setMaking] = useState(false);
  return (
    <div className="stack">
      <div className="row between">
        <button type="button" className="btn primary" onClick={() => setMaking(true)} data-testid="tavern-new-casino">＋ New building</button>
        <span className="small muted">A tavern, an inn or a casino: a place with its own crowd and tables. Simulate it and the tables play themselves.</span>
      </div>
      <ErrorBox error={list.error} />
      {!list.data ? <Loading /> : !list.data.casinos.length ? <Empty>No buildings yet. Start from a ready-made one (a tavern corner, an inn's card room, a grand casino), set the tables yourself, or just say how many people come.</Empty>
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
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveName, setSaveName] = useState('');
  const base = `/tavern/casinos/${c.id}`;
  const tableCall = (method: string, tid: string, body?: unknown, msg?: string) => act.run(async () => { await w.call(method as any, `/tavern/tables/${tid}`, body); if (msg) toast(msg); await reload(); });
  const call = (method: string, path: string, body?: unknown, msg?: string) => act.run(async () => { await w.call(method as any, `${base}${path}`, body); if (msg) toast(msg); await reload(); });
  const net = c.bankCp - c.startCp;
  return (
    <section className={`card stack tv-casino${c.sim ? ' sim' : ''}`} aria-label={c.name} data-testid="tavern-casino">
      {toastNode}
      <div className="card-head">
        <div className="stack tight">
          <h2 style={{ margin: 0 }}>{c.name}</h2>
          <span className="small muted">{c.kindLabel} · {c.town ? `${c.town} · ` : c.place ? `${c.place} · ` : ''}{c.hoursLabel} · {c.sizeLabel} · {c.people} people · town average {c.townGp} gp</span>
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
          { label: 'Add a table…', icon: 'fa-plus', run: () => setAdding(true) },
          { label: 'Save as a ready-made building…', icon: 'fa-floppy-disk', run: () => setSaving(true) },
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
          <thead><tr><th>Table</th><th>Game</th><th>Who sits</th><th>Now</th><th>Seated</th><th>Players</th><th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {c.tables.map((t) => (
              <tr key={t.id}>
                <td><b>{t.name}</b>{t.highLimit && <span className="chip gold tiny"> high limit</span>}{t.onScreen && <i className="fa-solid fa-tv faint" aria-label="On the players' screen" />}</td>
                <td className="small">{t.game}</td>
                <td className="small"><WhoSits value={t.npcSeats} label={`Who sits at ${t.name}`} onChange={(v) => void tableCall('PATCH', t.id, { npcSeats: v }, 'From the next game')} disabled={act.busy} /></td>
                <td className="small">{STATUS_LABEL[t.status]}{t.status === 'playing' ? `, round ${t.round} of ${t.rounds}` : ''}</td>
                <td className="small">{t.seated}</td>
                <td className="small">{t.players.join(', ') || <span className="faint">none</span>}{t.waiting ? ` (+${t.waiting} waiting)` : ''}</td>
                <td><MoreMenu label={t.name} testid="tavern-casino-table-more" items={[
                  { label: t.highLimit ? 'Make it an ordinary table' : 'Make it high limit', icon: 'fa-gem', run: () => void tableCall('PATCH', t.id, { highLimit: !t.highLimit }) },
                  { label: 'Remove this table', danger: true, disabled: act.busy || t.status === 'playing' || t.status === 'paused', run: () => void tableCall('DELETE', t.id, undefined, 'Table removed') },
                ]} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {c.richest.length > 0 && <p className="tiny muted">Deepest purses: {c.richest.map((n) => `${n.name} ${money(n.purseCp)}`).join(' · ')}. Each table is on the Tables tab, where you can fix purses and hands or undo a round.</p>}
      {adding && <AddTable casino={c} onClose={() => setAdding(false)} done={() => { setAdding(false); void reload(); }} />}
      {saving && (
        <form className="row" onSubmit={(e) => { e.preventDefault(); void act.run(async () => { await w.call('POST', '/tavern/buildings', { fromCasino: c.id, name: saveName || c.name }); toast('Saved: it is in the list when you make a new building'); setSaving(false); setSaveName(''); }); }}>
          <input className="input" value={saveName} placeholder={c.name} aria-label="Name for the ready-made building" onChange={(e) => setSaveName(e.target.value)} data-testid="tavern-save-building-name" />
          <button type="submit" className="btn small primary" disabled={act.busy} data-testid="tavern-save-building">Save its tables as a ready-made building</button>
          <button type="button" className="btn small ghost" onClick={() => setSaving(false)}>Cancel</button>
        </form>
      )}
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
  const ready = useLoad<{ buildings: Building[]; kinds: { id: string; label: string }[] }>(() => w.call('GET', '/tavern/buildings'), [w], []);
  // Start from: tables rolled from the crowd ('roll'), a list you set ('own'), or a ready-made building (its id).
  const [from, setFrom] = useState('roll');
  const [layout, setLayout] = useState<LayoutTable[]>([]);
  // Only the crowd's size is asked; anything left blank is rolled, and everything can be changed afterwards.
  const [f, setF] = useState({ people: '30', name: '', place: '', highPct: '', townGp: '', size: '', legal: '' as '' | 'yes' | 'no', kind: '' });
  const [games, setGames] = useState<string[]>(config.games.map((g) => g.id));
  const [townId, setTownId] = useState('');
  const [hours, setHours] = useState<Hours | null>(null);
  const set = (k: keyof typeof f, v: string) => setF((x) => ({ ...x, [k]: v }));
  const buildings = ready.data?.buildings ?? [];
  const pre = buildings.find((b) => b.id === from);
  const pick = (v: string) => {
    setFrom(v);
    const b = buildings.find((x) => x.id === v);
    if (b) { setLayout(b.tables.map((t) => ({ ...t }))); set('people', String(b.people ?? 20)); }
    else if (v === 'own') setLayout(layout.length ? layout : [{ game: config.games[0]?.id ?? '', npcs: null }]);
  };
  const body = () => ({
    building: pre ? pre.id : undefined, layout: from === 'roll' ? undefined : layout, kind: f.kind || undefined,
    townId: townId || undefined, hours: hours ?? undefined, people: Number(f.people), name: f.name || undefined, place: f.place || undefined,
    highPct: f.highPct === '' ? undefined : Number(f.highPct), townGp: f.townGp === '' ? undefined : Number(f.townGp), size: f.size || undefined,
    legal: f.legal === '' ? undefined : f.legal === 'yes', games,
  });
  return (
    <Modal title="New building" onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void act.run(async () => { await w.call('POST', '/tavern/casinos', body()); done(); }); }}>
        <Field label="Start from" help={pre?.summary ?? (from === 'own' ? 'List the tables and games this place has.' : 'Tables are rolled from how big the place is.')}>
          <select className="input" value={from} onChange={(e) => pick(e.target.value)} data-testid="casino-from">
            <option value="roll">Roll the tables from the crowd</option>
            <option value="own">Set the tables myself</option>
            {buildings.length > 0 && <optgroup label="Ready-made">{buildings.filter((b) => b.source !== 'world').map((b) => <option key={b.id} value={b.id}>{b.name} ({b.tables.length} {b.tables.length === 1 ? 'table' : 'tables'})</option>)}</optgroup>}
            {buildings.some((b) => b.source === 'world') && <optgroup label="Saved by you">{buildings.filter((b) => b.source === 'world').map((b) => <option key={b.id} value={b.id}>{b.name} ({b.tables.length} {b.tables.length === 1 ? 'table' : 'tables'})</option>)}</optgroup>}
          </select>
        </Field>
        {from !== 'roll' && <LayoutEditor config={config} value={layout} onChange={setLayout} />}
        {pre?.source === 'world' && <button type="button" className="btn small ghost" onClick={() => void act.run(async () => { await w.call('DELETE', `/tavern/buildings/${pre.id}`); setFrom('roll'); await ready.reload(); })}>Forget this saved building</button>}
        <Field label="How many people come" help="The rest is rolled at random: a name, how rich they are, how big the place is, legal or not. You can change any of it after."><input className="input" inputMode="numeric" value={f.people} onChange={(e) => set('people', e.target.value)} data-testid="casino-people" /></Field>
        <details>
          <summary className="small">Choose more yourself</summary>
          <div className="stack">
            <div className="cols">
              <Field label="Name"><input className="input" value={f.name} placeholder={pre?.name ?? 'random'} onChange={(e) => set('name', e.target.value)} data-testid="casino-name" /></Field>
              <Field label="Where"><input className="input" value={f.place} placeholder="Saltreach, the docks" onChange={(e) => set('place', e.target.value)} /></Field>
            </div>
            <div className="cols">
              <Field label="Kind of place"><select className="input" value={f.kind} onChange={(e) => set('kind', e.target.value)} data-testid="casino-kind"><option value="">{pre ? `As the building says (${ready.data?.kinds.find((k) => k.id === pre.kind)?.label ?? pre.kind})` : 'Casino'}</option>{(ready.data?.kinds ?? []).map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}</select></Field>
              <PlaceField value={townId} onChange={setTownId} />
            </div>
            <HoursField value={hours} onChange={setHours} allowRandom testid="casino-hours" />
            <div className="cols">
              <Field label="Average money in town (gp)" help="Low rollers carry about this; high rollers 10 to 50 times it."><input className="input" inputMode="numeric" value={f.townGp} placeholder="random" onChange={(e) => set('townGp', e.target.value)} data-testid="casino-town" /></Field>
              <Field label="High rollers (%)"><input className="input" inputMode="numeric" value={f.highPct} placeholder="random" onChange={(e) => set('highPct', e.target.value)} data-testid="casino-high" /></Field>
            </div>
            <div className="cols">
              {from === 'roll' && <Field label="How big"><select className="input" value={f.size} onChange={(e) => set('size', e.target.value)} data-testid="casino-size"><option value="">From the crowd</option><option value="den">Den (1 to 2 tables)</option><option value="hall">Hall (3 to 5, high-limit room)</option><option value="grand">Grand (6 to 10, high-limit room)</option></select></Field>}
              <Field label="Legal or illegal"><select className="input" value={f.legal} onChange={(e) => set('legal', e.target.value)} data-testid="casino-legal"><option value="">{pre && pre.legal !== undefined ? `As the building says (${pre.legal ? 'legal' : 'illegal'})` : 'Random'}</option><option value="yes">Legal: limits, guards, a town tax</option><option value="no">Illegal: no limits, cheats, raids</option></select></Field>
            </div>
            {from === 'roll' && <div className="row">{config.games.map((g) => <label key={g.id} className="small"><input type="checkbox" checked={games.includes(g.id)} onChange={(e) => setGames((x) => (e.target.checked ? [...x, g.id] : x.filter((y) => y !== g.id)))} /> {g.name}</label>)}</div>}
          </div>
        </details>
        <ErrorBox error={act.error} />
        <button type="submit" className="btn primary" disabled={act.busy || !Number(f.people) || (from === 'roll' ? !games.length : !layout.length || layout.some((t) => !t.game))} data-testid="casino-generate">Make the building</button>
      </form>
    </Modal>
  );
}

/** Who sits at a table besides the players: the crowd, nobody but the House, or at most a few gamblers. */
function WhoSits({ value, onChange, label, disabled }: { value: number | null | undefined; onChange: (v: number | null) => void; label: string; disabled?: boolean }) {
  return (
    <select className="input tv-who" aria-label={label} value={value === null || value === undefined ? 'crowd' : String(value)} disabled={disabled} onChange={(e) => onChange(e.target.value === 'crowd' ? null : Number(e.target.value))}>
      <option value="crowd">The crowd</option>
      <option value="0">Just the House</option>
      {[1, 2, 3, 4, 5, 6].map((n) => <option key={n} value={n}>Up to {n} {n === 1 ? 'gambler' : 'gamblers'}</option>)}
    </select>
  );
}

/** A building's tables as rows: game, name, who sits there, high limit. */
function LayoutEditor({ config, value, onChange }: { config: Config; value: LayoutTable[]; onChange: (v: LayoutTable[]) => void }) {
  const set = (i: number, patch: Partial<LayoutTable>) => onChange(value.map((t, j) => (j === i ? { ...t, ...patch } : t)));
  const missing = value.filter((t) => t.game && !config.games.some((g) => g.id === t.game)).map((t) => t.game);
  return (
    <div className="stack tight tv-layout" data-testid="casino-layout">
      <span className="small"><b>Tables</b> ({value.length})</span>
      {value.map((t, i) => (
        <div key={i} className="row tv-layout-row">
          <select className="input" aria-label={`Game at table ${i + 1}`} value={t.game} onChange={(e) => set(i, { game: e.target.value })}>
            {!config.games.some((g) => g.id === t.game) && <option value={t.game}>{t.game || 'Pick a game'}</option>}
            {config.games.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select>
          <input className="input" aria-label={`Name of table ${i + 1}`} value={t.name ?? ''} placeholder="Name (from the game)" onChange={(e) => set(i, { name: e.target.value || undefined })} />
          <WhoSits value={t.npcs} label={`Who sits at table ${i + 1}`} onChange={(v) => set(i, { npcs: v })} />
          <label className="small"><input type="checkbox" checked={!!t.highLimit} onChange={(e) => set(i, { highLimit: e.target.checked || undefined })} /> High limit</label>
          <button type="button" className="btn small ghost" aria-label={`Remove table ${i + 1}`} disabled={value.length <= 1} onClick={() => onChange(value.filter((_, j) => j !== i))}>✕</button>
        </div>
      ))}
      {missing.length > 0 && <p className="small neg">This world has no game called {[...new Set(missing)].join(', ')}: turn on the mod that has it, or pick another game.</p>}
      <button type="button" className="btn small" disabled={value.length >= 10} onClick={() => onChange([...value, { game: config.games[0]?.id ?? '', npcs: null }])} data-testid="casino-layout-add">＋ Add a table</button>
    </div>
  );
}

/** One more table in a building that is already there. */
function AddTable({ casino: c, onClose, done }: { casino: Casino; onClose: () => void; done: () => void }) {
  const { w } = useWorld();
  const act = useAction();
  const config = useLoad<Config>(() => w.call('GET', '/tavern/config'), [w], []);
  const [t, setT] = useState<LayoutTable>({ game: '', npcs: null });
  const games = config.data?.games ?? [];
  return (
    <Modal title={`A new table at ${c.name}`} onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void act.run(async () => { await w.call('POST', `/tavern/casinos/${c.id}/tables`, { ...t, game: t.game || games[0]?.id }); done(); }); }}>
        <Field label="Game"><select className="input" value={t.game || games[0]?.id || ''} onChange={(e) => setT({ ...t, game: e.target.value })} data-testid="tavern-add-table-game">{games.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></Field>
        <Field label="Name"><input className="input" value={t.name ?? ''} placeholder="From the game" onChange={(e) => setT({ ...t, name: e.target.value || undefined })} /></Field>
        <Field label="Who sits here" help="Players can always sit down. Just the House: the table waits for them."><WhoSits value={t.npcs} label="Who sits here" onChange={(v) => setT({ ...t, npcs: v })} /></Field>
        <Toggle checked={!!t.highLimit} onChange={(v) => setT({ ...t, highLimit: v })} label="High limit (bigger stakes, the deepest purses)" />
        <ErrorBox error={act.error} />
        <button type="submit" className="btn primary" disabled={act.busy || !games.length} data-testid="tavern-add-table">Add the table</button>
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
        <Toggle checked={f.legal} onChange={(v) => setF({ ...f, legal: v })} label={f.legal ? 'Legal house' : 'Illegal den'} />
        <div className="cols">
          {f.legal ? <Field label="Town tax on big wins (%)"><input className="input" inputMode="numeric" value={f.taxPct} onChange={(e) => setF({ ...f, taxPct: e.target.value })} /></Field>
            : <Field label="Chance of a raid in an hour (%)"><input className="input" inputMode="numeric" value={f.raidPct} onChange={(e) => setF({ ...f, raidPct: e.target.value })} /></Field>}
          <Field label="Average money in town (gp)" help="For new tables and the crowd's next visit."><input className="input" inputMode="numeric" value={f.townGp} onChange={(e) => setF({ ...f, townGp: e.target.value })} /></Field>
        </div>
        <Toggle checked={f.simple} onChange={(v) => setF({ ...f, simple: v })} label={f.simple ? 'NPCs stay Simple at every table, even with a player (free)' : 'NPCs go Advanced at a table once a player sits down'} />
        <ErrorBox error={act.error} />
        <button type="submit" className="btn primary" disabled={act.busy}>Save</button>
      </form>
    </Modal>
  );
}
