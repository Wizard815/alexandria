// Battle simulator: the GM sets up the party, a creature and the field, runs the fight hundreds of times, compares
// versions on a graph, tries a range of one number, sees which way of playing the creature works, and watches a fight.
// Server: librarian/src/features/dryrun (arena.ts, roster.ts, run.ts). Nothing is stored on the server: the setup
// stays while the page is open and can be saved as a file.
import { useEffect, useRef, useState } from 'react';
import { useWorld } from '../../lib/world.tsx';
import { MoreMenu } from '../../ui/MoreMenu.tsx';
import { Empty, ErrorBox, Loading, useAction, useToast } from '../../ui/index.tsx';
import { Legend, Outcome, RangeChart } from './Charts.tsx';
import { FieldEditor, Replay } from './Replay.tsx';
import { UnitForm } from './UnitForm.tsx';
import { kindOf, plainName, type Battle, type Film, type Made, type Odds, type Sweep, type Unit, type Way } from './types.ts';
import './arena.css';

interface Version { id: number; name: string; what: string; battle: Battle; odds: Odds }
interface Kept { battle: Battle; notes: Record<string, string[]>; board: string | null; versions: Version[] }
/** Kept while the app is open, per world, so a look at another page loses nothing. */
const kept = new Map<string, Kept>();

const KNOBS: [string, string, number[]][] = [['hp', 'Hit points', [0.6, 1.4]], ['ac', 'AC', [-3, 3]], ['toHit', 'Attack bonus', [-3, 3]], ['damage', 'Damage, percent', [50, 150]], ['dc', 'Save DC', [-3, 3]], ['hits', 'Attacks per turn', [1, 5]], ['count', 'How many', [1, 6]], ['speed', 'Speed', [10, 80]], ['regen', 'Healing each turn', [0, 30]], ['legendary', 'Legendary actions', [0, 4]], ['hover', 'Height it hovers at', [0, 30]]];

/** What changed from one setup to another, in a few words. */
export function changesIn(a: Battle, b: Battle): string {
  const kinds = (x: Battle) => { const m = new Map<string, Unit[]>(); for (const u of x.units) m.set(kindOf(u.id), [...(m.get(kindOf(u.id)) ?? []), u]); return m; };
  const A = kinds(a), B = kinds(b), out: string[] = [];
  for (const [k, list] of B) {
    const was = A.get(k), u = list[0], n = plainName(u.name);
    if (!was) { out.push(`added ${n}${list.length > 1 ? ` ×${list.length}` : ''}`); continue; }
    const o = was[0];
    if (was.length !== list.length) out.push(`${n} ×${was.length} to ×${list.length}`);
    for (const [key, t] of [['hp', 'HP'], ['ac', 'AC'], ['speed', 'speed'], ['regen', 'healing'], ['legendary', 'legendary actions'], ['hover', 'height']] as const) if ((o[key] ?? 0) !== (u[key] ?? 0)) out.push(`${n} ${t} ${o[key] ?? 0} to ${u[key] ?? 0}`);
    if (JSON.stringify(o.powers) !== JSON.stringify(u.powers)) out.push(`${n}'s attacks changed`);
    if (JSON.stringify(o.style) !== JSON.stringify(u.style)) out.push(`${n} plays differently`);
  }
  for (const [k, list] of A) if (!B.has(k)) out.push(`no ${plainName(list[0].name)}`);
  if (JSON.stringify(a.field) !== JSON.stringify(b.field)) out.push('different battlefield');
  if (!out.length && JSON.stringify(a) !== JSON.stringify(b)) out.push('small changes');
  return out.length > 3 ? `${out.slice(0, 3).join(', ')} and more` : out.join(', ');
}

/** `n` copies of a unit, next to the ones already there. */
function withCopies(b: Battle, u: Unit, n: number): Battle {
  const kind = kindOf(u.id), same = b.units.filter((x) => kindOf(x.id) === kind), plain = plainName(u.name);
  const next = Array.from({ length: n }, (_, i): Unit => ({ ...(same[i] ?? { ...u, at: undefined }), id: i ? `${kind}~${i + 1}` : kind, name: n > 1 ? `${plain} ${i + 1}` : plain }));
  const at = b.units.findIndex((x) => kindOf(x.id) === kind), rest = b.units.filter((x) => kindOf(x.id) !== kind);
  rest.splice(at < 0 ? rest.length : Math.min(at, rest.length), 0, ...next);
  return { ...b, units: rest };
}

const summary = (u: Unit) => [`AC ${u.ac}`, `${u.hp} HP`, u.mana ? `${u.mana} points` : '', u.powers.filter((p) => !p.combo).slice(0, 3).map((p) => p.name).join(', ') + (u.powers.length > 3 ? '…' : '')].filter(Boolean).join(' · ');

export function Arena() {
  const { w, info } = useWorld();
  const key = info.id;
  const [st, setSt] = useState<Kept | null>(kept.get(key) ?? null);
  const load = useAction(), run = useAction(), range = useAction(), ways = useAction(), watch = useAction(), add = useAction();
  const { toast, toastNode } = useToast();
  const [edit, setEdit] = useState<string | null>(null);
  const [shown, setShown] = useState<number | null>(st?.versions.at(-1)?.id ?? null);
  const [fights, setFights] = useState(400);
  const [film, setFilm] = useState<{ battle: Battle; film: Film; title: string } | null>(null);
  const filmBox = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const put = (s: Kept) => { kept.set(key, s); setSt(s); };
  const setBattle = (battle: Battle) => st && put({ ...st, battle });

  const fromTable = () => load.run(async () => { const s = await w.call<Omit<Kept, 'versions'>>('GET', '/dryrun/arena/setup'); put({ ...s, versions: [] }); setShown(null); setFilm(null); });
  useEffect(() => { if (!st) void fromTable(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [key]);
  useEffect(() => { if (film) filmBox.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, [film]);

  if (!st) return load.error ? <ErrorBox error={load.error} /> : <Loading what="the party" />;
  const { battle, versions } = st;
  const sides = (s: Unit['side']) => { const seen = new Set<string>(); return battle.units.filter((u) => u.side === s && !seen.has(kindOf(u.id)) && seen.add(kindOf(u.id))); };
  const party = sides('party'), foes = sides('foe');
  const ready = party.length > 0 && foes.length > 0;
  const current = versions.find((v) => v.id === shown) ?? versions.at(-1);
  const same = versions.find((v) => JSON.stringify(v.battle) === JSON.stringify(battle));

  const go = () => run.run(async () => {
    const odds = await w.call<Odds>('POST', '/dryrun/arena/run', { battle, runs: fights });
    const id = (versions.at(-1)?.id ?? 0) + 1, before = versions.at(-1);
    const again = same && same.odds.runs === odds.runs;
    if (again) { setShown(same.id); return; }
    put({ ...(kept.get(key) ?? st), versions: [...versions, { id, name: `Version ${id}`, what: before ? changesIn(before.battle, battle) : 'as it started', battle, odds }].slice(-12) });
    setShown(id);
  });
  const play = (v: Version, which: keyof Odds['watch'], title: string) => watch.run(async () => setFilm({ battle: v.battle, film: await w.call<Film>('POST', '/dryrun/arena/replay', { battle: v.battle, seed: v.odds.watch[which] }), title: `${v.name}: ${title}` }));
  const addMade = (m: Made, n = 1) => {
    const taken = new Set(battle.units.map((u) => kindOf(u.id))), stem = `foe-${m.unit.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 24)}`;
    let id = stem; for (let i = 2; taken.has(id); i++) id = `${stem}-${i}`;
    if (battle.units.length + n > 40) { toast('Up to 40 fighters in one battle'); return; }
    put({ ...st, battle: withCopies(battle, { ...m.unit, id }, n), notes: { ...st.notes, ...(m.notes.length ? { [id]: m.notes } : {}) } });
  };
  const addHero = () => { let n = 1; while (battle.units.some((u) => u.id === `hero${n}`)) n++; const u: Unit = { id: `hero${n}`, name: `Hero ${n}`, side: 'party', ac: 16, hp: 40, speed: 30, powers: [{ name: 'Weapon', kind: 'attack', toHit: 6, hits: 1, range: 5, dmg: [{ dice: '1d8+4', type: 'slashing' }] }], style: { stand: 'melee', target: 'nearest' } }; setBattle({ ...battle, units: [...battle.units, u] }); setEdit(u.id); };
  const saveFile = () => { const url = URL.createObjectURL(new Blob([JSON.stringify({ alexandriaBattle: 1, battle, notes: st.notes }, null, 1)], { type: 'application/json' })); const a = document.createElement('a'); a.href = url; a.download = `battle-${foes[0]?.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') ?? 'setup'}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); };
  const openFile = (f: File | undefined) => f && load.run(async () => {
    let j: any; try { j = JSON.parse(await f.text()); } catch { throw new Error('That file is not a saved battle'); }
    if (!j?.alexandriaBattle || !Array.isArray(j.battle?.units) || !j.battle.field) throw new Error('That file is not a saved battle');
    if (!j.battle.units.every((u: any) => typeof u?.id === 'string' && typeof u.name === 'string' && Array.isArray(u.powers))) throw new Error('That saved battle is damaged');
    put({ battle: j.battle, notes: j.notes && typeof j.notes === 'object' ? j.notes : {}, board: null, versions: [] }); setShown(null); setFilm(null);
  });

  const row = (u: Unit) => {
    const n = battle.units.filter((x) => kindOf(x.id) === kindOf(u.id)).length, notes = st.notes[kindOf(u.id)] ?? [];
    return (
      <div className="unit" key={u.id} data-testid="arena-unit">
        <span className={`dot ${u.side}`} />
        <div className="who"><b>{n > 1 ? plainName(u.name) : u.name}</b><span className="muted small">{summary(u)}</span>
          {notes.length > 0 && <details className="small"><summary>{notes.length === 1 ? '1 thing to check' : `${notes.length} things to check`}</summary><ul className="guesses">{notes.map((t) => <li key={t}>{t}</li>)}</ul></details>}</div>
        {u.side === 'foe' && <label className="small row" style={{ gap: 4 }}>×<input className="input" aria-label={`How many ${plainName(u.name)}`} type="number" min={1} max={20} value={n} style={{ width: 58 }} onChange={(e) => { const k = Math.max(1, Math.min(20, Number(e.target.value) || 1)); if (battle.units.length - n + k <= 40) setBattle(withCopies(battle, u, k)); }} /></label>}
        <MoreMenu label={`More for ${u.name}`} items={[{ label: 'Change', icon: 'fa-pen', outside: true, run: () => setEdit(u.id) }, { label: 'Remove', icon: 'fa-xmark', danger: true, run: () => setBattle({ ...battle, units: battle.units.filter((x) => kindOf(x.id) !== kindOf(u.id)) }) }]} />
      </div>
    );
  };
  const editing = battle.units.find((u) => u.id === edit);
  return (
    <div className="stack arena">
      <p className="muted small" style={{ margin: 0 }}>Fight the party against a creature hundreds of times. Use it to compare versions: players are cleverer than this, so the numbers are a guide.</p>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button className="btn small" disabled={load.busy} onClick={fromTable}><i className="fa-solid fa-rotate" /> Start over from the sheets and the fight</button>
        <button className="btn small ghost" onClick={saveFile}>Save as a file</button>
        <button className="btn small ghost" onClick={() => file.current?.click()}>Open a file</button>
        <input ref={file} type="file" accept=".json,application/json" hidden onChange={(e) => { void openFile(e.target.files?.[0]); e.target.value = ''; }} />
      </div>
      <ErrorBox error={load.error} />
      <div className="sides">
        <section className="card" aria-label="Party"><div className="card-head"><h3>Party</h3><button className="btn tiny" onClick={addHero}>+ Hero</button></div>
          {party.length ? <div>{party.map(row)}</div> : <Empty>No players yet. Add a hero to try a fight.</Empty>}</section>
        <section className="card" aria-label="Creatures"><div className="card-head"><h3>Creatures</h3></div>
          {foes.length > 0 && <div>{foes.map(row)}</div>}
          <AddCreature busy={add.busy} error={add.error} onPick={(name) => add.run(async () => addMade(await w.call<Made>('GET', `/dryrun/arena/creature?name=${encodeURIComponent(name)}`)))} onPaste={(name, text) => add.run(async () => addMade(await w.call<Made>('POST', '/dryrun/arena/read', { name, text })))} /></section>
      </div>
      <details className="card"><summary><b>Battlefield</b> <span className="muted small">{battle.field.cols} by {battle.field.rows} squares{battle.field.walls?.length ? ', with walls' : ''}{st.board ? `, from ${st.board}` : ''}</span></summary><FieldEditor battle={battle} onChange={setBattle} /></details>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <button className="btn primary" disabled={run.busy || !ready} onClick={go}><i className="fa-solid fa-dice-d20" /> {run.busy ? 'Fighting…' : versions.length ? 'Run this version' : 'Run the fight'}</button>
        <label className="small row" style={{ gap: 6 }}>Fights <select className="input" value={fights} onChange={(e) => setFights(Number(e.target.value))}>{[100, 400, 1000].map((n) => <option key={n}>{n}</option>)}</select></label>
        {!ready && <span className="muted small">{party.length ? 'Add a creature first.' : 'Add a hero first.'}</span>}
      </div>
      <ErrorBox error={run.error} />
      {current && (
        <section className="card" data-testid="arena-result" aria-label="Results">
          <div className="card-head"><h3>Versions</h3><Legend /></div>
          {versions.map((v) => (
            <div className={`ver ${v === current ? 'on' : ''}`} key={v.id}>
              <button className="name" aria-pressed={v === current} onClick={() => setShown(v.id)}><b>{v.name}</b>{v.what && <span className="muted small"> {v.what}</span>}</button>
              <Outcome o={v.odds} />
              <MoreMenu label={`More for ${v.name}`} items={[{ label: 'Go back to this version', run: () => { setBattle(v.battle); toast(`${v.name} is loaded`); } }, { label: 'Rename', run: () => { const name = window.prompt('Name this version', v.name)?.trim().slice(0, 40); if (name) put({ ...st, versions: versions.map((x) => (x === v ? { ...x, name } : x)) }); } }, { label: 'Remove', danger: true, run: () => put({ ...st, versions: versions.filter((x) => x !== v) }) }]} />
            </div>
          ))}
          <p style={{ margin: 0 }}><b>{current.name}:</b> the party wins {current.odds.win}% of {current.odds.runs} fights in about {current.odds.rounds} rounds, with {current.odds.avgDown} downed on average.{current.odds.unfinished >= 10 ? ` ${current.odds.unfinished}% never finished: one side may not be able to reach or hurt the other.` : ''}</p>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <span className="small">Watch</span>
            {([['typical', 'a typical fight'], ['best', 'the party’s best'], ['worst', 'the party’s worst']] as const).map(([k, t]) => <button key={k} className="btn small" disabled={watch.busy} onClick={() => play(current, k, t)}>{t[0].toUpperCase() + t.slice(1)}</button>)}
          </div>
          <ErrorBox error={watch.error} />
          {film && <div ref={filmBox}><b>{film.title}</b><Replay battle={film.battle} film={film.film} /></div>}
          <div className="scroll"><table className="table"><thead><tr><th>Fighter</th><th>Goes down</th><th>Damage dealt</th><th>Healed</th><th>HP left</th><th>Does most with</th></tr></thead>
            <tbody>{current.odds.units.map((u) => <tr key={u.id}><td>{u.name}</td><td>{u.side === 'party' ? `${u.down}%` : ''}</td><td>{Math.round(u.dealt)}</td><td>{u.healed ? Math.round(u.healed) : ''}</td><td>{Math.round(u.hpLeft)}</td><td>{u.by.filter((p) => p.damage > 0).slice(0, 2).map((p) => `${p.name} (${Math.round(p.damage)})`).join(', ')}</td></tr>)}</tbody></table></div>
        </section>
      )}
      {ready && <RangeCard battle={battle} units={[...foes, ...party]} act={range} call={(body) => w.call<Sweep>('POST', '/dryrun/arena/sweep', body)} onUse={(unit, knob, value) => { const u = battle.units.find((x) => kindOf(x.id) === unit)!; setBattle(applyKnob(battle, u, knob, value)); toast('Changed. Run this version to add it to the list'); }} />}
      {ready && <WaysCard battle={battle} foes={foes} act={ways} call={(body) => w.call<{ ways: Way[] }>('POST', '/dryrun/arena/tactics', body)} onUse={(unit, way) => { setBattle({ ...battle, units: battle.units.map((u) => (kindOf(u.id) === unit ? { ...u, style: { ...u.style, ...way.style }, hover: way.hover ?? u.hover } : u)) }); toast('It plays that way now'); }} />}
      {editing && <UnitForm unit={{ ...editing, name: battle.units.some((u) => u !== editing && kindOf(u.id) === kindOf(editing.id)) ? plainName(editing.name) : editing.name }} onClose={() => setEdit(null)} onSave={(u) => { const kind = kindOf(u.id), n = battle.units.filter((x) => kindOf(x.id) === kind).length; setBattle({ ...battle, units: battle.units.map((x) => (kindOf(x.id) !== kind ? x : { ...u, id: x.id, at: x.at, name: n > 1 ? `${u.name} ${/(\d+)$/.exec(x.name)?.[1] ?? 1}` : u.name })) }); setEdit(null); }} />}
      {toastNode}
    </div>
  );
}

/** The same change the server's range run makes (run.ts tweak), for "use this value". */
function applyKnob(b: Battle, first: Unit, knob: string, v: number): Battle {
  if (knob === 'count') return withCopies(b, first, v);
  const kind = kindOf(first.id);
  const change = (u: Unit): Unit => {
    if (knob === 'toHit') return { ...u, powers: u.powers.map((p) => (p.kind === 'attack' ? { ...p, toHit: v } : p)) };
    if (knob === 'dc') return { ...u, powers: u.powers.map((p) => (p.dc !== undefined ? { ...p, dc: v } : p)) };
    if (knob === 'hits') return { ...u, powers: u.powers.filter((p) => !p.combo).map((p) => (p.kind === 'attack' && !p.cost && p.spell === undefined ? { ...p, hits: v } : p)) };
    if (knob === 'damage') return { ...u, powers: u.powers.map((p) => ({ ...p, dmg: p.dmg?.map((d) => { const add = Math.round((average(d.dice) * (v - 100)) / 100); return add ? { ...d, dice: `${d.dice}${add > 0 ? '+' : '-'}${Math.abs(add)}` } : d; }) })) };
    if (knob === 'hover') return { ...u, hover: v || undefined, fly: v > 0 ? true : u.fly };
    return { ...u, [knob]: v };
  };
  return { ...b, units: b.units.map((u) => (kindOf(u.id) === kind ? change(u) : u)) };
}
const average = (e: string) => { let t = 0; for (const m of e.replace(/\s/g, '').matchAll(/([+-]?)(?:(\d*)d(\d+)|(\d+))/gi)) t += (m[1] === '-' ? -1 : 1) * (m[3] ? (Number(m[2] || 1) * (Number(m[3]) + 1)) / 2 : Number(m[4])); return Math.max(0, t); };

function AddCreature({ onPick, onPaste, busy, error }: { onPick: (name: string) => void; onPaste: (name: string, text: string) => void; busy: boolean; error: string | null }) {
  const { w } = useWorld();
  const [q, setQ] = useState('');
  const [list, setList] = useState<{ name: string; summary: string; from: string }[]>([]);
  const [paste, setPaste] = useState(false);
  const [name, setName] = useState(''), [text, setText] = useState('');
  useEffect(() => {
    if (q.trim().length < 2) { setList([]); return; }
    let live = true;
    const t = setTimeout(() => { w.call<{ creatures: typeof list }>('GET', `/dryrun/arena/creatures?q=${encodeURIComponent(q.trim())}`).then((r) => live && setList(r.creatures)).catch(() => live && setList([])); }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [q, w]);
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="row" style={{ gap: 8 }}><input className="input" style={{ flex: 1, minWidth: 0 }} placeholder="Find a creature in the Compendium" aria-label="Find a creature" value={q} onChange={(e) => setQ(e.target.value)} /><button className="btn small ghost" onClick={() => setPaste(!paste)}>Paste a stat block</button></div>
      {list.map((c) => <button key={`${c.from}:${c.name}`} className="btn small ghost" style={{ justifyContent: 'flex-start', textAlign: 'left' }} disabled={busy} onClick={() => { onPick(c.name); setQ(''); }}><span><b>{c.name}</b> <span className="muted small">{c.summary}</span></span></button>)}
      {paste && <div className="stack" style={{ gap: 8 }}><input className="input" placeholder="Its name" aria-label="Creature name" value={name} onChange={(e) => setName(e.target.value)} /><textarea className="input" rows={7} style={{ padding: 10 }} aria-label="Stat block" placeholder="Paste the stat block. What can't be read gets a usual number, and you can change everything after." value={text} onChange={(e) => setText(e.target.value)} /><div><button className="btn small primary" disabled={busy || !text.trim()} onClick={() => { onPaste(name, text); setPaste(false); setText(''); setName(''); }}>Add it</button></div></div>}
      <ErrorBox error={error} />
    </div>
  );
}

type Act = ReturnType<typeof useAction>;
function RangeCard({ battle, units, act, call, onUse }: { battle: Battle; units: Unit[]; act: Act; call: (body: unknown) => Promise<Sweep>; onUse: (unit: string, knob: string, value: number) => void }) {
  const [unit, setUnit] = useState(kindOf(units[0].id)), [knob, setKnob] = useState('hp');
  const [own, setOwn] = useState<{ from: number; to: number } | null>(null), [goal, setGoal] = useState(70);
  const [out, setOut] = useState<{ s: Sweep; unit: string; on: string } | null>(null);
  const u = units.find((x) => kindOf(x.id) === unit) ?? units[0], id = kindOf(u.id);
  const def = KNOBS.find(([k]) => k === knob)![2];
  const now = knob === 'hp' ? u.hp : knob === 'ac' ? u.ac : knob === 'toHit' ? u.powers.find((p) => p.toHit !== undefined)?.toHit ?? 5 : knob === 'dc' ? u.powers.find((p) => p.dc !== undefined)?.dc ?? 13 : 0;
  const usual = knob === 'hp' ? { from: Math.round(now * def[0]), to: Math.round(now * def[1]) } : ['ac', 'toHit', 'dc'].includes(knob) ? { from: now + def[0], to: now + def[1] } : { from: def[0], to: def[1] };
  const { from, to } = own ?? usual;
  const go = () => act.run(async () => {
    const span = to - from, n = Math.min(9, span + 1), values = Array.from({ length: n }, (_, i) => Math.round(from + (span * i) / (n - 1)));
    setOut({ s: await call({ battle, unit: id, knob, values, runs: 200 }), unit: id, on: JSON.stringify(battle) });
  });
  const stale = out && out.on !== JSON.stringify(battle), best = out && out.s.points.reduce((b, p) => (Math.abs(p.win - goal) < Math.abs(b.win - goal) ? p : b));
  return (
    <section className="card arena-form" aria-label="Try a range" data-testid="arena-range">
      <h3>Try a range</h3>
      <div className="row" style={{ gap: 10 }}>
        <label>Change<select className="input" value={id} onChange={(e) => { setUnit(e.target.value); setOwn(null); }}>{units.map((x) => <option key={x.id} value={kindOf(x.id)}>{battle.units.filter((y) => kindOf(y.id) === kindOf(x.id)).length > 1 ? plainName(x.name) : x.name}</option>)}</select></label>
        <label>Number<select className="input" value={knob} onChange={(e) => { setKnob(e.target.value); setOwn(null); }}>{KNOBS.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></label>
        <label>From<input className="input" type="number" value={from} onChange={(e) => setOwn({ from: Number(e.target.value), to })} /></label>
        <label>To<input className="input" type="number" value={to} onChange={(e) => setOwn({ from, to: Number(e.target.value) })} /></label>
        <label>Party should win, %<input className="input" type="number" min={0} max={100} value={goal} onChange={(e) => setGoal(Math.max(0, Math.min(100, Number(e.target.value) || 0)))} /></label>
        <button className="btn" disabled={act.busy || to <= from} onClick={go}>{act.busy ? 'Trying…' : 'Try the range'}</button>
      </div>
      <ErrorBox error={act.error} />
      {out && <>{stale && <span className="muted small">You changed the setup since this graph. Try the range again.</span>}<RangeChart s={out.s} goal={goal} /><div><button className="btn small" disabled={!!stale || !best} onClick={() => onUse(out.unit, out.s.knob, best!.value)}>Use {best!.value}</button></div></>}
    </section>
  );
}

function WaysCard({ battle, foes, act, call, onUse }: { battle: Battle; foes: Unit[]; act: Act; call: (body: unknown) => Promise<{ ways: Way[] }>; onUse: (unit: string, way: Way) => void }) {
  const [unit, setUnit] = useState(kindOf(foes[0].id));
  const [out, setOut] = useState<{ ways: Way[]; unit: string; name: string } | null>(null);
  const u = foes.find((x) => kindOf(x.id) === unit) ?? foes[0], id = kindOf(u.id), name = plainName(u.name);
  const spread = out ? out.ways.at(-1)!.win - out.ways[0].win : 0;
  return (
    <section className="card arena-form" aria-label="How to run it" data-testid="arena-ways">
      <h3>How to run it</h3>
      <div className="row" style={{ gap: 10 }}>
        {foes.length > 1 && <label>Creature<select className="input" value={id} onChange={(e) => setUnit(e.target.value)}>{foes.map((x) => <option key={x.id} value={kindOf(x.id)}>{plainName(x.name)}</option>)}</select></label>}
        <button className="btn" disabled={act.busy} onClick={() => act.run(async () => setOut({ ...(await call({ battle, unit: id, runs: 150 })), unit: id, name }))}>{act.busy ? 'Trying each way…' : `Try different ways to play ${name}`}</button>
      </div>
      <ErrorBox error={act.error} />
      {out && <>
        <p style={{ margin: 0 }}>{spread < 8 ? `It makes little difference how you play ${out.name}. Do what fits the story.` : <><b>Hardest on the party:</b> {out.ways[0].tip} <b>Easiest:</b> {out.ways.at(-1)!.tip}</>}</p>
        {out.ways.map((x) => <div className={`ver ${x.now ? 'on' : ''}`} key={x.label}><span><b>{x.label}</b></span><div className="track" role="img" aria-label={`Party wins ${x.win}%`}><i style={{ ['--c' as any]: 'var(--win)', width: `${x.win}%` }}>{x.win >= 14 ? `${Math.round(x.win)}%` : ''}</i></div><button className="btn tiny" disabled={x.now} onClick={() => onUse(out.unit, x)}>Play it so</button></div>)}
        <span className="muted small">Bars show how often the party wins.</span>
      </>}
    </section>
  );
}
