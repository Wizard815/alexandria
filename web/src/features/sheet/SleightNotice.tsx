// A player whose passive Perception beat someone's Sleight of Hand is told what they saw (routes/inventory.ts sends
// 'sleight-noticed' only to them). Stays until they close it; the move is also in their Given and moved list.
import { useEffect, useState } from 'react';
import { useWorld } from '../../lib/world.tsx';
import { coins } from '../../lib/format.ts';

interface Seen { transfer: string; by: string; kind: 'coin' | 'item'; from: string; to: string; item: string | null; qty: number | null; amount_cp: number | null }

export default function SleightNotice() {
  const { on, isGM, nameOf, info } = useWorld();
  const [seen, setSeen] = useState<Seen[]>([]);
  useEffect(() => (isGM ? undefined : on(['sleight-noticed'], (e) => setSeen((s) => [...s.filter((x) => x.transfer !== (e.data as Seen).transfer), e.data as Seen].slice(-3)))), [on, isGM]);
  if (!seen.length) return null;
  const what = (x: Seen) => (x.kind === 'coin' ? coins(x.amount_cp ?? 0, info.settings.coins) : `${x.qty && x.qty > 1 ? `${x.qty} × ` : ''}${x.item}`);
  return (
    <div className="sleight-notice stack tight" role="status" data-testid="sleight-notice" style={{ position: 'fixed', top: 64, right: 12, zIndex: 60, maxWidth: 340 }}>
      {seen.map((x) => (
        <div key={x.transfer} className="card row between" style={{ gap: 8, padding: '8px 12px', borderLeft: '3px solid var(--accent)' }}>
          <span className="small"><i className="fa-solid fa-eye" aria-hidden="true" /> You notice {nameOf(x.by)} {x.from === 'party' ? `slip ${what(x)} out of the party ${x.kind === 'coin' ? 'pouch' : 'stash'}` : `slip ${what(x)} into the party ${x.kind === 'coin' ? 'pouch' : 'stash'}`}. They don't know you saw.</span>
          <button type="button" className="btn small ghost" aria-label="Close" onClick={() => setSeen((s) => s.filter((y) => y.transfer !== x.transfer))}><i className="fa-solid fa-xmark" /></button>
        </div>
      ))}
    </div>
  );
}
