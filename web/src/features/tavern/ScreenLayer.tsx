// The tavern on the players' screen (the TV): each table the GM put on it, with every seat's open dice, the pot, whose
// turn it is and the last few things that happened. Built from GET /tavern/screen, which is the public view only.
import { useLoad, useWorld } from '../../lib/world.tsx';
import { BlackjackTable } from './Blackjack.tsx';
import { Avatar, DiceRow, Timer, Wheel, lastSpin, lastSpinRec, money, PHASE_LABEL } from './Dice.tsx';
import type { ScreenTable } from './types.ts';

export default function TavernScreen() {
  const { w, info } = useWorld();
  const on = (info.settings as any).tavernOn === true;
  const data = useLoad<{ tables: ScreenTable[] } | null>(() => (on ? w.call('GET', '/tavern/screen') : Promise.resolve(null)), [w, on], ['tavern', 'settings']);
  const tables = data.data?.tables ?? [];
  if (!tables.length) return null;
  return (
    <div className="tv-screen" aria-label="Tavern games">
      {tables.map((t) => (
        <section key={t.id} className="tv-screen-table">
          <div className="tv-screen-head">
            <span><b>{t.name}</b> · {t.game.name}{t.casino ? <span className="tv-screen-casino"> · {t.casino.name}</span> : null}</span>
            <span>{t.status === 'playing' ? `Round ${t.round} of ${t.game.rounds} · ${PHASE_LABEL[t.phase]}` : t.status === 'paused' ? 'Paused' : t.status === 'done' ? 'Game over' : 'Taking seats'}</span>
            {t.game.mode === 'pot' && <span className="tv-screen-pot">Pot {money(t.potCp)}</span>}
          </div>
          {t.status === 'playing' && t.deadline && <Timer deadline={t.deadline} total={t.turnSecs} />}
          {t.game.dice.kind === 'cards' && t.game.mode === 'house' && t.status !== 'setup' ? <BlackjackTable table={t as any} /> : <div className="tv-screen-seats">
            {t.game.wheel && t.status !== 'setup' && <div className="tv-wheel-3d"><Wheel order={t.game.wheel} ball={lastSpin(t)} spinKey={lastSpinRec(t)?.round} size={200} /></div>}
            {t.seats.map((s) => (
              <div key={s.id} className={`tv-screen-seat${t.pending.includes(s.id) ? ' turn' : ''}${s.status !== 'in' ? ' out' : ''}`}>
                <span className="row" style={{ gap: '0.4em', flexWrap: 'nowrap' }}><Avatar seat={s} /><b className="tb-ellipsis">{s.name}</b></span>
                {s.hand && s.hand.dice.length > 0 && !t.game.wheel ? <DiceRow dice={t.game.dice} values={s.hand.dice} size="lg" /> : !s.hand?.stakeCp ? <span className="faint">…</span> : null}
                {!!s.hand?.stakeCp && <span className="small">Bet {money(s.hand.stakeCp)}{s.hand.pickLabel ? ` on ${s.hand.pickLabel}` : ''}{s.hand.doubled ? ' (doubled)' : ''}</span>}
                <span className="tv-screen-score">{[s.hand?.bust ? 'bust' : t.game.wheel ? '' : String(s.hand?.value ?? ''), t.game.mode === 'pot' ? `score ${s.total}` : s.kind !== 'house' && s.wonCp ? `won ${money(s.wonCp)}` : ''].filter(Boolean).join(' · ')}</span>
                {s.status === 'caught' && <span className="chip red">Caught cheating</span>}
              </div>
            ))}
          </div>}
          {t.result ? <p className="tv-screen-result">{t.result.text}</p> : t.log.length > 0 && <p className="tv-screen-log">{t.log[t.log.length - 1].text}</p>}
        </section>
      ))}
    </div>
  );
}
