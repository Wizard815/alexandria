// One fighter's numbers in the battle simulator: what a GM changes most is up front, powers below.
import { useState } from 'react';
import { ErrorBox, Modal } from '../../ui/index.tsx';
import type { Ability, Power, Style, Unit } from './types.ts';

const SAVES: [Ability, string][] = [['str', 'Strength'], ['dex', 'Dexterity'], ['con', 'Constitution'], ['int', 'Intelligence'], ['wis', 'Wisdom'], ['cha', 'Charisma']];
const TYPES = ['acid', 'bludgeoning', 'cold', 'fire', 'force', 'lightning', 'necrotic', 'piercing', 'poison', 'psychic', 'radiant', 'slashing', 'thunder'];
const DICE = /^\d{0,3}(?:d\d{1,3})?(?:\s*[+-]\s*\d{1,3}(?:d\d{1,3})?)*$/i;

function Num({ label, value, onChange, min = 0, max = 9999 }: { label: string; value: number | undefined; onChange: (v: number | undefined) => void; min?: number; max?: number }) {
  return <label>{label}<input className="input" type="number" min={min} max={max} value={value ?? ''} onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))} /></label>;
}
const Check = ({ label, on, set }: { label: string; on?: boolean; set: (v: true | undefined) => void }) => <label className="check"><input type="checkbox" checked={!!on} onChange={(e) => set(e.target.checked || undefined)} />{label}</label>;

export function UnitForm({ unit, onSave, onClose }: { unit: Unit; onSave: (u: Unit) => void; onClose: () => void }) {
  const [u, setU] = useState<Unit>(unit);
  const [error, setError] = useState<string | null>(null);
  const set = (p: Partial<Unit>) => setU({ ...u, ...p });
  const style = (p: Partial<Style>) => set({ style: { ...u.style, ...p } });
  const power = (i: number, p: Partial<Power>) => set({ powers: u.powers.map((x, j) => (j === i ? { ...x, ...p } : x)) });
  // A mixed Multiattack names the attacks it uses, so renaming one keeps it working.
  const rename = (i: number, name: string) => { const was = u.powers[i].name; set({ powers: u.powers.map((x, j) => (j === i ? { ...x, name } : x.combo ? { ...x, combo: x.combo.map((c) => (c.power === was ? { ...c, power: name } : c)) } : x)) }); };
  const save = () => {
    const bad = u.powers.flatMap((p) => [...(p.dmg ?? []).map((d) => d.dice), ...(p.kind === 'heal' ? [p.heal ?? ''] : [])].filter((d) => !d.trim() || !DICE.test(d.trim())).map((d) => `${p.name}: "${d}" isn't dice. Write it like 2d6+3.`))[0];
    if (bad) return setError(bad);
    if (!u.name.trim() || !u.hp || !u.ac) return setError('It needs a name, hit points and AC.');
    if (!u.powers.some((p) => p.kind === 'attack' || p.kind === 'save')) return setError('It needs at least one attack.');
    onSave({ ...u, speed: u.speed ?? 30 });
  };
  return (
    <Modal title={`Change ${unit.name}`} onClose={onClose}>
      <div className="stack arena arena-form" data-testid="arena-unit-form">
        <div className="row" style={{ gap: 10 }}>
          <label>Name<input className="input" value={u.name} maxLength={60} onChange={(e) => set({ name: e.target.value })} /></label>
          <Num label="Hit points" value={u.hp} min={1} onChange={(v) => set({ hp: v ?? 0 })} />
          <Num label="AC" value={u.ac} min={1} max={40} onChange={(v) => set({ ac: v ?? 0 })} />
          <Num label="Speed, feet" value={u.speed} max={300} onChange={(v) => set({ speed: v ?? 0 })} />
          <Num label="Initiative" value={u.init} min={-10} max={30} onChange={(v) => set({ init: v })} />
          <label>Size<select className="input" value={u.size ?? 1} onChange={(e) => set({ size: Number(e.target.value) })}><option value={1}>Medium or less</option><option value={2}>Large</option><option value={3}>Huge</option><option value={4}>Gargantuan</option></select></label>
        </div>
        <h3>How it fights</h3>
        <div className="row" style={{ gap: 10 }}>
          <label>Where it stands<select className="input" value={u.style?.stand ?? ''} onChange={(e) => style({ stand: (e.target.value || undefined) as Style['stand'] })}><option value="">By its attack</option><option value="melee">Up close</option><option value="skirmish">Hits and backs off</option><option value="ranged">Keeps its distance</option></select></label>
          <label>Who it goes for<select className="input" value={u.style?.target ?? 'any'} onChange={(e) => style({ target: e.target.value as Style['target'] })}><option value="any">Best chance</option><option value="nearest">Whoever is closest</option><option value="weakest">Whoever is hurt</option><option value="caster">Casters</option><option value="leader">The leader</option></select></label>
          {u.powers.some((p) => p.kind === 'heal') && <label>Heals a friend at<select className="input" value={String(u.style?.healAt ?? 0.25)} onChange={(e) => style({ healAt: Number(e.target.value) })}><option value="0">Only when down</option><option value="0.25">A quarter of their HP</option><option value="0.5">Half their HP</option></select></label>}
          <Num label="Joins in round" value={u.arrives ?? 1} min={1} max={30} onChange={(v) => set({ arrives: v && v > 1 ? v : undefined })} />
        </div>
        <h3>Attacks, spells and healing</h3>
        {u.powers.map((p, i) => p.combo ? (
          <div className="power row" key={i} style={{ gap: 10 }}><span style={{ flex: 1 }}><b>{p.name}</b>: {p.combo.map((c) => `${c.hits} × ${c.power}`).join(', ')}</span><button className="btn tiny ghost" onClick={() => set({ powers: u.powers.filter((_, j) => j !== i) })}>Remove</button></div>
        ) : (
          <div className="power stack" key={i} style={{ gap: 8 }}>
            <div className="row" style={{ gap: 10 }}>
              <label>Name<input className="input" value={p.name} maxLength={60} onChange={(e) => rename(i, e.target.value)} /></label>
              <label>Kind<select className="input" value={p.kind} onChange={(e) => { const kind = e.target.value as Power['kind']; power(i, { kind, ...(kind === 'save' ? { save: p.save ?? 'dex', dc: p.dc ?? 13 } : kind === 'heal' ? { heal: p.heal ?? '1d8+3' } : { toHit: p.toHit ?? 5 }) }); }}><option value="attack">Attack roll</option><option value="save">Saving throw</option><option value="heal">Healing</option>{p.kind === 'charge' && <option value="charge">Stored charge</option>}</select></label>
              {p.kind === 'attack' && <><Num label="To hit" value={p.toHit} min={-10} max={40} onChange={(v) => power(i, { toHit: v })} /><Num label="Times a turn" value={p.hits ?? 1} min={1} max={10} onChange={(v) => power(i, { hits: v })} /></>}
              {p.kind === 'save' && <><label>Save<select className="input" value={p.save ?? 'dex'} onChange={(e) => power(i, { save: e.target.value as Ability })}>{SAVES.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></label><Num label="DC" value={p.dc} min={1} max={40} onChange={(v) => power(i, { dc: v })} /><Num label="Radius, feet" value={p.area} max={300} onChange={(v) => power(i, { area: v })} /></>}
              <Num label="Reach, feet" value={p.range} max={1000} onChange={(v) => power(i, { range: v ?? 5 })} />
              <label>Uses its<select className="input" value={p.cost ?? 'action'} onChange={(e) => power(i, { cost: e.target.value as Power['cost'], ...(e.target.value === 'legendary' ? { points: p.points ?? 1 } : {}) })}><option value="action">Action</option><option value="bonus">Bonus action</option><option value="legendary">Legendary action</option></select></label>
            </div>
            <div className="row" style={{ gap: 10 }}>
              {p.kind === 'heal' ? <label>Heals<input className="input" style={{ width: 110 }} value={p.heal ?? ''} onChange={(e) => power(i, { heal: e.target.value })} /></label> : (p.dmg ?? []).map((d, k) => (
                <span className="row" key={k} style={{ gap: 6 }}>
                  <label>Damage<input className="input" style={{ width: 110 }} value={d.dice} onChange={(e) => power(i, { dmg: p.dmg!.map((x, j) => (j === k ? { ...x, dice: e.target.value } : x)) })} /></label>
                  <label>Type<select className="input" value={d.type} onChange={(e) => power(i, { dmg: p.dmg!.map((x, j) => (j === k ? { ...x, type: e.target.value } : x)) })}>{[...new Set([...TYPES, d.type])].map((t) => <option key={t}>{t}</option>)}</select></label>
                  <button className="btn tiny ghost" aria-label="Remove this damage" onClick={() => power(i, { dmg: p.dmg!.filter((_, j) => j !== k) })}><i className="fa-solid fa-xmark" /></button>
                </span>
              ))}
              {p.kind !== 'heal' && (p.dmg ?? []).length < 4 && <button className="btn tiny" onClick={() => power(i, { dmg: [...(p.dmg ?? []), { dice: '1d6', type: 'fire' }] })}>+ Damage</button>}
              <Num label="Uses, if limited" value={p.uses} min={1} max={99} onChange={(v) => power(i, { uses: v })} />
              <Num label="Recharges on" value={p.recharge} min={2} max={6} onChange={(v) => power(i, { recharge: v })} />
              {!!p.mana && <Num label="Points" value={p.mana} max={999} onChange={(v) => power(i, { mana: v })} />}
              {p.kind === 'save' && <Check label="Half on a save" on={p.half} set={(v) => power(i, { half: v })} />}
              <button className="btn tiny ghost" style={{ marginLeft: 'auto' }} onClick={() => set({ powers: u.powers.filter((_, j) => j !== i).map((x) => (x.combo ? { ...x, combo: x.combo.filter((c) => c.power !== p.name) } : x)).filter((x) => !x.combo || x.combo.length > 0) })}>Remove</button>
            </div>
          </div>
        ))}
        <div><button className="btn small" disabled={u.powers.length >= 40} onClick={() => set({ powers: [...u.powers, { name: `Attack ${u.powers.length + 1}`, kind: 'attack', toHit: 5, range: 5, dmg: [{ dice: '1d8+3', type: 'slashing' }] }] })}>+ Attack or spell</button></div>
        <details><summary>Saves and special traits</summary>
          <div className="row" style={{ gap: 10, marginTop: 8 }}>{SAVES.map(([k, t]) => <Num key={k} label={`${t} save`} value={u.saves?.[k]} min={-10} max={30} onChange={(v) => set({ saves: { ...u.saves, [k]: v } })} />)}</div>
          <div className="row" style={{ gap: 10 }}>
            <Num label="Spell points" value={u.mana} onChange={(v) => set({ mana: v })} />
            <Num label="Heals each turn" value={u.regen} max={999} onChange={(v) => set({ regen: v })} />
            <Num label="Legendary actions" value={u.legendary} max={10} onChange={(v) => set({ legendary: v || undefined })} />
            <Num label="Legendary resistances" value={u.resistances} max={20} onChange={(v) => set({ resistances: v || undefined })} />
            <Num label="Hovers at, feet" value={u.hover} max={300} onChange={(v) => set({ hover: v || undefined, fly: v ? true : u.fly })} />
          </div>
          <div className="row" style={{ gap: 14 }}>
            <Check label="Flies" on={u.fly} set={(v) => set({ fly: v, hover: v ? u.hover : undefined })} /><Check label="Moves through walls" on={u.phases} set={(v) => set({ phases: v })} />
            <Check label="Pack tactics" on={u.packTactics} set={(v) => set({ packTactics: v })} /><Check label="Magic resistance" on={u.magicResistance} set={(v) => set({ magicResistance: v })} />
          </div>
          <div className="row" style={{ gap: 10 }}>
            {(['immune', 'resist'] as const).map((k) => <label key={k} style={{ flex: '1 1 220px' }}>{k === 'immune' ? 'Immune to' : 'Resists'}<input className="input" placeholder="fire, poison" defaultValue={(u[k] ?? []).join(', ')} onBlur={(e) => { const l = e.target.value.toLowerCase().split(/[,\s]+/).filter((t) => TYPES.includes(t)); e.target.value = l.join(', '); set({ [k]: l.length ? l : undefined }); }} /></label>)}
          </div>
        </details>
        <ErrorBox error={error} />
        <div className="row" style={{ gap: 8 }}><button className="btn primary" onClick={save}>Done</button><button className="btn" onClick={onClose}>Cancel</button></div>
      </div>
    </Modal>
  );
}
