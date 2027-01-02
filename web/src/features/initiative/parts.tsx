// Initiative rolls with a crit check, on the GM's Combat page and the
// player's phone. The server rolls (librarian/src/features/initiative); the
// house rule "Initiative crits" (mods/initiative-crits.alxmod.json) sets when
// the "Crit?" prompt shows and what a crit does.
import { useState } from 'react';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { ErrorBox, useAction } from '../../ui/index.tsx';
import { DiceRoll } from '../../ui/DiceRoll.tsx';
import { showD20 } from '../../ui/DiceTray.tsx';
import './initiative.css';

export type Crit = 'high' | 'low';
export type CritMode = 'manual' | 'natural' | 'off';
export type CritEffect = 'mark' | 'order' | 'edge';
export interface InitRules { on: boolean; mode: CritMode; effect: CritEffect }
export interface InitRoll { d20: number; mod: number | null; total: number; text: string; ask: boolean }

/** The crit rules in force, from the world's settings (the house rule's presets set them). */
export function useInitRules(): InitRules {
  const { info } = useWorld();
  const s = info.settings as any;
  const on = s.initCrits === true;
  return { on, mode: on ? (s.initCritMode ?? 'natural') : 'off', effect: on ? (s.initCritEffect ?? 'mark') : 'mark' };
}

const EFFECT_NOTE: Record<CritEffect, Record<Crit, string>> = {
  mark: { high: 'Marked gold for the fight.', low: 'Marked red for the fight.' },
  order: { high: 'Goes first this fight.', low: 'Goes last this fight.' },
  edge: { high: 'Advantage on its first attack.', low: 'Off guard until its turn starts.' },
};

/** The roll as it reads on screen: "17 (d20 15 +2)". Only while it still adds up to the initiative. */
export function rollText(x: { initiative: number; init_d20?: number | null; init_mod?: number | null }): string | null {
  if (x.init_d20 === null || x.init_d20 === undefined) return null;
  const mod = x.init_mod ?? null;
  if (x.init_d20 + (mod ?? 0) !== x.initiative) return null;
  return `${x.initiative} (d20 ${x.init_d20}${mod === null ? '' : ` ${mod < 0 ? mod : `+${mod}`}`})`;
}

/** The initiative chip, gold or red with a crit. */
export function InitChip({ value, crit, big = false }: { value: number | string; crit?: Crit | null; big?: boolean }) {
  const label = crit === 'high' ? 'critical success on initiative' : crit === 'low' ? 'critical fail on initiative' : '';
  return (
    <span className={`chip gold init-chip${crit ? ` crit-${crit}` : ''}${big ? ' big' : ''}`} title={crit ? `Initiative: ${label}` : 'Initiative'} data-testid="init-chip">
      {crit === 'high' && <i className="fa-solid fa-star" aria-hidden="true" />}
      {crit === 'low' && <i className="fa-solid fa-skull" aria-hidden="true" />}
      {value}
      {crit && <span className="sr-only"> ({label})</span>}
    </span>
  );
}

/** A small mark for lists that show no number (the player's turn order, the table display). */
export function CritMark({ crit }: { crit?: Crit | null }) {
  if (!crit) return null;
  return <span className={`init-mark crit-${crit}`} title={crit === 'high' ? 'Natural 20 on initiative' : 'Natural 1 on initiative'} data-testid="init-mark">
    <i className={`fa-solid ${crit === 'high' ? 'fa-star' : 'fa-skull'}`} aria-hidden="true" /><span className="sr-only">{crit === 'high' ? 'natural 20 on initiative' : 'natural 1 on initiative'}</span>
  </span>;
}

/**
 * Crit 20 / Crit 1 / None, on every initiative roll while the house rule is on, so the GM can mark one any time (a
 * roll made with real dice, a call they missed). `suggest` is what the die showed; `value` the crit set now.
 */
export function CritPicker({ value, suggest, effect, onPick, busy, who, asking }: { value: Crit | null; suggest?: Crit | null; effect: CritEffect; onPick: (c: Crit | null) => void; busy?: boolean; who?: string; asking?: boolean }) {
  return (
    <div className={`init-pick${asking ? ' asking' : ''}`} role="group" aria-label={`Crit on initiative${who ? ` for ${who}` : ''}`} data-testid="crit-prompt">
      <span className="small"><b>Crit</b>{asking && suggest ? <span className="muted"> The die shows a natural {suggest === 'high' ? 20 : 1}.</span> : null}</span>
      <button type="button" aria-pressed={value === 'high'} className={`btn small${value === 'high' ? ' primary' : ''}`} disabled={busy} onClick={() => onPick('high')} title={EFFECT_NOTE[effect].high}>20 success</button>
      <button type="button" aria-pressed={value === 'low'} className={`btn small${value === 'low' ? ' danger' : ''}`} disabled={busy} onClick={() => onPick('low')} title={EFFECT_NOTE[effect].low}>1 fail</button>
      <button type="button" aria-pressed={!value} className={`btn small${!value ? ' on' : ' ghost'}`} disabled={busy} onClick={() => onPick(null)}>None</button>
    </div>
  );
}

/**
 * On a tracker row: Roll (d20), a typed-in roll for real dice, the roll's detail, and Crit 20 / 1 / None while the
 * house rule is on. Changes come back over the live 'combat' event.
 */
export function RowInitiative({ x }: { x: any }) {
  const { w } = useWorld();
  const rules = useInitRules();
  const act = useAction();
  const [typed, setTyped] = useState('');
  const text = rollText(x);
  const crit: Crit | null = x.init_crit ?? null;
  const face: Crit | null = text ? (x.init_d20 === 20 ? 'high' : x.init_d20 === 1 ? 'low' : null) : null;
  const setTotal = () => { const n = parseInt(typed, 10); if (Number.isFinite(n)) void act.run(async () => { await w.call('PATCH', `/live/combatants/${x.id}`, { initiative: n }); setTyped(''); }); };
  return (
    <div className="init-row">
      <button type="button" className="btn small" disabled={act.busy} aria-label={`Roll initiative for ${x.name}`} onClick={() => void act.run(() => w.call('POST', '/initiative/roll', { combatant: x.id }))}>
        <i className="fa-solid fa-dice-d20" aria-hidden="true" /> Roll
      </button>
      <form className="row" style={{ gap: 4 }} onSubmit={(e) => { e.preventDefault(); setTotal(); }}>
        <label className="sr-only" htmlFor={`init-${x.id}`}>Typed initiative for {x.name}</label>
        <input id={`init-${x.id}`} className="input init-typed" inputMode="numeric" placeholder="Typed" title="A roll made with real dice: type the total" value={typed} onChange={(e) => setTyped(e.target.value.replace(/[^\d-]/g, ''))} />
        <button type="submit" className="btn small" disabled={!typed || act.busy}>Set</button>
      </form>
      {text && <span className="small muted" data-testid="init-roll">{text}{x.init_by === 'player' ? ' · rolled by the player' : ''}</span>}
      {rules.on && rules.mode !== 'off' && <CritPicker who={x.name} value={crit} suggest={face} asking={!!x.init_ask} effect={rules.effect} busy={act.busy}
        onPick={(c) => void act.run(() => w.call('PUT', `/initiative/${x.id}`, { crit: c }))} />}
      {crit && <span className={`small init-note crit-${crit}`}>{EFFECT_NOTE[rules.effect][crit]}</span>}
      <ErrorBox error={act.error} />
    </div>
  );
}

/** Roll all: every monster and NPC, and the player characters if the GM ticks them (never one a player rolled). */
export function RollAll({ disabled }: { disabled?: boolean }) {
  const { w } = useWorld();
  const act = useAction();
  const [pcs, setPcs] = useState(false);
  const [said, setSaid] = useState('');
  return (
    <span className="row" style={{ gap: 6 }}>
      <button type="button" className="btn" disabled={disabled || act.busy} data-testid="roll-all" onClick={() => void act.run(async () => {
        const r: any = await w.call('POST', '/initiative/roll-all', { pcs });
        setSaid(r.rolled.length ? `Rolled ${r.rolled.length}${r.asks.length ? `. ${r.asks.length} natural 20 or 1 to confirm` : ''}.` : 'Nothing to roll.');
      })}><i className="fa-solid fa-dice-d20" aria-hidden="true" /> Roll all</button>
      <label className="row small" style={{ gap: 4 }} title="Player characters a player rolled on their phone are never rolled again"><input type="checkbox" checked={pcs} onChange={(e) => setPcs(e.target.checked)} /> and PCs</label>
      {said && <span className="small muted" role="status">{said}</span>}
      <ErrorBox error={act.error} />
    </span>
  );
}

/** The add form's Roll button: fills the Initiative field and keeps the roll to save with the new combatant. */
export function useAddFormRoll() {
  const { w } = useWorld();
  const rules = useInitRules();
  const [rolled, setRolled] = useState<InitRoll | null>(null);
  const [crit, setCrit] = useState<Crit | null>(null);
  const reset = () => { setRolled(null); setCrit(null); };
  const roll = async (who: { name?: string; accountId?: string }) => {
    const r: InitRoll = await w.call('POST', '/initiative/roll', who);
    setRolled(r);
    setCrit(null);
    return r;
  };
  /** After the combatant is added: keep the roll (when the field still shows it) and the crit. */
  const save = async (cid: string, field: string) => {
    const body: Record<string, unknown> = {};
    if (rolled && field === String(rolled.total)) Object.assign(body, { d20: rolled.d20, mod: rolled.mod });
    if (crit) body.crit = crit;
    if (Object.keys(body).length) await w.call('PUT', `/initiative/${cid}`, body);
  };
  return { rules, rolled, crit, setCrit, roll, save, reset };
}

/** The player's own initiative: Roll once from the phone, then the result and any crit the GM confirmed. */
export function MyInitiative({ compact = false }: { compact?: boolean }) {
  const { w, info } = useWorld();
  const act = useAction();
  const mine = useLoad<{ combatant: any; canRoll: boolean; mod?: number | null }>(() => w.call('GET', '/initiative/mine'), [w], ['combat']);
  if (info.role !== 'player' || !mine.data?.combatant) return null;
  const c = mine.data.combatant;
  return (
    <section className={compact ? 'init-mine' : 'card init-mine'} aria-label="Your initiative" data-testid="my-initiative">
      <div className="row between">
        <span><b>Initiative</b>{c.name ? <span className="muted small"> · {c.name}</span> : null}</span>
        {mine.data.canRoll ? (
          <DiceRoll die={20} label="initiative" bonus={mine.data.mod ?? 0} editBonus bonusLabel="Bonus" busy={act.busy} testid="my-roll"
            onRoll={(x) => void act.run(async () => { const r = await w.call<InitRoll>('POST', '/initiative/mine/roll', { ...('rolls' in x ? { d20: x.rolls[0] } : {}), ...(x.bonus !== undefined && x.bonus !== (mine.data?.mod ?? 0) ? { bonus: x.bonus } : {}) }); if (!('rolls' in x)) showD20(r.d20, r.mod, 'Initiative'); await mine.reload(); })} />
        ) : (
          <span className="row" style={{ gap: 8 }}>
            <InitChip value={c.initiative} crit={c.crit} big />
            {c.text && <span className="small muted" data-testid="my-roll-text">{c.text}</span>}
          </span>
        )}
      </div>
      {c.crit && <span className="small">{c.crit === 'high' ? 'Natural 20: a critical success.' : 'Natural 1: a critical fail.'}</span>}
      {!mine.data.canRoll && !c.text && <span className="tiny faint">The GM set your initiative.</span>}
      <ErrorBox error={act.error} />
    </section>
  );
}
