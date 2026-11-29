// House rules: the Game Master's homebrew rules. Start with a name and the rule; then pick where it shows up (the
// House rules page and the assistants always; a roll button on the sheet's House rules module, a home page card, a
// chat word) with a live preview of what players see, and ask the assistant to suggest extras. A house rule is an
// ordinary house rule underneath, so it exports and shares like any other. See docs/MODS.md.
import { useEffect, useRef, useState } from 'react';
import { askAssistant } from '../agent/prefill.ts';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { Empty, ErrorBox, Switch, useAction, useToast } from '../../ui/index.tsx';
import { useHouseRules, type HomebrewForm, type HouseRule, type RollMode, type RuleSwitch, type SheetRoll } from './shared.tsx';

type Roll = NonNullable<HomebrewForm['roll']>;
interface Suggestions { source: 'model' | 'rules'; roll: (Roll & { why: string }) | null; gm: { text: string; why: string } | null; words: { list: string[]; why: string } | null; settings?: { id: string; value: string; why: string }[] | null }

/** The switches a house rule can flip, loaded once per page. */
function useSwitches(): RuleSwitch[] {
  const { w } = useWorld();
  const [list, setList] = useState<RuleSwitch[]>([]);
  useEffect(() => { let live = true; w.call<{ switches: RuleSwitch[] }>('GET', '/mods/switches').then((x) => { if (live) setList(x.switches); }).catch(() => {}); return () => { live = false; }; }, [w]);
  return list;
}
const valueLabel = (sw: RuleSwitch | undefined, v: string | null | undefined) => sw?.values.find((x) => x.value === v)?.label ?? v ?? '';

const MODES: [RollMode, string][] = [['disadvantage', 'at disadvantage'], ['advantage', 'with advantage'], ['normal', 'a plain d20']];
const EMPTY: HomebrewForm = { name: '', text: '', gm: '', words: [], roll: null, settings: {} };
const STARTERS: [string, string][] = [
  ['Bonus action strike', 'You can make one weapon attack with your bonus action, at disadvantage. You don\'t add your ability modifier to its damage.'],
  ['Quick potions', 'Drinking a potion yourself is a bonus action. Giving one to someone else is still an action.'],
  ['Climbing foes', 'You can climb onto a creature two sizes larger than you with an Athletics or Acrobatics check against its Athletics. While on it, you have advantage on attacks against it.'],
];
const diceText = (r: Roll | SheetRoll) => (r.mode === 'disadvantage' ? '2d20kl1' : r.mode === 'advantage' ? '2d20kh1' : '1d20');

/** Make a house rule: a name and the rule. It is on at once; its places, preview and extras are on its card in the list. */
export function NewMiniMod({ onMade }: { onMade?: (id: string) => void }) {
  const { w, isGM } = useWorld();
  const { rules } = useHouseRules();
  const act = useAction();
  const { toast, toastNode } = useToast();
  const [name, setName] = useState('');
  const [text, setText] = useState('');
  if (!isGM) return null;
  const create = () => act.run(async () => {
    const out = await w.call<HouseRule>('POST', '/mods/homebrew', { name, text });
    setName(''); setText('');
    await rules.reload();
    toast(`${out.name} is on. Next: a roll button and where it shows up.`);
    onMade?.(out.id);
  });
  return (
    <section className="card stack" aria-label="New house rule">
      <h3>New house rule</h3>
      <p className="tiny muted">The smallest mod: one change to the 5e rules at your table, written the way players should read it. It is on as soon as you save it. Then choose where it shows up, let the assistant suggest extras, or grow it into a full mod.</p>
      <div className="row tiny" style={{ gap: 6, flexWrap: 'wrap' }}>
        <span className="muted">Start from:</span>
        {STARTERS.map(([n, t]) => <button key={n} type="button" className="btn small" onClick={() => { setName(n); setText(t); }}>{n}</button>)}
      </div>
      <label className="stack tight"><span className="small">Name</span>
        <input className="input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="Bonus action strike" />
      </label>
      <label className="stack tight"><span className="small">The rule</span>
        <textarea className="input" rows={3} maxLength={4000} value={text} onChange={(e) => setText(e.target.value)} placeholder="You can make one weapon attack with your bonus action, at disadvantage." />
      </label>
      <div><button type="button" className="btn small primary" disabled={act.busy || !name.trim() || !text.trim()} onClick={() => void create()}>Save and turn on</button></div>
      <ErrorBox error={act.error} />
      {toastNode}
    </section>
  );
}

/** Where a mod shows up, worked out from its parts (the same list for a house rule and a full mod). */
export function showsIn(r: HouseRule): string[] {
  const out = ['Mods page'];
  out.push(r.always ? 'Assistants (always)' : 'Assistants (when it comes up)');
  if (r.sheet || r.rolls?.some((x) => x.places.includes('sheet')) || r.system?.views.some((v) => v.place === 'sheet')) out.push('Sheet');
  if (r.rolls?.some((x) => x.places.includes('home'))) out.push('Home page');
  if (r.rolls?.some((x) => x.places.includes('phone'))) out.push('Phone widget');
  if (Object.keys(r.form?.settings ?? {}).length) out.push('Alexandria settings');
  if (r.gmBand) out.push('GM bar');
  if (r.table) out.push('GM Table');
  if (r.system?.views.some((v) => v.place === 'gm') || r.system?.prompts.length) out.push('Its own GM tab');
  for (const c of r.commands) out.push(c.split(' ')[0]);
  for (const x of r.rolls ?? []) if (x.word) out.push(`/${x.word}`);
  for (const x of r.widgets ?? []) out.push(x.place === 'own' ? `Phone widget (${x.title})` : `Phone widget (${x.place} card)`);
  return [...new Set(out)];
}

/** A grown house rule: the Mod studio reads it and adds counters, records or prompts, keeping its id. */
const grow = (r: HouseRule) => askAssistant(`Grow my house rule "${r.name}" (mod id ${r.id}) into a full mod. Read it with house_rule_file and house_rule_guide, keep its id, its rule text and its roll button, and add what the rule needs (counters, records, prompts, chat words). Check it with house_rule_check, tell me what changes, and save it with house_rule_save once I agree.`);

export function MiniModCard({ r, open, onOpen, onDone, justMade }: { r: HouseRule; open: boolean; onOpen: () => void; onDone: (t: string) => void; justMade?: boolean }) {
  const { w } = useWorld();
  const act = useAction();
  const base: HomebrewForm = r.form ?? { ...EMPTY, name: r.name, text: r.rules[0]?.text ?? '' };
  const [f, setF] = useState<HomebrewForm>(base);
  const [ideas, setIdeas] = useState<Suggestions | null>(null);
  const switches = useSwitches();
  const set = (p: Partial<HomebrewForm>) => setF({ ...f, ...p });
  const setRoll = (p: Partial<Roll>) => set({ roll: { ...f.roll!, ...p } });
  const changed = JSON.stringify(f) !== JSON.stringify(base);
  const save = (next = f, msg = `${f.name} saved`) => act.run(async () => {
    await w.call('POST', '/mods/homebrew', { id: r.id, ...next, words: next.words.map((x) => x.trim()).filter(Boolean) });
    onDone(msg);
  });
  const suggest = () => act.run(async () => setIdeas(await w.call<Suggestions>('POST', `/mods/homebrew/${r.id}/suggest`)));
  const take = (p: Partial<HomebrewForm>, what: string) => { const next = { ...f, ...p }; setF(next); void save(next, `${what} added to ${f.name}`); };
  // Just made: bring it into view and ask for extras straight away (a rule about a roll gets "Add a roll button").
  const card = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!justMade) return;
    card.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    void suggest();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [justMade]);
  const toggle = (on: boolean) => act.run(async () => { await w.call('PUT', `/mods/${r.id}/enabled`, { on }); onDone(`${r.name} is ${on ? 'on' : 'off'}`); });
  const remove = () => act.run(async () => { if (!window.confirm(`Remove ${r.name} from this world?`)) return; await w.call('DELETE', `/mods/${r.id}`); onDone(`${r.name} removed`); });
  const places = f.roll?.places ?? [];
  const place = (p: 'sheet' | 'home' | 'phone', on: boolean) => setRoll({ places: on ? [...new Set([...places, p])] : places.filter((x) => x !== p) });
  const shows = showsIn(r);
  return (
    <section ref={card} className="card stack" aria-label={`House rule ${r.name}`}>
      <div className="row between" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn ghost small" aria-expanded={open} onClick={onOpen} style={{ padding: 0 }}>
          <strong>{r.name}</strong> <span className="chip teal tiny">House rule</span> <span className="tiny muted">v{r.version} · shows in {shows.join(', ')}</span>
        </button>
        <Switch checked={r.enabled} label={`${r.name} on`} onChange={(v) => { if (!act.busy) void toggle(v); }} />
      </div>
      {!open && <div className="small">{r.rules[0]?.text}</div>}
      {open && (
        <div className="mm-edit" style={{ display: 'grid', gap: 16, gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))' }}>
          <div className="stack tight">
            <label className="stack tight"><span className="small">Name</span><input className="input" value={f.name} maxLength={60} onChange={(e) => set({ name: e.target.value })} /></label>
            <label className="stack tight"><span className="small">The rule</span><textarea className="input" rows={3} maxLength={4000} value={f.text} onChange={(e) => set({ text: e.target.value })} /></label>
            <h4 style={{ margin: '8px 0 0' }}>Shows up in</h4>
            <ul className="stack tight small" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              <li><i className="fa-solid fa-check" aria-hidden="true" /> The players’ Mods page <span className="tiny muted">(always)</span></li>
              <li><i className="fa-solid fa-check" aria-hidden="true" /> Minerva, Squire and the Broker, on every question <span className="tiny muted">(always)</span></li>
            </ul>
            <label className="row small" style={{ gap: 8 }}>
              <Switch label="A roll button" checked={!!f.roll} onChange={(v) => set({ roll: v ? { label: 'Bonus action attack', kind: 'attack', mode: 'disadvantage', places: ['sheet'], word: '' } : null })} /> A roll button
            </label>
            {f.roll && (
              <div className="stack tight" style={{ paddingLeft: 12, borderLeft: '2px solid var(--line, #8883)' }}>
                <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'end' }}>
                  <label className="stack tight"><span className="tiny">Button</span><input className="input" value={f.roll.label} maxLength={40} onChange={(e) => setRoll({ label: e.target.value })} /></label>
                  <label className="stack tight"><span className="tiny">Roll</span>
                    <select className="input" value={f.roll.kind} onChange={(e) => setRoll({ kind: e.target.value as Roll['kind'] })}>
                      <option value="attack">A weapon attack</option><option value="d20">A check or save</option>
                    </select>
                  </label>
                  <label className="stack tight"><span className="tiny">Dice</span>
                    <select className="input" value={f.roll.mode} onChange={(e) => setRoll({ mode: e.target.value as RollMode })}>{MODES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
                  </label>
                </div>
                <label className="row small" style={{ gap: 8 }}><input type="checkbox" checked={places.includes('sheet')} onChange={(e) => place('sheet', e.target.checked)} /> On the player sheet (a House rules module)</label>
                <label className="row small" style={{ gap: 8 }}><input type="checkbox" checked={places.includes('home')} onChange={(e) => place('home', e.target.checked)} /> On the player’s home page</label>
                <label className="row small" style={{ gap: 8 }}><input type="checkbox" checked={places.includes('phone')} onChange={(e) => place('phone', e.target.checked)} /> On the phone’s home-screen widget</label>
                <label className="row small" style={{ gap: 8, flexWrap: 'wrap' }}>A chat word <span className="muted">/</span>
                  <input className="input" aria-label="Chat word" value={f.roll.word} maxLength={20} onChange={(e) => setRoll({ word: e.target.value.toLowerCase().replace(/[^a-z0-9]/g, '') })} placeholder="bastrike" style={{ width: 140 }} />
                </label>
              </div>
            )}
            <SwitchEditor f={f} switches={switches} onChange={(settings) => set({ settings })} />
            <details open={!!f.gm}>
              <summary className="small">A note only Minerva sees</summary>
              <input className="input" value={f.gm} maxLength={600} onChange={(e) => set({ gm: e.target.value })} placeholder="Only with a light weapon." style={{ marginTop: 6 }} />
            </details>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <button type="button" className="btn small primary" disabled={act.busy || !changed || !f.name.trim() || !f.text.trim()} onClick={() => void save()}>Save changes</button>
              <button type="button" className="btn small" disabled={act.busy} onClick={() => void suggest()}><i className="fa-solid fa-wand-magic-sparkles" aria-hidden="true" /> Suggest extras</button>
              <button type="button" className="btn small" onClick={() => grow(r)} title="The Mod studio adds counters, lists or prompts">Grow into a full mod</button>
              <button type="button" className="btn small" disabled={act.busy} onClick={() => void remove()}>Remove</button>
            </div>
            <ErrorBox error={act.error} />
            {ideas && <Ideas s={ideas} f={f} switches={switches} onTake={(p, what) => { take(p, what); setIdeas({ ...ideas, ...(p.roll ? { roll: null } : {}), ...(p.gm ? { gm: null } : {}), ...(p.words ? { words: null } : {}), ...(p.settings ? { settings: (ideas.settings ?? []).filter((x) => p.settings![x.id] !== x.value) } : {}) }); }} />}
          </div>
          <Preview f={f} switches={switches} />
        </div>
      )}
    </section>
  );
}

/** The switches this rule flips in Alexandria: each picked one with its value, and a list to add another. */
function SwitchEditor({ f, switches, onChange }: { f: HomebrewForm; switches: RuleSwitch[]; onChange: (s: Record<string, string>) => void }) {
  const cur = f.settings ?? {};
  const free = switches.filter((x) => !(x.id in cur));
  return (
    <div className="stack tight" aria-label="Changes in Alexandria">
      <h4 style={{ margin: '8px 0 0' }}>Changes in Alexandria</h4>
      <p className="tiny muted" style={{ margin: 0 }}>When the rule changes something Alexandria already does, pick it here and Alexandria does it while the rule is on. Turning the rule off puts it back.</p>
      {Object.entries(cur).map(([id, v]) => { const sw = switches.find((y) => y.id === id); return (
        <div key={id} className="row small" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <span>{sw?.label ?? id}</span>
          <select className="input" aria-label={sw?.label ?? id} value={v} onChange={(e) => onChange({ ...cur, [id]: e.target.value })} style={{ width: 'auto' }}>
            {(sw?.values ?? [{ value: v, label: v }]).map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
          </select>
          <button type="button" className="btn ghost small" aria-label={`Remove ${sw?.label ?? id}`} onClick={() => { const { [id]: _x, ...rest } = cur; onChange(rest); }}>×</button>
        </div>
      ); })}
      {free.length > 0 && (
        <select className="input small" aria-label="Add a change" value="" onChange={(e) => { const sw = switches.find((y) => y.id === e.target.value); if (sw) onChange({ ...cur, [sw.id]: sw.values.find((x) => x.value !== sw.now)?.value ?? sw.values[0].value }); }} style={{ width: 'auto' }}>
          <option value="">＋ Change a setting…</option>
          {free.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
        </select>
      )}
    </div>
  );
}

export function Ideas({ s, f, onTake, switches = [] }: { s: Suggestions; f: HomebrewForm; onTake: (p: Partial<HomebrewForm>, what: string) => void; switches?: RuleSwitch[] }) {
  const sets = (s.settings ?? []).filter((x) => (f.settings ?? {})[x.id] !== x.value);
  const none = !(s.roll && !f.roll) && !s.gm && !s.words && !sets.length;
  return (
    <div className="card stack tight" aria-label="Suggested extras" style={{ background: 'var(--panel-2, transparent)' }}>
      <span className="tiny muted">{s.source === 'model' ? 'The assistant suggests' : 'Suggested from the rule’s words (no assistant model is set up)'}</span>
      {none && <span className="small">Nothing to add: the rule works as it is.</span>}
      {s.roll && !f.roll && (
        <div className="row between" style={{ gap: 8 }}>
          <span className="small grow"><strong>A “{s.roll.label}” button</strong> ({s.roll.kind === 'attack' ? 'weapon attack' : 'check or save'}, {s.roll.mode}). <span className="muted">{s.roll.why}</span></span>
          <button type="button" className="btn small" onClick={() => onTake({ roll: { label: s.roll!.label, kind: s.roll!.kind, mode: s.roll!.mode, places: ['sheet'], word: '' } }, 'A roll button')}>Add</button>
        </div>
      )}
      {sets.map((x) => { const sw = switches.find((y) => y.id === x.id); return (
        <div key={x.id} className="row between" style={{ gap: 8 }}>
          <span className="small grow"><strong>Changes in Alexandria: {sw?.label ?? x.id}: {valueLabel(sw, x.value)}</strong>{sw?.now ? <span className="muted"> (now: {valueLabel(sw, sw.now)})</span> : null}. <span className="muted">{x.why}</span></span>
          <button type="button" className="btn small" onClick={() => onTake({ settings: { ...(f.settings ?? {}), [x.id]: x.value } }, sw?.label ?? 'The change')}>Add</button>
        </div>
      ); })}
      {s.gm && (
        <div className="row between" style={{ gap: 8 }}>
          <span className="small grow"><strong>Note for Minerva:</strong> “{s.gm.text}” <span className="muted">{s.gm.why}</span></span>
          <button type="button" className="btn small" onClick={() => onTake({ gm: s.gm!.text }, 'The note')}>Add</button>
        </div>
      )}
      {s.words && (
        <div className="row between" style={{ gap: 8 }}>
          <span className="small grow"><strong>Words:</strong> {s.words.list.join(', ')} <span className="muted">{s.words.why}</span></span>
          <button type="button" className="btn small" onClick={() => onTake({ words: [...new Set([...f.words, ...s.words!.list])] }, 'The words')}>Add</button>
        </div>
      )}
    </div>
  );
}

/** What players see, live as the Game Master edits. */
export function Preview({ f, switches = [] }: { f: HomebrewForm; switches?: RuleSwitch[] }) {
  const r = f.roll;
  const sets = Object.entries(f.settings ?? {});
  return (
    <div className="stack tight" aria-label="Preview">
      <h4 style={{ margin: 0 }}>What players see</h4>
      <div className="tiny muted">Mods page</div>
      <div className="card stack tight">
        <strong>{f.name || 'Name'} <span className="chip teal tiny">House rule</span></strong>
        <div className="small">{f.text || 'The rule'}</div>
      </div>
      {r && (r.places.length > 0) && (
        <>
          <div className="tiny muted">{r.places.map((p) => (p === 'sheet' ? 'Sheet (House rules module)' : p === 'phone' ? 'Phone widget' : 'Home page')).join(' and ')}</div>
          <div className="card" style={{ display: 'flex', flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
            <span className="small grow"><strong>{r.label || 'Button'}</strong> <span className="tiny muted">{r.mode === 'normal' ? '' : r.mode}</span></span>
            {r.kind === 'attack' && <span className="input tiny" style={{ width: 'auto' }}>Longsword (+5)</span>}
            <span className="btn small primary" aria-hidden="true"><i className="fa-solid fa-dice-d20" /> Roll</span>
          </div>
        </>
      )}
      {r && (
        <>
          <div className="tiny muted">Table chat{r.word ? <> (also <code>/{r.word}{r.kind === 'attack' ? ' longsword' : ' 3'}</code>)</> : ''}</div>
          <div className="card small" style={{ display: 'block' }}><strong>Jessamine</strong> rolls <span style={{ fontFamily: 'monospace' }}>{diceText(r)}{r.kind === 'attack' ? '+5' : '+3'}</span> · {r.kind === 'attack' ? 'Longsword: ' : ''}{r.label || 'Button'}{r.mode === 'normal' ? '' : ` at ${r.mode}`} ({f.name || 'Name'})</div>
        </>
      )}
      {sets.length > 0 && (
        <>
          <div className="tiny muted">Alexandria does it for you, while the rule is on</div>
          <div className="card stack tight small">
            {sets.map(([id, v]) => { const sw = switches.find((y) => y.id === id); return <div key={id}><i className="fa-solid fa-gear" aria-hidden="true" /> {sw?.label ?? id}: <strong>{valueLabel(sw, v)}</strong>{sw?.needs === 'spellMana' ? <span className="tiny muted"> (while MANA or spell points are on)</span> : null}</div>; })}
          </div>
        </>
      )}
      <div className="tiny muted">The assistants are told</div>
      <div className="card tiny">Homebrew rule at this table: {f.name || 'Name'}: {f.text || 'The rule'}{f.gm ? <><br /><span className="muted">Minerva only: {f.gm}</span></> : null}</div>
    </div>
  );
}

/** The roll buttons of the house rules that are on, for one place: a card on the home page or the sheet's House rules module. */
export function MiniModRolls({ place, framed = true }: { place: 'sheet' | 'home'; framed?: boolean }) {
  const { w, isGM } = useWorld();
  const { list } = useHouseRules();
  const rolls = list.filter((r) => r.enabled && r.rolls?.length).flatMap((r) => r.rolls.filter((x) => (x.places ?? ['sheet']).includes(place)).map((x) => ({ r, x })));
  const attacks = useLoad(() => (rolls.length && !isGM ? w.call<{ attacks: { name: string; hit: number }[] }>('GET', '/mods/attacks') : Promise.resolve({ attacks: [] })), [w, rolls.length, isGM], ['sheet']);
  const act = useAction();
  const { toast, toastNode } = useToast();
  const [pick, setPick] = useState<Record<string, string>>({});
  const [bonus, setBonus] = useState<Record<string, string>>({});
  if (isGM || !rolls.length) return framed ? null : <p className="tiny muted">No house rule roll is on.</p>;
  const atk = attacks.data?.attacks ?? [];
  const roll = (modId: string, rollId: string, key: string, kind: string) => act.run(async () => {
    const p = pick[key] ?? (atk.length ? '0' : '');
    const body = kind === 'attack' && p !== '' && p !== 'typed' ? { attack: Number(p) } : { bonus: bonus[key] ? Number(bonus[key]) : 0 };
    const out = await w.call<{ total: number | null; expr: string }>('POST', `/mods/${modId}/rolls/${rollId}`, body);
    toast(`Rolled ${out.expr}: ${out.total ?? '?'} (posted in table chat)`);
  });
  const body = (
    <>
      {rolls.map(({ r, x }) => {
        const key = `${r.id}:${x.id}`;
        const p = pick[key] ?? (atk.length ? '0' : 'typed');
        const typed = x.kind !== 'attack' || !atk.length || p === 'typed';
        return (
          <div key={key} className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <span className="small grow" title={r.rules[0]?.text}><strong>{x.label}</strong> <span className="tiny muted">{x.mode === 'normal' ? '' : x.mode} · {r.name}{x.word ? ` · /${x.word}` : ''}</span></span>
            {x.kind === 'attack' && atk.length > 0 && (
              <select className="input" aria-label={`Weapon for ${x.label}`} value={p} onChange={(e) => setPick({ ...pick, [key]: e.target.value })} style={{ maxWidth: 180 }}>
                {atk.map((a, i) => <option key={i} value={String(i)}>{a.name} ({a.hit >= 0 ? '+' : ''}{a.hit})</option>)}
                <option value="typed">Type a bonus</option>
              </select>
            )}
            {typed && <input className="input" type="number" min={-30} max={30} aria-label={`Bonus for ${x.label}`} placeholder="+0" value={bonus[key] ?? ''} onChange={(e) => setBonus({ ...bonus, [key]: e.target.value })} style={{ width: 70 }} />}
            <button type="button" className="btn small primary" disabled={act.busy} onClick={() => void roll(r.id, x.id, key, x.kind)}><i className="fa-solid fa-dice-d20" aria-hidden="true" /> Roll</button>
          </div>
        );
      })}
      <ErrorBox error={act.error} />
      {toastNode}
    </>
  );
  return framed ? <section className="card stack" aria-label="House rule rolls"><div className="card-head"><h2>House rules</h2></div>{body}</section> : <div className="stack tight">{body}</div>;
}

/** The home page card. */
export const HomebrewRollsCard = () => <MiniModRolls place="home" />;

/**
 * A full mod's extras (this world's own mods): a roll button with its places and chat word, a note only Minerva
 * sees, and Suggest extras, like a house rule's. A built-in mod shows where it shows up and its preview only.
 */
export function ModExtras({ r, onDone }: { r: HouseRule; onDone: (t: string) => void }) {
  const { w } = useWorld();
  const act = useAction();
  const own = r.source === 'imported';
  const base0 = r.rolls?.find((x) => x.id === 'roll');
  const base: Roll | null = base0 ? { label: base0.label, kind: base0.kind, mode: base0.mode, places: base0.places, word: base0.word } : null;
  const [roll, setRoll0] = useState<Roll | null>(base);
  const [note, setNote] = useState(r.note ?? '');
  const [ideas, setIdeas] = useState<Suggestions | null>(null);
  const setRoll = (p: Partial<Roll>) => setRoll0({ ...roll!, ...p });
  const changed = JSON.stringify(roll) !== JSON.stringify(base) || note !== (r.note ?? '');
  const save = (body: Record<string, unknown>, msg: string) => act.run(async () => { await w.call('PUT', `/mods/${r.id}/extras`, body); onDone(msg); });
  const suggest = () => act.run(async () => setIdeas(await w.call<Suggestions>('POST', `/mods/${r.id}/suggest`)));
  const places = roll?.places ?? [];
  const place = (p: 'sheet' | 'home' | 'phone', on: boolean) => setRoll({ places: on ? [...new Set([...places, p])] : places.filter((x) => x !== p) });
  const form: HomebrewForm = { name: r.name, text: r.rules[0]?.text ?? r.summary, gm: note, words: r.words ?? [], roll };
  return (
    <div style={{ display: 'grid', gap: 16, gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))' }}>
      <div className="stack tight">
        <h4 style={{ margin: 0 }}>Shows up in</h4>
        <div className="row tiny" style={{ gap: 6, flexWrap: 'wrap' }}>{showsIn(r).map((x) => <span key={x} className="chip">{x}</span>)}</div>
        {!own && <p className="tiny muted">This mod comes with Alexandria. To add a roll button or a note, export it and add it back as your own copy with a new id, or ask the assistant for a copy under Make or add one.</p>}
        {own && (
          <>
            <label className="row small" style={{ gap: 8 }}>
              <Switch label="A roll button" checked={!!roll} onChange={(v) => setRoll0(v ? { label: r.name.slice(0, 30), kind: 'attack', mode: 'normal', places: ['sheet'], word: '' } : null)} /> A roll button
            </label>
            {roll && (
              <div className="stack tight" style={{ paddingLeft: 12, borderLeft: '2px solid var(--line, #8883)' }}>
                <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'end' }}>
                  <label className="stack tight"><span className="tiny">Button</span><input className="input" value={roll.label} maxLength={40} onChange={(e) => setRoll({ label: e.target.value })} /></label>
                  <label className="stack tight"><span className="tiny">Roll</span>
                    <select className="input" value={roll.kind} onChange={(e) => setRoll({ kind: e.target.value as Roll['kind'] })}><option value="attack">A weapon attack</option><option value="d20">A check or save</option></select>
                  </label>
                  <label className="stack tight"><span className="tiny">Dice</span>
                    <select className="input" value={roll.mode} onChange={(e) => setRoll({ mode: e.target.value as RollMode })}>{MODES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
                  </label>
                </div>
                <label className="row small" style={{ gap: 8 }}><input type="checkbox" checked={places.includes('sheet')} onChange={(e) => place('sheet', e.target.checked)} /> On the player sheet (a House rules module)</label>
                <label className="row small" style={{ gap: 8 }}><input type="checkbox" checked={places.includes('home')} onChange={(e) => place('home', e.target.checked)} /> On the player’s home page</label>
                <label className="row small" style={{ gap: 8 }}><input type="checkbox" checked={places.includes('phone')} onChange={(e) => place('phone', e.target.checked)} /> On the phone’s home-screen widget</label>
                <label className="row small" style={{ gap: 8, flexWrap: 'wrap' }}>A chat word <span className="muted">/</span>
                  <input className="input" aria-label="Chat word" value={roll.word} maxLength={20} onChange={(e) => setRoll({ word: e.target.value.toLowerCase().replace(/[^a-z0-9]/g, '') })} style={{ width: 140 }} />
                </label>
              </div>
            )}
            <label className="stack tight"><span className="small">A note only Minerva sees</span><input className="input" value={note} maxLength={1200} onChange={(e) => setNote(e.target.value)} /></label>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <button type="button" className="btn small primary" disabled={act.busy || !changed} onClick={() => void save({ roll, gm: note }, `${r.name} saved`)}>Save changes</button>
              <button type="button" className="btn small" disabled={act.busy} onClick={() => void suggest()}><i className="fa-solid fa-wand-magic-sparkles" aria-hidden="true" /> Suggest extras</button>
            </div>
            <ErrorBox error={act.error} />
            {ideas && <Ideas s={ideas} f={form} onTake={(p, what) => {
              const body: Record<string, unknown> = {};
              if (p.roll) { body.roll = p.roll; setRoll0(p.roll); }
              if (p.gm) { body.gm = p.gm; setNote(p.gm); }
              if (p.words) body.words = p.words;
              void save(body, `${what} added to ${r.name}`);
              setIdeas({ ...ideas, ...(p.roll ? { roll: null } : {}), ...(p.gm ? { gm: null } : {}), ...(p.words ? { words: null } : {}) });
            }} />}
          </>
        )}
      </div>
      <ModPreview r={r} form={form} />
    </div>
  );
}

/** What players see of any mod: its Mods page card, sheet card counters, roll button, chat words and the assistants. */
export function ModPreview({ r, form }: { r: HouseRule; form: HomebrewForm }) {
  return (
    <div className="stack tight" aria-label="Preview">
      <Preview f={form} />
      {r.sheet && (
        <>
          <div className="tiny muted">Sheet card</div>
          <div className="card row" style={{ display: 'flex', flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}><strong className="small">{r.sheet.title}</strong>{r.resources.filter((x) => r.sheet!.resources.includes(x.id)).map((x) => <span key={x.id} className="chip"><i className={`fa-solid ${x.icon}`} aria-hidden="true" /> 0 {x.label}</span>)}</div>
        </>
      )}
      {r.commands.length > 0 && <div className="tiny muted">Chat words: {r.commands.map((c) => <code key={c} style={{ marginRight: 6 }}>{c}</code>)}</div>}
      {!r.always && <div className="tiny muted">The assistants read it when a message names it{(r.words ?? []).length ? ` (${(r.words ?? []).slice(0, 5).join(', ')})` : ''}.</div>}
    </div>
  );
}
