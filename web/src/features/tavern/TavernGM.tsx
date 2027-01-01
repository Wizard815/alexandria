// The House screen: the Game Master's page for tavern games. Set up tables (a game, players, gamblers from the roster
// or new ones), start, pause and end them, see everything hidden (every die, purse, temperament, loaded roll and tell),
// play the moves of gamblers you run yourself, put a seat out, set a score, approve or refuse a player's trick, and
// keep the roster of regulars and the world's own games.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { parseCoins, when } from '../../lib/format.ts';
import { Empty, ErrorBox, Field, Loading, Modal, PageHead, Tabs, useAction, useToast } from '../../ui/index.tsx';
import { Toggle } from './Toggle.tsx';
import { Avatar, DiceRow, History, Log, PHASE_LABEL, Paytable, STATUS_LABEL, Timer, Wheel, lastSpin, lastSpinRec, money } from './Dice.tsx';
import { MoveBar } from './Moves.tsx';
import type { Config, GameEntry, Move, Npc, Seat, Table } from './types.ts';
import { MoreMenu } from '../../ui/MoreMenu.tsx';
import { BlackjackTable } from './Blackjack.tsx';
import { Casinos } from './Casinos.tsx';
import './tavern.css';

const PACE = ['Instant', '1 second', '2 seconds', '3 seconds'];
const TEMPER: Record<string, string> = { cautious: 'Cautious', steady: 'Steady', reckless: 'Reckless', 'sore-loser': 'Sore loser', cheat: 'Cheat' };

export default function TavernGM() {
  const { w, info } = useWorld();
  const [tab, setTab] = useState<'casinos' | 'tables' | 'npcs' | 'games' | 'results'>('tables');
  const config = useLoad<Config>(() => w.call('GET', '/tavern/config'), [w], ['settings']);
  const on = (info.settings as any).tavernOn === true;
  return (
    <div className="page wide stack tv-house">
      <PageHead title="Tavern games" lead="The House: dice games at the tavern with the players and NPC gamblers. You see every hidden die, purse and loaded roll; the players see only their own." />
      {!on ? <Empty>Tavern games are off. Turn on the Tavern games rule under <Link to={`/w/${info.slug}/gm/house-rules`}>Mods & rules</Link>.</Empty> : !config.data ? <><ErrorBox error={config.error} />{!config.error && <Loading />}</> : <>
        <Tabs label="Tavern" value={tab} onChange={setTab} items={[['casinos', 'Buildings'], ['tables', 'Tables'], ['npcs', 'Gamblers'], ['games', 'Games'], ['results', 'Past games']]} />
        {tab === 'casinos' && <Casinos config={config.data} />}
        {tab === 'tables' && <Tables config={config.data} />}
        {tab === 'npcs' && <Gamblers config={config.data} />}
        {tab === 'games' && <Games config={config.data} reload={config.reload} />}
        {tab === 'results' && <Results />}
      </>}
    </div>
  );
}

// ---- tables -----------------------------------------------------------------------------------------------------------

function Tables({ config }: { config: Config }) {
  const { w } = useWorld();
  const [all, setAll] = useState(false);
  const list = useLoad<{ tables: Table[] }>(() => w.call('GET', '/tavern/tables', undefined, all ? { all: '1' } : undefined), [w, all], ['tavern', 'tavern-gm', 'coin']);
  const npcs = useLoad<Npc[]>(() => w.call('GET', '/tavern/npcs'), [w], ['tavern', 'tavern-gm']);
  const [making, setMaking] = useState(false);
  return (
    <div className="stack">
      <div className="row between">
        <button type="button" className="btn primary" onClick={() => setMaking(true)}>＋ New table</button>
        <label className="small"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Show finished tables</label>
      </div>
      <ErrorBox error={list.error} />
      {!list.data ? <Loading /> : !list.data.tables.length ? <Empty>No tables yet. Make one: pick a game, seat the players, and fill the rest with gamblers.</Empty>
        : list.data.tables.map((t) => <HouseTable key={t.id} table={t} npcs={npcs.data ?? []} config={config} reload={list.reload} />)}
      {making && <NewTable config={config} npcs={npcs.data ?? []} onClose={() => setMaking(false)} done={() => { setMaking(false); void list.reload(); void npcs.reload(); }} />}
    </div>
  );
}

function NewTable({ config, npcs, onClose, done }: { config: Config; npcs: Npc[]; onClose: () => void; done: () => void }) {
  const { w, members } = useWorld();
  const act = useAction();
  const players = members.filter((m) => m.role === 'player');
  const [game, setGame] = useState(config.games[0]?.id ?? '');
  const g = config.games.find((x) => x.id === game);
  const [name, setName] = useState('');
  const [who, setWho] = useState<string[]>(players.map((p) => p.id));
  const [regulars, setRegulars] = useState<string[]>([]);
  const [fill, setFill] = useState('3');
  // "Empty": nobody but the House; players sit down themselves.
  const [empty, setEmpty] = useState(false);
  const [tier, setTier] = useState('');
  const [mode, setMode] = useState<'auto' | 'gm'>('auto');
  const [pace, setPace] = useState(1);
  const [useModels, setUseModels] = useState(true);
  const [onScreen, setOnScreen] = useState(true);
  const [open, setOpen] = useState(true);
  const [start, setStart] = useState(false);
  const [buyIn, setBuyIn] = useState('');
  const [rounds, setRounds] = useState('');
  const [decks, setDecks] = useState('');
  const [cut, setCut] = useState('');
  const [rake, setRake] = useState('0');
  const [limit, setLimit] = useState('');
  const [maxBet, setMaxBet] = useState('');
  const [turnSecs, setTurnSecs] = useState('60');
  const [cheating, setCheating] = useState(config.cheating);
  const [tableDice, setTableDice] = useState(false);
  const [bias, setBias] = useState('0');
  const free = npcs.filter((n) => !n.tableId);
  const go = () => void act.run(async () => {
    const changes: Record<string, unknown> = {};
    if (buyIn.trim()) { const cp = parseCoins(buyIn); if (cp === null) throw new Error('Buy-in: an amount like 10 gp'); changes.buyInCp = cp; }
    if (rounds.trim()) changes.rounds = Number(rounds);
    if (g?.cards && (decks.trim() || cut.trim())) changes.cards = { ...(decks.trim() ? { decks: Number(decks) } : {}), ...(cut.trim() ? { cut: Number(cut) } : {}) };
    await w.call('POST', '/tavern/tables', {
      game, name: name || undefined, players: empty ? [] : who, npcs: empty ? [] : regulars, fill: empty ? 0 : Number(fill) || 0, empty, tier: tier || undefined, mode, pace, useModels, onScreen, open: empty || open, start: !empty && start, changes,
      options: { rakePct: Number(rake) || 0, tableLimit: limit.trim() || null, maxBet: maxBet.trim() || null, turnSecs: Number(turnSecs) || 0, cheating, houseBias: Number(bias) || 0, tableDice: !!g?.tableDiceOk && tableDice },
    });
    done();
  });
  const tog = (list: string[], set: (v: string[]) => void, id: string) => set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  return (
    <Modal title="New table" onClose={onClose}>
      <div className="stack">
        <Field label="Game">
          <select className="input" value={game} onChange={(e) => setGame(e.target.value)}>{config.games.map((x) => <option key={x.id} value={x.id}>{x.name}{x.source === 'world' ? ' (yours)' : x.source === 'pack' ? ' (pack)' : ''}</option>)}</select>
        </Field>
        {g && <p className="small muted">{g.summary}</p>}
        <Field label="Table name"><input className="input" value={name} placeholder={g ? `${g.name} table` : ''} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Who sits here">
          <select className="input" value={empty ? 'empty' : 'seated'} onChange={(e) => setEmpty(e.target.value === 'empty')} data-testid="tavern-new-who">
            <option value="seated">Players and gamblers I pick</option>
            <option value="empty">Nobody yet: just the House, players sit down</option>
          </select>
        </Field>
        {empty && <p className="small muted">The table waits with only the House. Players take a seat from their Tavern page, then you press Start.{g?.mode === 'pot' ? ' This game needs two seats to start.' : ' One player against the House is enough.'}</p>}
        {!empty && <><Field label="Players">
          <div className="row wrap">{players.length ? players.map((p) => <label key={p.id} className="small"><input type="checkbox" checked={who.includes(p.id)} onChange={() => tog(who, setWho, p.id)} /> {p.character_name || p.display_name}</label>) : <span className="small muted">No players in this world yet.</span>}</div>
        </Field>
        {free.length > 0 && (
          <Field label="Regulars to seat">
            <div className="row wrap">{free.map((n) => <label key={n.id} className="small"><input type="checkbox" checked={regulars.includes(n.id)} onChange={() => tog(regulars, setRegulars, n.id)} /> {n.name} <span className="faint">({money(n.purseCp)})</span></label>)}</div>
          </Field>
        )}
        <div className="cols">
          <Field label="More gamblers" help="Free regulars first, then new ones."><input className="input" inputMode="numeric" value={fill} onChange={(e) => setFill(e.target.value.replace(/\D/g, ''))} /></Field>
          <Field label="New ones' purses"><select className="input" value={tier} onChange={(e) => setTier(e.target.value)}><option value="">Any</option>{config.tiers.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</select></Field>
        </div></>}
        <div className="cols">
          <Field label="Gamblers' moves"><select className="input" value={mode} onChange={(e) => setMode(e.target.value as 'auto' | 'gm')}><option value="auto">They play themselves</option><option value="gm">I click their moves</option></select></Field>
          <Field label="Pace"><select className="input" value={pace} onChange={(e) => setPace(Number(e.target.value))}>{PACE.map((p, i) => <option key={i} value={i}>{p}</option>)}</select></Field>
        </div>
        <div className="cols">
          <Field label="Buy-in" help={g ? `Default ${money(g.buyInCp)}` : undefined}><input className="input" value={buyIn} placeholder={g ? money(g.buyInCp) : ''} onChange={(e) => setBuyIn(e.target.value)} /></Field>
          <Field label="Rounds" help={g ? `Default ${g.rounds}` : undefined}><input className="input" inputMode="numeric" value={rounds} placeholder={g ? String(g.rounds) : ''} onChange={(e) => setRounds(e.target.value.replace(/\D/g, ''))} /></Field>
        </div>
        {g?.cards && (
          <div className="cols">
            <Field label="Decks in the shoe" help={`1 to 8. Default ${g.cards.decks}.`}><input className="input" inputMode="numeric" value={decks} placeholder={String(g.cards.decks)} onChange={(e) => setDecks(e.target.value.replace(/\D/g, ''))} /></Field>
            <Field label="Cut card (% dealt)" help={`The shoe is shuffled when this much has been dealt, 40 to 95. Default ${g.cards.cut ?? 75}.`}><input className="input" inputMode="numeric" value={cut} placeholder={String(g.cards.cut ?? 75)} onChange={(e) => setCut(e.target.value.replace(/\D/g, ''))} /></Field>
          </div>
        )}
        <details>
          <summary className="small">House edge, limits and timer</summary>
          <div className="stack" style={{ marginTop: 8 }}>
            <div className="cols">
              <Field label="Rake %" help="The House's cut of each pot."><input className="input" inputMode="numeric" value={rake} onChange={(e) => setRake(e.target.value.replace(/\D/g, ''))} /></Field>
              <Field label="House bias" help="Loaded House dice, 0 to 50 (only you see it)."><input className="input" inputMode="numeric" value={bias} onChange={(e) => setBias(e.target.value.replace(/\D/g, ''))} /></Field>
            </div>
            <div className="cols">
              <Field label="Table limit" help="Most one seat can put in."><input className="input" value={limit} placeholder="none" onChange={(e) => setLimit(e.target.value)} /></Field>
              <Field label="Max bet a round"><input className="input" value={maxBet} placeholder="none" onChange={(e) => setMaxBet(e.target.value)} /></Field>
            </div>
            <Field label="Turn timer (seconds, 0 for none)" help="A player who runs out of time banks or stands."><input className="input" inputMode="numeric" value={turnSecs} onChange={(e) => setTurnSecs(e.target.value.replace(/\D/g, ''))} /></Field>
            <Toggle checked={cheating} onChange={setCheating} label="Cheating allowed (cheat gamblers, player tricks)" />
          </div>
        </details>
        {g?.tableDiceOk && <Toggle checked={tableDice} onChange={setTableDice} label="Players roll real dice at the table (they tap the faces; the server rolls for gamblers)" />}
        <Toggle checked={useModels} onChange={setUseModels} label="Gamblers think with the AI models (rules when none answers)" />
        <Toggle checked={onScreen} onChange={setOnScreen} label="Show on the players' screen" />
        {!empty && <Toggle checked={open} onChange={setOpen} label="Players can take a seat themselves" />}
        {!empty && <Toggle checked={start} onChange={setStart} label="Start right away" />}
        <ErrorBox error={act.error} />
        <div className="row end"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><button type="button" className="btn primary" disabled={act.busy || !game} onClick={go}>{!empty && start ? 'Set up and start' : 'Set up'}</button></div>
      </div>
    </Modal>
  );
}

function HouseTable({ table: t, npcs, config, reload }: { table: Table; npcs: Npc[]; config: Config; reload: () => Promise<void> }) {
  const { w, members } = useWorld();
  const act = useAction();
  const { toast, toastNode } = useToast();
  const [seatEdit, setSeatEdit] = useState<Seat | null>(null);
  const [adding, setAdding] = useState(false);
  const [showCoin, setShowCoin] = useState(false);
  const [sweet, setSweet] = useState<string | null>(null);
  const [fixing, setFixing] = useState<null | 'rounds' | 'pot'>(null);
  const [fixVal, setFixVal] = useState('');
  const base = `/tavern/tables/${t.id}`;
  const call = (method: string, path: string, body?: unknown, msg?: string) => act.run(async () => { await w.call(method as any, `${base}${path}`, body); if (msg) toast(msg); await reload(); });
  const play = (seat: Seat, m: Move) => void call('POST', '/move', { seat: seat.id, move: m });
  const pendingAsks = (t.asks ?? []).filter((a) => a.kind === 'cheat' && a.status === 'pending');
  const seatName = (id: string | null) => t.seats.find((s) => s.id === id)?.name ?? '';
  const gmTurns = t.seats.filter((s) => t.moves[s.id]?.length && (s.control === 'gm' || s.kind === 'player'));
  return (
    <section className={`card stack tv-house-table ${t.status}`} aria-label={t.name} data-testid="tavern-table">
      {toastNode}
      <div className="card-head">
        <div className="stack tight">
          <h2 style={{ margin: 0 }}>{t.name}</h2>
          <span className="small muted">{t.casino ? `${t.casino.name}${t.casino.highLimit ? ', high limit' : ''}${t.casino.sim ? ' (simulating)' : ''} · ` : ''}{t.game.name} · {STATUS_LABEL[t.status]}{t.status !== 'setup' ? ` · round ${t.round} of ${t.game.rounds} · ${PHASE_LABEL[t.phase]}` : ''}</span>
        </div>
        <div className="row">
          {t.game.mode === 'pot' && <div className="tv-pot"><span className="tiny muted">Pot</span><b>{money(t.potCp)}</b></div>}
          {!!t.houseCp && <div className="tv-pot"><span className="tiny muted">House</span><b>{money(t.houseCp)}</b></div>}
        </div>
      </div>
      <ErrorBox error={act.error} />
      <div className="row between">
        <span className="small muted">{t.onScreen ? 'On the players\u2019 screen' : 'Not on the screen'} · {t.open ? 'open to players' : 'GM seats people'} · {t.casino ? (t.keepSimple ? 'NPCs: Simple, kept' : 'NPCs: Simple, Advanced with a player') : t.useModels ? 'NPCs: Advanced' : 'NPCs: Simple'} · pace {PACE[t.pace ?? 0].toLowerCase()}</span>
        <MoreMenu label={t.name} testid="tavern-more" items={[
          { label: 'Start', outside: true, tone: 'primary', hidden: t.status !== 'setup', disabled: act.busy, run: () => void call('POST', '/start', undefined, 'Started') },
          { label: 'Pause', outside: true, hidden: t.status !== 'playing', disabled: act.busy, run: () => void call('POST', '/pause') },
          { label: 'Resume', outside: true, tone: 'primary', hidden: t.status !== 'paused', disabled: act.busy, run: () => void call('POST', '/resume') },
          { label: 'End and score', short: 'End', outside: true, hidden: t.status !== 'playing' && t.status !== 'paused', disabled: act.busy, run: () => void call('POST', '/end', { refund: false }, 'Scored as it stands') },
          { label: 'End, money back', hidden: t.status !== 'playing' && t.status !== 'paused', disabled: act.busy, run: () => void call('POST', '/end', { refund: true }, 'Money handed back') },
          { label: 'Play again', outside: true, tone: 'primary', hidden: t.status !== 'done', disabled: act.busy, run: () => void call('POST', '/again', { start: false }) },
          { label: t.onScreen ? 'Take off the players\u2019 screen' : 'Show on the players\u2019 screen', icon: 'fa-tv', run: () => void call('PATCH', '', { onScreen: !t.onScreen }) },
          { label: t.open ? 'Close to players (GM seats them)' : 'Open to players', icon: 'fa-chair', run: () => void call('PATCH', '', { open: !t.open }) },
          { label: t.useModels ? 'NPCs: switch to Simple (a script, free)' : 'NPCs: switch to Advanced (the Arbiter and model)', icon: 'fa-brain', hidden: !!t.casino, run: () => void call('PATCH', '', { useModels: !t.useModels }) },
          { label: t.keepSimple ? 'NPCs: go Advanced when a player sits' : 'NPCs: keep Simple, even with a player', icon: 'fa-brain', hidden: !t.casino, run: () => void call('PATCH', '', { useModels: !!t.keepSimple }, t.keepSimple ? 'Advanced once a player sits down' : 'Kept on Simple') },
          { label: 'Undo this round', icon: 'fa-rotate-left', hidden: t.status === 'setup', disabled: act.busy, run: () => void call('POST', '/undo', undefined, 'Put back as the round began. Paused: Resume when ready.') },
          { label: 'Change the rounds…', icon: 'fa-list-ol', hidden: t.status === 'done', run: () => { setFixing('rounds'); setFixVal(String(t.game.rounds)); } },
          { label: 'Set the pot…', icon: 'fa-sack-dollar', hidden: t.game.mode !== 'pot' || (t.status !== 'playing' && t.status !== 'paused'), run: () => { setFixing('pot'); setFixVal(''); } },
          { label: 'Shuffle the shoe now', icon: 'fa-shuffle', hidden: !t.shoe || t.status === 'done' || t.phase === 'act', run: () => void call('POST', '/shuffle', undefined, 'Shuffled') },
          { label: 'Add to the pot…', icon: 'fa-coins', hidden: t.game.mode !== 'pot' || (t.status !== 'playing' && t.status !== 'paused'), run: () => setSweet('') },
          { label: t.options.tableDice ? 'The server rolls for players' : 'Players roll real dice at the table', icon: 'fa-dice', hidden: !t.game.tableDiceOk || t.status === 'done', run: () => void call('PATCH', '', { options: { tableDice: !t.options.tableDice } }, t.options.tableDice ? 'The server rolls now' : 'Players roll their own dice now') },
          { label: `Pace: ${PACE[((t.pace ?? 0) + 1) % PACE.length].toLowerCase()}`, icon: 'fa-gauge', run: () => void call('PATCH', '', { pace: ((t.pace ?? 0) + 1) % PACE.length }) },
          { label: 'Remove table', danger: true, hidden: t.status !== 'setup' && t.status !== 'done', disabled: act.busy, run: () => void act.run(async () => { await w.call('DELETE', base); await reload(); }) },
        ]} />
      </div>

      {sweet !== null && (
        <form className="row tv-stake-amount" onSubmit={(e) => { e.preventDefault(); void call('POST', '/pot', { cp: sweet }, `Added ${sweet} to the pot`).then(() => setSweet(null)); }}>
          <label className="small">The House adds <input className="input" autoFocus value={sweet} placeholder="5 gp" onChange={(e) => setSweet(e.target.value)} data-testid="tavern-sweeten" /></label>
          <button type="submit" className="btn small primary" disabled={act.busy || !sweet.trim()}>Add to the pot</button>
          <button type="button" className="btn small ghost" onClick={() => setSweet(null)}>Cancel</button>
        </form>
      )}
      {fixing && (
        <form className="row tv-stake-amount" onSubmit={(e) => { e.preventDefault(); void call('POST', '/fix', fixing === 'rounds' ? { rounds: Number(fixVal) } : { pot: fixVal }, fixing === 'rounds' ? `Now ${fixVal} rounds` : `The pot is ${fixVal}`).then(() => setFixing(null)); }}>
          <label className="small">{fixing === 'rounds' ? 'Rounds in this game' : 'The pot is'} <input className="input" autoFocus value={fixVal} placeholder={fixing === 'rounds' ? '3' : '20 gp'} inputMode={fixing === 'rounds' ? 'numeric' : undefined} onChange={(e) => setFixVal(e.target.value)} data-testid="tavern-fix-value" /></label>
          <button type="submit" className="btn small primary" disabled={act.busy || !fixVal.trim()}>Set</button>
          <button type="button" className="btn small ghost" onClick={() => setFixing(null)}>Cancel</button>
        </form>
      )}
      {t.game.dice.kind === 'cards' && t.game.mode === 'house' && t.status !== 'setup' && <BlackjackTable table={t} />}
      {t.game.wheel && t.status !== 'setup' && <Wheel order={t.game.wheel} ball={lastSpin(t)} spinKey={lastSpinRec(t)?.round} size={150} />}
      {t.options.tableDice && t.status !== 'done' && <span className="tiny muted"><i className="fa-solid fa-dice" aria-hidden="true" /> Players roll real dice at this table.</span>}
      {t.status === 'playing' && t.pending.length > 0 && (
        <div className="small">Waiting on {t.pending.map(seatName).join(', ')}. <Timer deadline={t.deadline} total={t.turnSecs} /></div>
      )}
      {t.result && <p className="tv-result">{t.result.text}</p>}

      {pendingAsks.map((a) => (
        <div key={a.id} className="tv-ask row between" role="alert">
          <span><b>{seatName(a.seat)}</b> wants to cheat (Sleight of Hand {a.roll}){a.note ? `: “${a.note}”` : ''}.</span>
          <span className="row">
            <button type="button" className="btn small primary" disabled={act.busy} onClick={() => void act.run(async () => { const r: any = await w.call('POST', `${base}/cheats/${a.id}`, { approve: true }); toast(r.noticed ? 'Allowed. The House noticed.' : 'Allowed. The House did not notice.'); await reload(); })}>Let it happen</button>
            <button type="button" className="btn small" disabled={act.busy} onClick={() => void call('POST', `/cheats/${a.id}`, { approve: false }, 'Refused')}>Refuse</button>
          </span>
        </div>
      ))}

      {gmTurns.map((s) => (
        <div key={s.id} className="tv-gm-turn stack tight">
          <span className="small"><b>{s.name}</b>{s.kind === 'player' ? ' (a player: you can play for them)' : ' (you run this gambler)'}</span>
          <MoveBar table={t} seat={s} play={(m) => play(s, m)} busy={act.busy} big={false} />
        </div>
      ))}

      <div className="tv-grid-wrap">
        <table className="tv-grid">
          <thead><tr><th>Seat</th><th>Dice</th><th>Score</th><th>In / won</th><th>Purse</th><th>Secrets</th><th /></tr></thead>
          <tbody>
            {t.seats.map((s) => (
              <tr key={s.id} className={`${t.pending.includes(s.id) ? 'turn' : ''}${s.status !== 'in' ? ' out' : ''}`}>
                <td>
                  <span className="row" style={{ gap: 8, flexWrap: 'nowrap' }}><Avatar seat={s} /><span className="stack tight"><b>{s.name}</b><span className="tiny muted">{s.kind === 'house' ? 'The House' : s.kind === 'player' ? `Player${s.payFrom === 'party' ? ' · party pouch' : ''}` : s.control === 'gm' ? 'Gambler · you play' : 'Gambler · plays itself'}{s.status !== 'in' ? ` · ${s.status}` : ''}{s.folded ? ' · folded' : ''}{s.sitOut ? ' · sat out' : ''}</span></span></span>
                </td>
                <td>{s.hand && s.hand.dice.length ? <span className="row" style={{ gap: 6, flexWrap: 'nowrap' }}><DiceRow dice={t.game.dice} values={s.hand.dice} size="sm" /><span className="small">{s.hand.bust ? 'bust' : `${s.hand.value ?? ''}${s.hand.done ? ' ✓' : ''}`}</span></span> : <span className="faint">—</span>}</td>
                <td>{s.total}</td>
                <td className="small">{money(s.inCp)} / {money(s.wonCp)}</td>
                <td className="small">{s.purseCp === null || s.purseCp === undefined ? '—' : money(s.purseCp)}</td>
                <td className="tiny">
                  {s.temperament && <span className={`chip tiny${s.temperament === 'cheat' ? ' red' : ''}`}>{TEMPER[s.temperament] ?? s.temperament}</span>}
                  {s.kind !== 'house' && s.sleight !== undefined && <span className="faint"> SoH {s.sleight >= 0 ? '+' : ''}{s.sleight}</span>}
                  {!!s.cheats && <span className="chip red tiny"> {s.cheats} loaded</span>}
                  {s.loadedNext && <span className="chip gold tiny"> next roll loaded</span>}
                  {s.kind === 'house' && !!t.options.houseBias && <span className="chip red tiny">bias {t.options.houseBias}</span>}
                  {s.tell && <div className="faint">Tell: {s.tell}</div>}
                </td>
                <td>{s.kind !== 'house' && <button type="button" className="btn small ghost" onClick={() => setSeatEdit(s)} aria-label={`Change ${s.name}'s seat`}><i className="fa-solid fa-ellipsis" aria-hidden="true" /></button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {t.status === 'setup' && <button type="button" className="btn small" onClick={() => setAdding(true)}>＋ Add a seat</button>}

      <details className="tv-more">
        <summary>Log (with what only you see)</summary>
        <Log lines={t.log} max={60} />
      </details>
      <details className="tv-more" onToggle={(e) => setShowCoin((e.target as HTMLDetailsElement).open)}>
        <summary>Coin moved</summary>
        {showCoin && (t.coin?.length ? (
          <table className="tv-grid small"><tbody>{t.coin.map((c, i) => <tr key={i}><td>{when(c.at)}</td><td>{c.who}</td><td className={c.cp < 0 ? 'neg' : 'pos'}>{c.cp > 0 ? '+' : ''}{money(c.cp)}</td><td className="muted">{c.reason}</td></tr>)}</tbody></table>
        ) : <p className="small muted">No coin has moved yet.</p>)}
      </details>
      {!!t.asks?.filter((a) => a.kind !== 'cheat' || a.status !== 'pending').length && (
        <details className="tv-more">
          <summary>Tells, accusations and tricks</summary>
          <ul className="small">{t.asks!.filter((a) => a.kind !== 'cheat' || a.status !== 'pending').map((a) => <li key={a.id}>{seatName(a.seat)}: {a.kind === 'tell' ? `studied ${seatName(a.target)} (${a.note} ${a.roll} vs DC ${a.against}) → ${a.outcome}` : a.kind === 'accuse' ? `called ${seatName(a.target)} (${a.note} ${a.roll} vs ${a.against}) → ${a.outcome}` : `trick (${a.roll}) ${a.status}${a.noticed ? ', the House noticed' : ''}`}</li>)}</ul>
        </details>
      )}
      {seatEdit && <SeatModal table={t} seat={seatEdit} npcs={npcs} onClose={() => setSeatEdit(null)} done={() => { setSeatEdit(null); void reload(); }} />}
      {adding && <AddSeat table={t} npcs={npcs} members={members} config={config} onClose={() => setAdding(false)} done={() => { setAdding(false); void reload(); }} />}
    </section>
  );
}

function SeatModal({ table: t, seat: s, npcs, onClose, done }: { table: Table; seat: Seat; npcs: Npc[]; onClose: () => void; done: () => void }) {
  const { w } = useWorld();
  const act = useAction();
  const [total, setTotal] = useState(String(s.total));
  const purse0 = s.purseCp === null || s.purseCp === undefined ? '' : money(s.purseCp);
  const [purse, setPurse] = useState(purse0);
  const faces0 = (s.hand?.dice ?? []).map((x) => x ?? 0);
  const [faces, setFaces] = useState<number[]>(faces0);
  const [note, setNote] = useState('');
  const [swap, setSwap] = useState('');
  const path = `/tavern/tables/${t.id}/seats/${s.id}`;
  const patch = (body: unknown) => void act.run(async () => { await w.call('PATCH', path, body); done(); });
  const swaps = npcs.filter((n) => n.id !== s.npcId && (!n.tableId || n.tableId !== t.id));
  const playing = t.status === 'playing' || t.status === 'paused';
  const canHand = playing && !!s.hand && s.hand.dice.length > 0;
  // One Save: only what changed is sent (the score, the purse, the hand), with the reason for the log.
  const changes = {
    ...(total !== String(s.total) ? { total: Number(total) } : {}),
    ...(purse.trim() && purse !== purse0 ? { purse } : {}),
    ...(canHand && faces.some((x, i) => x !== faces0[i]) ? { faces } : {}),
  };
  const save = () => void act.run(async () => { await w.call('POST', `/tavern/tables/${t.id}/fix`, { seat: s.id, note, ...changes }); done(); });
  return (
    <Modal title={s.name} onClose={onClose}>
      <div className="stack tv-seat-edit">
        {s.kind !== 'house' && t.status !== 'done' && (
          <div className="cols">
            {playing && <Field label="Score"><input className="input" inputMode="numeric" value={total} onChange={(e) => setTotal(e.target.value)} /></Field>}
            <Field label="Purse"><input className="input" value={purse} onChange={(e) => setPurse(e.target.value)} data-testid="tavern-fix-purse" /></Field>
          </div>
        )}
        {canHand && (
          <Field label={t.game.dice.kind === 'cards' ? 'Cards' : 'Dice'}>
            <div className="row" data-testid="tavern-fix-hand">{faces.map((v, i) => <FacePick key={i} game={t.game} value={v} onChange={(x) => setFaces((f) => f.map((y, j) => (j === i ? x : y)))} />)}</div>
          </Field>
        )}
        {s.kind !== 'house' && t.status !== 'done' && (
          <>
            <Field label="Why (for the log)"><input className="input" value={note} placeholder="optional" onChange={(e) => setNote(e.target.value)} /></Field>
            <button type="button" className="btn primary" disabled={act.busy || !Object.keys(changes).length} onClick={save} data-testid="tavern-fix-save">Save changes</button>
          </>
        )}
        <details className="tv-more">
          <summary className="small">More: who plays it, sit out, swap{playing ? ', a cocked die' : ''}</summary>
          <div className="stack">
            {s.kind === 'npc' && (
              <div className="row">
                <button type="button" className={`btn small${s.control === 'auto' ? ' primary' : ''}`} onClick={() => patch({ control: 'auto' })}>It plays itself</button>
                <button type="button" className={`btn small${s.control === 'gm' ? ' primary' : ''}`} onClick={() => patch({ control: 'gm' })}>I click its moves</button>
              </div>
            )}
            {t.status === 'setup' ? (
              <div className="row">
                {s.kind === 'npc' && swaps.length > 0 && <><select className="input" aria-label="Swap for" value={swap} onChange={(e) => setSwap(e.target.value)}><option value="">Swap for…</option>{swaps.map((n) => <option key={n.id} value={n.id}>{n.name} ({money(n.purseCp)})</option>)}</select><button type="button" className="btn small" disabled={!swap || act.busy} onClick={() => patch({ npcId: swap })}>Swap</button></>}
                <button type="button" className="btn small danger" disabled={act.busy} onClick={() => patch({ status: 'remove' })}>Take the seat away</button>
              </div>
            ) : playing && (
              <div className="row">
                {s.status !== 'in' && s.status !== 'caught' && <button type="button" className="btn small" onClick={() => patch({ status: 'in' })}>Back in</button>}
                {s.status === 'in' && <button type="button" className="btn small" onClick={() => patch({ status: 'paused' })}>Sit out</button>}
                {s.status !== 'out' && s.status !== 'caught' && <button type="button" className="btn small danger" onClick={() => patch({ status: 'out' })}>Put out</button>}
                {t.game.dice.kind !== 'cards' && t.game.dice.kind !== 'wheel' && canHand && !s.hand!.revealed && t.status === 'playing' && <button type="button" className="btn small" disabled={act.busy} onClick={() => void act.run(async () => { await w.call('POST', `/tavern/tables/${t.id}/reroll`, { seat: s.id }); done(); })} data-testid="tavern-cocked">Cocked die: roll again</button>}
              </div>
            )}
            {s.history.length > 0 && <History dice={t.game.dice} history={s.history} />}
          </div>
        </details>
        <ErrorBox error={act.error} />
      </div>
    </Modal>
  );
}

function AddSeat({ table: t, npcs, members, config, onClose, done }: { table: Table; npcs: Npc[]; members: { id: string; role: string; display_name: string; character_name: string | null }[]; config: Config; onClose: () => void; done: () => void }) {
  const { w } = useWorld();
  const act = useAction();
  const players = members.filter((m) => m.role === 'player' && !t.seats.some((s) => s.accountId === m.id));
  const free = npcs.filter((n) => !t.seats.some((s) => s.npcId === n.id) && !n.tableId);
  const add = (body: unknown) => void act.run(async () => { await w.call('POST', `/tavern/tables/${t.id}/seats`, body); done(); });
  return (
    <Modal title="Add a seat" onClose={onClose}>
      <div className="stack">
        {players.length > 0 && <Field label="A player"><div className="row wrap">{players.map((p) => <span key={p.id} className="row" style={{ gap: 4 }}><button type="button" className="btn small" onClick={() => add({ accountId: p.id })}>{p.character_name || p.display_name}</button>{config.partyPouch && <button type="button" className="btn small ghost" onClick={() => add({ accountId: p.id, payFrom: 'party' })} title="Plays from the party pouch">pouch</button>}</span>)}</div></Field>}
        {free.length > 0 && <Field label="A regular"><div className="row wrap">{free.map((n) => <button key={n.id} type="button" className="btn small" onClick={() => add({ npcId: n.id })}>{n.name} <span className="faint">{money(n.purseCp)}</span></button>)}</div></Field>}
        {!players.length && !free.length && <p className="small muted">Everyone is seated. Make more gamblers on the Gamblers tab.</p>}
        <ErrorBox error={act.error} />
      </div>
    </Modal>
  );
}

// ---- the regulars -----------------------------------------------------------------------------------------------------

function Gamblers({ config }: { config: Config }) {
  const { w } = useWorld();
  const act = useAction();
  const list = useLoad<Npc[]>(() => w.call('GET', '/tavern/npcs'), [w], ['tavern', 'tavern-gm']);
  const people = useLoad<{ id: string; name: string; role: string }[]>(() => w.call('GET', '/people'), [w], ['person']);
  const [count, setCount] = useState('4');
  const [tier, setTier] = useState('');
  const [person, setPerson] = useState('');
  const [edit, setEdit] = useState<Npc | 'new' | null>(null);
  const tierLabel = (id: string) => config.tiers.find((t) => t.id === id)?.label ?? id;
  return (
    <div className="stack">
      <section className="card stack">
        <div className="card-head"><h2>Regulars</h2><button type="button" className="btn small" onClick={() => setEdit('new')}>＋ Write one</button></div>
        <div className="row wrap">
          <input className="input" style={{ width: 64 }} inputMode="numeric" aria-label="How many" value={count} onChange={(e) => setCount(e.target.value.replace(/\D/g, ''))} />
          <select className="input" aria-label="Purse" value={tier} onChange={(e) => setTier(e.target.value)}><option value="">Any purse</option>{config.tiers.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</select>
          <button type="button" className="btn small primary" disabled={act.busy} onClick={() => void act.run(async () => { await w.call('POST', '/tavern/npcs/generate', { count: Number(count) || 4, tier: tier || undefined }); await list.reload(); })}>Make gamblers</button>
          {!!people.data?.length && <>
            <select className="input" aria-label="A person from the library" value={person} onChange={(e) => setPerson(e.target.value)}><option value="">A person from the library…</option>{people.data.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
            <button type="button" className="btn small" disabled={!person || act.busy} onClick={() => void act.run(async () => { await w.call('POST', '/tavern/npcs', { personId: person }); setPerson(''); await list.reload(); })}>Seat them</button>
          </>}
        </div>
        <ErrorBox error={act.error ?? list.error} />
        {!list.data ? <Loading /> : !list.data.length ? <Empty>No regulars yet. Make a few: each has a purse, a temperament, a Sleight of Hand bonus and maybe a tell.</Empty> : (
          <div className="tv-grid-wrap"><table className="tv-grid">
            <thead><tr><th>Name</th><th>Purse</th><th>Temperament</th><th>Sleight</th><th>Tell</th><th>Table</th><th /></tr></thead>
            <tbody>{list.data.map((n) => (
              <tr key={n.id}>
                <td><span className="row" style={{ gap: 8, flexWrap: 'nowrap' }}><Avatar seat={{ name: n.name, portrait: n.portrait, kind: 'npc' }} /><span className="stack tight"><b>{n.name}</b><span className="tiny muted">{n.blurb}</span></span></span></td>
                <td className="small">{money(n.purseCp)} <span className="faint">{tierLabel(n.tier)}</span></td>
                <td><span className={`chip tiny${n.temperament === 'cheat' ? ' red' : ''}`}>{TEMPER[n.temperament] ?? n.temperament}</span></td>
                <td>{n.sleight >= 0 ? '+' : ''}{n.sleight}</td>
                <td className="tiny">{n.tell || <span className="faint">none</span>}</td>
                <td className="tiny">{n.tableId ? 'seated' : ''}</td>
                <td><button type="button" className="btn small ghost" onClick={() => setEdit(n)}>Edit</button></td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </section>
      {edit && <NpcModal npc={edit === 'new' ? null : edit} config={config} onClose={() => setEdit(null)} done={() => { setEdit(null); void list.reload(); }} />}
    </div>
  );
}

function NpcModal({ npc, config, onClose, done }: { npc: Npc | null; config: Config; onClose: () => void; done: () => void }) {
  const { w } = useWorld();
  const act = useAction();
  const [f, setF] = useState({ name: npc?.name ?? '', blurb: npc?.blurb ?? '', portrait: npc?.portrait ?? '', tier: npc?.tier ?? 'commoner', purse: npc ? money(npc.purseCp) : '20 gp', temperament: npc?.temperament ?? 'steady', sleight: String(npc?.sleight ?? 0), tell: npc?.tell ?? '' });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const save = () => void act.run(async () => {
    const cp = parseCoins(f.purse);
    if (cp === null) throw new Error('Purse: an amount like 25 gp');
    const body = { name: f.name, blurb: f.blurb, portrait: f.portrait, tier: f.tier, purseCp: cp, temperament: f.temperament, sleight: Number(f.sleight) || 0, tell: f.tell };
    await w.call(npc ? 'PUT' : 'POST', npc ? `/tavern/npcs/${npc.id}` : '/tavern/npcs', body);
    done();
  });
  return (
    <Modal title={npc ? npc.name : 'A new gambler'} onClose={onClose}>
      <div className="stack">
        <Field label="Name"><input className="input" value={f.name} onChange={set('name')} /></Field>
        <Field label="Who they are"><input className="input" value={f.blurb} onChange={set('blurb')} placeholder="A dwarf caravan guard." /></Field>
        <Field label="Portrait (a picture link)"><input className="input" value={f.portrait} onChange={set('portrait')} placeholder="https://…" /></Field>
        <div className="cols">
          <Field label="Purse tier"><select className="input" value={f.tier} onChange={set('tier')}>{config.tiers.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</select></Field>
          <Field label="Purse"><input className="input" value={f.purse} onChange={set('purse')} /></Field>
        </div>
        <div className="cols">
          <Field label="Temperament"><select className="input" value={f.temperament} onChange={set('temperament')}>{config.temperaments.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</select></Field>
          <Field label="Sleight of Hand"><input className="input" inputMode="numeric" value={f.sleight} onChange={set('sleight')} /></Field>
        </div>
        <Field label="Tell" help="What a sharp-eyed player can spot, e.g. “touches a lucky coin before every roll”."><input className="input" value={f.tell} onChange={set('tell')} /></Field>
        <ErrorBox error={act.error} />
        <div className="row between">
          {npc ? <button type="button" className="btn small danger" disabled={act.busy} onClick={() => void act.run(async () => { await w.call('DELETE', `/tavern/npcs/${npc.id}`); done(); })}>Remove</button> : <span />}
          <span className="row"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><button type="button" className="btn primary" disabled={act.busy} onClick={save}>Save</button></span>
        </div>
      </div>
    </Modal>
  );
}

// ---- games ------------------------------------------------------------------------------------------------------------

function Games({ config, reload }: { config: Config; reload: () => Promise<void> }) {
  const { w } = useWorld();
  const act = useAction();
  const [edit, setEdit] = useState<{ game: GameEntry; copy: boolean } | null>(null);
  return (
    <div className="stack">
      <p className="small muted">Games are data: dice, rounds, buy-in, re-rolls, pushing your luck, betting, picks and payouts. The Tavern games rule brings the built-in ones; other mods can add packs; copy one to make your own.</p>
      <ErrorBox error={act.error} />
      <div className="tv-games">
        {config.games.map((g) => (
          <section key={g.id} className="card stack tight">
            <div className="row between"><h3 style={{ margin: 0 }}>{g.name}</h3><span className={`chip tiny${g.source === 'world' ? ' gold' : g.source === 'pack' ? ' teal' : ''}`}>{g.source === 'world' ? 'Yours' : g.source === 'pack' ? g.pack ?? 'Pack' : 'Built in'}</span></div>
            <p className="small">{g.summary}</p>
            <span className="tiny muted">{g.dice.count}d{g.dice.sides} · {g.rounds} {g.rounds === 1 ? 'round' : 'rounds'} · {g.mode === 'house' ? 'against the House' : 'for the pot'}{g.buyInCp ? ` · buy-in ${money(g.buyInCp)}` : ''}{g.stake ? ` · bets ${money(g.stake.minCp)}–${money(g.stake.maxCp)}` : ''}</span>
            <details><summary className="small">Rules</summary><ul className="small">{g.rules.map((r, i) => <li key={i}>{r}</li>)}</ul>{g.odds && <Paytable odds={g.odds} />}</details>
            <div className="row">
              <button type="button" className="btn small" onClick={() => setEdit({ game: g, copy: true })}>Copy</button>
              {g.source === 'world' && <>
                <button type="button" className="btn small" onClick={() => setEdit({ game: g, copy: false })}>Edit</button>
                <button type="button" className="btn small danger" disabled={act.busy} onClick={() => void act.run(async () => { await w.call('DELETE', `/tavern/games/${g.id}`); await reload(); })}>Remove</button>
              </>}
            </div>
          </section>
        ))}
      </div>
      {edit && <GameModal game={edit.game} copy={edit.copy} onClose={() => setEdit(null)} done={() => { setEdit(null); void reload(); }} />}
    </div>
  );
}

function GameModal({ game, copy, onClose, done }: { game: GameEntry; copy: boolean; onClose: () => void; done: () => void }) {
  const { w } = useWorld();
  const act = useAction();
  const { source: _s, pack: _p, ...def } = game;
  const [text, setText] = useState(JSON.stringify(copy ? { ...def, id: `${def.id}-copy`.slice(0, 40), name: `${def.name} (copy)` } : def, null, 2));
  const save = () => void act.run(async () => {
    let raw: any;
    try { raw = JSON.parse(text); } catch { throw new Error('That is not valid JSON'); }
    await w.call(copy ? 'POST' : 'PUT', copy ? '/tavern/games' : `/tavern/games/${game.id}`, { def: raw });
    done();
  });
  return (
    <Modal title={copy ? `Copy ${game.name}` : `Edit ${game.name}`} onClose={onClose}>
      <div className="stack">
        <p className="small muted">Change the numbers (buyInCp is in copper: 1000 is 10 gp). The server checks the game and names anything wrong. docs/TAVERN.md lists every field.</p>
        <textarea className="input mono" rows={18} value={text} onChange={(e) => setText(e.target.value)} aria-label="Game definition" />
        <ErrorBox error={act.error} />
        <div className="row end"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><button type="button" className="btn primary" disabled={act.busy} onClick={save}>Save</button></div>
      </div>
    </Modal>
  );
}

function Results() {
  const { w } = useWorld();
  const list = useLoad<{ id: string; table: string; game: string; summary: string; movedCp: number; at: string }[]>(() => w.call('GET', '/tavern/results'), [w], ['tavern']);
  if (!list.data) return <><ErrorBox error={list.error} />{!list.error && <Loading />}</>;
  if (!list.data.length) return <Empty>No game has finished yet. Each one writes a line here and in the session log.</Empty>;
  return (
    <section className="card">
      <ul className="tv-results">{list.data.map((r) => <li key={r.id}><span className="tiny faint">{when(r.at)}</span> <b>{r.table}</b> <span className="muted">({r.game}, {money(r.movedCp)} moved)</span><div className="small">{r.summary}</div></li>)}</ul>
    </section>
  );
}

/** One die face or card to pick, for the GM's hand fix. Cards: rank and suit (the first deck of the shoe). */
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const SUITS = ['♠', '♥', '♦', '♣'];
function FacePick({ game, value, onChange }: { game: Table['game']; value: number; onChange: (v: number) => void }) {
  if (game.dice.kind === 'cards') {
    const rank = ((value % 13) + 13) % 13, suit = Math.floor(value / 13) % 4;
    return (
      <span className="row tight">
        <select className="input" aria-label="Rank" value={rank} onChange={(e) => onChange(Number(e.target.value) + suit * 13)}>{RANKS.map((r, i) => <option key={r} value={i}>{r}</option>)}</select>
        <select className="input" aria-label="Suit" value={suit} onChange={(e) => onChange(rank + Number(e.target.value) * 13)}>{SUITS.map((x, i) => <option key={x} value={i}>{x}</option>)}</select>
      </span>
    );
  }
  const lo = game.dice.zero ? 0 : 1, hi = game.dice.zero ? game.dice.sides - 1 : game.dice.sides;
  return <select className="input" aria-label="Face" value={value} onChange={(e) => onChange(Number(e.target.value))}>{Array.from({ length: hi - lo + 1 }, (_, i) => lo + i).map((v) => <option key={v} value={v}>{game.dice.faces?.[v - lo] ?? v}</option>)}</select>;
}
