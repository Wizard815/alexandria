// The player's tavern page, phone first: your seat with big Roll / Re-roll / Bank buttons, the pot, whose turn it is,
// a turn timer and every roll so far; watch a gambler for a tell, call a cheat, or try one yourself (the GM decides).
// Everything comes from the player's own view of the table: other seats' hidden dice, purses, temperaments and cheats
// never reach this page.
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { Empty, ErrorBox, Field, Loading, Modal, PageHead, useAction, useToast } from '../../ui/index.tsx';
import { Avatar, DiceRow, History, Log, PHASE_LABEL, Paytable, STATUS_LABEL, Timer, Wheel, lastSpin, lastSpinRec, money, useLeft } from './Dice.tsx';
import { MoveBar } from './Moves.tsx';
import { BlackjackTable } from './Blackjack.tsx';
import type { Ask, Config, Move, Seat, Table } from './types.ts';
import { SheetDiceRoll } from '../sheet/bonuses.tsx';
import type { DiceSpend } from '../../ui/DiceRoll.tsx';
import './tavern.css';

type Act = { kind: 'tell' | 'accuse' | 'cheat'; seat?: Seat };

/** Every game the player can see, at a glance: your own first (your turn on top), then each casino's tables, then the rest. */
function Overview({ tables, pick }: { tables: Table[]; pick: (id: string) => void }) {
  const yourTurn = (t: Table) => t.mySeats.some((id) => t.moves[id]?.length);
  const mine = tables.filter((t) => t.mySeats.length || t.waiting?.some((x) => x.you)).sort((a, b) => Number(yourTurn(b)) - Number(yourTurn(a)));
  const rest = tables.filter((t) => !mine.includes(t));
  const groups = new Map<string, Table[]>();
  for (const t of rest) { const k = t.casino?.name ?? 'At the tavern'; groups.set(k, [...(groups.get(k) ?? []), t]); }
  const card = (t: Table) => {
    const seated = t.seats.filter((s) => s.kind !== 'house').length;
    const state = yourTurn(t) ? 'Your turn' : t.mySeats.length ? 'You are playing' : t.waiting?.some((x) => x.you) ? 'You are next in' : t.status === 'setup' ? 'Taking seats' : t.status === 'done' ? 'Between games' : `Round ${t.round} of ${t.game.rounds}`;
    const stakes = t.game.mode === 'pot' ? (t.game.buyInCp ? `Buy-in ${money(t.game.buyInCp)}` : 'No buy-in') : t.game.stake ? `Bets ${money(t.game.stake.minCp)} to ${money(t.game.stake.maxCp)}` : 'Against the House';
    return (
      <button key={t.id} type="button" className={`tv-game-card${yourTurn(t) ? ' turn' : ''}${t.mySeats.length ? ' mine' : ''}`} onClick={() => pick(t.id)} data-testid="tavern-game-card">
        <span className="tv-game-kind" aria-hidden="true"><i className={`fa-solid ${t.game.dice.kind === 'cards' ? 'fa-heart' : t.game.dice.kind === 'wheel' ? 'fa-circle-dot' : t.game.dice.kind === 'reels' ? 'fa-gem' : 'fa-dice'}`} /></span>
        <span className="stack tight">
          <b>{t.name}</b>
          <span className="small muted">{t.game.name}{t.casino?.highLimit ? ' · high limit' : ''} · {stakes}</span>
          <span className="small">{state} · {seated} at the table{t.game.mode === 'pot' && t.potCp ? ` · pot ${money(t.potCp)}` : ''}</span>
        </span>
      </button>
    );
  };
  return (
    <div className="stack" data-testid="tavern-overview">
      {mine.length > 0 && <section className="stack tight"><h2 className="tv-group">Your games</h2><div className="tv-game-grid">{mine.map(card)}</div></section>}
      {[...groups.entries()].map(([name, list]) => {
        const sign = list[0].casino?.sign;
        return (
          <section key={name} className="stack tight">
            <h2 className="tv-group">{name}{list[0].casino?.hours && <span className="small muted"> · {list[0].casino.hours}</span>}</h2>
            {sign ? <p className="small" data-testid="tavern-casino-closed"><span className="chip red">Closed</span> {sign.replace(/^Closed\. /, '')}</p> : <div className="tv-game-grid">{list.map(card)}</div>}
          </section>
        );
      })}
    </div>
  );
}

export function PlayerTavern() {
  const { w, info } = useWorld();
  const list = useLoad<{ tables: Table[]; config: Config }>(() => w.call('GET', '/tavern/tables'), [w], ['tavern', 'settings', 'coin']);
  // The open game lives in the address (?table=), so a reload or a shared link keeps it.
  const [params, setParams] = useSearchParams();
  const sel = params.get('table') ?? '';
  const setSel = (id: string) => setParams(id ? { table: id } : {});
  if ((info.settings as any).tavernOn !== true) return <div className="page stack"><PageHead title="Tavern games" /><Empty>There are no tavern games in this world.</Empty></div>;
  if (!list.data) return <div className="page"><ErrorBox error={list.error} />{!list.error && <Loading what="the tables" />}</div>;
  const tables = list.data.tables;
  const cur = tables.length === 1 ? tables[0] : tables.find((t) => t.id === sel);
  return (
    <div className="page stack tv-player">
      <PageHead title="Tavern games" lead="Dice, cards and the wheel at the tavern: bet, push your luck, and keep an eye on the others." popout={false} />
      {!tables.length ? <Empty>No games are open right now. Your Game Master opens them.</Empty>
        : !cur ? <Overview tables={tables} pick={setSel} />
        : <>
          {tables.length > 1 && <button type="button" className="btn small ghost tv-back" onClick={() => setSel('')} data-testid="tavern-all-games"><i className="fa-solid fa-arrow-left" aria-hidden="true" /> All games</button>}
          <PlayerTable key={cur.id} table={cur} config={list.data.config} reload={list.reload} />
        </>}
    </div>
  );
}

function PlayerTable({ table: t, config, reload }: { table: Table; config: Config; reload: () => Promise<void> }) {
  const { w } = useWorld();
  const act = useAction();
  const { toast, toastNode } = useToast();
  const [ask, setAsk] = useState<Act | null>(null);
  const [payFrom, setPayFrom] = useState<'self' | 'party'>('self');
  const me = t.seats.find((s) => t.mySeats.includes(s.id));
  const call = (fn: () => Promise<unknown>) => act.run(async () => { await fn(); await reload(); });
  const play = (m: Move) => call(() => w.call('POST', `/tavern/tables/${t.id}/move`, { seat: me?.id, move: m }));
  const myTurn = !!me && (t.moves[me.id]?.length ?? 0) > 0;
  const turn = t.pending.map((id) => t.seats.find((s) => s.id === id)?.name).filter(Boolean) as string[];
  const others = t.seats.filter((s) => s.id !== me?.id);
  const buyIn = t.game.buyInCp + t.game.anteCp;
  // Twenty-one with cards is laid out as a blackjack table (the House on top, every spot, you at the bottom).
  const bj = t.game.dice.kind === 'cards' && t.game.mode === 'house';
  return (
    <section className={`card stack tv-table${myTurn ? ' my-turn' : ''}`} aria-label={t.name}>
      {toastNode}
      <div className="row between">
        <div className="stack tight">
          <h2 style={{ margin: 0 }}>{t.name}</h2>
          <span className="small muted">{t.game.name} · {STATUS_LABEL[t.status]}{t.status === 'playing' ? ` · round ${t.round} of ${t.game.rounds}` : ''}</span>
        </div>
        {t.game.mode === 'pot' ? <div className="tv-pot" aria-label="Pot"><span className="tiny muted">Pot</span><b>{money(t.potCp)}</b></div> : <div className="tv-pot" aria-label="Against the House"><span className="tiny muted">Against</span><b>the House</b></div>}
      </div>
      <ErrorBox error={act.error} />

      {t.status === 'setup' && (
        <div className="stack tight">
          <p className="small">{t.game.summary}</p>
          <p className="small muted">{buyIn ? `Buy-in ${money(buyIn)}.` : t.game.stake ? `Bets from ${money(t.game.stake.minCp)} to ${money(t.game.stake.maxCp)}.` : 'No buy-in.'} Seated: {t.seats.filter((s) => s.kind !== 'house').map((s) => s.name).join(', ') || 'nobody yet'}.</p>
          {me ? (
            <div className="row"><span className="chip gold">You have a seat</span><button type="button" className="btn small ghost" disabled={act.busy} onClick={() => void call(() => w.call('POST', `/tavern/tables/${t.id}/leave`))}>Get up</button></div>
          ) : t.casino?.sign ? (
            <p className="small"><span className="chip red">Closed</span> {t.casino.sign.replace(/^Closed\. /, '')}</p>
          ) : t.open && config.playerJoin ? (
            <div className="row">
              {config.partyPouch && (
                <select className="input" aria-label="Pay from" value={payFrom} onChange={(e) => setPayFrom(e.target.value as 'self' | 'party')}><option value="self">My purse</option><option value="party">Party pouch</option></select>
              )}
              <button type="button" className="btn primary tv-big" disabled={act.busy} onClick={() => void call(() => w.call('POST', `/tavern/tables/${t.id}/join`, { payFrom }))}>Take a seat</button>
            </div>
          ) : <p className="small muted">The Game Master seats people at this table.</p>}
        </div>
      )}

      {t.status !== 'setup' && !me && t.casino?.sign && <p className="small tv-casino-join" data-testid="tavern-casino-closed"><span className="chip red">Closed</span> {t.casino.sign.replace(/^Closed\. /, '')}</p>}
      {t.status !== 'setup' && !me && t.casino?.sim && !t.casino.sign && (
        <div className="row between tv-casino-join" data-testid="tavern-casino-join">
          {t.waiting?.some((x) => x.you) ? <>
            <span className="small"><span className="chip gold">Waiting</span> You sit down when this game ends.</span>
            <button type="button" className="btn small ghost" disabled={act.busy} onClick={() => void call(() => w.call('POST', `/tavern/tables/${t.id}/leave`))}>Stop waiting</button>
          </> : config.playerJoin && t.open ? <>
            <span className="small">{t.casino.name}: {t.status === 'done' ? 'between games' : 'a game is on'}. Join the next one.</span>
            <button type="button" className="btn primary" disabled={act.busy} onClick={() => void call(() => w.call('POST', `/tavern/tables/${t.id}/join`, { payFrom }))}>Join the next game</button>
          </> : null}
        </div>
      )}
      {t.status !== 'setup' && (
        <>
          <div className={`tv-turn${myTurn ? ' you' : ''}`} aria-live="polite">
            {t.status === 'paused' ? 'The game is paused.' : t.status === 'done' ? (t.result?.text ?? 'The game is over.') : myTurn ? (t.phase === 'stake' ? 'Your bet.' : t.phase === 'roll' ? 'Roll your dice!' : t.phase === 'bet' ? 'Your call.' : t.game.dice.kind === 'cards' ? 'Hit or stand?' : 'Your roll!') : turn.length ? `Waiting on ${turn.join(', ')}.` : PHASE_LABEL[t.phase]}
          </div>
          {myTurn && <Timer deadline={t.deadline} total={t.turnSecs} />}
          {t.game.wheel && <div className="tv-wheel-3d"><Wheel order={t.game.wheel} ball={lastSpin(t)} spinKey={lastSpinRec(t)?.round} size={240} /></div>}
        </>
      )}

      {bj && t.status !== 'setup' && <BlackjackTable table={t} me={me} />}
      {me && t.status !== 'setup' && (
        <div className="stack tight tv-me">
          <div className="row between">
            <span><b>You</b>{me.status !== 'in' ? <span className="chip red tiny"> {me.status}</span> : null}{me.folded ? <span className="chip tiny"> folded</span> : null}</span>
            <span className="small muted">{t.game.mode === 'house' ? `Won ${money(me.wonCp)}` : `Score ${me.total}`} · in {money(me.inCp)}{me.purseCp !== undefined ? ` · ${me.payFrom === 'party' ? 'party pouch' : 'purse'} ${money(me.purseCp)}` : ''}</span>
          </div>
          {myTurn ? <MoveBar table={t} seat={me} play={(m) => void play(m)} busy={act.busy} hideHand={bj} /> : !bj && me.hand && me.hand.dice.length > 0 && (
            <div className="row"><DiceRow dice={t.game.dice} values={me.hand.dice} size="lg" /><span className="tv-value">{t.game.wheel ? '' : me.hand.value ?? ''}{me.hand.bust ? ' · bust' : me.hand.done && !t.game.wheel ? ' · done' : ''}</span></div>
          )}
          {!bj && (!me.hand || !me.hand.dice.length) && me.history.length > 0 && t.game.mode === 'house' && (() => {
            const last = me.history[me.history.length - 1];
            return <span className="row small muted" data-testid="tavern-last">Last {t.game.dice.kind === 'reels' ? 'pull' : t.game.dice.kind === 'wheel' ? 'spin' : 'hand'}: <DiceRow dice={t.game.dice} values={last.dice} size="sm" />{t.game.dice.kind === 'cards' && last.value !== null ? ` ${last.value}` : ''}{last.bust ? ' bust' : ''}</span>;
          })()}
          {!!me.hand?.stakeCp && <span className="small">Your bet: {money(me.hand.stakeCp)}{me.hand.pickLabel ? ` on ${me.hand.pickLabel}` : ''}{me.hand.doubled ? ' (doubled)' : ''}{me.hand.revealed ? (me.hand.paidCp ? ` · paid ${money(me.hand.paidCp)}` : ' · lost') : ''}</span>}
        </div>
      )}

      {t.status !== 'setup' && (
        <ul className="tv-seats" aria-label="At the table">
          {others.filter((s) => !bj || s.kind !== 'house').map((s) => (
            <li key={s.id} className={`tv-seat${t.pending.includes(s.id) ? ' turn' : ''}${s.status !== 'in' ? ' out' : ''}`}>
              <Avatar seat={s} />
              <div className="stack tight grow" style={{ minWidth: 0 }}>
                <span className="row between"><b className="tb-ellipsis">{s.name}</b><span className="small">{t.game.mode === 'house' ? (s.kind === 'house' ? '' : s.wonCp ? `Won ${money(s.wonCp)}` : '') : `Score ${s.total}`}</span></span>
                {!bj && s.hand && s.hand.dice.length > 0 && <span className="row"><DiceRow dice={t.game.dice} values={s.hand.dice} size="sm" /><span className="small muted">{s.hand.bust ? 'bust' : s.hand.value ?? ''}</span></span>}
                {s.tell && <span className="tiny tv-tell"><i className="fa-solid fa-eye" aria-hidden="true" /> {s.name} {s.tell}</span>}
                {s.status !== 'in' && <span className="tiny muted">{s.status === 'caught' ? 'Caught cheating' : s.status === 'paused' ? 'Sitting out' : 'Out'}</span>}
              </div>
              {me && s.kind === 'npc' && s.status === 'in' && t.status !== 'done' && (
                <span className="stack tight">
                  <button type="button" className="btn small ghost" onClick={() => setAsk({ kind: 'tell', seat: s })} title="Perception or Insight against their tell"><i className="fa-solid fa-eye" aria-hidden="true" /> Watch</button>
                  {t.status === 'playing' && <button type="button" className="btn small ghost" onClick={() => setAsk({ kind: 'accuse', seat: s })} title="Insight or Perception against their Sleight of Hand"><i className="fa-solid fa-hand" aria-hidden="true" /> Call cheat</button>}
                </span>
              )}
              {me && s.kind === 'player' && s.status === 'in' && t.status === 'playing' && <button type="button" className="btn small ghost" onClick={() => setAsk({ kind: 'accuse', seat: s })}><i className="fa-solid fa-hand" aria-hidden="true" /> Call cheat</button>}
            </li>
          ))}
        </ul>
      )}

      {me && t.status === 'playing' && t.options.cheating && config.cheating && (
        <button type="button" className="btn small ghost" onClick={() => setAsk({ kind: 'cheat' })}><i className="fa-solid fa-hand-sparkles" aria-hidden="true" /> Try a trick (Sleight of Hand)</button>
      )}
      {!!t.asks?.length && <MyAsks asks={t.asks} seats={t.seats} />}

      {me && me.history.length > 0 && (
        <details className="tv-more" open={t.status === 'done'}>
          <summary>Your rolls</summary>
          <History dice={t.game.dice} history={me.history} />
        </details>
      )}
      <details className="tv-more">
        <summary>The table so far</summary>
        <Log lines={t.log} />
      </details>
      <details className="tv-more">
        <summary>How {t.game.name} works</summary>
        <p className="small">{t.game.summary}</p>
        <ul className="small">{t.game.rules.map((r, i) => <li key={i}>{r}</li>)}</ul>
        {t.game.odds && <Paytable odds={t.game.odds} />}
      </details>
      {ask && <AskModal table={t} act={ask} onClose={() => setAsk(null)} done={(text) => { setAsk(null); toast(text); void reload(); }} />}
    </section>
  );
}

function MyAsks({ asks, seats }: { asks: Ask[]; seats: Seat[] }) {
  const name = (id: string | null) => seats.find((s) => s.id === id)?.name ?? 'someone';
  return (
    <ul className="tv-asks small" aria-label="What you tried">
      {asks.slice(0, 6).map((a) => (
        <li key={a.id}>
          {a.kind === 'tell' ? `You watched ${name(a.target)} (${a.note} ${a.roll}): ${a.outcome === 'noticed' ? 'you spotted something.' : 'nothing.'}`
            : a.kind === 'accuse' ? `You called ${name(a.target)} out (${a.note} ${a.roll}): ${a.outcome === 'caught' ? 'caught!' : 'nothing found.'}`
              : `Your trick (Sleight of Hand ${a.roll}): ${a.outcome === 'waiting' ? 'waiting on the GM' : a.outcome === 'approved' ? 'the GM let it happen; your next roll is loaded' : 'the GM said no'}.`}
        </li>
      ))}
    </ul>
  );
}

function AskModal({ table: t, act: a, onClose, done }: { table: Table; act: Act; onClose: () => void; done: (text: string) => void }) {
  const { w } = useWorld();
  const run = useAction();
  const [skill, setSkill] = useState<'insight' | 'perception'>(a.kind === 'tell' ? 'perception' : 'insight');
  const [note, setNote] = useState('');
  const title = a.kind === 'tell' ? `Watch ${a.seat!.name}` : a.kind === 'accuse' ? `Call ${a.seat!.name} a cheat` : 'Try a trick';
  const check = a.kind === 'cheat' ? 'Sleight of Hand' : skill === 'perception' ? 'Perception' : 'Insight';
  // The app's one roll prompt: roll here (the server rolls) or tap the d20 rolled at the table. The bonus starts from
  // the sheet's Skills and bonuses, and the player may change it.
  const roll = (x: DiceSpend) => void run.run(async () => {
    const body = { seat: a.seat?.id, skill, bonus: x.bonus ?? 0, note, ...('rolls' in x ? { d20: x.rolls[0] } : {}) };
    const r: any = await w.call('POST', `/tavern/tables/${t.id}/${a.kind}`, body);
    done(r?.text ?? 'Done');
  });
  return (
    <Modal title={title} onClose={onClose}>
      <div className="stack">
        <p className="small muted">
          {a.kind === 'tell' ? `Roll ${check} to spot a habit that gives them away. You can study each gambler once a game.`
            : a.kind === 'accuse' ? `Your ${check} against their Sleight of Hand. Catch a cheat and they are thrown out; call it wrong and nothing happens, but they will know.`
              : 'Roll Sleight of Hand now. The Game Master decides whether it works, and the House may notice.'}
        </p>
        {a.kind !== 'cheat' && (
          <div className="row" role="radiogroup" aria-label="Skill">
            {(['perception', 'insight'] as const).map((k) => <button key={k} type="button" role="radio" aria-checked={skill === k} className={`btn small${skill === k ? ' primary' : ''}`} onClick={() => setSkill(k)}>{k === 'perception' ? 'Perception' : 'Insight'}</button>)}
          </div>
        )}
        {a.kind === 'cheat' && <Field label="What you do (the GM reads it)"><input className="input" value={note} maxLength={200} placeholder="Palm a die and swap it" onChange={(e) => setNote(e.target.value)} /></Field>}
        <SheetDiceRoll key={check} check={check} die={20} label={check} editBonus bonusLabel={`${check} bonus`} busy={run.busy} onRoll={roll} testid="tavern-roll"
          extra={<button type="button" className="btn ghost" onClick={onClose}>Cancel</button>} />
        <ErrorBox error={run.error} />
      </div>
    </Modal>
  );
}

/** On the player's home: your turn at a table, or a table taking seats. */
export function TavernCard() {
  const { w, info } = useWorld();
  const on = (info.settings as any).tavernOn === true && info.role === 'player';
  const list = useLoad<{ tables: Table[] } | null>(() => (on ? w.call('GET', '/tavern/tables') : Promise.resolve(null)), [w, on], ['tavern']);
  const tables = list.data?.tables ?? [];
  const mine = tables.filter((t) => t.mySeats.length && t.status !== 'done');
  const open = tables.filter((t) => !t.mySeats.length && t.open && t.status === 'setup');
  if (!on || (!mine.length && !open.length)) return null;
  const myTurn = mine.find((t) => t.mySeats.some((id) => t.moves[id]?.length));
  return (
    <section className={`card stack tight tv-home${myTurn ? ' my-turn' : ''}`} data-testid="tavern-card">
      <h2 style={{ margin: 0 }}><i className="fa-solid fa-dice" aria-hidden="true" /> Tavern games</h2>
      {myTurn ? <TurnLine table={myTurn} /> : mine.length ? <p className="small">{mine[0].name}: {mine[0].game.name}, {STATUS_LABEL[mine[0].status].toLowerCase()}. Pot {money(mine[0].potCp)}.</p> : <p className="small">{open[0].name} is taking seats for {open[0].game.name}.</p>}
      <Link className="btn primary" to={`/w/${info.slug}/tavern`}>{myTurn ? 'Take your turn' : 'Go to the tables'}</Link>
    </section>
  );
}
function TurnLine({ table }: { table: Table }) {
  const left = useLeft(table.deadline);
  return <p className="small"><b>Your turn</b> at {table.name} ({table.game.name}). Pot {money(table.potCp)}.{left !== null ? ` ${left}s left.` : ''}</p>;
}
