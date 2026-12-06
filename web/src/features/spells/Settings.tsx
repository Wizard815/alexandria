// World settings → Spells & mana: the Codex for players, mana instead of
// spell slots (pool, costs, rests, limits) and spell crafting.
import { useState } from 'react';
import { ErrorBox, Field, Switch, useAction, useToast } from '../../ui/index.tsx';
import { useWorld } from '../../lib/world.tsx';
import { levelText } from './shared.tsx';

/** The official books beyond the SRD (facts only: name, level, school, classes); a world may turn each off. */
const BOOKS: [string, string][] = [['PHB', "Player's Handbook (2014)"], ['PHB24', "Player's Handbook (2024)"], ['XGE', "Xanathar's Guide to Everything"], ['TCE', "Tasha's Cauldron of Everything"], ['FTD', "Fizban's Treasury of Dragons"], ['EGW', "Explorer's Guide to Wildemount"], ['SCC', 'Strixhaven: A Curriculum of Chaos'], ['AI', 'Acquisitions Incorporated'], ['AAG', 'Spelljammer: Adventures in Space'], ['BMT', 'The Book of Many Things']];
const REST: [string, string][] = [['none', 'Nothing'], ['quarter', 'A quarter'], ['half', 'Half'], ['full', 'All of it']];

export default function SpellSettings() {
  const { w, info, isGM, reloadInfo } = useWorld();
  const s: any = info.settings;
  const act = useAction();
  const { toast, toastNode } = useToast();
  const [costs, setCosts] = useState<string[]>(() => (s.spellManaCosts ?? [0, 2, 3, 5, 6, 7, 9, 11, 13, 15]).map(String));
  const pool0 = s.spellManaPool ?? { mode: 'formula', formula: 'level * 4 + mod', table: [] };
  const [pool, setPool] = useState<any>(() => ({ ...pool0, table: (pool0.table ?? []).join(', ') }));
  const max0 = s.spellManaMaxLevel ?? { on: false, table: [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 9, 9] };
  const [maxTable, setMaxTable] = useState<string>(() => (max0.table ?? []).join(', '));
  const save = (patch: Record<string, unknown>) => act.run(async () => { await w.updateSettings(patch); await reloadInfo(); toast('Saved'); });
  const nums = (t: string) => t.split(/[\s,;]+/).filter(Boolean).map(Number);
  if (!isGM) return null;
  const sw = (key: string, label: string, help: string, def = false) => (
    <div className="row between" style={{ gap: 10 }}>
      <span className="stack tight"><span>{label}</span><span className="tiny muted">{help}</span></span>
      <Switch checked={s[key] ?? def} label={label} onChange={(v) => void save({ [key]: v })} />
    </div>
  );
  const rest = s.spellManaRest ?? { long: 'full', short: 'none' };
  const picks = { on: false, first: 2, perLevel: 1, cantrips: 2, cap: 'castable', from: 'any', mode: 'learn', headStart: 0.5, approval: 'auto', ...(s.spellPicks ?? {}) };
  const limit = { mode: 'int', fixed: 2, ...(s.spellStudyLimit ?? {}) };
  const sw2 = (label: string, help: string, checked: boolean, onChange: (v: boolean) => void) => (
    <div className="row between" style={{ gap: 10 }}>
      <span className="stack tight"><span>{label}</span><span className="tiny muted">{help}</span></span>
      <Switch checked={checked} label={label} onChange={onChange} />
    </div>
  );
  return (
    <div className="stack">
      <ErrorBox error={act.error} />
      <section className="card stack">
        <h3>Codex</h3>
        {sw('spellsPublicSrd', 'Players may read every SRD spell', 'Off: players read the spells they know and the ones you open one by one.')}
        {sw('spellPlayerStats', 'Players fill in their own spell sheet', 'Class, level and ability scores on their Codex page. Off: only you set them.', true)}
      </section>

      <section className="card stack">
        <h3>Spell books</h3>
        <p className="tiny muted">The SRD's 339 spells are always in. These books add their spells as facts only (name, level, school, classes); the description is in the book. Turn off the ones your table doesn't use.</p>
        {BOOKS.map(([code, name]) => (
          <div key={code} className="row between" style={{ gap: 10 }}>
            <span>{name}</span>
            <Switch checked={s.spellBooks?.[code] !== false} label={name} onChange={(v) => void save({ spellBooks: { ...(s.spellBooks ?? {}), [code]: v } })} />
          </div>
        ))}
      </section>

      <section className="card stack">
        <h3>Mana instead of spell slots</h3>
        {sw('spellMana', 'Use mana', 'Each character has a mana pool; casting a spell spends its cost.')}
        {s.spellMana && (
          <>
            <Field label="Cost per spell level" help="Cantrip, then levels 1 to 9. A spell can have its own cost in the Codex.">
              <div className="row" style={{ gap: 4 }}>
                {costs.map((c, i) => <input key={i} type="number" min={0} max={999} aria-label={`Mana cost, ${levelText(i)}`} value={c} onChange={(e) => setCosts(costs.map((x, j) => (j === i ? e.target.value : x)))} style={{ width: 56 }} />)}
              </div>
            </Field>
            <div className="row end"><button type="button" className="btn small" disabled={act.busy} onClick={() => void save({ spellManaCosts: costs.map(Number) })}>Save costs</button></div>
            <Field label="Pool size" help={pool.mode === 'formula' ? 'Names: level, mod (spellcasting modifier), int, wis, cha, str, dex, con, intMod … and min, max, floor, ceil.' : 'Twenty numbers: the pool at levels 1 to 20.'}>
              <div className="stack">
                <select value={pool.mode} onChange={(e) => setPool({ ...pool, mode: e.target.value })} aria-label="Pool from"><option value="formula">A formula</option><option value="table">A table by level</option></select>
                {pool.mode === 'formula'
                  ? <input value={pool.formula} onChange={(e) => setPool({ ...pool, formula: e.target.value })} aria-label="Pool formula" />
                  : <input value={pool.table} onChange={(e) => setPool({ ...pool, table: e.target.value })} aria-label="Pool table" />}
              </div>
            </Field>
            <div className="row end"><button type="button" className="btn small" disabled={act.busy} onClick={() => void save({ spellManaPool: { mode: pool.mode, formula: pool.formula, table: nums(pool.table).length === 20 ? nums(pool.table) : pool0.table } })}>Save pool</button></div>
            <div className="row" style={{ gap: 10 }}>
              <Field label="A long rest gives back"><select value={rest.long} onChange={(e) => void save({ spellManaRest: { ...rest, long: e.target.value } })}>{REST.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></Field>
              <Field label="A short rest gives back"><select value={rest.short} onChange={(e) => void save({ spellManaRest: { ...rest, short: e.target.value } })}>{REST.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></Field>
            </div>
            {sw('spellManaOverdraw', 'Allow casting with too little mana', 'Mana goes below zero; you decide what that costs.')}
            <div className="row between" style={{ gap: 10 }}>
              <span className="stack tight"><span>Limit the spell level mana can cast</span><span className="tiny muted">By character level, 1 to 20.</span></span>
              <Switch checked={!!max0.on} label="Limit the spell level mana can cast" onChange={(v) => void save({ spellManaMaxLevel: { on: v, table: nums(maxTable).length === 20 ? nums(maxTable) : max0.table } })} />
            </div>
            {max0.on && (
              <div className="row" style={{ gap: 6 }}>
                <input value={maxTable} onChange={(e) => setMaxTable(e.target.value)} aria-label="Highest spell level by character level" style={{ flex: 1 }} />
                <button type="button" className="btn small" disabled={act.busy || nums(maxTable).length !== 20} onClick={() => void save({ spellManaMaxLevel: { on: true, table: nums(maxTable) } })}>Save limits</button>
              </div>
            )}
          </>
        )}
      </section>

      <section className="card stack">
        <h3>Spell crafting</h3>
        {sw('spellCrafting', 'Learn spells by combining known ones', 'Players see the recipes you make visible, what they can learn now and what each still needs.')}
        {s.spellCrafting && (
          <div className="row" style={{ gap: 10 }}>
            <Field label="Learning a spell"><select value={s.spellCraftApproval ?? 'gm'} onChange={(e) => void save({ spellCraftApproval: e.target.value })}><option value="gm">Waits for my approval</option><option value="auto">Happens at once</option></select></Field>
            <Field label="Recipes I hide"><select value={s.spellCraftHidden ?? 'mystery'} onChange={(e) => void save({ spellCraftHidden: e.target.value })}><option value="mystery">Show as ???</option><option value="hide">Do not show at all</option></select></Field>
          </div>
        )}
      </section>
      <section className="card stack" aria-label="Players gain spells">
        <h3>Players gain spells</h3>
        <p className="tiny muted">Give a player a free spell (learn instantly or start learning) from their card on Codex → Characters. Everything here is for this world only.</p>
        <Field label="Players' own changes to their spells" help="Imports (from their Character module, a pasted list or a handwritten page) and removing a spell. You can let one player edit freely on their card.">
          <select value={s.spellPlayerEdits ?? 'trial'} onChange={(e) => void save({ spellPlayerEdits: e.target.value })}>
            <option value="trial">Work at once; I review them (deny takes them back)</option>
            <option value="approve">Wait for my approval</option>
            <option value="free">Happen at once</option>
            <option value="off">Not allowed (I keep their spell lists)</option>
          </select>
        </Field>
        <Field label="Spells studied at once" help="How many spells a character may be studying at the same time.">
          <div className="row" style={{ gap: 6 }}>
            <select value={limit.mode} onChange={(e) => void save({ spellStudyLimit: { ...limit, mode: e.target.value } })}>
              <option value="int">Proficiency bonus + Intelligence modifier</option>
              <option value="casting">Proficiency bonus + spellcasting modifier</option>
              <option value="fixed">A set number</option>
              <option value="off">No limit</option>
            </select>
            {limit.mode === 'fixed' && <input type="number" min={1} max={20} aria-label="Spells studied at once" defaultValue={limit.fixed} onBlur={(e) => void save({ spellStudyLimit: { ...limit, fixed: Number(e.target.value) || 1 } })} style={{ width: 70 }} />}
          </div>
        </Field>
        {sw2('Spell picks by level', 'Free picks as characters level up, like the usual 5e spells known. Off by default: in the Codex players mostly learn.', picks.on, (v) => void save({ spellPicks: { ...picks, on: v } }))}
        {picks.on && (
          <>
            <div className="row" style={{ gap: 10 }}>
              <Field label="At level 1"><input type="number" min={0} max={50} defaultValue={picks.first} onBlur={(e) => void save({ spellPicks: { ...picks, first: Number(e.target.value) || 0 } })} style={{ width: 70 }} /></Field>
              <Field label="Each level after"><input type="number" min={0} max={50} defaultValue={picks.perLevel} onBlur={(e) => void save({ spellPicks: { ...picks, perLevel: Number(e.target.value) || 0 } })} style={{ width: 70 }} /></Field>
              <Field label="Cantrips"><input type="number" min={0} max={50} defaultValue={picks.cantrips} onBlur={(e) => void save({ spellPicks: { ...picks, cantrips: Number(e.target.value) || 0 } })} style={{ width: 70 }} /></Field>
            </div>
            <div className="row" style={{ gap: 10 }}>
              <Field label="Up to"><select value={String(picks.cap)} onChange={(e) => void save({ spellPicks: { ...picks, cap: e.target.value === 'castable' ? 'castable' : Number(e.target.value) } })}><option value="castable">What they can cast</option>{Array.from({ length: 10 }, (_, i) => <option key={i} value={i}>{levelText(i)}</option>)}</select></Field>
              <Field label="From"><select value={picks.from} onChange={(e) => void save({ spellPicks: { ...picks, from: e.target.value } })}><option value="any">Any spell</option><option value="tree">What is open on their tree</option></select></Field>
              <Field label="A pick"><select value={picks.mode} onChange={(e) => void save({ spellPicks: { ...picks, mode: e.target.value } })}><option value="learn">Is learned at once</option><option value="study" disabled={!s.spellRulesOn}>Starts a study, part done</option></select></Field>
              {picks.mode === 'study' && <Field label="Already done"><select value={String(picks.headStart)} onChange={(e) => void save({ spellPicks: { ...picks, headStart: Number(e.target.value) } })}>{[0.25, 0.5, 0.75].map((x) => <option key={x} value={x}>{x * 100}%</option>)}</select></Field>}
              <Field label="Picks"><select value={picks.approval} onChange={(e) => void save({ spellPicks: { ...picks, approval: e.target.value } })}><option value="auto">Happen at once</option><option value="gm">Wait for my approval</option></select></Field>
            </div>
          </>
        )}
      </section>
      {toastNode}
    </div>
  );
}
