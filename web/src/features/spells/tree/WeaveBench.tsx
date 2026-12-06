// Copied from Wizard815/DND-Spell-Tree src/tree/WeaveBench.tsx by scripts/sync-alexandria.sh: change it there.
// The Weaving bench: lay two spells the character knows side by side and
// weave. If they fit, the recipe of a new spell is found and it can be
// studied like any other (days, gold, the final check); if not, a hint says
// what is close. Reach higher makes a spell a level above the higher of the
// two; Branch sideways stays at its level, for a wider tree. Each pair weaves
// once each way; a long rest gives the weaves back.
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { ELEMENT_COLOR, SCHOOL_COLOR } from './treeCss.ts';
// Alexandria's shared roll prompt (the short-rest hit dice use it too): Roll here, or tap the face rolled at the table.
import { DiceRoll, type DiceSpend } from '../../../ui/DiceRoll.tsx';
import type { BenchState, TreeBackend, TreeSpell, WeaveOutcome, WeaveWay } from './types.ts';

export const WEAVE_CSS = `
.wb { display: grid; gap: 14px; grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr); }
@media (max-width: 820px) { .wb { grid-template-columns: minmax(0, 1fr); } }
@media (max-width: 520px) { .wb-ring { padding: 4px; font-size: 11px; } .wb-ring b { font-size: 12px; } .wb-ring small { font-size: 10px; } .wb-rings { gap: 2px; } }
.wb-bench { border: 1px solid var(--line); border-radius: 14px; padding: 14px; background: radial-gradient(120% 90% at 50% 35%, #2a2360, #15122f 72%); color: #efe8d6; display: flex; flex-direction: column; gap: 12px; }
.wb-rings { display: flex; align-items: center; gap: 6px; }
.wb-rings > .wb-ring { flex: 1 1 0; }
.wb-ring.third { border-style: dotted; opacity: .8; }
.wb-arc { display: flex; flex-direction: column; gap: 8px; align-items: center; text-align: center; font-size: 13px; color: #cfc8e6; padding: 10px; border: 1px solid #6a63a0; border-radius: 10px; background: #120f26; }
.wb-ring { aspect-ratio: 1; border-radius: 50%; border: 3px dashed #3a3470; display: grid; place-items: center; text-align: center; padding: 8px; font-size: 13px; background: #120f26; min-width: 0; }
.wb-ring b { display: block; font-size: 14px; line-height: 1.2; overflow-wrap: anywhere; }
.wb-ring small { display: block; color: #b9b1d6; font-size: 12px; }
.wb-ring.on { border-style: solid; border-color: var(--rc, #b9b1d6); background: color-mix(in srgb, var(--rc, #b9b1d6) 14%, #120f26); }
.wb-ring.won { border: 4px solid #f2c14e; box-shadow: 0 0 18px rgba(242,193,78,.45); }
.wb-plus { color: #b9b1d6; font-size: 20px; }
.wb-bench .st-btn:not(.primary) { color: #efe8d6; background: rgba(255,255,255,.06); border-color: #6a63a0; }
.wb-msg { text-align: center; color: #cfc8e6; margin: 0; min-height: 2.6em; }
.wb-msg b { color: #f2c14e; }
.wb-row { display: flex; gap: 8px; flex-wrap: wrap; justify-content: center; align-items: center; }
.wb-left { font-size: 13px; color: #cfc8e6; }
.wb-left b { color: #f2c14e; }
.wb-side { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.wb-side > .st-search { flex: none; height: auto; min-height: 40px; }
.wb-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.wb-chip { display: inline-flex; gap: 6px; align-items: center; border: 1px solid var(--line); background: var(--panel); color: var(--text); border-radius: 999px; padding: 5px 10px; font: inherit; font-size: 13px; cursor: pointer; min-height: 32px; }
.wb-chip i { width: 9px; height: 9px; border-radius: 50%; flex: none; }
.wb-chip[aria-pressed="true"] { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent) inset; }
.wb-lv { font-size: 12px; color: var(--muted); margin: 6px 0 2px; }
.wb-found { display: grid; gap: 8px; }
.wb-found > div { border-top: 1px solid var(--line); padding-top: 8px; display: flex; gap: 8px; justify-content: space-between; align-items: center; flex-wrap: wrap; }
.wb-found > div:first-child { border-top: 0; padding-top: 0; }
.wb-found small { color: var(--muted); display: block; }
.wb-cat { display: flex; gap: 8px; align-items: center; justify-content: center; flex-wrap: wrap; font-size: 13px; color: #cfc8e6; }
.wb-cat select { font: inherit; font-size: 14px; color: #efe8d6; background: #120f26; border: 1px solid #6a63a0; border-radius: 8px; padding: 6px 8px; max-width: 100%; }
.wb-cost { font-size: 13px; color: #cfc8e6; text-align: center; margin: 0; }
.wb-cost b { color: #f2c14e; }
.wb-cost.low b { color: #ff8a7a; }
.wb-tries { display: grid; gap: 6px; }
.wb-tries > div { border-top: 1px solid var(--line); padding-top: 6px; font-size: 13px; }
.wb-tries > div:first-child { border-top: 0; padding-top: 0; }
.wb-tries b.ok { color: #f2c14e; }
.wb-tries .miss { color: var(--muted); }
.wb-pick { border: 1px solid #f2c14e; border-radius: 12px; padding: 10px 12px; background: color-mix(in srgb, #f2c14e 8%, var(--panel)); display: grid; gap: 8px; }
.wb-pick h4 { margin: 0; }
.wb-pick select, .wb-pick input { font: inherit; font-size: 14px; padding: 6px 8px; border-radius: 8px; border: 1px solid var(--line); background: var(--panel); color: var(--text); max-width: 100%; }
.wb-way .st-btn { min-height: 40px; }
.wb-bench .wb-way .st-btn.primary { background: #f2c14e; color: #1b1533; border-color: #f2c14e; }
`;

const colorOf = (s: TreeSpell) => ELEMENT_COLOR[s.lines[0]] ?? SCHOOL_COLOR[s.school] ?? SCHOOL_COLOR.Others;
const levelName = (n: number) => (n === 0 ? 'Cantrips' : `Level ${n}`);

export default function WeaveBench({ backend, spells, onOpen, onChanged, reloadKey }: { backend: TreeBackend; spells: TreeSpell[]; onOpen: (spellId: string) => void; onChanged: () => void; reloadKey?: unknown }) {
  const [bench, setBench] = useState<BenchState | null>(null);
  const [way, setWay] = useState<WeaveWay>('up');
  const [pick, setPick] = useState<string[]>([]);
  const [q, setQ] = useState('');
  const [out, setOut] = useState<WeaveOutcome | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [cat, setCat] = useState('');
  useEffect(() => { backend.bench?.().then(setBench).catch((e) => setErr(String(e?.message ?? e))); }, [backend, reloadKey]);

  const known = useMemo(() => spells.filter((s) => s.status === 'known' || s.status === 'gift').sort((a, b) => a.level - b.level || a.name.localeCompare(b.name)), [spells]);
  const byId = useMemo(() => new Map(spells.map((s) => [s.id, s])), [spells]);
  const ql = q.trim().toLowerCase();
  const shown = known.filter((s) => !ql || s.name.toLowerCase().includes(ql));
  const levels = [...new Set(shown.map((s) => s.level))];
  const [a, b, c3] = pick.map((id) => byId.get(id));
  const won = out?.result ? byId.get(out.result.spellId) ?? null : null;
  // The third ring shows only when it matters: the two laid reach the mighty level, the last miss asked for a third,
  // a third is already laid, or the player opens it.
  const [third, setThird] = useState(false);
  const aimTop = a && b && bench ? Math.min(bench.cap, Math.max(a.level, b.level) + (way === 'side' && bench.sideways !== false ? 0 : Math.max(1, bench.step))) : 0;
  const thirdOn = !!bench?.mighty && (third || !!c3 || aimTop >= bench.mighty.from);

  const toggle = (id: string) => { setOut(null); setErr(''); setPick((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id].slice(thirdOn ? -3 : -2))); };
  // d20: the face their die showed at the table; null rolls it (on the server, with their Arcana bonus).
  const doWeave = async (d20: number | null = null, bonus: number | null = null) => {
    if (!a || !b || !backend.weave) return;
    setBusy(true); setErr('');
    try { const o = await backend.weave(a.id, b.id, cat || null, side ? 'side' : 'up', c3?.id ?? null, d20, bonus); setOut(o); if (o.wantsThird) setThird(true); setBench(o.bench); if (o.result && !o.again) onChanged(); } catch (e: any) { setErr(String(e?.message ?? e)); } finally { setBusy(false); }
  };
  const ring = (s: TreeSpell | undefined | null, label: string, cls = '') => (
    <div className={`wb-ring${s ? ' on' : ''} ${cls}`} style={s ? ({ '--rc': colorOf(s) } as CSSProperties) : undefined}>
      {s ? <div><b>{s.name}</b><small>{s.level ? `Level ${s.level}` : 'Cantrip'} · {s.school}</small>{s.lines[0] && <small style={{ color: colorOf(s) }}>{s.lines[0]}</small>}</div> : <span>{label}</span>}
    </div>
  );

  if (!backend.bench) return null;
  if (bench && !bench.on) return <p className="st-note">The Weaving bench is off in this world.</p>;
  const left = bench?.left;
  const side = way === 'side' && bench?.sideways !== false;
  // What this weave costs: the mana of a spell of the level it reaches (nothing when only open levels are in reach).
  const reach = a && b && bench ? Math.min(bench.cap, Math.max(a.level, b.level) + (side ? 0 : Math.max(1, bench.step))) : 0;
  const price = bench?.mana && reach > (bench.openLevel ?? 0) ? bench.costs?.[reach] ?? 0 : 0;
  const spend = bench?.cost && reach >= bench.cost.twoFrom ? Math.min(2, bench.perRest || 2) : 1;
  const highOnce = !!bench?.cost && reach >= bench.cost.oncePerDayFrom;
  const highDone = highOnce && (bench?.highUsed ?? 0) >= 1;
  const short = !!price && bench?.manaNow !== null && bench?.manaNow !== undefined && bench.manaNow < price;
  const items = bench?.items ?? [];
  // The day's Arcana roll comes first: the bench opens on it once a day (after a long rest), only when they come here.
  if (bench?.lore && !bench.lore.today && backend.dayArcana) {
    const lore = bench.lore;
    const take = async (r: DiceSpend) => {
      setBusy(true); setErr('');
      try { const o = await backend.dayArcana!({ d20: 'rolls' in r ? r.rolls[0] : null, bonus: r.bonus ?? null }); setBench(o.bench); } catch (e: any) { setErr(String(e?.message ?? e)); } finally { setBusy(false); }
    };
    return (
      <div className="wb">
        <style>{WEAVE_CSS}</style>
        <section className="wb-bench" aria-label="Today's Arcana roll">
          <h4 style={{ margin: 0, textAlign: 'center' }}>Before you weave today: an Arcana check</h4>
          <div className="wb-arc" role="group" aria-label="Arcana check">
            <span>One roll for the whole day (d20 {lore.bonus >= 0 ? '+' : '−'} {Math.abs(lore.bonus)}{lore.proficient ? ', proficient' : ''}). It reads what a missed weave tells you{bench.picks?.check ? ' and decides which spells come to mind for your level-up recipes' : ''}. A new roll after a long rest.</span>
            <DiceRoll die={20} label="Arcana" bonus={lore.bonus} editBonus bonusLabel="Arcana +" busy={busy} onRoll={take} testid="day-arcana" />
            <small>The bonus comes from your sheet. Change it for this roll if something helps (an item, Guidance); the log notes it.</small>
          </div>
          {err && <p className="st-err" role="alert">{err}</p>}
        </section>
      </div>
    );
  }
  return (
    <div className="wb">
      <style>{WEAVE_CSS}</style>
      <section className="wb-bench" aria-label="Weaving bench">
        <div className="wb-rings">
          {ring(a, 'Spell one')}<span className="wb-plus" aria-hidden="true">+</span>{ring(b, 'Spell two')}
          {thirdOn && <><span className="wb-plus" aria-hidden="true">+</span>{ring(c3, 'Third (mighty)', c3 ? '' : 'third')}</>}
          <span className="wb-plus" aria-hidden="true">=</span>
          {won ? ring(won, '', 'won') : <div className="wb-ring"><span>{out?.result ? out.result.name : '?'}</span></div>}
        </div>
        <p className="wb-msg" role="status">
          {err ? <span role="alert">{err}</span>
            : out?.result ? <><b>{out.result.name}</b>{out.again ? `: you wove these two ${side ? 'sideways' : 'upward'} before.` : ': you found its recipe. Study it to learn it.'}</>
            : out ? <>{out.hint}{out.lore ? <small style={{ display: 'block', marginTop: 4 }}>Arcana {out.lore.d20 !== null ? `d20 ${out.lore.d20} + ${out.lore.bonus} = ` : ''}{out.lore.total}{out.lore.own ? ' (your bonus)' : ''}{out.spent && out.spent > 1 ? ` · used ${out.spent} weaves` : ''}</small> : null}</>
            : pick.length < 2 ? 'Pick two spells you know.' : side ? `Ready to branch sideways: a new level ${reach} spell.` : `Ready to reach higher: up to level ${reach}.`}
        </p>
        {bench?.mighty && !thirdOn && <button type="button" className="st-btn small" style={{ alignSelf: 'center' }} onClick={() => setThird(true)}>Add a third spell</button>}
        {bench?.sideways !== false && (
          <div className="wb-row wb-way" role="group" aria-label="Which way to grow">
            <button type="button" className={`st-btn${!side ? ' primary' : ''}`} aria-pressed={!side} onClick={() => { setWay('up'); setOut(null); }}>Reach higher</button>
            <button type="button" className={`st-btn${side ? ' primary' : ''}`} aria-pressed={side} onClick={() => { setWay('side'); setOut(null); }}>Branch sideways</button>
          </div>
        )}
        {bench?.catalyst && (
          <label className="wb-cat">Catalyst
            <select value={cat} onChange={(e) => { setCat(e.target.value); setOut(null); }} aria-label="Catalyst: an item laid on the bench">
              <option value="">None</option>
              {items.map((it) => <option key={it.id} value={it.id}>{it.name}{it.qty > 1 ? ` ×${it.qty}` : ''}</option>)}
            </select>
            <span>{items.length ? 'kept, not used up' : 'carry an item (a diamond...) for spells with a costly component'}</span>
          </label>
        )}
        {pick.length >= 2 && spend > 1 && <p className="wb-cost">Toward level {reach} a weave takes <b>{spend} weaves</b>{highOnce ? ', and only one try that high a day' : ''}.</p>}
        {pick.length >= 2 && bench?.mana && <p className={`wb-cost${short ? ' low' : ''}`}>{price ? <>This weave reaches level {reach}: it costs <b>{price} mana</b>{bench.manaNow !== null && bench.manaNow !== undefined ? ` (you have ${bench.manaNow})` : ''}{short ? '. Weave after a long rest.' : ', even if it misses.'}</> : 'Nothing to reach above the open levels yet: no mana spent.'}</p>}
        <div className="wb-row">
          <button type="button" className="st-btn primary" disabled={busy || pick.length < 2 || left === 0 || short || (left !== null && left !== undefined && left < spend) || highDone} onClick={() => doWeave()}>Weave</button>
          {out?.result && <button type="button" className="st-btn" onClick={() => onOpen(out.result!.spellId)}>Study {out.result.name}</button>}
          {pick.length > 0 && <button type="button" className="st-btn" onClick={() => { setPick([]); setOut(null); setThird(false); }}>Clear</button>}
          {bench && <span className="wb-left">{left === null ? 'Weaves: no limit' : <>Weaves left today <b>{left}</b> of {bench.perRest}{bench.limit === 'int' ? ' (INT mod + 1)' : ''}, back on a long rest</>}</span>}
        </div>
        {bench?.lore?.today && <p className="wb-left" style={{ margin: 0, textAlign: 'center' }} data-testid="arcana-today">Today's Arcana roll: {bench.lore.today.d20 !== null ? `d20 ${bench.lore.today.d20} + ${bench.lore.today.bonus} = ` : ''}<b>{bench.lore.today.total}</b>. It reads every weave today and draws your level-up list; a new roll after a long rest.</p>}
        {bench && <p className="wb-left" style={{ margin: 0, textAlign: 'center' }}>Reach higher makes a spell up to {bench.step} level{bench.step === 1 ? '' : 's'} above the higher of the two, no higher than level {bench.cap}.{bench.sideways !== false ? ' Branch sideways stays at the higher one\'s level, for a wider tree. Each pair weaves once each way.' : ''}{bench.mighty ? ' Mighty spells need a third spell.' : ''}{bench.cost ? ` From level ${bench.cost.twoFrom} a weave takes 2 tries; from level ${bench.cost.oncePerDayFrom}, one try a day.` : ''}{bench.catalyst ? ' A spell with a gold-cost component (a diamond worth 300+ GP) wants that item as a catalyst.' : ''} {bench.openLevel > 0 ? `Cantrips and level ${bench.openLevel === 1 ? '1' : `1 to ${bench.openLevel}`} spells need no weave.` : 'Cantrips need no weave.'}</p>}
      </section>
      <div className="wb-side">
        <input className="st-search" type="search" placeholder={`Search your ${known.length} spells`} value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search your spells" />
        {!known.length && <p className="st-empty">No spells known yet. Learn a cantrip or a 1st-level spell first, then weave them.</p>}
        <div>
          {levels.map((l) => (
            <div key={l}>
              <div className="wb-lv">{levelName(l)}</div>
              <div className="wb-chips">
                {shown.filter((s) => s.level === l).map((s) => (
                  <button key={s.id} type="button" className="wb-chip" aria-pressed={pick.includes(s.id)} onClick={() => toggle(s.id)}>
                    <i style={{ background: colorOf(s) }} />{s.name}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
        {bench?.picks && bench.picks.left > 0 && backend.pick && <PickCard bench={bench} spells={spells} cat={cat} onTaken={(b, id) => { setBench(b); onChanged(); onOpen(id); }} onRolled={setBench} pick={backend.pick} pickRoll={backend.pickRoll} />}
        {bench && bench.found.length > 0 && (
          <section aria-label="Recipes you found">
            <h4 style={{ margin: '4px 0 6px' }}>Recipes you found</h4>
            <div className="wb-found">
              {[...bench.found].reverse().map((f) => (
                <div key={f.id}>
                  <span><b>{f.name}</b> <small>{f.pick ? f.a : <>{f.a} + {f.b}{f.c ? ` + ${f.c}` : ''}</>}{f.way === 'side' ? ' · sideways' : ''}{f.learned ? ' · learned' : ''}</small></span>
                  {!f.learned && <button type="button" className="st-btn small" onClick={() => onOpen(f.spellId)}>Study</button>}
                </div>
              ))}
            </div>
          </section>
        )}
        {bench && bench.found.filter((f) => !f.pick).length + bench.tried.length > 0 && (
          <details aria-label="Your attempts">
            <summary><b>Your attempts</b> ({bench.found.filter((f) => !f.pick).length + bench.tried.length})</summary>
            <div className="wb-tries" style={{ marginTop: 6 }}>
              {[...bench.found.filter((f) => !f.pick).map((f) => ({ ...f, ok: true as const, hint: '', arcana: null as number | null })), ...bench.tried.map((t) => ({ ...t, ok: false as const, name: '' }))]
                .sort((x, y) => String(y.at ?? '').localeCompare(String(x.at ?? '')))
                .map((x) => (
                  <div key={x.id}>
                    {x.a} + {x.b}{x.c ? ` + ${x.c}` : ''}{x.way === 'side' ? ' (sideways)' : ''}{x.catalyst ? `, with ${x.catalyst}` : ''}
                    {x.ok ? <> → <b className="ok">{x.name}</b></> : <div className="miss">✗ {x.hint}{x.arcana !== null && x.arcana !== undefined ? ` (Arcana ${x.arcana})` : ''}</div>}
                  </div>
                ))}
            </div>
          </details>
        )}
      </div>
    </div>
  );
}

/** A free recipe for a level gained: the player picks a spell, a school or theme (a random spell in it), or takes a random one, as the GM set. */
function PickCard({ bench, spells, cat, pick, pickRoll, onTaken, onRolled }: { bench: BenchState; spells: TreeSpell[]; cat: string; pick: NonNullable<TreeBackend['pick']>; pickRoll?: TreeBackend['pickRoll']; onTaken: (b: BenchState, spellId: string) => void; onRolled: (b: BenchState) => void }) {
  const p = bench.picks!;
  const [q, setQ] = useState('');
  const [tag, setTag] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  // What a pick may give, as the server says (connected to their spells, up to the cap, and after the roll only what came to mind).
  const offered = new Set(p.options ?? []);
  const open = p.options ? spells.filter((s) => offered.has(s.id)) : spells.filter((s) => s.status === 'dark' && s.level > bench.openLevel && s.level <= bench.cap);
  const chk = p.check ?? null;
  const today = bench.lore?.today ?? null;
  const roll = async (r: DiceSpend) => {
    if (!pickRoll) return;
    setBusy(true); setErr('');
    try { const o = await pickRoll({ d20: 'rolls' in r ? r.rolls[0] : null, bonus: r.bonus ?? null }); onRolled(o.bench); } catch (e: any) { setErr(String(e?.message ?? e)); } finally { setBusy(false); }
  };
  const tags = [...new Set([...open.map((s) => s.school), ...open.map((s) => s.lines[0]).filter((x): x is string => !!x)])].sort();
  const [chosen, setChosen] = useState<TreeSpell | null>(null);
  const [more, setMore] = useState(false);
  const ql = q.trim().toLowerCase();
  const hits = open.filter((s) => !ql || s.name.toLowerCase().includes(ql)).sort((x, y) => x.level - y.level || x.name.localeCompare(y.name));
  const shown = ql || more ? hits : hits.slice(0, 24);
  // A search that finds nothing to pick says why: they already know it, already have its recipe, or it is out of reach.
  const why = ql && !hits.length ? spells.filter((s) => s.name.toLowerCase().includes(ql)).slice(0, 3).map((s) =>
    `${s.name}: ${s.status === 'known' || s.status === 'gift' ? 'you know it' : s.status !== 'dark' && s.status !== 'hidden' ? 'you already have its recipe' : s.level > bench.cap ? `level ${s.level}, above what you can cast (${bench.cap})` : s.level <= bench.openLevel ? 'open already, no recipe needed' : 'not on offer'}`) : [];
  const take = async (o: { spellId?: string; tag?: string }) => {
    setBusy(true); setErr('');
    try { const r = await pick({ ...o, catalyst: cat || null }); setQ(''); setChosen(null); onTaken(r.bench, r.result.spellId); } catch (e: any) { setErr(String(e?.message ?? e)); } finally { setBusy(false); }
  };
  return (
    <section className="wb-pick" aria-label="Level-up recipes">
      <h4>Level-up recipe: {p.left} left to take</h4>
      <small className="st-sub">You earn one for each level gained ({p.earned} by level {p.level}). Taking one gives you that spell's recipe for free, as if you'd found it by weaving. Learning it is still a study. {p.from === 'near' ? 'Only spells sharing a school or theme with one you know' : 'Any spell'}{p.cap ? `, ${p.cap > bench.openLevel + 1 ? `levels ${bench.openLevel + 1} to ${p.cap}` : `level ${p.cap}`}` : ''}. A spell with a gold-cost component needs its catalyst on the bench.</small>
      {p.mode === 'pick' && chk && !chk.offer && (
        <div className="wb-arc" role="group" aria-label="Arcana check for the level-up list">
          <span>Your Arcana roll decides which spells come to mind. Under {chk.dcs[0]}: {chk.counts[0]} spells{chk.dcs.map((dc, i) => `, ${dc}+: ${chk.counts[i + 1]}`).join('')}, out of {chk.pool} you could take.</span>
          {today
            ? (pickRoll && <button type="button" className="st-btn primary" disabled={busy} onClick={() => roll({ count: 1 })} data-testid="pick-draw">Use today's Arcana roll ({today.total})</button>)
            : <>{pickRoll && <DiceRoll die={20} label="Arcana" bonus={chk.bonus} editBonus bonusLabel="Arcana +" busy={busy} onRoll={roll} testid="pick-roll" />}<small>This is today's Arcana roll for the whole bench: your weaves use it too.</small></>}
        </div>
      )}
      {p.mode === 'pick' && chk?.offer && <p className="wb-left" style={{ margin: 0 }}>Arcana {chk.offer.d20 !== null ? `d20 ${chk.offer.d20} + ${chk.offer.bonus} = ` : ''}{chk.offer.total}: {chk.offer.shown} spell{chk.offer.shown === 1 ? '' : 's'} came to mind. Pick one.{chk.offer.taken ? ' Your next weave draws a new list.' : ''}</p>}
      {p.mode === 'pick' && (!chk || chk.offer) && (<>
{open.length > 12 &&         <input type="search" placeholder={`Filter ${open.length} spells, ${bench.cap > bench.openLevel + 1 ? `levels ${bench.openLevel + 1} to ${bench.cap}` : `level ${bench.cap}`}`} value={q} onChange={(e) => { setQ(e.target.value); setChosen(null); }} aria-label="Filter the spells you can pick" />}
        {why.length > 0 && <p className="wb-left" role="status" style={{ margin: 0 }}>Not on this list: {why.join('; ')}.</p>}
        {chosen ? (
          <div className="wb-row" style={{ justifyContent: 'flex-start' }} role="group" aria-label="Confirm the pick">
            <span>Take the recipe of <b>{chosen.name}</b> (level {chosen.level}, {chosen.school})?</span>
            <button type="button" className="st-btn primary" disabled={busy} onClick={() => take({ spellId: chosen.id })}>Take it</button>
            <button type="button" className="st-btn" disabled={busy} onClick={() => setChosen(null)}>Back</button>
          </div>
        ) : (
          <div className="wb-chips" style={{ maxHeight: 240, overflowY: 'auto' }}>
            {shown.map((s) => <button key={s.id} type="button" className="wb-chip" disabled={busy} onClick={() => setChosen(s)}>{s.name} <small>L{s.level}</small></button>)}
            {!ql && !more && hits.length > shown.length && <button type="button" className="st-btn small" onClick={() => setMore(true)}>Show all {hits.length}</button>}
          </div>
        )}
      </>)}
      {p.mode === 'theme' && (
        <div className="wb-row" style={{ justifyContent: 'flex-start' }}>
          <select value={tag} onChange={(e) => setTag(e.target.value)} aria-label="School or theme"><option value="">Pick a school or theme</option>{tags.map((t) => <option key={t} value={t}>{t}</option>)}</select>
          <button type="button" className="st-btn primary" disabled={busy || !tag} onClick={() => take({ tag })}>Take a recipe</button>
        </div>
      )}
      {p.mode === 'random' && <button type="button" className="st-btn primary" disabled={busy} onClick={() => take({})}>Take a random recipe</button>}
      {err && <p className="st-err" role="alert">{err}</p>}
    </section>
  );
}
