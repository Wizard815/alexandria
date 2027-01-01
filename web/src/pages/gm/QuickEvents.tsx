// Quick events: send a recall, save, choice, vote... to players, watch the
// answers come in, then resolve. Players never see the DC or the outcome
// text until you resolve, and then only their own.
import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { PageHead, ErrorBox, Empty, Loading, Field, Switch, useAction } from '../../ui/index.tsx';
import { useWorld, useLoad } from '../../lib/world.tsx';
import { hasFeature } from '../../features/registry.ts';
import { when } from '../../lib/format.ts';
import { CHECK_KINDS, OPTION_KINDS, QUICK_KINDS, usePlayers } from './shared.tsx';
import { Block, CheckBlock, Sortable, ViewToggle, moveItem, useBuilderView } from '../../ui/blocks.tsx';
import { NodeGraph, type GraphNode } from '../../ui/nodegraph.tsx';

export default function GMQuickEvents() {
  const { w, info } = useWorld();
  const events = useLoad<any[]>(() => w.quickEvents(), [w], ['quick-event', 'quick-event-cancelled']);
  // A passive check is settled when sent: it stays up top for a while so the GM sees who noticed.
  const fresh = (e: any) => e.status === 'open' || (e.kind === 'passive' && Date.now() - Date.parse(e.created_at) < 15 * 60_000);
  const open = (events.data ?? []).filter(fresh);
  const past = (events.data ?? []).filter((e) => !fresh(e));
  return (
    <div className="page wide">
      <PageHead title="Quick events" lead="Timed prompts on players' screens; answers appear here." />
      {hasFeature('encounters') && <p className="small muted" data-testid="story-events-link">
        <i className="fa-solid fa-bolt" aria-hidden="true" /> Want something to <em>happen</em> to a player instead, by place (a pickpocket in town, a rotten bridge on the road, a trap in a dungeon)?{' '}
        <Link to={`/w/${info.slug}/gm/encounters?tab=events`}>Story events →</Link>
      </p>}
      <ErrorBox error={events.error} />
      <div className="cols">
        <section className="col-1" style={{ maxWidth: 480 }}><Compose /></section>
        <section className="col-2 stack">
          <h2>Waiting on players</h2>
          {events.loading ? <Loading /> : open.length ? open.map((e) => <EventCard key={e.id} e={e} />) : <div className="card"><Empty>Nothing open. Send one on the left.</Empty></div>}
          {past.length > 0 && (
            <details>
              <summary className="muted">Earlier events ({past.length})</summary>
              <div className="stack" style={{ marginTop: 10 }}>{past.map((e) => <EventCard key={e.id} e={e} />)}</div>
            </details>
          )}
        </section>
      </div>
    </div>
  );
}

function Compose() {
  const { w, info } = useWorld();
  const players = usePlayers();
  const act = useAction();
  const [kind, setKind] = useState('recall');
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [options, setOptions] = useState<string[]>(['', '']);
  const [skill, setSkill] = useState('');
  const [dc, setDc] = useState('');
  const [success, setSuccess] = useState('');
  const [fail, setFail] = useState('');
  const [everyone, setEveryone] = useState(true);
  const [who, setWho] = useState<string[]>([]);
  const [timer, setTimer] = useState<string>(info.settings.quickEventTimer ? String(info.settings.quickEventTimer) : '');
  const [publicVotes, setPublicVotes] = useState(true);
  const passive = kind === 'passive';
  const isCheck = CHECK_KINDS.includes(kind) || passive;
  const hasOptions = OPTION_KINDS.includes(kind);

  const submit = (e: FormEvent) => act.run(async () => {
    e.preventDefault();
    const opts = options.map((o) => o.trim()).filter(Boolean);
    if ((kind === 'choice' || kind === 'vote') && opts.length < 2) throw new Error('Give at least two options');
    if (passive && !dc) throw new Error('A passive check needs a DC');
    if (!everyone && !who.length) throw new Error('Pick at least one player, or send to the whole party');
    await w.sendQuickEvent({
      kind, title: title.trim(), prompt: prompt.trim(),
      ...(hasOptions && opts.length ? { options: opts } : {}),
      ...(isCheck && skill.trim() ? { skill: skill.trim() } : {}),
      ...(isCheck && dc ? { dc: parseInt(dc, 10) } : {}),
      ...(success.trim() ? { successText: success.trim() } : {}),
      ...(fail.trim() && !passive ? { failText: fail.trim() } : {}),
      ...(everyone ? {} : { audience: who }),
      timerS: timer ? parseInt(timer, 10) : null,
      ...(kind === 'vote' ? { publicVotes } : {}),
    });
    setTitle(''); setPrompt(''); setOptions(['', '']); setSuccess(''); setFail(''); setDc('');
  });

  return (
    <form className="card gold" onSubmit={(e) => void submit(e)}>
      <h2>Send a quick event</h2>
      <div className="grid small" role="radiogroup" aria-label="Kind">
        {QUICK_KINDS.map(([k, label, help]) => (
          <button key={k} type="button" role="radio" aria-checked={kind === k} title={help} className={`btn small${kind === k ? ' on' : ''}`} onClick={() => setKind(k)}>{label}</button>
        ))}
      </div>
      <span className="tiny muted">{QUICK_KINDS.find((k) => k[0] === kind)?.[2]}</span>
      <Field label="Title"><input required value={title} onChange={(e) => setTitle(e.target.value)} placeholder="The grey sails" /></Field>
      <Field label={passive ? 'What they notice' : 'What players see'}><textarea required rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder={passive ? 'A glint of steel in the reeds: someone is waiting.' : 'Odda mentions a ship with grey sails. Where have you heard of it?'} /></Field>
      <QuickBuilder kind={kind} passive={passive} prompt={prompt} isCheck={isCheck} hasOptions={hasOptions} skill={skill} setSkill={setSkill} dc={dc} setDc={setDc}
        options={options} setOptions={setOptions} success={success} setSuccess={setSuccess} fail={fail} setFail={setFail} publicVotes={publicVotes} setPublicVotes={setPublicVotes} />
      <div className="stack tight">
        <span className="small muted">Who gets it</span>
        <div className="row" role="radiogroup" aria-label="Who gets it">
          <button type="button" role="radio" aria-checked={everyone} className={`btn small${everyone ? ' on' : ''}`} onClick={() => setEveryone(true)}>Whole party</button>
          <button type="button" role="radio" aria-checked={!everyone} className={`btn small${!everyone ? ' on' : ''}`} onClick={() => setEveryone(false)}>Pick players</button>
        </div>
        {!everyone && (
          <div className="row">
            {players.map((p) => (
              <button key={p.id} type="button" role="checkbox" aria-checked={who.includes(p.id)} className={`btn small${who.includes(p.id) ? ' on' : ''}`} onClick={() => setWho(who.includes(p.id) ? who.filter((x) => x !== p.id) : [...who, p.id])}>{p.character_name || p.display_name}</button>
            ))}
            {!players.length && <span className="small faint">No players in this world yet.</span>}
          </div>
        )}
      </div>
      {passive && <span className="tiny muted">No one rolls. It is settled when you send it: players whose passive score on their sheet is at least the DC see it, the rest never know. A sheet with no passive score for that skill is listed with no score.</span>}
      {!passive && <Field label="Timer (seconds)" help="Empty for no timer"><input inputMode="numeric" value={timer} onChange={(e) => setTimer(e.target.value.replace(/[^\d]/g, ''))} /></Field>}
      <ErrorBox error={act.error} />
      <button type="submit" className="btn primary" disabled={act.busy}>{act.busy && !act.offline ? 'Sending…' : 'Send now'}</button>
    </form>
  );
}

function useNow(active: boolean) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

function EventCard({ e }: { e: any }) {
  const { w, nameOf } = useWorld();
  const act = useAction();
  const [override, setOverride] = useState<Record<string, 'success' | 'fail'>>({});
  const open = e.status === 'open';
  const now = useNow(open && !!e.closes_at);
  const left = e.closes_at ? Math.max(0, Math.round((Date.parse(e.closes_at) - now) / 1000)) : null;
  const answered = new Set(e.responses.map((r: any) => r.account_id));
  const waiting = e.audience.filter((id: string) => !answered.has(id));
  const opt = (i: number | null) => (i === null ? '' : e.options[i] ?? `Option ${i + 1}`);
  const tally = e.options.map((_: string, i: number) => e.responses.filter((r: any) => r.choice === i).length);

  return (
    <article className="card" style={open ? { borderColor: 'var(--accent)' } : undefined}>
      <div className="card-head">
        <div className="stack tight">
          <span className="row"><span className="chip gold">{QUICK_KINDS.find((k) => k[0] === e.kind)?.[1] ?? e.kind}</span><strong>{e.title}</strong></span>
          <span className="small muted">{e.prompt}</span>
        </div>
        <span className="row small">
          {open ? (left !== null ? <span className={`chip ${left > 0 ? 'gold' : 'red'}`}>{left > 0 ? `${left}s left` : 'Time up'}</span> : <span className="chip">No timer</span>) : <span className={`chip ${e.status === 'resolved' ? 'green' : 'red'}`}>{e.status}</span>}
          <span className="faint">{when(e.created_at)}</span>
        </span>
      </div>
      {(e.skill || e.dc) && <span className="small">{e.skill}{e.dc ? ` · DC ${e.dc}` : ''}</span>}
      {e.kind === 'vote' && e.options.length > 0 && (
        <div className="row small">{e.options.map((o: string, i: number) => <span key={i} className="chip teal">{o}: {tally[i]}</span>)}</div>
      )}
      <div className="scroll-x">
        <table className="table">
          <thead><tr><th scope="col">Player</th><th scope="col">Answer</th><th scope="col">Result</th></tr></thead>
          <tbody>
            {e.responses.map((r: any, i: number) => {
              const auto = e.dc && r.total !== null ? (r.total >= e.dc ? 'success' : 'fail') : e.kind === 'reaction' ? (i === 0 ? 'success' : 'fail') : null;
              const res = r.result ?? override[r.account_id] ?? auto;
              return (
                <tr key={r.account_id}>
                  <td>{nameOf(r.account_id)}</td>
                  <td>{e.kind === 'passive' ? (r.total !== null ? `passive ${r.total}` : 'no score on the sheet') : r.total !== null ? `${r.total} (rolled ${r.roll})` : r.choice !== null ? opt(r.choice) : 'Passed'}</td>
                  <td>
                    {open ? (
                      <div className="row" role="radiogroup" aria-label={`Result for ${nameOf(r.account_id)}`}>
                        {(['success', 'fail'] as const).map((k) => (
                          <button key={k} type="button" role="radio" aria-checked={res === k} className={`btn small${res === k ? ' on' : ''}`} onClick={() => setOverride({ ...override, [r.account_id]: k })}>{k === 'success' ? 'Success' : 'Fail'}</button>
                        ))}
                      </div>
                    ) : <span className={`chip ${r.result === 'success' ? 'green' : r.result === 'fail' ? 'red' : ''}`}>{e.kind === 'passive' ? (r.result === 'success' ? 'noticed' : r.result === 'fail' ? 'missed it' : '—') : r.result ?? '—'}</span>}
                  </td>
                </tr>
              );
            })}
            {open && waiting.map((id: string) => <tr key={id}><td>{nameOf(id)}</td><td className="faint">waiting…</td><td /></tr>)}
          </tbody>
        </table>
      </div>
      {open && (
        <>
          <ErrorBox error={act.error} />
          <div className="row end">
            <button type="button" className="btn small" disabled={act.busy} onClick={() => void act.run(() => w.call('POST', `/quick-events/${e.id}/cancel`))}>Cancel</button>
            <button type="button" className="btn primary small" disabled={act.busy} onClick={() => void act.run(() => w.resolve(e.id, override))}>Resolve{waiting.length ? ` (${waiting.length} not answered)` : ''}</button>
          </div>
        </>
      )}
    </article>
  );
}

/**
 * What happens in a quick event, two ways. Blocks: the check (skill and DC) as a C-block holding what a pass and a
 * fail say, or the options as blocks to drag in order. Tree: what players see, wired to the check or each option, and
 * on to the outcomes; click a node to edit it below.
 */
function QuickBuilder({ kind, passive = false, prompt, isCheck, hasOptions, skill, setSkill, dc, setDc, options, setOptions, success, setSuccess, fail, setFail, publicVotes, setPublicVotes }: {
  kind: string; passive?: boolean; prompt: string; isCheck: boolean; hasOptions: boolean; skill: string; setSkill: (v: string) => void; dc: string; setDc: (v: string) => void;
  options: string[]; setOptions: (v: string[]) => void; success: string; setSuccess: (v: string) => void; fail: string; setFail: (v: string) => void; publicVotes: boolean; setPublicVotes: (v: boolean) => void;
}) {
  const [view, setView] = useBuilderView('quick');
  const [open, setOpen] = useState<string | null>(null);
  const outcome = (which: 'pass' | 'fail') => (
    <textarea className="input" rows={2} aria-label={which === 'pass' ? 'On success' : 'On failure'} placeholder={which === 'pass' ? 'What that player learns or gets (only they see it, after you resolve)' : 'What happens if they fail'}
      value={which === 'pass' ? success : fail} onChange={(e) => (which === 'pass' ? setSuccess : setFail)(e.target.value)} />
  );
  const check = isCheck && (
    <CheckBlock skill={skill || null} dc={dc ? Number(dc) : null} range={false} testid="quick-check" help={passive ? 'The DC is hidden from players. No one rolls: their passive score decides.' : 'The DC is hidden from players.'}
      onChange={(v) => { setSkill(v.skill ?? ''); setDc(v.dc ? String(v.dc) : ''); }} pass={outcome('pass')} fail={passive ? undefined : outcome('fail')} />
  );
  const optBlock = (o: string, i: number, handle: React.ReactNode) => (
    <div className="blk blk-tone-gold edit" data-testid="quick-option">
      <div className="blk-row">
        {handle}
        <i className="fa-solid fa-comment blk-ico" aria-hidden="true" />
        <label className="sr-only" htmlFor={`opt-${i}`}>Option {i + 1}</label>
        <input id={`opt-${i}`} className="input blk-grow" value={o} onChange={(e) => setOptions(options.map((x, j) => (j === i ? e.target.value : x)))} placeholder={`Option ${i + 1}${kind === 'reaction' && i === 0 ? ' (wins)' : ''}`} />
        {options.length > 2 && <button type="button" className="btn small ghost blk-x" aria-label={`Remove option ${i + 1}`} onClick={() => setOptions(options.filter((_, j) => j !== i))}>✕</button>}
      </div>
    </div>
  );
  const opts = hasOptions && (
    <div className="stack tight">
      <span className="small muted">Options {kind === 'reaction' && '(optional: first answer wins)'}</span>
      <Sortable items={options} itemLabel={(_, i) => `option ${i + 1}`} onMove={(f, t) => setOptions(moveItem(options, f, t))} render={optBlock} />
      {options.length < 8 && <button type="button" className="btn small" style={{ alignSelf: 'flex-start' }} onClick={() => setOptions([...options, ''])}>＋ Option</button>}
      {kind === 'vote' && <label className="row small"><Switch checked={publicVotes} onChange={setPublicVotes} label="Show the tally to players" /> Players see the tally</label>}
    </div>
  );
  const plainOutcomes = !isCheck && (
    <div className="stack tight">
      <Block tone="green" icon="fa-check" edit><span className="small blk-label">On success</span>{outcome('pass')}</Block>
      <Block tone="red" icon="fa-xmark" edit><span className="small blk-label">On failure</span>{outcome('fail')}</Block>
    </div>
  );
  // The tree: players see → check (pass / fail) or each option → the outcomes.
  const nodes: GraphNode[] = [
    { id: 'see', title: 'Players see', body: prompt || 'What players see', icon: 'fa-eye', tone: 'muted', ports: isCheck ? [{ key: 'c', label: passive ? 'passive' : 'roll', to: 'check' }] : hasOptions ? options.map((o, i) => ({ key: `o${i}`, label: o || `Option ${i + 1}`, to: kind === 'reaction' ? (i === 0 ? 'win' : 'lose') : 'resolve' })) : [{ key: 'r', label: 'answer', to: 'resolve' }] },
    ...(isCheck ? [{ id: 'check', title: `${skill || 'Skill'} · ${dc ? `DC ${dc}` : 'DC ?'}`, icon: 'fa-dice-d20', tone: 'teal' as const, ports: [{ key: 'p', label: passive ? '✓ Noticed' : '✓ Pass', tone: 'green' as const, to: 'win', required: true }, ...(passive ? [] : [{ key: 'f', label: '✗ Fail', tone: 'red' as const, to: 'lose', required: true }])] }] : []),
    ...(!isCheck && kind !== 'reaction' ? [{ id: 'resolve', title: 'You resolve it', body: 'Pass or fail each answer', icon: 'fa-gavel', tone: 'muted' as const, ports: [{ key: 'p', label: '✓ Pass', tone: 'green' as const, to: 'win', required: true }, { key: 'f', label: '✗ Fail', tone: 'red' as const, to: 'lose', required: true }] }] : []),
    { id: 'win', title: 'On success', body: success || undefined, icon: 'fa-check', tone: 'green', ports: [] },
    ...(passive ? [] : [{ id: 'lose', title: 'On failure', body: fail || undefined, icon: 'fa-xmark', tone: 'red' as const, ports: [] }]),
  ];
  const editFor = (id: string | null) => id === 'check' || id === 'see' && isCheck ? check : id === 'see' ? opts : id === 'win' || id === 'lose' ? (isCheck ? check : <Block tone={id === 'win' ? 'green' : 'red'} icon={id === 'win' ? 'fa-check' : 'fa-xmark'} edit><span className="small blk-label">{id === 'win' ? 'On success' : 'On failure'}</span>{outcome(id === 'win' ? 'pass' : 'fail')}</Block>) : null;
  return (
    <div className="stack tight" data-testid="quick-builder">
      <div className="row between"><span className="small muted">What happens</span><ViewToggle value={view} onChange={setView} /></div>
      {view === 'blocks' && <>{check}{opts}{plainOutcomes}</>}
      {view === 'tree' && <>
        <NodeGraph nodes={nodes} start="see" selected={open} onOpen={setOpen} label="Quick event tree" />
        <span className="tiny faint">Click a step to edit it below.</span>
        {editFor(open ?? (isCheck ? 'check' : 'see'))}
      </>}
    </div>
  );
}
