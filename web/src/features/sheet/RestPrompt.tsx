// The short-rest card: when the GM takes a short rest, each player who has hit dice left gets this card on whatever
// page they are on. They spend hit dice one at a time, rolled here or rolled at the table (type the number the die
// showed), and the HP is added (the roll + CON). "Done" closes it; a long rest gives everything back on its own.
import { useState } from 'react';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { ErrorBox, Modal, useAction } from '../../ui/index.tsx';

interface Rest { id: string; kind: 'short'; dice: { id: string; die: number; left: number; max: number }[]; con: number }

export default function RestPrompt() {
  const { w, isGM } = useWorld();
  if (isGM) return null;
  return <Prompt w={w} />;
}

function Prompt({ w }: { w: ReturnType<typeof useWorld>['w'] }) {
  const sheet = useLoad<{ hp: number | null; maxHp: number | null; rest: Rest | null }>(() => w.call('GET', '/sheet/me'), [w], ['sheet']);
  const act = useAction();
  const [picking, setPicking] = useState('');
  const [said, setSaid] = useState<string[]>([]);
  const rest = sheet.data?.rest;
  if (!rest || !rest.dice.some((d) => d.left > 0 || said.length)) return null;
  const spend = (id: string, roll: string) => act.run(async () => {
    const out = await w.call<any>('POST', '/sheet/me/hitdice', { counterId: id, ...(roll.trim() ? { roll: Number(roll) } : {}) });
    setSaid((s) => [...s, `d${out.die}: ${out.rolled}${out.con ? ` ${out.con > 0 ? '+' : '−'} ${Math.abs(out.con)}` : ''} = +${out.heal} HP${out.hp !== null ? ` (now ${out.hp}${out.maxHp !== null ? ` / ${out.maxHp}` : ''})` : ''}`]);
    await sheet.reload();
  });
  const done = () => act.run(async () => { await w.call('POST', '/sheet/me/rest/done'); setSaid([]); await sheet.reload(); });
  const full = sheet.data?.hp !== null && sheet.data?.maxHp !== null && (sheet.data?.hp ?? 0) >= (sheet.data?.maxHp ?? 0);
  return (
    <Modal title="Short rest" onClose={() => void done()}>
      <div className="stack" data-testid="rest-prompt">
        <p className="small" style={{ margin: 0 }}>
          HP {sheet.data?.hp ?? '?'}{sheet.data?.maxHp !== null ? ` / ${sheet.data?.maxHp}` : ''}. Spend hit dice to heal: each heals the roll {rest.con >= 0 ? '+' : '−'} {Math.abs(rest.con)} (CON). Roll here, or tap what you rolled at the table.
        </p>
        <ErrorBox error={act.error} />
        {rest.dice.map((d) => (
          <div key={d.id} className="stack tight">
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <strong style={{ minWidth: 92 }}>d{d.die} <span className="tiny faint">{d.left} of {d.max} left</span></strong>
              <button type="button" className="btn small primary" disabled={act.busy || d.left < 1 || full} onClick={() => void spend(d.id, '')} data-testid={`rest-roll-d${d.die}`}><i className="fa-solid fa-dice" aria-hidden="true" /> Roll d{d.die}</button>
              <button type="button" className={`btn small${picking === d.id ? ' on' : ''}`} aria-expanded={picking === d.id} disabled={act.busy || d.left < 1 || full} onClick={() => setPicking((p) => (p === d.id ? '' : d.id))} data-testid={`rest-typed-d${d.die}`}>I rolled at the table…</button>
            </div>
            {picking === d.id && (
              <div className="row" role="group" aria-label={`What your d${d.die} showed`} style={{ gap: 4, flexWrap: 'wrap' }}>
                <span className="tiny muted" style={{ width: '100%' }}>What did the d{d.die} show?</span>
                {Array.from({ length: d.die }, (_, i) => i + 1).map((n) => (
                  <button key={n} type="button" className="btn small" style={{ minWidth: 40 }} disabled={act.busy} onClick={() => { setPicking(''); void spend(d.id, String(n)); }} data-testid={`rest-face-${n}`}>{n}</button>
                ))}
              </div>
            )}
          </div>
        ))}
        {said.length > 0 && <ul className="small" style={{ margin: 0 }} data-testid="rest-results">{said.map((x, i) => <li key={i}>{x}</li>)}</ul>}
        {full && <p className="small muted" style={{ margin: 0 }}>You are at full HP.</p>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" disabled={act.busy} onClick={() => void done()} data-testid="rest-done">Done</button>
        </div>
      </div>
    </Modal>
  );
}
