// The focus view: one plain screen for a player at the table. Whose turn it is, my HP and conditions, the last rolls and
// four big buttons. The app's own pop-ups (quick events, the safety Pause) still come over it. Everything shown comes
// from the reads the player already has: the glance, their sheet, the table chat and the players' transcript.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { ErrorBox, Loading, useAction } from '../../ui/index.tsx';
import { DiceRoll } from '../../ui/DiceRoll.tsx';
import { openChat } from '../../ui/Chats.tsx';
import { usePrefs } from './usePrefs.ts';

interface Glance { name: string; combat: { active: boolean; round: number | null; myTurn: boolean; turnName: string | null }; quick: { id: string; title: string; answered?: boolean }[] }
interface Sheet { hp: number | null; maxHp: number | null; tempHp: number; conditions: string[] }
interface Combat { active: boolean; currentId?: string | null; combatants?: { id: string; mine?: boolean }[] }
interface Chat { messages: { id: string; authorId: string; kind: string; deleted: boolean; hidden: boolean; roll: { expr: string; total: number; note: string } | null }[] }
interface Line { id: string; rev: number; start: number; speaker: string; text: string; removed?: boolean }

/** Am I the next one in the order the table can see? */
export function upNext(c: Combat | null): boolean {
  const list = c?.combatants ?? [];
  const at = list.findIndex((x) => x.id === c?.currentId);
  return !!c?.active && at >= 0 && list.length > 1 && !!list[(at + 1) % list.length].mine;
}

export function FocusPage() {
  const { w, info, nameOf } = useWorld();
  const p = usePrefs();
  const base = `/w/${info.slug}`;
  const g = useLoad(() => w.call<Glance>('GET', '/glance'), [w], ['combat', 'quick-event', 'sheet', 'settings']);
  const sheet = useLoad(() => w.call<Sheet>('GET', '/sheet/me'), [w], ['sheet', 'combat']);
  const combat = useLoad(() => w.combat() as Promise<Combat>, [w], ['combat']);
  const chat = useLoad(() => w.call<Chat>('GET', '/sessionchat/chat/table?limit=40'), [w], ['chat', 'chat-session']);
  const [rolling, setRolling] = useState(false);
  const [mine, setMine] = useState('');
  const act = useAction();

  // data-quiet: panels that open by themselves (the Squire on your turn) stay shut while this view is up.
  useEffect(() => {
    const d = document.documentElement.dataset;
    d.a11yFocus = 'on'; d.quiet = 'on';
    return () => { delete d.a11yFocus; delete d.quiet; };
  }, []);

  const c = g.data?.combat;
  const s = sheet.data;
  const rolls = (chat.data?.messages ?? []).filter((m) => m.roll && !m.deleted && !m.hidden).slice(-2).reverse();
  const low = s?.hp !== null && s?.hp !== undefined && !!s.maxHp && s.hp <= s.maxHp / 4;
  const next = !c?.myTurn && upNext(combat.data);
  const open = (g.data?.quick ?? []).filter((q) => !q.answered);

  const roll = (bonus: number, shown: number | null) => act.run(async () => {
    const plus = bonus ? `${bonus > 0 ? '+' : '-'}${Math.abs(bonus)}` : '';
    if (shown !== null) {
      // Real dice: nothing to roll, so the table chat is told the number in words (when a session runs).
      if (chat.data && (chat.data as any).session) await w.call('POST', '/sessionchat/chat/table', { body: `I rolled ${shown} on the d20${plus ? `, ${shown + bonus} with my bonus` : ''}` });
      setMine(`You rolled ${shown + bonus}${plus ? ` (${shown} on the die)` : ''}`);
    } else {
      const r = await w.call<{ roll: { total: number; terms: { dice: number[] }[] } }>('POST', '/glance/roll', { dice: `1d20${plus}` });
      setMine(`You rolled ${r.roll.total}${plus ? ` (${r.roll.terms[0].dice[0]} on the die)` : ''}`);
    }
    setRolling(false);
    await chat.reload();
  });

  if (g.error) return <div className="a11y-focus"><ErrorBox error={g.error} /><Link className="btn" to={base}>Leave focus view</Link></div>;
  if (!g.data) return <div className="a11y-focus"><Loading /></div>;
  return (
    <div className="a11y-focus" data-testid="focus-view">
      <div className="row between" style={{ flexWrap: 'nowrap' }}>
        <h1 style={{ fontSize: 22, minWidth: 0, overflowWrap: 'anywhere' }}>{g.data.name}</h1>
        <Link className="btn" to={base} data-testid="focus-leave"><i className="fa-solid fa-xmark" aria-hidden="true" /> Leave</Link>
      </div>
      <div className={`a11y-turn${c?.myTurn ? ' mine' : next ? ' next' : ''}`} role="status" data-testid="focus-turn">
        {!c?.active ? 'No fight right now' : c.myTurn ? 'It is your turn!' : next ? 'You are next' : c.turnName ? `${c.turnName}’s turn` : 'Not your turn yet'}
      </div>
      {open.length > 0 && <div className="note" role="status">The GM is asking you: <strong>{open[0].title}</strong></div>}
      {s && (
        <div className="stack">
          <div className="a11y-hp" data-testid="focus-hp">
            {s.hp === null ? <span className="muted">Your HP is not set</span> : <><b>{s.hp}</b><span>{s.maxHp ? `of ${s.maxHp} HP` : 'HP'}{s.tempHp ? `, ${s.tempHp} temporary` : ''}{low ? (s.hp === 0 ? ' · down' : ' · low') : ''}</span></>}
          </div>
          {s.hp !== null && !!s.maxHp && <div className={`a11y-bar${low ? ' low' : ''}`} aria-hidden="true"><div style={{ width: `${Math.max(0, Math.min(100, (s.hp / s.maxHp) * 100))}%` }} /></div>}
          {s.conditions.length > 0 && <div className="a11y-conds" aria-label="Your conditions">{s.conditions.map((x) => <span key={x}>{x}</span>)}</div>}
        </div>
      )}
      {p.captions && <Captions />}
      <div className="stack tight" aria-label="Last rolls" data-testid="focus-rolls">
        {mine && <strong role="status" style={{ fontSize: 20 }}>{mine}</strong>}
        {rolls.map((m) => <span key={m.id} className="muted" style={{ fontSize: 17 }}>{nameOf(m.authorId)} rolled {m.roll!.total}{m.roll!.note ? `, ${m.roll!.note}` : ''}</span>)}
      </div>
      <ErrorBox error={act.error} />
      {rolling && <div className="card"><DiceRoll die={20} editBonus busy={act.busy} testid="focus-roll" onRoll={(x) => void roll(x.bonus ?? 0, 'rolls' in x ? x.rolls[0] : null)} extra={<button type="button" className="btn small ghost" onClick={() => setRolling(false)}>Cancel</button>} /></div>}
      <div className="a11y-big">
        <button type="button" className="btn primary" aria-expanded={rolling} onClick={() => setRolling((v) => !v)} data-testid="focus-d20"><i className="fa-solid fa-dice-d20" aria-hidden="true" /> Roll a d20</button>
        <button type="button" className="btn" onClick={() => openChat('table')}><i className="fa-solid fa-comment-dots" aria-hidden="true" /> Table chat</button>
        <Link className="btn" to={`${base}/sheet`}><i className="fa-solid fa-id-card" aria-hidden="true" /> My sheet</Link>
        <Link className="btn" to={`${base}/ask`}><i className="fa-solid fa-circle-question" aria-hidden="true" /> Ask the GM</Link>
      </div>
    </div>
  );
}

/** The last things said at the table, in big letters: the lines this player may read, as the transcript shows them. */
function Captions() {
  const { w, on } = useWorld();
  const st = useLoad(async () => {
    const s = await w.call<{ recording: boolean; session: { id: string } | null }>('GET', '/audio/status');
    if (!s.recording || !s.session) return { live: false, lines: [] as Line[] };
    return { live: true, lines: (await w.call<{ lines: Line[] }>('GET', `/audio/sessions/${s.session.id}/lines`)).lines.slice(-20) };
  }, [w], ['recording']);
  const { setData } = st;
  useEffect(() => on(['transcript-line'], (e) => {
    const d = e.data as Line;
    setData((cur) => {
      if (!cur?.live) return cur;
      const old = cur.lines.find((l) => l.id === d.id);
      if (old && !d.removed && old.rev > d.rev) return cur;
      const rest = cur.lines.filter((l) => l.id !== d.id);
      return { ...cur, lines: d.removed ? rest : [...rest, d].sort((a, b) => a.start - b.start).slice(-20) };
    });
  }), [on, setData]);
  if (!st.data) return null;
  const last = st.data.lines.slice(-3);
  return (
    <div className="a11y-caps" aria-label="Live captions" data-testid="focus-captions">
      {!st.data.live ? <span className="muted">Captions start when the GM records the session.</span>
        : last.length ? last.map((l) => <span key={l.id}><strong>{l.speaker}:</strong> {l.text}</span>) : <span className="muted">Listening…</span>}
    </div>
  );
}
