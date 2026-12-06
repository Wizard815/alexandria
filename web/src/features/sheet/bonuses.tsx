// Skills and bonuses on the sheet: every d20 bonus (ability checks, saves, the 18 skills, initiative) and the passive
// scores, each with where its number comes from. Tap a row to see the parts. The GM adds bonuses from items, effects
// and conditions (or a plain edit) and marks proficiency; the player can mark proficiency where the GM lets them keep
// their own scores. The roll prompts start from these numbers (useSheetBonus). See librarian/src/features/sheet/bonuses.ts.
import { useEffect, useState } from 'react';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { ErrorBox, Loading, Modal, useAction } from '../../ui/index.tsx';
import { CONDITIONS } from './shared.tsx';
import { DiceRoll } from '../../ui/DiceRoll.tsx';
import { Term, plain, useTerms } from './terms.tsx';
import type { Match } from '../audio/keywords.tsx';

type Roll = 'adv' | 'dis' | 'fail' | null;
type Mark = 'none' | 'half' | 'prof' | 'expert';
interface Part { label: string; amount: number; roll: Roll; source: string; set?: boolean; note?: string; bonusId?: string; target?: string }
interface Line { key: string; label: string; group: 'ability' | 'save' | 'skill' | 'initiative'; ability: string; mark: Mark; markFrom: string; markWhy?: string; total: number | null; parts: Part[]; roll: Roll; notes: string[]; passive?: number | null; passiveParts?: Part[] }
type Src = 'item' | 'effect' | 'condition' | 'gm' | 'feat' | 'background' | 'species' | 'class' | 'other';
interface Bonus { id: string; target: string; amount: number; mode: 'add' | 'set'; roll: Roll; source: Src; label: string; itemId: string | null; condition: string | null; note: string; active: boolean; why?: string; until: null | 'short' | 'long' | 'time'; endsAt: number | null; endsLabel?: string; ref: string | null }
export interface BonusSheet { level: number | null; proficiency: number; abilities: Record<string, { score: number | null; mod: number | null }>; lines: Line[]; bonuses: Bonus[]; conditions: string[]; canMark: boolean; canBonus: boolean; canBuild?: boolean }

const AB = ['str', 'dex', 'con', 'int', 'wis', 'cha'];
const AB_NAME: Record<string, string> = { str: 'Strength', dex: 'Dexterity', con: 'Constitution', int: 'Intelligence', wis: 'Wisdom', cha: 'Charisma' };
const GROUPS: [string, string][] = [['all', 'Every d20 test'], ['checks', 'Every ability check'], ['saves', 'Every saving throw'], ['skills', 'Every skill'], ...AB.map((a): [string, string] => [`uses:${a}`, `Everything with ${AB_NAME[a]}`])];
const EVENTS = ['sheet', 'spells-char', 'settings', 'item', 'item-removed'];
const sign = (n: number | null | undefined) => (n === null || n === undefined ? '—' : n >= 0 ? `+${n}` : `−${Math.abs(n)}`);
const SRC_ICON: Record<string, string> = { feat: 'fa-star', background: 'fa-scroll', species: 'fa-dna', class: 'fa-shield', other: 'fa-puzzle-piece', item: 'fa-gem', effect: 'fa-wand-sparkles', condition: 'fa-person-falling', gm: 'fa-crown', rule: 'fa-book', stats: 'fa-shield-halved', ability: 'fa-dumbbell', proficiency: 'fa-graduation-cap' };
const ROLL_WORD: Record<string, string> = { adv: 'advantage', dis: 'disadvantage', fail: 'fails' };
const MARK_DOT: Record<Mark, string> = { none: '○', half: '◐', prof: '●', expert: '◉' };
const SRC_WORD: Record<string, string> = { item: 'item', effect: 'effect', condition: 'condition', gm: 'GM edit', feat: 'feat', background: 'background', species: 'species', class: 'class', other: 'third-party or homebrew', rule: 'condition rule' };
const BUILD_SRC: Src[] = ['feat', 'background', 'species', 'class', 'other'];
const lasts = (x: Bonus) => (x.until === 'short' ? 'until a rest' : x.until === 'long' ? 'until a long rest' : x.until === 'time' ? `until ${x.endsLabel ?? 'later'}` : '');
const MARK_WORD: Record<Mark, string> = { none: 'Not proficient', half: 'Half proficiency', prof: 'Proficient', expert: 'Expertise' };

function RollTag({ roll, why }: { roll: Roll; why?: string }) {
  if (!roll) return null;
  return <span className={`chip tiny ${roll === 'adv' ? 'green' : 'red'}`} title={why ? `${ROLL_WORD[roll]}: ${why}` : ROLL_WORD[roll]} data-testid={`roll-${roll}`}>{roll === 'adv' ? 'ADV' : roll === 'dis' ? 'DIS' : 'FAIL'}</span>;
}

/** The sheet's bonuses for one player, loaded once and kept fresh. */
export function useBonuses(account: string) {
  const { w } = useWorld();
  return useLoad<BonusSheet>(() => w.call('GET', `/sheet/${account}/bonuses`), [w, account], EVENTS);
}

/**
 * The bonus the sheet gives a check named like "Stealth", "Dexterity", "Wisdom save" or "initiative", for a roll prompt
 * to start from. Undefined while loading or when the sheet does not know it (the prompt then starts empty).
 */
export function useSheetBonus(name: string | null | undefined): { bonus: number | undefined; roll: Roll } {
  const { isGM } = useWorld();
  const b = useBonuses('me');
  if (!name || isGM || !b.data) return { bonus: undefined, roll: null };
  const l = lineFor(b.data.lines, name);
  return { bonus: l?.total ?? undefined, roll: l?.roll ?? null };
}
export function lineFor(lines: Line[], name: string): Line | undefined {
  const q = name.toLowerCase().replace(/saving throw/, 'save').replace(/\bcheck\b/, '').replace(/[^a-z: ]/g, ' ').replace(/\s+/g, ' ').trim();
  const paren = /\(([^)]+)\)/.exec(name);
  if (paren) { const inner = lineFor(lines, paren[1]); if (inner) return inner; }
  if (/^init(iative)?$/.test(q)) return lines.find((l) => l.key === 'initiative');
  const save = /\bsave\b/.test(q);
  const bare = q.replace(/\bsave\b/, '').trim();
  const ab = AB.find((a) => bare === a || bare === AB_NAME[a].toLowerCase());
  if (ab) return lines.find((l) => l.key === (save ? `save:${ab}` : ab));
  return lines.find((l) => l.group === 'skill' && (l.label.toLowerCase() === bare || l.key === bare.replace(/ /g, '-')));
}

const targetName = (t: string, lines: Line[]) => lines.find((l) => l.key === t)?.label ?? GROUPS.find(([k]) => k === t)?.[1] ?? (t.startsWith('passive:') ? `Passive ${lines.find((l) => l.key === t.slice(8))?.label ?? t.slice(8)}` : t);

export function SkillsMod({ account, own }: { account: string; own: boolean }) {
  const { w } = useWorld();
  const b = useBonuses(account);
  const act = useAction();
  const [open, setOpen] = useState<string | null>(null);
  const [form, setForm] = useState<Partial<Bonus> | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  // Names in play (bonuses, condition rules, the import's feats and items) to look up in the Compendium.
  const matched = useTerms(b.data ? [...b.data.bonuses.map((x) => x.label), ...b.data.lines.flatMap((l) => l.parts.filter((p) => !['ability', 'proficiency', 'stats'].includes(p.source)).map((p) => p.label))].filter(Boolean) : []);
  if (b.loading && !b.data) return <Loading />;
  if (!b.data) return <ErrorBox error={b.error} />;
  const s = b.data;
  const line = (k: string) => s.lines.find((l) => l.key === k)!;
  const mark = (key: string, m: Mark | null) => act.run(async () => { await w.call('POST', `/sheet/${account}/proficiency`, { key, mark: m }); await b.reload(); });
  const remove = (id: string) => act.run(async () => { await w.call('DELETE', `/sheet/${account}/bonuses/${id}`); setMenu(null); await b.reload(); });
  const passives = s.lines.filter((l) => ['perception', 'insight', 'investigation'].includes(l.key));
  const init = line('initiative');
  const unknown = s.lines.every((l) => l.total === null);
  // Everything in play right now that is not ability + proficiency: condition rules and the GM's bonuses.
  const rules = new Map<string, Part>();
  for (const l of s.lines) for (const p of l.parts) if (p.source === 'rule') rules.set(`${p.label}|${p.target}`, p);
  // From the import (feats, background, species, class, items on D&D Beyond): listed once each.
  const imported = new Map<string, Part>();
  for (const l of s.lines) for (const p of l.parts) if (p.note?.endsWith('from the import')) imported.set(`${p.label}|${p.target}`, p);
  // Why rolls have advantage or disadvantage, said up front (a phone shows only the tag on each row).
  const whyRoll = [...rules.values(), ...s.bonuses.filter((b) => b.active && b.roll).map((b): Part => ({ label: b.label || 'GM bonus', amount: b.amount, roll: b.roll, source: b.source, target: b.target })), ...[...imported.values()].filter((p) => p.roll)]
    .filter((p) => p.roll).map((p) => `${p.roll === 'adv' ? 'Advantage' : p.roll === 'dis' ? 'Disadvantage' : 'Fails'} on ${targetName(p.target ?? '', s.lines).toLowerCase()}: ${p.label}`);

  // Every name in play links to its Compendium card where the Compendium has it (a picked entry, else a match by name).
  const terms = new Map(matched);
  for (const b of s.bonuses) if (b.ref && b.label) terms.set(plain(b.label).toLowerCase(), { start: 0, end: 0, term: b.label, kind: '', source: 'compendium', id: b.ref } as Match);
  const named = (label: string) => <Term name={label} terms={terms} />;
  const row = (l: Line, short?: string) => (
    <button type="button" key={l.key} className={`sk-row${open === l.key ? ' on' : ''}${l.total === null ? ' unknown' : ''}${l.roll ? ` r-${l.roll}` : ''}`} aria-expanded={open === l.key} onClick={() => setOpen(open === l.key ? null : l.key)} data-testid={`sk-${l.key}`}>
      {l.group !== 'ability' && <span className={`sk-dot ${l.mark}`} title={`${MARK_WORD[l.mark]}${l.markWhy ? ` (${l.markWhy})` : ''}`} aria-label={MARK_WORD[l.mark]}>{MARK_DOT[l.mark]}</span>}
      <span className="sk-name">{short ?? l.label}{l.group === 'skill' && <span className="tiny faint"> {l.ability.toUpperCase()}</span>}</span>
      <RollTag roll={l.roll} why={l.parts.filter((p) => p.roll).map((p) => p.label).join(', ')} />
      {l.parts.some((p) => !['ability', 'proficiency', 'stats', 'rule'].includes(p.source)) && <i className="fa-solid fa-circle-info tiny faint" title="An item, effect, feat or edit changes this: tap to see" aria-hidden="true" />}
      <strong className="sk-total" data-testid={`sk-${l.key}-total`}>{sign(l.total)}</strong>
    </button>
  );
  const detail = (l: Line) => open === l.key && (
    <div className="sk-detail" data-testid={`sk-${l.key}-detail`}>
      <ul className="sk-parts">
        {l.parts.map((p, i) => (
          <li key={i}><i className={`fa-solid ${SRC_ICON[p.source] ?? 'fa-circle'} faint`} aria-hidden="true" /> {['ability', 'proficiency', 'stats'].includes(p.source) ? p.label : named(p.label)}{p.note ? <span className="tiny faint"> ({p.note})</span> : null}
            <span className="grow" />{p.roll && <RollTag roll={p.roll} />}<span className="sk-amt">{p.set ? `= ${sign(p.amount)}` : p.amount || !p.roll ? sign(p.amount) : ''}</span></li>
        ))}
        {!l.parts.length && <li className="tiny muted">Nothing on the sheet for this yet: set ability scores or import your character.</li>}
      </ul>
      {l.passive !== undefined && <div className="tiny muted">Passive {l.label}: <strong>{l.passive ?? '—'}</strong>{l.roll === 'adv' ? ' (advantage +5)' : l.roll === 'dis' ? ' (disadvantage −5)' : ''}</div>}
      {(s.canMark && l.group !== 'ability' || s.canBonus || s.canBuild) && (
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          {s.canMark && l.group !== 'ability' && (
            <label className="tiny row" style={{ gap: 4, alignItems: 'center' }}>Proficiency
              <select className="input" value={l.mark} disabled={act.busy} onChange={(e) => void mark(l.key, e.target.value as Mark)} data-testid={`sk-${l.key}-mark`}>
                {(['none', 'half', 'prof', 'expert'] as Mark[]).map((m) => <option key={m} value={m}>{MARK_WORD[m]}</option>)}
              </select>
              {l.markWhy && <span className="tiny faint">{l.markWhy}</span>}
              {l.markFrom === 'gm' && <button type="button" className="btn small ghost" title="Go back to what the import says" onClick={() => void mark(l.key, null)}>Reset</button>}
            </label>
          )}
          {(s.canBonus || s.canBuild) && <button type="button" className="btn small" onClick={() => setForm({ target: l.key, amount: 1, mode: 'add', roll: null, source: s.canBonus ? 'gm' : 'feat' })} data-testid={`sk-${l.key}-add`}>＋ Bonus</button>}
        </div>
      )}
    </div>
  );

  return (
    <div className="stack tight sk" data-testid="skills">
      <style>{SKILLS_CSS}</style>
      <ErrorBox error={act.error} />
      {unknown && <p className="tiny muted">No ability scores yet. {own ? 'Import your character or set your scores in the Codex, or type numbers on your Stats.' : 'They come with the import, the Codex or the Stats module.'}</p>}
      <div className="sk-top">
        <span className="chip" title="Proficiency bonus">Proficiency <strong>{sign(s.proficiency)}</strong>{s.level ? <span className="faint"> · level {s.level}</span> : null}</span>
        <button type="button" className={`chip${open === 'initiative' ? ' on' : ''}`} onClick={() => setOpen(open === 'initiative' ? null : 'initiative')} data-testid="sk-init-chip">Initiative <strong>{sign(init.total)}</strong>{init.roll && <> <RollTag roll={init.roll} /></>}</button>
        {passives.map((l) => <span key={l.key} className="chip" title={`Passive ${l.label}: 10 + your ${l.label}`} data-testid={`sk-passive-${l.key}`}>Passive {l.label} <strong>{l.passive ?? '—'}</strong></span>)}
      </div>
      {whyRoll.length > 0 && <div className="sk-why tiny" data-testid="sk-why">{whyRoll.map((t) => <span key={t}>{t}</span>)}</div>}
      {open === 'initiative' && detail(init)}
      <div className="sk-abil">
        {AB.map((a) => {
          const sc = s.abilities[a];
          const chk = line(a), sv = line(`save:${a}`);
          return (
            <div key={a} className="sk-ab" data-testid={`sk-ab-${a}`}>
              <span className="tiny faint">{AB_NAME[a]}</span>
              <span className="sk-score">{sc?.score ?? '—'}</span>
              {row(chk, 'Check')}
              {row(sv, 'Save')}
            </div>
          );
        })}
      </div>
      {AB.map((a) => detail(line(a)))}
      {AB.map((a) => detail(line(`save:${a}`)))}
      <div className="sk-skills">
        {s.lines.filter((l) => l.group === 'skill').map((l) => <div key={l.key} className="sk-cell">{row(l)}{detail(l)}</div>)}
      </div>
      {(s.bonuses.length > 0 || rules.size > 0 || s.canBonus || s.canBuild) && (
        <div className="stack tight">
          <div className="row between" style={{ alignItems: 'center' }}>
            <strong className="small">In play</strong>
            {(s.canBonus || s.canBuild) && <button type="button" className="btn small" onClick={() => setForm({ target: 'all', amount: 1, mode: 'add', roll: null, source: s.canBonus ? 'effect' : 'feat' })} data-testid="sk-add">＋ Bonus</button>}
          </div>
          {!s.bonuses.length && !rules.size && <span className="tiny muted">No items, effects or conditions change these rolls.</span>}
          {[...rules.values()].map((p) => (
            <div key={`${p.label}|${p.target}`} className="sk-fx" data-testid="sk-rule"><i className={`fa-solid ${SRC_ICON.condition}`} aria-hidden="true" /> <span className="grow">{named(p.label)}: {p.amount ? sign(p.amount) : ''} {p.roll ? ROLL_WORD[p.roll] : ''} on {targetName(p.target ?? '', s.lines).toLowerCase()}{p.note ? <span className="tiny faint"> ({p.note})</span> : null}</span><span className="tiny faint">condition rule</span></div>
          ))}
          {[...imported.values()].map((p) => (
            <div key={`imp|${p.label}|${p.target}`} className="sk-fx" data-testid="sk-imported"><i className={`fa-solid ${SRC_ICON[p.source] ?? 'fa-circle'}`} aria-hidden="true" />
              <span className="grow">{named(p.label)}: {p.amount ? sign(p.amount) : ''} {p.roll ? ROLL_WORD[p.roll] : ''} on {targetName(p.target ?? '', s.lines).toLowerCase()}</span><span className="tiny faint">{SRC_WORD[p.source] ?? p.source}, imported</span></div>
          ))}
          {s.bonuses.map((x) => (
            <div key={x.id} className={`sk-fx${x.active ? '' : ' off'}`} data-testid={`sk-bonus-${x.id}`}>
              <i className={`fa-solid ${SRC_ICON[x.source]}`} title={x.source} aria-hidden="true" />
              <span className="grow">{x.label ? named(x.label) : 'GM bonus'}: {x.mode === 'set' ? `set to ${sign(x.amount)}` : x.amount ? sign(x.amount) : ''} {x.roll ? ROLL_WORD[x.roll] : ''} on {targetName(x.target, s.lines).toLowerCase()}
                {x.note ? <span className="tiny faint"> ({x.note})</span> : null}{lasts(x) && <span className="tiny faint"> · {lasts(x)}</span>}{!x.active && <span className="tiny faint"> · not counting: {x.why}</span>}</span>
              <span className="tiny faint">{SRC_WORD[x.source]}</span>
              {(s.canBonus || (s.canBuild && BUILD_SRC.includes(x.source))) && <span style={{ position: 'relative' }}>
                <button type="button" className="btn small ghost" aria-label={`More for ${x.label || 'this bonus'}`} aria-expanded={menu === x.id} onClick={() => setMenu(menu === x.id ? null : x.id)} data-testid={`sk-bonus-${x.id}-more`}><i className="fa-solid fa-ellipsis-vertical" aria-hidden="true" /></button>
                {menu === x.id && <span className="sk-menu" role="menu">
                  <button type="button" role="menuitem" className="btn small ghost" onClick={() => { setMenu(null); setForm(x); }}>Edit</button>
                  <button type="button" role="menuitem" className="btn small ghost danger" onClick={() => void remove(x.id)} data-testid={`sk-bonus-${x.id}-remove`}>Remove</button>
                </span>}
              </span>}
            </div>
          ))}
        </div>
      )}
      {form && <BonusForm account={account} lines={s.lines} start={form} gm={s.canBonus} onClose={() => setForm(null)} onDone={() => { setForm(null); void b.reload(); }} />}
    </div>
  );
}

interface Hit { id: string; name: string; type: string; summary: string; sourceName: string; sourceType: string }
/** What the name field searches in the Compendium for each source. */
const LOOK: Partial<Record<Src, Record<string, string>>> = {
  feat: { kind: 'other', type: 'feat' }, background: { kind: 'other', type: 'background' }, species: { kind: 'other', type: 'species,trait' },
  class: { kind: 'class' }, effect: { kind: 'spell' }, condition: { kind: 'condition' }, other: {},
};
const PLACEHOLDER: Partial<Record<Src, string>> = { feat: 'Alert, Observant…', background: 'Sage, Criminal…', species: 'Elf, Darkvision, Lucky…', class: 'Jack of All Trades, Reliable Talent…', effect: 'Bless, Guidance…', condition: 'Poisoned…', other: 'Any homebrew or third-party option', item: 'The item name' };

function BonusForm({ account, lines, start, gm, onClose, onDone }: { account: string; lines: Line[]; start: Partial<Bonus>; gm: boolean; onClose: () => void; onDone: () => void }) {
  const { w } = useWorld();
  const act = useAction();
  const [f, setF] = useState({ target: start.target ?? 'all', amount: String(start.amount ?? 1), mode: start.mode ?? 'add', roll: start.roll ?? '', source: start.source ?? 'gm', label: start.label ?? '', itemId: start.itemId ?? '', condition: start.condition ?? '', note: start.note ?? '', until: start.until ?? '', dur: '1', unit: '60' });
  const [items, setItems] = useState<{ id: string; name: string }[]>([]);
  const [ref, setRef] = useState<string | null>(start.ref ?? null);
  const [hits, setHits] = useState<Hit[]>([]);
  const [picked, setPicked] = useState<Hit | null>(null);
  const look = LOOK[f.source];
  // The name field searches the Compendium for what this source is (feats, backgrounds, species, class features,
  // spells for an effect, conditions), homebrew and every turned-on book included.
  useEffect(() => {
    if (!look || picked?.name === f.label) { setHits([]); return; }
    const q = f.label.trim();
    let live = true; // an older answer (the A to Z list) must not land over a newer search
    const t = setTimeout(() => {
      void w.call<{ entries: Hit[] }>('GET', '/compendium', undefined, { q, limit: 8, ...look })
        .then((r) => { if (live) setHits((r?.entries ?? []).slice(0, 8)); }).catch(() => { if (live) setHits([]); });
    }, q ? 200 : 0);
    return () => { live = false; clearTimeout(t); };
  }, [w, f.label, f.source]); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = (h: Hit) => { setPicked(h); setRef(h.id); setHits([]); setF((x) => ({ ...x, label: h.name.slice(0, 60), ...(x.source === 'condition' ? { condition: h.name.slice(0, 40) } : {}) })); };
  useEffect(() => { void w.call<any>('GET', '/inventory', undefined, { owner: account === 'me' ? 'me' : account }).then((r) => setItems((r?.items ?? []).filter((x: any) => x.status !== 'pending'))).catch(() => setItems([])); }, [w, account]);
  const set = (k: keyof typeof f, v: string) => setF((x) => ({ ...x, [k]: v }));
  const save = () => act.run(async () => {
    const { dur, unit, ...rest } = f;
    const minutes = f.until === 'time' ? Math.max(1, Math.round(Number(dur || 0) * Number(unit))) : undefined;
    const body = { ...rest, ref: ref && picked?.name !== undefined && f.label !== picked.name ? null : ref, until: f.until || null, ...(minutes && !(start.until === 'time' && f.until === 'time' && dur === '1' && unit === '60' && start.id) ? { minutes } : {}), amount: Number(f.amount || 0), roll: f.roll || null, itemId: f.source === 'item' ? f.itemId : undefined, condition: f.source === 'condition' ? f.condition : undefined };
    if (start.id) await w.call('PATCH', `/sheet/${account}/bonuses/${start.id}`, body);
    else await w.call('POST', `/sheet/${account}/bonuses`, body);
    onDone();
  });
  return (
    <Modal title={start.id ? 'Change a bonus' : 'Add a bonus'} onClose={onClose}>
      <div className="stack" data-testid="sk-form">
        <label className="field"><span className="tiny">Changes</span>
          <select className="input" value={f.target} onChange={(e) => set('target', e.target.value)} data-testid="sk-form-target">
            <optgroup label="Groups">{GROUPS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</optgroup>
            <optgroup label="Checks">{lines.filter((l) => l.group === 'ability' || l.group === 'initiative').map((l) => <option key={l.key} value={l.key}>{l.label}</option>)}</optgroup>
            <optgroup label="Saves">{lines.filter((l) => l.group === 'save').map((l) => <option key={l.key} value={l.key}>{l.label}</option>)}</optgroup>
            <optgroup label="Skills">{lines.filter((l) => l.group === 'skill').map((l) => <option key={l.key} value={l.key}>{l.label}</option>)}</optgroup>
            <optgroup label="Passive only">{lines.filter((l) => l.group === 'skill').map((l) => <option key={l.key} value={`passive:${l.key}`}>Passive {l.label}</option>)}</optgroup>
          </select>
        </label>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <label className="field"><span className="tiny">Amount (− for a penalty)</span><input className="input" inputMode="numeric" style={{ width: 80 }} value={f.amount} onChange={(e) => set('amount', e.target.value.replace(/[^\d-]/g, '').slice(0, 3))} data-testid="sk-form-amount" /></label>
          <label className="field"><span className="tiny">How</span><select className="input" value={f.mode} onChange={(e) => set('mode', e.target.value)}><option value="add">Add to it</option><option value="set">Set it to this</option></select></label>
          <label className="field"><span className="tiny">Roll</span><select className="input" value={f.roll} onChange={(e) => set('roll', e.target.value)} data-testid="sk-form-roll"><option value="">Normal</option><option value="adv">Advantage</option><option value="dis">Disadvantage</option><option value="fail">Fails</option></select></label>
        </div>
        <label className="field"><span className="tiny">Comes from</span>
          <select className="input" value={f.source} onChange={(e) => set('source', e.target.value)} data-testid="sk-form-source">
            {gm && <><option value="gm">A GM edit</option><option value="item">An item they carry (counts while they have it)</option><option value="effect">An effect (a spell, a blessing)</option><option value="condition">A condition (counts while they have it)</option></>}
            <option value="feat">A feat</option><option value="background">Their background</option><option value="species">Their species</option><option value="class">Their class or subclass</option><option value="other">Third-party or homebrew</option>
          </select>
        </label>
        {f.source === 'item' && <label className="field"><span className="tiny">Item</span>
          <select className="input" value={f.itemId} onChange={(e) => set('itemId', e.target.value)} data-testid="sk-form-item"><option value="">Pick an item…</option>{items.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>}
        {f.source === 'condition' && <label className="field"><span className="tiny">Condition</span>
          <input className="input" list="sk-conds" value={f.condition} onChange={(e) => set('condition', e.target.value)} data-testid="sk-form-condition" /><datalist id="sk-conds">{CONDITIONS.map((c) => <option key={c} value={c} />)}</datalist></label>}
        <label className="field"><span className="tiny">{look ? 'Name (type to search the Compendium, homebrew included)' : 'Name (shown on the sheet)'}</span>
          <input className="input" value={f.label} maxLength={60} placeholder={PLACEHOLDER[f.source] ?? 'Bless, Guidance, Cursed…'} onChange={(e) => { set('label', e.target.value); if (picked && e.target.value !== picked.name) { setPicked(null); setRef(null); } }} data-testid="sk-form-label" /></label>
        {hits.length > 0 && (
          <div className="sk-hits" role="listbox" aria-label="From the Compendium" data-testid="sk-form-hits">
            {hits.map((h) => (
              <button key={h.id} type="button" role="option" aria-selected={false} className="sk-hit" onClick={() => pick(h)}>
                <strong>{h.name}</strong><span className="tiny faint">{[h.type, h.sourceName].filter(Boolean).join(' · ')}{h.sourceType === 'homebrew' || h.sourceType === 'mod' ? ' · homebrew' : ''}</span>
              </button>
            ))}
          </div>
        )}
        {picked && <div className="sk-picked tiny" data-testid="sk-form-picked"><i className="fa-solid fa-book-open" aria-hidden="true" /> <strong>{picked.name}</strong> <span className="faint">({picked.sourceName})</span>{picked.summary ? <> · {picked.summary.slice(0, 260)}{picked.summary.length > 260 ? '…' : ''}</> : null}<div className="faint">Set the amount and what it changes from this text; it links to its card on the sheet.</div></div>}
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label className="field"><span className="tiny">Lasts</span>
            <select className="input" value={f.until} onChange={(e) => set('until', e.target.value)} data-testid="sk-form-until">
              <option value="">Until removed</option><option value="short">Until the next short or long rest</option><option value="long">Until the next long rest</option><option value="time">For a time on the world clock</option>
            </select></label>
          {f.until === 'time' && <>
            <label className="field"><span className="tiny">How long</span><input className="input" inputMode="decimal" style={{ width: 70 }} value={f.dur} onChange={(e) => set('dur', e.target.value.replace(/[^\d.]/g, '').slice(0, 5))} data-testid="sk-form-dur" /></label>
            <label className="field"><span className="tiny">&nbsp;</span><select className="input" value={f.unit} onChange={(e) => set('unit', e.target.value)} data-testid="sk-form-unit"><option value="1">minutes</option><option value="60">hours</option><option value="1440">days</option></select></label>
          </>}
        </div>
        {start.until === 'time' && start.endsLabel && f.until === 'time' && <span className="tiny muted">Now ends {start.endsLabel}. Change how long to set a new end from now.</span>}
        <label className="field"><span className="tiny">Note (when it applies)</span><input className="input" value={f.note} maxLength={200} onChange={(e) => set('note', e.target.value)} /></label>
        <ErrorBox error={act.error} />
        <div className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button type="button" className="btn primary" disabled={act.busy} onClick={() => void save()} data-testid="sk-form-save">{start.id ? 'Save' : 'Add'}</button>
        </div>
      </div>
    </Modal>
  );
}

export const SKILLS_CSS = `
.sk-top { display: flex; flex-wrap: wrap; gap: 6px; }
.sk-top .chip strong { margin-left: 4px; }
.sk-top button.chip { cursor: pointer; border: 1px solid var(--line); background: none; color: var(--text); font: inherit; font-size: 12px; }
.sk-top button.chip.on { border-color: var(--accent); }
.sk-abil { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 6px; }
.sk-ab { display: flex; flex-direction: column; align-items: stretch; gap: 2px; padding: 6px; border: 1px solid var(--line); border-radius: 8px; text-align: center; min-width: 0; }
.sk-ab > .tiny { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sk-score { font-size: 20px; font-weight: 700; font-variant-numeric: tabular-nums; }
.sk-skills { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 2px 10px; }
.sk-row { display: flex; align-items: center; gap: 6px; width: 100%; min-height: 34px; padding: 3px 6px; border: 0; border-radius: 6px; background: none; color: var(--text); font: inherit; font-size: 14px; text-align: left; cursor: pointer; }
.sk-row:hover, .sk-row.on { background: var(--panel-2, rgba(255,255,255,.05)); }
.sk-row.unknown .sk-total { color: var(--faint); }
.sk-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sk-total { font-variant-numeric: tabular-nums; min-width: 30px; text-align: right; }
.sk-dot { width: 14px; color: var(--accent); font-size: 12px; }
.sk-dot.none { color: var(--faint); }
.sk-detail { padding: 6px 8px 8px; border-left: 2px solid var(--accent); margin: 2px 0 6px 6px; display: flex; flex-direction: column; gap: 6px; }
.sk-parts { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 3px; font-size: 13px; }
.sk-parts li { display: flex; align-items: center; gap: 6px; }
.sk-amt { font-variant-numeric: tabular-nums; min-width: 34px; text-align: right; }
.sk-fx { display: flex; align-items: center; gap: 8px; font-size: 13px; padding: 4px 6px; border: 1px solid var(--line); border-radius: 6px; }
.sk-fx.off { opacity: .55; }
.sk-why { display: flex; flex-direction: column; gap: 2px; padding: 4px 8px; border-left: 2px solid var(--danger); color: var(--muted, #aab); }
.sk-hits { display: flex; flex-direction: column; border: 1px solid var(--line); border-radius: 6px; max-height: 220px; overflow: auto; margin-top: -6px; }
.sk-hit { display: flex; justify-content: space-between; gap: 8px; padding: 6px 10px; border: 0; border-bottom: 1px solid var(--line); background: none; color: var(--text); font: inherit; text-align: left; cursor: pointer; }
.sk-hit:hover, .sk-hit:focus-visible { background: var(--panel-2, rgba(255,255,255,.05)); }
.sk-picked { padding: 6px 8px; border-left: 2px solid var(--accent); }
.sk-menu { position: absolute; right: 0; top: 100%; z-index: 20; display: flex; flex-direction: column; background: var(--panel-2, #232A37); border: 1px solid var(--line-strong); border-radius: 6px; padding: 4px; }
.sk-ab .sk-row { padding: 2px 4px; gap: 4px; font-size: 13px; min-height: 30px; }
.sk-ab .sk-row .fa-circle-info { display: none; }
@media (max-width: 560px) { .sk-abil { grid-template-columns: repeat(3, minmax(0, 1fr)); } .sk-ab .chip { display: none; } .sk-ab .r-dis .sk-total, .sk-ab .r-fail .sk-total { color: var(--danger); } .sk-ab .r-adv .sk-total { color: var(--ok); } .sk-ab .r-dis .sk-total::after { content: ' ▼'; font-size: 9px; } .sk-ab .r-adv .sk-total::after { content: ' ▲'; font-size: 9px; } }
`;

/**
 * The one roll prompt (ui/DiceRoll) for a check named like "Stealth" or "Wisdom save": the bonus box starts at the
 * sheet's number (the player can still change it, and the change is noted) and advantage or disadvantage is shown.
 */
export function SheetDiceRoll({ check, ...props }: Omit<Parameters<typeof DiceRoll>[0], 'bonus' | 'advantage'> & { check: string | null | undefined; bonus?: number }) {
  const sb = useSheetBonus(check);
  return <DiceRoll {...props} bonus={sb.bonus ?? props.bonus} advantage={sb.roll} />;
}
