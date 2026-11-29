// Initiative rolls with a crit check, on the GM's Combat page and the
// player's phone. The server rolls (librarian/src/features/initiative); the
// house rule "Initiative crits" (mods/initiative-crits.alxmod.json) sets when
// the "Crit?" prompt shows and what a crit does.
import { useState } from 'react';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { ErrorBox, useAction } from '../../ui/index.tsx';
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

/** Crit success (20) / Crit fail (1) / No. `suggest` marks the button the die showed. */
export function CritPrompt({ suggest, effect, onPick, busy, who }: { suggest?: Crit | null; effect: CritEffect; onPick: (c: Crit | null) => void; busy?: boolean; who?: string }) {
  return (
    <div className="init-prompt" role="group" aria-label={`Crit on initiative${who ? ` for ${who}` : ''}?`} data-testid="crit-prompt">
      <span className="small"><b>Crit?</b>{suggest ? <span className="muted"> The die shows a natural {suggest === 'high' ? 20 : 1}.</span> : null}</span>
      <button type="button" className={`btn small${suggest === 'high' ? ' primary' : ''}`} disabled={busy} onClick={() => onPick('high')} title={EFFECT_NOTE[effect].high}>Crit success (20)</button>
      <button type="button" className={`btn small${suggest === 'low' ? ' danger' : ''}`} disabled={busy} onClick={() => onPick('low')} title={EFFECT_NOTE[effect].low}>Crit fail (1)</button>
      <button type="button" className="btn small ghost" disabled={busy} onClick={() => onPick(null)}>No</button>
    </div>
  );
}

/**
 * On a tracker row: Roll (d20), the roll's detail, the prompt when a natural 20 or 1 waits for the GM, and in manual
 * mode a Crit? switch to set one by hand. Changes come back over the live 'combat' event.
 */
export function RowInitiative({ x }: { x: any }) {
  const { w } = useWorld();
  const rules = useInitRules();
  const act = useAction();
  const [asking, setAsking] = useState(false);
  const text = rollText(x);
  const crit: Crit | null = x.init_crit ?? null;
  const put = (body: Record<string, unknown>) => act.run(async () => { await w.call('PUT', `/initiative/${x.id}`, body); setAsking(false); });
  const face: Crit | null = x.init_d20 === 20 ? 'high' : x.init_d20 === 1 ? 'low' : null;
  const prompt = (x.init_ask && rules.mode === 'natural') || asking;
  return (
    <div className="init-row">
      <button type="button" className="btn small" disabled={act.busy} aria-label={`Roll initiative for ${x.name}`} onClick={() => void act.run(() => w.call('POST', '/initiative/roll', { combatant: x.id }))}>
        <i className="fa-solid fa-dice-d20" aria-hidden="true" /> Roll
      </button>
      {text && <span className="small muted" data-testid="init-roll">{text}{x.init_by === 'player' ? ' · rolled by the player' : ''}</span>}
      {crit && <span className={`small init-note crit-${crit}`}>{crit === 'high' ? 'Crit success' : 'Crit fail'}: {EFFECT_NOTE[rules.effect][crit]}
        <button type="button" className="btn ghost small x" aria-label={`Clear the crit on ${x.name}`} onClick={() => void put({ crit: null })}>×</button></span>}
      {rules.mode === 'manual' && !crit && !asking && <label className="row small" style={{ gap: 4 }}><input type="checkbox" checked={false} onChange={() => setAsking(true)} /> Crit?</label>}
      {prompt && <CritPrompt who={x.name} suggest={face} effect={rules.effect} busy={act.busy} onPick={(c) => void put(c ? { crit: c } : (x.init_ask ? { dismiss: true } : { crit: null }))} />}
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
  const [asking, setAsking] = useState(false);
  const reset = () => { setRolled(null); setCrit(null); setAsking(false); };
  const roll = async (who: { name?: string; accountId?: string }) => {
    const r: InitRoll = await w.call('POST', '/initiative/roll', who);
    setRolled(r);
    setCrit(null);
    setAsking(r.ask);
    return r;
  };
  /** After the combatant is added: keep the roll (when the field still shows it) and the crit. */
  const save = async (cid: string, field: string) => {
    const body: Record<string, unknown> = {};
    if (rolled && field === String(rolled.total)) Object.assign(body, { d20: rolled.d20, mod: rolled.mod });
    if (crit) body.crit = crit;
    if (Object.keys(body).length) await w.call('PUT', `/initiative/${cid}`, body);
  };
  return { rules, rolled, crit, setCrit, asking, setAsking, roll, save, reset };
}

/** The player's own initiative: Roll once from the phone, then the result and any crit the GM confirmed. */
export function MyInitiative({ compact = false }: { compact?: boolean }) {
  const { w, info } = useWorld();
  const act = useAction();
  const mine = useLoad<{ combatant: any; canRoll: boolean }>(() => w.call('GET', '/initiative/mine'), [w], ['combat']);
  if (info.role !== 'player' || !mine.data?.combatant) return null;
  const c = mine.data.combatant;
  return (
    <section className={compact ? 'init-mine' : 'card init-mine'} aria-label="Your initiative" data-testid="my-initiative">
      <div className="row between">
        <span><b>Initiative</b>{c.name ? <span className="muted small"> · {c.name}</span> : null}</span>
        {mine.data.canRoll ? (
          <button type="button" className="btn primary init-big" disabled={act.busy} data-testid="my-roll" onClick={() => void act.run(async () => { await w.call('POST', '/initiative/mine/roll'); await mine.reload(); })}>
            <i className="fa-solid fa-dice-d20" aria-hidden="true" /> Roll initiative
          </button>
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
