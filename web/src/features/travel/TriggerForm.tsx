// The "When the party comes near" part of a point of interest: nothing, a story event, or a check (a save, a skill
// check, a group check, a passive score), for the whole party, one or some players at random, or players you pick;
// sent at once or after you press Run.
import { useWorld } from '../../lib/world.tsx';
import { hasFeature } from '../registry.ts';
import { Field } from '../../ui/index.tsx';
import type { Trigger } from './api.ts';

const SKILLS = ['Strength', 'Dexterity', 'Constitution', 'Intelligence', 'Wisdom', 'Charisma', 'Acrobatics', 'Athletics', 'Perception', 'Survival', 'Stealth', 'Investigation', 'Nature', 'Arcana', 'Insight', 'Persuasion'];

export function TriggerForm({ value, onChange }: { value: Trigger | null; onChange: (t: Trigger | null) => void }) {
  const { members } = useWorld();
  const players = members.filter((m) => m.role === 'player');
  const t = value;
  const set = (p: Partial<Trigger>) => onChange({ what: 'check', mode: 'auto', who: 'party', once: true, ...(t ?? {}), ...p } as Trigger);
  const check = t?.check ?? { kind: 'save' as const, skill: 'Dexterity', dc: 12, prompt: '' };
  const setCheck = (p: Partial<NonNullable<Trigger['check']>>) => set({ check: { ...check, ...p } });
  return (
    <fieldset className="stack tight travel-trigger" data-testid="poi-trigger-form">
      <legend className="small"><b>⚡ When the party comes near</b></legend>
      <div className="tabs" role="radiogroup" aria-label="When the party comes near">
        {([['', 'Nothing'], ['event', 'A story event'], ['check', 'A check']] as const).filter(([v]) => v !== 'event' || t?.what === 'event' || hasFeature('encounters')).map(([v, l]) => (
          <button key={v} type="button" role="radio" aria-checked={(t?.what ?? '') === v} className={`btn small${(t?.what ?? '') === v ? ' on' : ''}`}
            onClick={() => (v ? set({ what: v, ...(v === 'check' ? { check } : {}) }) : onChange(null))}>{l}</button>
        ))}
      </div>
      {t?.what === 'event' && <span className="tiny muted">Its story event if you pick one for it, or a random one that fits its place.{hasFeature('encounters') ? '' : ' The Encounters addon is off in this world, so nothing is sent.'}</span>}
      {t?.what === 'check' && (
        <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
          <select aria-label="Kind of check" value={check.kind} onChange={(e) => setCheck({ kind: e.target.value as any })}>
            <option value="save">Saving throw</option><option value="notice">Skill check</option><option value="group">Group check</option><option value="passive">Passive (no roll)</option>
          </select>
          <input list="travel-skills" aria-label="Ability or skill" style={{ width: 130 }} maxLength={40} value={check.skill} onChange={(e) => setCheck({ skill: e.target.value })} />
          <datalist id="travel-skills">{SKILLS.map((x) => <option key={x} value={x} />)}</datalist>
          <label className="row small" style={{ gap: 4 }}>DC <input type="number" aria-label="DC" style={{ width: 60 }} min={1} max={40} value={check.dc} onChange={(e) => setCheck({ dc: Number(e.target.value) || 10 })} /></label>
        </div>
      )}
      {t?.what === 'check' && <Field label="What they read (optional)"><input maxLength={500} value={check.prompt} onChange={(e) => setCheck({ prompt: e.target.value })} placeholder="The rope bridge sways under you…" /></Field>}
      {t && <>
        <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
          <select aria-label="Who" value={t.who} onChange={(e) => set({ who: e.target.value as Trigger['who'], ...(e.target.value === 'some' ? { count: t.count ?? 2 } : {}), ...(e.target.value === 'list' ? { ids: t.ids ?? [] } : {}) })}>
            <option value="party">The whole party</option><option value="one">One player at random</option><option value="some">Some players at random</option><option value="list">Players I pick</option>
          </select>
          {t.who === 'some' && <input type="number" aria-label="How many" style={{ width: 56 }} min={1} max={20} value={t.count ?? 2} onChange={(e) => set({ count: Number(e.target.value) || 1 })} />}
          <select aria-label="When" value={t.mode} onChange={(e) => set({ mode: e.target.value as Trigger['mode'] })}>
            <option value="auto">Right away</option><option value="ask">Ask me first</option>
          </select>
          <label className="row small" style={{ gap: 4 }}><input type="checkbox" checked={t.once} onChange={(e) => set({ once: e.target.checked })} /> Only the first time</label>
        </div>
        {t.who === 'list' && (
          <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
            {players.map((m) => (
              <label key={m.id} className="row small" style={{ gap: 4 }}>
                <input type="checkbox" checked={(t.ids ?? []).includes(m.id)} onChange={(e) => set({ ids: e.target.checked ? [...(t.ids ?? []), m.id] : (t.ids ?? []).filter((x) => x !== m.id) })} />
                {m.character_name || m.display_name}
              </label>
            ))}
          </div>
        )}
      </>}
    </fieldset>
  );
}
