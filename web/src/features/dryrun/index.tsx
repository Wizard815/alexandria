// Encounter dry run: a Dry run tab on the GM's Mods page while the house rule is on. List the party and the foes, or
// take them from the combat tracker, and see the XP difficulty and the odds from quick simulated fights.
// The Battle simulator tab (Arena.tsx) plays whole fights on a grid.
// Server: librarian/src/features/dryrun; the house rule: mods/encounter-dry-run.alxmod.json.
import { useState } from 'react';
import type { WebFeature } from '../registry.ts';
import { useWorld } from '../../lib/world.tsx';
import { ErrorBox, useAction } from '../../ui/index.tsx';
import { Arena } from './Arena.tsx';

interface PartyRow { name: string; level: number }
interface FoeRow { name: string; cr: string; count: number }
interface Result {
  difficulty: { xp: number; label: string; words: string; budget: { low: number; moderate: number; high: number } };
  sim: { runs: number; win: number; anyDown: number; wipe: number; stalemate: number; avgRounds: number; avgDown: number };
  party: { name: string; level?: number; ac: number; hp: number }[];
  foes: { name: string; cr?: number; ac: number; hp: number }[];
  says: string;
}

function DryRun() {
  const { w } = useWorld();
  const act = useAction();
  const [party, setParty] = useState<PartyRow[]>([{ name: '', level: 3 }, { name: '', level: 3 }, { name: '', level: 3 }, { name: '', level: 3 }]);
  const [foes, setFoes] = useState<FoeRow[]>([{ name: 'Ogre', cr: '2', count: 1 }]);
  const [out, setOut] = useState<Result | null>(null);
  const run = (fromCombat: boolean) => act.run(async () => setOut(await w.call<Result>('POST', '/dryrun', fromCombat ? { fromCombat: true } : {
    party: party.map((p) => ({ name: p.name || undefined, level: p.level })),
    foes: foes.filter((f) => f.cr.trim()).map((f) => ({ name: f.name || undefined, cr: f.cr.trim(), count: f.count })),
  })));
  const n = (v: number) => v.toLocaleString('en-US');
  return (
    <div className="stack" style={{ gap: 12 }}>
      <p className="muted small">A rough guide: the quick fights have no spells, healing, movement or tactics.</p>
      <div className="row" style={{ gap: 24, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <fieldset className="stack" style={{ gap: 6 }}>
          <legend>Party</legend>
          {party.map((p, i) => (
            <div className="row" key={i} style={{ gap: 6 }}>
              <input className="input" placeholder={`Character ${i + 1}`} value={p.name} onChange={(e) => setParty(party.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} style={{ width: 140 }} />
              <label className="small">Level <input className="input" type="number" min={1} max={20} value={p.level} onChange={(e) => setParty(party.map((x, j) => (j === i ? { ...x, level: Number(e.target.value) || 1 } : x)))} style={{ width: 60 }} /></label>
              <button className="btn tiny ghost" aria-label="Remove" onClick={() => setParty(party.filter((_, j) => j !== i))}><i className="fa-solid fa-xmark" /></button>
            </div>
          ))}
          <button className="btn tiny" onClick={() => setParty([...party, { name: '', level: party.at(-1)?.level ?? 1 }].slice(0, 12))}>+ Character</button>
        </fieldset>
        <fieldset className="stack" style={{ gap: 6 }}>
          <legend>Foes</legend>
          {foes.map((f, i) => (
            <div className="row" key={i} style={{ gap: 6 }}>
              <input className="input" placeholder="Name" value={f.name} onChange={(e) => setFoes(foes.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} style={{ width: 140 }} />
              <label className="small">CR <input className="input" placeholder="1/2" value={f.cr} onChange={(e) => setFoes(foes.map((x, j) => (j === i ? { ...x, cr: e.target.value } : x)))} style={{ width: 56 }} /></label>
              <label className="small">× <input className="input" type="number" min={1} max={30} value={f.count} onChange={(e) => setFoes(foes.map((x, j) => (j === i ? { ...x, count: Number(e.target.value) || 1 } : x)))} style={{ width: 56 }} /></label>
              <button className="btn tiny ghost" aria-label="Remove" onClick={() => setFoes(foes.filter((_, j) => j !== i))}><i className="fa-solid fa-xmark" /></button>
            </div>
          ))}
          <button className="btn tiny" onClick={() => setFoes([...foes, { name: '', cr: '1', count: 1 }].slice(0, 20))}>+ Foe</button>
        </fieldset>
      </div>
      <div className="row" style={{ gap: 8 }}>
        <button className="btn primary" disabled={act.busy} onClick={() => run(false)}><i className="fa-solid fa-dice-d20" /> Run it</button>
        <button className="btn" disabled={act.busy} onClick={() => run(true)}>From the combat tracker</button>
      </div>
      <ErrorBox error={act.error} />
      {out && (
        <div className="card stack" style={{ gap: 6 }} data-testid="dryrun-result">
          <strong style={{ textTransform: 'capitalize' }}>{out.difficulty.label}</strong>
          <span className="small">{out.difficulty.words}. {n(out.difficulty.xp)} XP against a budget of {n(out.difficulty.budget.low)} low, {n(out.difficulty.budget.moderate)} moderate, {n(out.difficulty.budget.high)} high.</span>
          <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
            <span>Party wins <b>{out.sim.win}%</b></span>
            <span>Someone goes down <b>{out.sim.anyDown}%</b></span>
            <span>Everyone down <b>{out.sim.wipe}%</b></span>
            <span>About <b>{out.sim.avgRounds}</b> rounds</span>
          </div>
          <span className="muted tiny">{out.sim.runs} quick fights. Foes: {out.foes.map((f) => `${f.name} (AC ${f.ac}, HP ${f.hp})`).join(', ')}.</span>
        </div>
      )}
    </div>
  );
}

const feature: WebFeature = {
  id: 'dryrun',
  houseRuleTabs: [{ mod: 'encounter-dry-run', title: 'Dry run', component: DryRun }, { mod: 'encounter-dry-run', title: 'Battle simulator', component: Arena }],
};
export default feature;
