// House rules on the web: the types the server sends, a hook that keeps the
// rules and counters live, the counter chips and the Reroll button the chat
// shows under a roll.
import { useState } from 'react';
import { useLoad, useWorld } from '../../lib/world.tsx';
import type { ChatActionMessage } from '../registry.ts';

export type OptionSpec =
  | { type: 'boolean'; default: boolean; label: string; help?: string }
  | { type: 'int'; default: number; min: number; max: number; label: string; help?: string }
  | { type: 'enum'; default: string; values: string[]; label: string; help?: string }
  | { type: 'string'; default: string; max: number; label: string; help?: string };

export interface HouseRule {
  id: string; name: string; summary: string; version: string; author: string; group: string | null;
  source: 'shipped' | 'imported'; feature: string | null; enabled: boolean;
  options: Record<string, unknown>; optionSpecs: Record<string, OptionSpec>;
  resources: { id: string; label: string; icon: string; private: boolean }[];
  actions: { id: string; label: string; by: 'gm' | 'owner' | 'player' | 'any'; resource: string; askReason: boolean; reroll: 'own' | 'anyPlayer' | 'gm' | null }[];
  commands: string[];
  sheet: { title: string; resources: string[] } | null;
  gmBand: { chips: string[]; actions: string[] } | null;
  table: { title: string; actions: string[] } | null;
  rules: { term: string; text: string }[];
  /** Roll buttons on the player's sheet. */
  rolls: SheetRoll[];
  widgets?: { id: string; title: string; place: 'own' | 'character' | 'table' }[];
  /** Made with the quick Homebrew form; `always`: every assistant keeps it in mind while it is on. */
  homebrew: boolean; always: boolean;
  /** Game Master only, homebrew rules: the quick form's fields, to edit it. */
  form?: HomebrewForm;
  /** Game Master only: the note only Minerva sees, and the words that bring the mod up. */
  note?: string; words?: string[];
  /** What it changes in Alexandria itself while it is on (switches), in words. */
  changes?: { id: string; label: string; value: string; says: string }[];
  /** Where it steps in on rolls and combat (hooks), in words. */
  hooks?: { id: string; on: string; says: string }[];
  /** Who it is for; for a player rule, whether this player turned it on (mine) or who did (GM: playersOn). */
  audience?: 'table' | 'gm' | 'player'; mine?: boolean; playersOn?: string[];
  presets?: Record<string, unknown>; missing?: string[]; waiting?: string[];
  kit: number;
  targets: { builtFor: Target[]; worksWith: Target[] };
  requires: Record<string, string>; conflicts: string[];
  /** GM only: why it cannot be turned on here, the Alexandria range, the mod API and what it touches. */
  needs?: string[]; alexandria?: string | null; api?: number; permissions?: string[];
  /** Kit 2 data system: the rule's own lists, record actions, prompts and views. */
  system: SystemView | null;
}
export type RollMode = 'normal' | 'advantage' | 'disadvantage';
export interface SheetRoll { id: string; label: string; kind: 'attack' | 'd20'; mode: RollMode; note: string; places: ('sheet' | 'home' | 'phone')[]; word: string }
export interface HomebrewForm { name: string; text: string; gm: string; words: string[]; roll: { label: string; kind: 'attack' | 'd20'; mode: RollMode; places: ('sheet' | 'home' | 'phone')[]; word: string } | null; settings?: Record<string, string> }
/** A switch in Alexandria a house rule can flip (GET /mods/switches). */
export interface RuleSwitch { id: string; label: string; values: { value: string; label: string }[]; setting: string; needs?: string; now: string | null }
export interface FieldSpec { type: 'text' | 'int' | 'bool' | 'enum' | 'ref'; label: string; optional: boolean; values?: string[]; ref?: string; min?: number; max?: number; default?: unknown }
export interface RecordKindView { id: string; label: string; plural: string; owned: boolean; title: string; fields: Record<string, FieldSpec> }
export interface RecordActionView { id: string; label: string; by: 'gm' | 'owner' | 'player' | 'any'; record: string; do: 'create' | 'set' | 'add' | 'remove'; ask: string[]; field: string | null; amount: number | string | null; where: Record<string, unknown> }
export interface PromptView { id: string; button: string; title: string; text: string; choices: { label: string; action?: string; skip?: boolean }[] }
export interface ViewSpec { id: string; title: string; record: string; place: 'gm' | 'sheet' | 'player'; columns: string[]; where: Record<string, unknown>; actions: string[]; groupByPlayer: boolean }
export interface SystemView { records: RecordKindView[]; recordActions: RecordActionView[]; prompts: PromptView[]; views: ViewSpec[] }
export interface Rec { id: string; kind: string; player: string | null; createdAt: string; updatedAt: string; removed: boolean; [field: string]: unknown }
export interface Target { id: string; label: string; ok: boolean }
export interface Counter { id: string; label: string; icon: string; value: number; max: number | null; private: boolean }
export interface PlayerCounters { accountId: string; name: string; mods: Record<string, Counter[]> }
export interface LogLine { id: string; modId: string; accountId: string; resource: string; before: number; after: number; action: string; by: string | null; note: string; at: string }

export const GROUP_LABEL: Record<string, string> = { magic: 'How magic works' };

/** `playersOnly`: for parts only players see. They sit on every GM page too, where the whole list (300 KB) would load for nothing. */
export function useHouseRules({ playersOnly = false } = {}) {
  const { w, isGM } = useWorld();
  const skip = playersOnly && isGM;
  const rules = useLoad(() => (skip ? Promise.resolve({ mods: [] }) : w.call<{ mods: HouseRule[] }>('GET', '/mods')), [w, skip], ['mods']);
  const counts = useLoad(() => (skip ? Promise.resolve({ players: [] }) : w.call<{ players: PlayerCounters[] }>('GET', '/mods/counters')), [w, skip], ['mods', 'mods-counts']);
  return { rules, counts, list: rules.data?.mods ?? [], players: counts.data?.players ?? [] };
}

export function Chip({ c }: { c: Counter }) {
  return (
    <span className="chip" title={c.label} aria-label={`${c.label}: ${c.value}${c.max !== null ? ` of ${c.max}` : ''}`}>
      <i className={`fa-solid ${c.icon}`} aria-hidden="true" /> {c.value}{c.max !== null ? `/${c.max}` : ''}
    </span>
  );
}

/** Under a chat roll: the rerolls I hold that fit this roll. */
export function RerollAction({ message, channel }: { message: ChatActionMessage; channel: 'table' | 'party' }) {
  const { w, me, isGM, members } = useWorld();
  const { list, players } = useHouseRules({ playersOnly: true });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (isGM || message.kind !== 'roll') return null;
  const mine = players.find((p) => p.accountId === me);
  if (!mine) return null;
  const authorRole = members.find((m) => m.id === message.authorId)?.role;
  const fits = (whose: string) => (whose === 'own' ? message.authorId === me : whose === 'anyPlayer' ? authorRole === 'player' : authorRole === 'gm');
  const options = list.flatMap((r) => r.actions
    .filter((a) => a.reroll && a.by !== 'gm' && fits(a.reroll))
    .map((a) => ({ r, a, have: mine.mods[r.id]?.find((c) => c.id === a.resource)?.value ?? 0 }))
    .filter((x) => x.have > 0));
  if (!options.length) return null;
  const use = async (modId: string, action: string) => {
    setBusy(true); setErr(null);
    try { await w.call('POST', `/mods/${modId}/act`, { action, rollId: message.id, channel }); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <>
      {options.map(({ r, a, have }) => (
        <button key={`${r.id}-${a.id}`} type="button" disabled={busy} title={`${r.resources.find((x) => x.id === a.resource)?.label} (${have} left)`} onClick={() => void use(r.id, a.id)}>
          <i className="fa-solid fa-rotate" aria-hidden="true" /> {a.label}
        </button>
      ))}
      {err && <span className="tiny" role="alert" style={{ color: 'var(--danger, #c33)' }}>{err}</span>}
    </>
  );
}
