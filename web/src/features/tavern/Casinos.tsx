// Casinos on the House screen: make one from six answers (people, high rollers, the town's money, size, legal or not),
// watch its crowd and bank, run the simulation (every table plays itself; a player sitting down makes that table live),
// play an hour at once, call a raid on an illegal den, and change its rules.
import { useState } from 'react';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { Empty, ErrorBox, Field, Loading, Modal, Switch, useAction, useToast } from '../../ui/index.tsx';
import { MoreMenu } from '../../ui/MoreMenu.tsx';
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
          <span className="small muted">{c.place ? `${c.place} · ` : ''}{c.sizeLabel} · {c.people} people · town average {c.townGp} gp</span>
        </div>
        <div className="row">
          <span className={`chip${c.legal ? ' gold' : ' red'}`}>{c.legal ? `Legal${c.taxPct ? ` · ${c.taxPct}% tax` : ''}` : `Illegal${c.raidPct ? ` · ${c.raidPct}% raid an hour` : ''}`}</span>
          <div className="tv-pot"><span className="tiny muted">House bank</span><b>{money(c.bankCp)}</b><span className={`tiny ${net >= 0 ? 'pos' : 'neg'}`}>{net >= 0 ? '+' : '−'}{money(Math.abs(net))}</span></div>
        </div>
      </div>
      <ErrorBox error={act.error} />
      <div className="row between">
        <span className="small" data-testid="tavern-casino-state">
          {c.sim ? <><i className="fa-solid fa-circle-play" aria-hidden="true" /> Simulating: the tables play themselves.</> : c.busy ? 'Playing ahead…' : 'Stopped.'}
        </span>
        <MoreMenu label={c.name} testid="tavern-casino-more" items={[
          { label: 'Simulate', icon: 'fa-play', outside: true, tone: 'primary', hidden: c.sim, disabled: act.busy, run: () => void call('POST', '/sim', { on: true }, 'Simulating') },
          { label: 'Stop', icon: 'fa-stop', outside: true, hidden: !c.sim, disabled: act.busy, run: () => void call('POST', '/sim', { on: false }, 'Stopped') },
          { label: 'Play an hour now', icon: 'fa-forward', outside: true, disabled: act.busy || c.busy, run: () => void act.run(async () => { const r: any = await w.call('POST', `${base}/fast`, { minutes: 60 }); setSummary(r.text); await reload(); }) },
          { label: 'The watch raids it now', icon: 'fa-shield-halved', hidden: c.legal, disabled: act.busy, run: () => void act.run(async () => { const r: any = await w.call('POST', `${base}/raid`); setSummary(r.text); await reload(); }) },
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

const SIZE_HELP: Record<string, string> = { den: 'A back room: one or two tables.', hall: 'Three to five tables and a high-limit room.', grand: 'Six to ten tables and a high-limit room.' };

function NewCasino({ config, onClose, done }: { config: Config; onClose: () => void; done: () => void }) {
  const { w } = useWorld();
  const act = useAction();
  const [f, setF] = useState({ name: '', place: '', people: '30', highPct: '10', townGp: '40', size: 'hall', legal: true });
  const [games, setGames] = useState<string[]>(config.games.map((g) => g.id));
  const set = (k: keyof typeof f, v: string | boolean) => setF((x) => ({ ...x, [k]: v }));
  return (
    <Modal title="New casino" onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void act.run(async () => { await w.call('POST', '/tavern/casinos', { ...f, people: Number(f.people), highPct: Number(f.highPct), townGp: Number(f.townGp), games }); done(); }); }}>
        <div className="cols">
          <Field label="Name"><input className="input" required value={f.name} placeholder="The Gilded Wyrm" onChange={(e) => set('name', e.target.value)} data-testid="casino-name" /></Field>
          <Field label="Where"><input className="input" value={f.place} placeholder="Saltreach, the docks" onChange={(e) => set('place', e.target.value)} /></Field>
        </div>
        <div className="cols">
          <Field label="People in the house" help="How many gamblers come on a night."><input className="input" inputMode="numeric" value={f.people} onChange={(e) => set('people', e.target.value)} data-testid="casino-people" /></Field>
          <Field label="High rollers (%)" help="The rest are low rollers."><input className="input" inputMode="numeric" value={f.highPct} onChange={(e) => set('highPct', e.target.value)} data-testid="casino-high" /></Field>
          <Field label="Average money in town (gp)" help="What a low roller carries, about. High rollers carry 10 to 50 times it."><input className="input" inputMode="numeric" value={f.townGp} onChange={(e) => set('townGp', e.target.value)} data-testid="casino-town" /></Field>
        </div>
        <Field label="How big" help={SIZE_HELP[f.size]}>
          <div className="row" role="radiogroup" aria-label="How big">
            {(['den', 'hall', 'grand'] as const).map((s) => <button key={s} type="button" role="radio" aria-checked={f.size === s} className={`btn small${f.size === s ? ' primary' : ''}`} onClick={() => set('size', s)}>{s === 'den' ? 'Den' : s === 'hall' ? 'Hall' : 'Grand'}</button>)}
          </div>
        </Field>
        <Field label="Legal or illegal" help={f.legal ? 'Posted limits, guards who throw cheats out, and the town takes 5% of big wins.' : 'No limits, more cheats, the house may cock a die, and the watch may raid it.'}>
          <Switch checked={f.legal} onChange={(v) => set('legal', v)} label={f.legal ? 'Legal house' : 'Illegal den'} />
        </Field>
        <details>
          <summary className="small">Games at its tables ({games.length})</summary>
          <div className="row">{config.games.map((g) => <label key={g.id} className="small"><input type="checkbox" checked={games.includes(g.id)} onChange={(e) => setGames((x) => (e.target.checked ? [...x, g.id] : x.filter((y) => y !== g.id)))} /> {g.name}</label>)}</div>
        </details>
        <ErrorBox error={act.error} />
        <button type="submit" className="btn primary" disabled={act.busy || !f.name.trim() || !games.length} data-testid="casino-generate">Generate the casino</button>
      </form>
    </Modal>
  );
}

function EditCasino({ casino: c, onClose, done }: { casino: Casino; onClose: () => void; done: () => void }) {
  const { w } = useWorld();
  const act = useAction();
  const [f, setF] = useState({ name: c.name, place: c.place, legal: c.legal, taxPct: String(c.taxPct), raidPct: String(c.raidPct), townGp: String(c.townGp) });
  return (
    <Modal title={`Rules of ${c.name}`} onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void act.run(async () => { await w.call('PATCH', `/tavern/casinos/${c.id}`, { ...f, taxPct: Number(f.taxPct), raidPct: Number(f.raidPct), townGp: Number(f.townGp) }); done(); }); }}>
        <div className="cols">
          <Field label="Name"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Where"><input className="input" value={f.place} onChange={(e) => setF({ ...f, place: e.target.value })} /></Field>
        </div>
        <Switch checked={f.legal} onChange={(v) => setF({ ...f, legal: v })} label={f.legal ? 'Legal house' : 'Illegal den'} />
        <div className="cols">
          {f.legal ? <Field label="Town tax on big wins (%)"><input className="input" inputMode="numeric" value={f.taxPct} onChange={(e) => setF({ ...f, taxPct: e.target.value })} /></Field>
            : <Field label="Chance of a raid in an hour (%)"><input className="input" inputMode="numeric" value={f.raidPct} onChange={(e) => setF({ ...f, raidPct: e.target.value })} /></Field>}
          <Field label="Average money in town (gp)" help="For new tables and the crowd's next visit."><input className="input" inputMode="numeric" value={f.townGp} onChange={(e) => setF({ ...f, townGp: e.target.value })} /></Field>
        </div>
        <ErrorBox error={act.error} />
        <button type="submit" className="btn primary" disabled={act.busy}>Save</button>
      </form>
    </Modal>
  );
}
