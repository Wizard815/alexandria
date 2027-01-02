// The day's Arcana roll, asked wherever the bench needs it (the Weaving bench, the level-up list, the tree views) until
// it is made. One prompt, one rule on the server (POST /spells/weave/arcana): a roll a day, a new one after a long rest.
import { useState } from 'react';
// Alexandria's shared roll prompt (the hit dice use it too): Roll here, or tap the face rolled at the table.
import { DiceRoll, type DiceSpend } from '../../../ui/DiceRoll.tsx';
import { showD20 } from '../../../ui/DiceTray.tsx';
import type { BenchState, TreeBackend } from './types.ts';

export default function DayArcana({ backend, bench, onDone, compact = false, testid = 'day-arcana' }: { backend: TreeBackend; bench: BenchState; onDone: (b: BenchState) => void; compact?: boolean; testid?: string }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const lore = bench.lore;
  if (!lore || lore.today || !backend.dayArcana) return null;
  const take = async (r: DiceSpend) => {
    setBusy(true); setErr('');
    try { const o = await backend.dayArcana!({ d20: 'rolls' in r ? r.rolls[0] : null, bonus: r.bonus ?? null }); const t = o.bench.lore?.today; if (!('rolls' in r)) showD20(t?.d20, t?.bonus, 'Arcana'); onDone(o.bench); } catch (e: any) { setErr(String(e?.message ?? e)); } finally { setBusy(false); }
  };
  return (
    <>
    <style>{`.wb-arc { display: flex; flex-direction: column; gap: 8px; align-items: center; text-align: center; font-size: 13px; color: #cfc8e6; padding: 10px; border: 1px solid #6a63a0; border-radius: 10px; background: #120f26; }`}</style>
    <div className="wb-arc" role="group" aria-label="Today's Arcana check" style={compact ? { marginBottom: 10 } : undefined}>
      {compact && <b>Today's Arcana check</b>}
      <span>One roll for the whole day (d20 {lore.bonus >= 0 ? '+' : '−'} {Math.abs(lore.bonus)}{lore.proficient ? ', proficient' : ''}). It reads what a missed weave tells you{bench.picks?.check ? ' and decides which spells come to mind for your level-up recipes' : ''}. A new roll after a long rest.</span>
      <DiceRoll die={20} label="Arcana" bonus={lore.bonus} editBonus bonusLabel="Arcana +" advantage={lore.roll ?? null} busy={busy} onRoll={take} testid={testid} />
      <small>The bonus comes from your sheet's Arcana (items, effects and conditions included). Change it for this roll if something else helps (Guidance); the log notes it.</small>
      {err && <p className="st-err" role="alert">{err}</p>}
    </div>
    </>
  );
}
