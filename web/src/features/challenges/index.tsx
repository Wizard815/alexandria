// Scene challenges (librarian/src/features/challenges). The GM sets up a chase, an infiltration, a heist or a debate
// from a template (skills and thresholds as Blocks, or the whole run as a Tree), starts it, and runs it from a band
// on every GM page: score a check, next round, undo, end. Players see a bar at the top of their screen and roll their
// check in the usual roll prompt. When a cue fires (a point, a setback, a threshold, a win), the GM's screen plays
// the sound effect picked for it; the lights follow their own cues (Lights → Event hooks).
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { WebFeature } from '../registry.ts';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { Empty, ErrorBox, Field, Loading, Modal, PageHead, Tabs, VisChip, VisibilityPicker, useAction } from '../../ui/index.tsx';
import { Block, BlockRow, Chip } from '../../ui/blocks.tsx';
import { NodeGraph, type GraphNode } from '../../ui/nodegraph.tsx';
import { checkTotal, naturalOf } from '../../ui/DiceRoll.tsx';
import { showD20 } from '../../ui/DiceTray.tsx';
import { SheetDiceRoll } from '../sheet/bonuses.tsx';
import { askAssistant } from '../agent/prefill.ts';

type Outcome = 'crit' | 'success' | 'fail' | 'critfail';
interface Skill { name: string; tries: number; dc?: number; dcNow?: number }
interface Challenge {
  id: string; title: string; template: string; status: 'ready' | 'running' | 'ended'; result: string | null; visibility: string;
  goal: number; oppRule: 'none' | 'perRound' | 'onFail'; oppGoal: number; oppPerRound: number; rounds: number; repeatStep: number;
  points: number; opp: number; round: number; skills: Skill[]; thresholds: { at: number; reached: boolean; text: string }[];
  log: { kind: string; by: string; skill: string; outcome: Outcome | null; points: number; opp: number; at: string; dc?: number; total?: number | null }[];
  sounds?: Record<string, string>; notes?: string;
  links?: Links;
}
interface Links { questId?: string; stepId?: string; factionId?: string; clues?: 'party' | 'gm' }
interface List { templates: { key: string; title: string; about: string; goal: number }[]; sizes: Record<string, number>; cues: string[]; challenges: Challenge[] }
interface Draft { id?: string; template: string; title: string; goal: number; oppRule: Challenge['oppRule']; oppGoal: number; oppPerRound: number; rounds: number; repeatStep: number; skills: { name: string; dc: number }[]; thresholds: { at: number; text: string }[]; visibility: string; sounds: Record<string, string>; notes: string; links: Links }

const OUT_LABEL: Record<Outcome, string> = { crit: 'Crit +2', success: 'Success +1', fail: 'Fail', critfail: 'Crit fail' };
const OPP_LABEL = { none: 'No opposition', perRound: 'Grows every round (a chase)', onFail: 'Grows on failures (an alarm)' };
const OPP_NAME = (c: Pick<Challenge, 'oppRule' | 'template'>) => (c.oppRule === 'perRound' ? (c.template === 'chase' ? 'Quarry' : 'Opposition') : 'Alarm');
const CUE_LABEL: Record<string, string> = { start: 'Starts', point: 'A point', setback: 'A setback', threshold: 'A threshold', won: 'Won', lost: 'Lost' };

function Bar({ value, max, tone, label }: { value: number; max: number; tone: string; label: string }) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  return (
    <div role="progressbar" aria-label={label} aria-valuenow={value} aria-valuemin={0} aria-valuemax={max} style={{ flex: 1, minWidth: 80, height: 10, borderRadius: 5, background: 'var(--line, #333)', overflow: 'hidden' }}>
      <div style={{ width: `${pct}%`, height: '100%', background: tone, transition: 'width 400ms' }} />
    </div>
  );
}

function Progress({ c }: { c: Challenge }) {
  return (
    <div className="stack" style={{ gap: 4 }}>
      <div className="row"><span className="small" style={{ minWidth: 70 }}>{c.points} / {c.goal}</span><Bar value={c.points} max={c.goal} tone="var(--ok, #3c6)" label={`${c.title}: points`} /></div>
      {c.oppRule !== 'none' && c.oppGoal > 0 && <div className="row"><span className="small" style={{ minWidth: 70 }}>{OPP_NAME(c)} {c.opp} / {c.oppGoal}</span><Bar value={c.opp} max={c.oppGoal} tone="var(--danger, #d33)" label={`${c.title}: ${OPP_NAME(c)}`} /></div>}
    </div>
  );
}

function ChallengesPage() {
  const { w } = useWorld();
  const list = useLoad<List>(() => w.call('GET', '/challenges'), [w], ['challenge']);
  const [editing, setEditing] = useState<Draft | null>(null);
  const act = useAction();
  // From a quest step's "Run as a challenge": the next template picked is tied to that step.
  const [params, setParams] = useSearchParams();
  const fromStep = params.get('quest') ? { questId: params.get('quest')!, stepId: params.get('step') || undefined, title: params.get('title') || '' } : null;
  if (list.error) return <div className="page"><ErrorBox error={list.error} /></div>;
  if (!list.data) return <div className="page"><Loading /></div>;
  const fromTemplate = (key: string) => act.run(async () => {
    const c = await w.call<Challenge>('POST', '/challenges/c', { template: key, visibility: 'party', ...(fromStep ? { title: fromStep.title || undefined, links: { questId: fromStep.questId, stepId: fromStep.stepId } } : {}) });
    if (fromStep) setParams({}, { replace: true });
    setEditing(draftOf(c));
  });
  return (
    <div className="page">
      <PageHead title="Scene challenges" lead="Chases, infiltrations, heists, debates and research as points toward a goal. Players see a bar and roll in the usual roll prompt; you run it from the band at the top.">
        <button type="button" className="btn ghost" onClick={() => askAssistant('Set up a scene challenge (start_challenge) for this situation: ')}>Ask Minerva</button>
      </PageHead>
      <ErrorBox error={act.error} />
      {fromStep && (
        <div className="card row between wrap" data-testid="challenge-from-step">
          <span><i className="fa-solid fa-scroll" /> Pick a template for the quest step <b>{fromStep.title || 'step'}</b>. Winning it ticks the step.</span>
          <button type="button" className="btn ghost small" onClick={() => setParams({}, { replace: true })}>Not now</button>
        </div>
      )}
      <h3>Start from a template</h3>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 10 }}>
        {list.data.templates.map((t) => (
          <button key={t.key} type="button" className="card" style={{ textAlign: 'left', font: 'inherit', color: 'inherit', display: 'flex', flexDirection: 'column', gap: 6, margin: 0 }} disabled={act.busy} onClick={() => void fromTemplate(t.key)}>
            <b>{t.title}</b><span className="small muted" style={{ flex: 1 }}>{t.about}</span><span className="small">{t.goal} points</span>
          </button>
        ))}
      </div>
      <h3>Your challenges</h3>
      {!list.data.challenges.length && <Empty>None yet. Pick a template above.</Empty>}
      {list.data.challenges.map((c) => (
        <div key={c.id} className="card stack" data-testid="challenge-card">
          <div className="row between wrap">
            <div><b>{c.title}</b> <span className={`chip ${c.status === 'running' ? 'teal' : c.result === 'lost' ? 'red' : ''}`}>{c.status === 'ended' ? (c.result === 'won' ? 'Won' : c.result === 'lost' ? 'Lost' : 'Ended') : c.status === 'running' ? `Running, round ${c.round}` : 'Ready'}</span> <VisChip v={c.visibility} />{c.links?.questId && <span className="chip" title="Tied to a quest"><i className="fa-solid fa-scroll" /> Quest</span>}{c.links?.factionId && <span className="chip" title="Tied to a faction"><i className="fa-solid fa-chess-rook" /> Faction</span>}{c.links?.clues && <span className="chip" title="Thresholds are pinned as clues"><i className="fa-solid fa-thumbtack" /> Clues</span>}</div>
            <div className="row">
              {c.status === 'ready' && <button type="button" className="btn small primary" disabled={act.busy} onClick={() => void act.run(() => w.call('POST', `/challenges/c/${c.id}/start`, {}))}>Start</button>}
              {c.status !== 'running' && <button type="button" className="btn small ghost" onClick={() => setEditing(draftOf(c))}>Edit</button>}
              <button type="button" className="btn small ghost" aria-label={`Delete ${c.title}`} disabled={act.busy} onClick={() => void act.run(() => w.call('DELETE', `/challenges/c/${c.id}`))}><i className="fa-solid fa-trash" /></button>
            </div>
          </div>
          <Progress c={c} />
          {c.status === 'running' && <Runner c={c} />}
        </div>
      ))}
      {editing && <Editor draft={editing} sizes={list.data.sizes} cues={list.data.cues} onClose={() => setEditing(null)} />}
    </div>
  );
}

interface QuestLite { id: string; title: string; status: string; steps: { id: string; text: string; done: boolean }[] }
interface FactionLite { id: string; name: string }

/** What the challenge is tied to: a quest step, a faction and a clue board. Each part shows only if its addon answers. */
function LinksFields({ value, onChange }: { value: Links; onChange: (l: Links) => void }) {
  const { w } = useWorld();
  const quests = useLoad<{ quests: QuestLite[]; board?: QuestLite[] } | null>(() => w.call<{ quests: QuestLite[]; board?: QuestLite[] }>('GET', '/quests').catch(() => null), [w], ['quests']);
  const factions = useLoad<{ factions: FactionLite[] } | null>(() => w.call<{ factions: FactionLite[] }>('GET', '/factions').catch(() => null), [w], ['factions']);
  const qs = [...(quests.data?.quests ?? []), ...(quests.data?.board ?? [])].filter((q, i, a) => a.findIndex((x) => x.id === q.id) === i);
  const q = qs.find((x) => x.id === value.questId);
  return (
    <div className="stack" style={{ gap: 6 }}>
      <h4 style={{ margin: 0 }}>Ties to</h4>
      <p className="small muted" style={{ margin: 0 }}>Winning ticks the quest step (losing writes it in the quest log), the faction's standing moves up on a win and down on a loss, and each threshold's text is pinned as a clue.</p>
      <div className="row wrap">
        {quests.data && (
          <Field label="Quest">
            <select className="input" value={value.questId ?? ''} onChange={(e) => onChange({ ...value, questId: e.target.value || undefined, stepId: undefined })}>
              <option value="">(none)</option>
              {qs.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}
            </select>
          </Field>
        )}
        {q && (
          <Field label="Step it finishes">
            <select className="input" value={value.stepId ?? ''} onChange={(e) => onChange({ ...value, stepId: e.target.value || undefined })}>
              <option value="">(just log it)</option>
              {q.steps.map((s) => <option key={s.id} value={s.id}>{s.done ? '✓ ' : ''}{s.text}</option>)}
            </select>
          </Field>
        )}
        {factions.data && (
          <Field label="Faction">
            <select className="input" value={value.factionId ?? ''} onChange={(e) => onChange({ ...value, factionId: e.target.value || undefined })}>
              <option value="">(none)</option>
              {factions.data.factions.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </Field>
        )}
        <Field label="Pin clues on">
          <select className="input" value={value.clues ?? ''} onChange={(e) => onChange({ ...value, clues: (e.target.value || undefined) as Links['clues'] })}>
            <option value="">(no board)</option>
            <option value="party">The party's clue board</option>
            <option value="gm">My clue board</option>
          </select>
        </Field>
      </div>
    </div>
  );
}

const draftOf = (c: Challenge): Draft => ({
  id: c.id, template: c.template, title: c.title, goal: c.goal, oppRule: c.oppRule, oppGoal: c.oppGoal, oppPerRound: c.oppPerRound, rounds: c.rounds, repeatStep: c.repeatStep,
  skills: c.skills.map((k) => ({ name: k.name, dc: k.dc ?? 15 })), thresholds: c.thresholds.map((t) => ({ at: t.at, text: t.text })), visibility: c.visibility, sounds: c.sounds ?? {}, notes: c.notes ?? '', links: c.links ?? {},
});

/** The GM's controls for a running challenge: score a check (by skill and outcome, for a player), next round, undo, end. */
function Runner({ c, compact = false }: { c: Challenge; compact?: boolean }) {
  const { w, members } = useWorld();
  const act = useAction();
  const [skill, setSkill] = useState(c.skills[0]?.name ?? '');
  const [who, setWho] = useState('');
  const players = members.filter((m) => m.role !== 'gm');
  const score = (outcome: Outcome) => act.run(() => w.call('POST', `/challenges/c/${c.id}/check`, { skill: skill || 'Check', outcome, ...(who ? { for: who } : {}) }));
  const dcNow = c.skills.find((k) => k.name === skill)?.dcNow;
  return (
    <div className="stack" style={{ gap: 6 }}>
      <div className="row wrap">
        <select className="input" style={{ width: 'auto' }} aria-label="Skill" value={skill} onChange={(e) => setSkill(e.target.value)}>
          {c.skills.map((k) => <option key={k.name} value={k.name}>{k.name}{k.dcNow ? ` (DC ${k.dcNow})` : ''}</option>)}
          {!c.skills.length && <option value="">Check</option>}
        </select>
        {!compact && (
          <select className="input" style={{ width: 'auto' }} aria-label="Who rolled" value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="">(the table)</option>
            {players.map((m) => <option key={m.id} value={m.id}>{m.character_name || m.display_name}</option>)}
          </select>
        )}
        {(Object.keys(OUT_LABEL) as Outcome[]).map((o) => <button key={o} type="button" className="btn small" disabled={act.busy} onClick={() => void score(o)}>{OUT_LABEL[o]}</button>)}
        {dcNow !== undefined && compact && <span className="small muted">DC {dcNow}</span>}
      </div>
      <div className="row wrap">
        <button type="button" className="btn small" disabled={act.busy} onClick={() => void act.run(() => w.call('POST', `/challenges/c/${c.id}/round`, {}))}>Next round{c.rounds ? ` (${c.round}/${c.rounds})` : ''}</button>
        <button type="button" className="btn small ghost" disabled={act.busy || !c.log.length} onClick={() => void act.run(() => w.call('POST', `/challenges/c/${c.id}/undo`, {}))}>Undo</button>
        <button type="button" className="btn small ghost" disabled={act.busy} onClick={() => void act.run(() => w.call('POST', `/challenges/c/${c.id}/end`, { result: 'won' }))}>Won</button>
        <button type="button" className="btn small ghost" disabled={act.busy} onClick={() => void act.run(() => w.call('POST', `/challenges/c/${c.id}/end`, { result: 'lost' }))}>Lost</button>
        {!compact && c.log.slice(-3).reverse().map((l, i) => <span key={i} className="small muted">{l.kind === 'round' ? 'New round' : `${l.by || 'Table'} ${l.skill}${l.total != null ? ` ${l.total}` : ''}: ${l.outcome ? OUT_LABEL[l.outcome] : `${l.points >= 0 ? '+' : ''}${l.points}`}`}</span>)}
      </div>
      <ErrorBox error={act.error} />
    </div>
  );
}

function Editor({ draft, sizes, cues, onClose }: { draft: Draft; sizes: Record<string, number>; cues: string[]; onClose: () => void }) {
  const { w } = useWorld();
  const [d, setD] = useState(draft);
  const [view, setView] = useState<'blocks' | 'tree'>('tree');
  const sfx = useLoad<{ sfx: { id: string; name: string }[] }>(() => w.call('GET', '/sound/library').catch(() => ({ sfx: [] })), [w]);
  const act = useAction();
  const nodes: GraphNode[] = [
    { id: 'start', title: d.title || 'Challenge', body: `${d.goal} points to win`, tone: 'gold', icon: 'fa-flag', ports: [{ key: 'go', label: d.thresholds.length ? 'First threshold' : 'Goal', to: d.thresholds.length ? 't0' : 'win' }, ...(d.oppRule !== 'none' ? [{ key: 'opp', label: 'Opposition', to: 'lose' }] : [])] },
    ...d.thresholds.map((t, i) => ({ id: `t${i}`, title: `${t.at} points`, body: t.text.slice(0, 60), tone: 'teal' as GraphNode['tone'], icon: 'fa-bullseye', ports: [{ key: 'next', label: 'Then', to: i === d.thresholds.length - 1 ? 'win' : `t${i + 1}` }] })),
    { id: 'win', title: 'Won', body: `${d.goal} points`, tone: 'gold', icon: 'fa-trophy', ports: [] },
    ...(d.oppRule !== 'none' ? [{ id: 'lose', title: 'Lost', body: d.oppGoal ? `${OPP_NAME({ oppRule: d.oppRule, template: d.template })} reaches ${d.oppGoal}${d.rounds ? ` or ${d.rounds} rounds pass` : ''}` : d.rounds ? `${d.rounds} rounds pass` : '', tone: 'red' as GraphNode['tone'], icon: 'fa-skull', ports: [] }] : []),
  ];
  const save = () => act.run(async () => {
    await w.call('PATCH', `/challenges/c/${d.id}`, { title: d.title, goal: d.goal, oppRule: d.oppRule, oppGoal: d.oppGoal, oppPerRound: d.oppPerRound, rounds: d.rounds, repeatStep: d.repeatStep, skills: d.skills.filter((k) => k.name.trim()), thresholds: d.thresholds.filter((t) => t.at > 0), visibility: d.visibility, sounds: d.sounds, notes: d.notes, links: { questId: d.links.questId ?? null, stepId: d.links.stepId ?? null, factionId: d.links.factionId ?? null, clues: d.links.clues ?? null } });
    onClose();
  });
  const num = (v: string) => Math.max(0, Math.round(Number(v) || 0));
  const [sel, setSel] = useState<string | null>(null);
  const skillBlock = (k: { name: string; dc: number }, i: number) => (
    <Block key={`s${i}`} edit tone="teal" icon="fa-dice-d20" onRemove={() => setD({ ...d, skills: d.skills.filter((_, j) => j !== i) })} removeLabel={`Remove ${k.name || 'skill'}`}>
      <BlockRow>
        <input className="input" aria-label={`Skill ${i + 1}`} value={k.name} maxLength={40} placeholder="Skill" onChange={(e) => setD({ ...d, skills: d.skills.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} />
        <label className="row">DC <input className="input" type="number" min={1} max={40} value={k.dc} onChange={(e) => setD({ ...d, skills: d.skills.map((x, j) => (j === i ? { ...x, dc: num(e.target.value) || 1 } : x)) })} style={{ width: 60 }} /></label>
      </BlockRow>
    </Block>
  );
  const thresholdBlock = (t: { at: number; text: string }, i: number) => (
    <Block key={`t${i}`} edit tone="gold" icon="fa-bullseye" onRemove={() => setD({ ...d, thresholds: d.thresholds.filter((_, j) => j !== i) })} removeLabel={`Remove threshold ${i + 1}`}>
      <BlockRow>
        <label className="row">At <input className="input" type="number" min={1} max={100} value={t.at} onChange={(e) => setD({ ...d, thresholds: d.thresholds.map((x, j) => (j === i ? { ...x, at: num(e.target.value) } : x)) })} style={{ width: 60 }} /></label>
        <input className="input" aria-label={`Threshold ${i + 1} text`} value={t.text} maxLength={300} placeholder="What happens (players see it when reached)" onChange={(e) => setD({ ...d, thresholds: d.thresholds.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)) })} style={{ flex: 1 }} />
      </BlockRow>
    </Block>
  );
  const addSkill = <button type="button" className="btn ghost small" onClick={() => setD({ ...d, skills: [...d.skills, { name: '', dc: 15 }] })}>+ Skill</button>;
  const addThreshold = <button type="button" className="btn ghost small" onClick={() => setD({ ...d, thresholds: [...d.thresholds, { at: Math.ceil(d.goal / 2), text: '' }] })}>+ Threshold</button>;
  return (
    <Modal title="Set up the challenge" onClose={onClose}>
      <div className="stack">
        <Field label="Title"><input className="input" value={d.title} maxLength={80} onChange={(e) => setD({ ...d, title: e.target.value })} /></Field>
        <div className="row wrap">
          <Field label="Points to win">
            <div className="row">
              <input className="input" type="number" min={1} max={100} value={d.goal} onChange={(e) => setD({ ...d, goal: num(e.target.value) || 1 })} style={{ width: 70 }} />
              {Object.entries(sizes).map(([k, v]) => <button key={k} type="button" className={`btn small${d.goal === v ? ' on' : ''}`} onClick={() => setD({ ...d, goal: v })}>{k} ({v})</button>)}
            </div>
          </Field>
          <Field label="Rounds" help="0: no limit"><input className="input" type="number" min={0} max={50} value={d.rounds} onChange={(e) => setD({ ...d, rounds: num(e.target.value) })} style={{ width: 70 }} /></Field>
          <Field label="DC rise on a repeat"><input className="input" type="number" min={0} max={10} value={d.repeatStep} onChange={(e) => setD({ ...d, repeatStep: num(e.target.value) })} style={{ width: 70 }} /></Field>
        </div>
        <div className="row wrap">
          <Field label="Opposition"><select className="input" value={d.oppRule} onChange={(e) => setD({ ...d, oppRule: e.target.value as Draft['oppRule'] })}>{Object.entries(OPP_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
          {d.oppRule !== 'none' && <Field label="It wins at"><input className="input" type="number" min={0} max={100} value={d.oppGoal} onChange={(e) => setD({ ...d, oppGoal: num(e.target.value) })} style={{ width: 70 }} /></Field>}
          {d.oppRule === 'perRound' && <Field label="Per round"><input className="input" type="number" min={0} max={20} value={d.oppPerRound} onChange={(e) => setD({ ...d, oppPerRound: num(e.target.value) })} style={{ width: 70 }} /></Field>}
        </div>
        <Field label="Who can see it"><VisibilityPicker value={d.visibility} onChange={(v) => setD({ ...d, visibility: v })} labels={{ gm: 'Only me', party: 'Bar on players’ screens' }} /></Field>
        <Tabs value={view} onChange={setView} label="Editor view" items={[['tree', 'Tree'], ['blocks', 'Blocks']]} />
        {view === 'blocks' ? (
          <div className="stack">
            <b>Skills</b>
            {d.skills.map((k, i) => skillBlock(k, i))}
            {addSkill}
            <b>Thresholds</b>
            {d.thresholds.map((t, i) => thresholdBlock(t, i))}
            {addThreshold}
          </div>
        ) : (
          <div className="stack">
            <p className="small muted" style={{ margin: 0 }}>Tap a box to change it; drag from a "Then" to add a threshold after it.</p>
            <NodeGraph nodes={nodes} start="start" selected={sel} onOpen={setSel} onNew={(node) => { const at = node.startsWith('t') ? (d.thresholds[Number(node.slice(1))]?.at ?? 0) + 1 : 1; setD({ ...d, thresholds: [...d.thresholds, { at: Math.min(d.goal, at), text: '' }].sort((a, b) => a.at - b.at) }); }} label={`How ${d.title || 'the challenge'} runs`} testid="challenge-tree" />
            {sel === 'start' && <><b>Skills</b>{d.skills.map((k, i) => skillBlock(k, i))}{addSkill}</>}
            {sel?.startsWith('t') && d.thresholds[Number(sel.slice(1))] && thresholdBlock(d.thresholds[Number(sel.slice(1))], Number(sel.slice(1)))}
            {(sel === 'win' || sel === 'lose') && <span className="small muted">Set the points to win{d.oppRule !== 'none' ? ' and the opposition' : ''} above.</span>}
            {!sel && <div className="row">{addSkill}{addThreshold}</div>}
          </div>
        )}
        <b>Sound effects on your screen</b>
        <div className="row wrap">
          {cues.map((k) => (
            <Field key={k} label={CUE_LABEL[k] ?? k}>
              <select className="input" value={d.sounds[k] ?? ''} onChange={(e) => setD({ ...d, sounds: { ...d.sounds, [k]: e.target.value } })}>
                <option value="">(none)</option>
                {(sfx.data?.sfx ?? []).map((s) => <option key={s.id} value={s.name}>{s.name}</option>)}
              </select>
            </Field>
          ))}
        </div>
        <LinksFields value={d.links} onChange={(links) => setD({ ...d, links })} />
        <Field label="GM notes"><textarea className="input" rows={2} maxLength={2000} value={d.notes} onChange={(e) => setD({ ...d, notes: e.target.value })} /></Field>
        <ErrorBox error={act.error} />
        <div className="row">
          <button type="button" className="btn primary" disabled={act.busy} onClick={() => void save()}>Save</button>
          <button type="button" className="btn ghost" onClick={() => askAssistant(`Suggest skills, DCs and threshold texts for my scene challenge "${d.title}" (${d.goal} points): `)}>Ask Minerva</button>
        </div>
      </div>
    </Modal>
  );
}

/** A band on every GM page while a challenge runs; it also plays the GM's picked sound effect for each cue. */
function ChallengeBand() {
  const { w, on } = useWorld();
  const list = useLoad<List>(() => w.call('GET', '/challenges'), [w], ['challenge']);
  const sounds = useRef<Record<string, Record<string, string>>>({});
  for (const c of list.data?.challenges ?? []) sounds.current[c.id] = c.sounds ?? {};
  useEffect(() => on(['challenge'], (e) => {
    const p = (e.data ?? {}) as { id?: string; cue?: string };
    const name = p.id && p.cue ? sounds.current[p.id]?.[p.cue] : undefined;
    if (name) void w.call('POST', '/sound/sfx/play', { name, target: 'table' }).catch(() => {});
  }), [on, w]);
  const running = list.data?.challenges.filter((c) => c.status === 'running') ?? [];
  if (!running.length) return null;
  return (
    <div className="stack" style={{ padding: '6px 12px', gap: 6 }} data-testid="challenge-band">
      {running.map((c) => (
        <div key={c.id} className="stack" style={{ gap: 4 }}>
          <div className="row between"><b><i className="fa-solid fa-flag-checkered" /> {c.title}</b><span className="small muted">Round {c.round}{c.rounds ? ` of ${c.rounds}` : ''}</span></div>
          <Progress c={c} />
          <Runner c={c} compact />
        </div>
      ))}
    </div>
  );
}

/** Players: a bar at the top while a shown challenge runs, with their own roll. */
function PlayerBar() {
  const { w, isGM } = useWorld();
  const list = useLoad<List>(() => w.call('GET', '/challenges'), [w], ['challenge']);
  const [rolling, setRolling] = useState<{ c: Challenge; skill: string } | null>(null);
  const [last, setLast] = useState<string>('');
  const act = useAction();
  const bar = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  // Sit just under the player's top bar and push the page down by the bar's height, so nothing is covered.
  useEffect(() => {
    const el = bar.current;
    const head = document.querySelector<HTMLElement>('.player > header.topbar');
    const main = document.querySelector<HTMLElement>('.player > main');
    if (!el || !main) return;
    const fit = () => { setTop(head?.offsetHeight ?? 0); main.style.paddingTop = `${el.offsetHeight}px`; };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    if (head) ro.observe(head);
    return () => { ro.disconnect(); main.style.paddingTop = ''; };
  });
  if (isGM) return null;
  const running = list.data?.challenges.filter((c) => c.status === 'running') ?? [];
  const ended = list.data?.challenges.find((c) => c.status === 'ended' && c.log.length && Date.now() - new Date(c.log[c.log.length - 1].at).getTime() < 60_000);
  if (!running.length && !ended) return null;
  const send = (body: object) => act.run(async () => {
    const out = await w.call<{ outcome: Outcome; points: number; opp: number; total: number | null; d20?: number }>('POST', `/challenges/c/${rolling!.c.id}/check`, { skill: rolling!.skill, ...body });
    showD20(out.d20, (out.total ?? 0) - (out.d20 ?? 0), rolling!.skill);
    setLast(`${OUT_LABEL[out.outcome]}${out.opp ? `, ${OPP_NAME(rolling!.c)} +${out.opp}` : ''}`);
    setRolling(null);
  });
  return (
    <div ref={bar} style={{ position: 'fixed', top, left: 0, right: 0, zIndex: 19, background: 'var(--panel, #111)', borderBottom: '1px solid var(--line, #333)', padding: '6px 12px' }} data-testid="challenge-bar">
      {running.map((c) => (
        <div key={c.id} className="stack" style={{ gap: 4 }}>
          <div className="row between wrap">
            <b><i className="fa-solid fa-flag-checkered" /> {c.title}</b>
            <div className="row wrap">
              {c.thresholds.filter((t) => t.reached && t.text).slice(-1).map((t) => <Chip key={t.at} tone="teal">{t.text}</Chip>)}
              {last && <span className="small">{last}</span>}
              {c.skills.length
                ? c.skills.map((k) => <button key={k.name} type="button" className="btn small" onClick={() => setRolling({ c, skill: k.name })}>{k.name}{k.tries ? ` ·${k.tries}` : ''}</button>)
                : <button type="button" className="btn small" onClick={() => setRolling({ c, skill: 'Check' })}>Roll</button>}
            </div>
          </div>
          <Progress c={c} />
        </div>
      ))}
      {!running.length && ended && <div className="row between"><b>{ended.title}</b><span>{ended.result === 'won' ? '🏆 Done!' : ended.result === 'lost' ? 'It slipped away.' : 'Over.'}</span></div>}
      {rolling && (
        <Modal title={`${rolling.c.title}: ${rolling.skill}`} onClose={() => setRolling(null)}>
          <div className="stack">
            <p className="muted small">The same skill again gets harder. Pick another when you can.</p>
            <SheetDiceRoll check={rolling.skill} die={20} label={rolling.skill} editBonus bonusLabel={`${rolling.skill} bonus`} busy={act.busy} testid="challenge-dice"
              onRoll={(x) => {
                const nat = naturalOf(x);
                if ('rolls' in x) void send({ total: checkTotal(x), ...(nat ? { crit: nat } : {}) });
                else void send({ modifier: x.bonus ?? 0 });
              }} />
            <ErrorBox error={act.error} />
          </div>
        </Modal>
      )}
    </div>
  );
}

const feature: WebFeature = {
  id: 'challenges',
  gmRoutes: [{ path: 'challenges', element: <ChallengesPage /> }],
  gmNav: [{ to: 'challenges' }],
  gmBand: ChallengeBand,
  overlay: PlayerBar,
};

export default feature;
