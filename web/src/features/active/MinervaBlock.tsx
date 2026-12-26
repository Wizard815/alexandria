// The Minerva block on the GM's Table while a session runs (it takes the Pre-flight block's place once the session
// starts): what she is set to, what waits for the GM, what she did (with Undo), her last thoughts, and quick actions
// that help the GM run the table. A quick action runs as a task in "propose" mode: any change she wants to make
// waits as a card here, never runs by itself.
import { useEffect, useState } from 'react';
import { TableCard } from '../../ui/TableCard.tsx';
import { useAction } from '../../ui/index.tsx';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { useActive, type LogRow } from './shared.tsx';
import { RoomMicCard } from './RoomMic.tsx';
import { DoneList, ownCards, useMinervaBlockMounted, usePending, WaitingList } from './Waiting.tsx';
import { openThoughts, type Thought } from './Thoughts.tsx';

interface Quick { id: string; label: string; icon: string; prompt: string }
const QUICK: Quick[] = [
  { id: 'catchup', label: 'Catch me up', icon: 'fa-clock-rotate-left', prompt: 'Catch me up: in 3 short bullets, what happened at the table in the last 15 minutes, from the session transcript and the table chat. Then one line on what the party seems to want next.' },
  { id: 'next', label: 'What could happen next', icon: 'fa-lightbulb', prompt: 'Give me 3 short, different ideas for what could happen next in this scene, from what the party is doing right now and the open threads. One or two lines each.' },
  { id: 'scene', label: 'Describe the scene', icon: 'fa-feather', prompt: 'Write 2 or 3 sentences of read-aloud description for where the party is right now, from the transcript and the library. Sights, sounds and one small detail they could poke at.' },
  { id: 'npc', label: 'Quick NPC', icon: 'fa-user-plus', prompt: 'Make up one quick NPC who fits where the party is right now: name, look, voice or mannerism, what they want, and one thing they know. Do not save anything.' },
];

const clock = (iso: string) => { const t = new Date(iso); return Number.isNaN(t.getTime()) ? '' : t.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); };

export function MinervaBlock() {
  const { w, on } = useWorld();
  const st = useActive();
  useMinervaBlockMounted();
  const act = useAction();
  const { pending, load: loadPending } = usePending();
  const log = useLoad<{ log: LogRow[] }>(() => w.call('GET', '/active/log?limit=60'), [w], ['active']);
  const live = useLoad<any>(() => w.live(), [w], ['combat']);
  const [thoughts, setThoughts] = useState<Thought[]>([]);
  const [ask, setAsk] = useState('');
  const [answer, setAnswer] = useState<{ q: string; reply: string; pending: number } | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [tab, setTab] = useState<'help' | 'did' | 'think'>('help');

  useEffect(() => { void w.call<any>('GET', '/active/thoughts?limit=20').then((r) => setThoughts(r?.thoughts ?? [])).catch(() => {}); }, [w]);
  useEffect(() => on(['thought'], (e) => { const t = e.data as Thought; if (t?.kind !== 'heard') setThoughts((x) => [...x.filter((y) => y.id !== t.id), t].slice(-20)); }), [on]);
  // A new action from Minerva (done by Active mode or a turn) shows at once.
  useEffect(() => on(['thought'], (e) => { const k = (e.data as any)?.kind; if (k === 'do' || k === 'error') void log.reload(); }), [on]); // eslint-disable-line react-hooks/exhaustive-deps

  const s = st.data;
  const cards = ownCards(s?.cards ?? []);
  const waiting = cards.length + pending.length;
  const active = s?.effective === 'active';
  const mode = s?.takeoverOn ? 'Takeover' : active ? 'Active' : 'Assistant';
  const combat = live.data?.combat?.active ? live.data.combat : null;
  const list: any[] = combat?.combatants ?? [];
  const now = list.length ? list[combat.turn % list.length] : null;
  const creatureUp = !!now && !now.is_pc && !now.account_id;

  const setMode = (m: 'assistant' | 'active') => act.run(async () => { await w.call('PUT', '/active', { mode: m, sessionOnly: s?.recording && s.sessionOverride !== null ? true : undefined }); await st.reload(); });
  const runTask = (label: string, prompt: string) => act.run(async () => {
    setWorking(label); setAnswer(null);
    try {
      const r = await w.call<{ reply: string; pending: number }>('POST', '/active/task', { prompt, mode: 'propose', title: `Table: ${label}` });
      setAnswer({ q: label, reply: r.reply || 'Done.', pending: r.pending });
      loadPending();
    } finally { setWorking(null); }
  });
  const creatureTurn = () => act.run(async () => { await w.call('POST', '/active/turn', { combatant: now?.id }); await st.reload(); });

  const recent = thoughts.filter((t) => t.kind !== 'do' && t.kind !== 'heard').slice(-4).reverse();
  const doneCount = (log.data?.log ?? []).filter((r) => r.status === 'done').length;
  const first = cards[0];

  return (
    <TableCard id="minerva" title="Minerva" icon="fa-brain" link={['active', 'Settings']} tone={waiting ? 'gold' : 'teal'} badge={waiting ? `${waiting} waiting` : mode}>
      <div className="mv-mode row" role="radiogroup" aria-label="Minerva's mode">
        <span className="tb-seg">
          <button type="button" role="radio" aria-checked={!active} className={!active ? 'on' : ''} disabled={act.busy} onClick={() => void setMode('assistant')} data-testid="mv-mode-assistant" title="Acts only when you ask; changes wait for your OK">Assistant</button>
          <button type="button" role="radio" aria-checked={active} className={active ? 'on' : ''} disabled={act.busy} onClick={() => void setMode('active')} data-testid="mv-mode-active" title="Listens while recording and acts on what it hears, by your Auto / Ask / Off settings">Active</button>
        </span>
        <span className="tiny muted grow mv-status">{active ? (s?.recording ? 'Listening' : 'Not recording') : 'Acts when asked'}</span>
      </div>

      {s?.recording && <RoomMicCard s={s} reload={st.reload} compact />}

      {/* Only the oldest waiting card sits here, short; the rest (and each card's full detail) are in the thoughts window. */}
      {first && <WaitingList cards={[first]} pending={[]} reloadCards={st.reload} reloadPending={loadPending} testId="mv-waiting" itemId="mv" compact />}
      {(cards.length > 1 || pending.length > 0) && (
        <div className="row small mv-more" data-testid="mv-chat-waiting">
          <i className="fa-solid fa-hand" aria-hidden="true" />
          <span className="grow">{[cards.length > 1 ? `${cards.length - 1} more card${cards.length === 2 ? '' : 's'}` : '', pending.length ? `${pending.length} chat change${pending.length === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ')} waiting</span>
          <button type="button" className="btn small" onClick={openThoughts}>Review</button>
        </div>
      )}

      <div className="mv-tabs tb-seg" role="tablist" aria-label="Minerva">
        {([['help', 'Help'], ['did', `Did${doneCount ? ` ${doneCount}` : ''}`], ['think', 'Thinking']] as const).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)} data-testid={`mv-tab-${id}`}>{label}</button>
        ))}
      </div>

      <div className="mv-pane" role="tabpanel">
        {tab === 'help' && <>
          <div className="mv-quick" data-testid="mv-quick">
            {creatureUp && <button type="button" className="btn small primary" disabled={act.busy} onClick={() => void creatureTurn()} data-testid="mv-turn"><i className="fa-solid fa-dragon" aria-hidden="true" /> {now.name}'s turn</button>}
            {QUICK.map((q) => (
              <button key={q.id} type="button" className="btn small" disabled={act.busy} onClick={() => void runTask(q.label, q.prompt)} data-testid={`mv-q-${q.id}`}><i className={`fa-solid ${q.icon}`} aria-hidden="true" /> {q.label}</button>
            ))}
          </div>
          <form className="row mv-ask" onSubmit={(e) => { e.preventDefault(); const q = ask.trim(); if (q) { setAsk(''); void runTask(q.slice(0, 40), q); } }}>
            <input value={ask} onChange={(e) => setAsk(e.target.value)} placeholder="Ask Minerva…" aria-label="Ask Minerva" maxLength={500} data-testid="mv-ask" />
            <button type="submit" className="btn small" disabled={act.busy || !ask.trim()}>Ask</button>
          </form>
          {working && <p className="small muted" role="status" data-testid="mv-working"><span className="live-dot" /> On it: {working}…</p>}
          {answer && (
            <div className="mv-answer" data-testid="mv-answer">
              <div className="row"><b className="small">{answer.q}</b><span className="grow" /><button type="button" className="btn small ghost" aria-label="Clear the answer" onClick={() => setAnswer(null)}>✕</button></div>
              <div className="small" style={{ whiteSpace: 'pre-wrap' }}>{answer.reply}</div>
              {answer.pending > 0 && <div className="tiny muted">{answer.pending} change{answer.pending === 1 ? '' : 's'} waiting for your OK.</div>}
            </div>
          )}
        </>}
        {tab === 'did' && <DoneList rows={log.data?.log ?? []} reload={log.reload} limit={8} />}
        {tab === 'think' && <>
          {recent.length ? (
            <ul className="mv-thoughts" data-testid="mv-thoughts">{recent.map((t) => <li key={t.id} className={`k-${t.kind}`}><span className="tiny faint">{clock(t.at)}</span> {t.text}</li>)}</ul>
          ) : <p className="tiny muted">Quiet so far.</p>}
          <button type="button" className="btn small ghost" onClick={openThoughts} data-testid="mv-open-thoughts">Open the thoughts window</button>
        </>}
        {act.error && <div className="tiny" style={{ color: 'var(--danger-text)' }}>{act.error}</div>}
      </div>
    </TableCard>
  );
}
