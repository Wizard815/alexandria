// On This device: how dice look when the app rolls them (lib/dicelook.ts).
import { setDiceLook, useDiceLook, type DiceLook } from '../../lib/dicelook.ts';
import { showDice } from '../../ui/DiceTray.tsx';

const LOOKS: [DiceLook, string, string][] = [
  ['3d', '3D dice', 'Dice drop in, tumble and land on your roll.'],
  ['plain', 'Plain numbers', 'The same numbers on flat tiles, at once. Easier on a slow phone.'],
  ['off', 'No dice', 'Only the result in words.'],
];

export default function DiceCard() {
  const look = useDiceLook();
  const d = (n: number) => 1 + Math.floor(Math.random() * n);
  return (
    <section className="card stack tight" aria-labelledby="dice-h">
      <h2 id="dice-h">Dice</h2>
      <p className="small muted">How dice look on this device when the app rolls them. Dice you roll by hand are not affected.</p>
      <div className="stack tight" role="radiogroup" aria-labelledby="dice-h">
        {LOOKS.map(([id, name, help]) => (
          <label key={id} className="row" style={{ gap: 10, flexWrap: 'nowrap', alignItems: 'flex-start', minHeight: 40 }}>
            <input type="radio" name="dice-look" checked={look === id} onChange={() => setDiceLook(id)} data-testid={`dice-${id}`} />
            <span><strong>{name}</strong><br /><span className="small muted">{help}</span></span>
          </label>
        ))}
      </div>
      <div className="row"><button type="button" className="btn" disabled={look === 'off'} onClick={() => showDice({ dice: [{ sides: 20, faces: [d(20)] }, { sides: 6, faces: [d(6), d(6)] }], label: 'Try it' })} data-testid="dice-try"><i className="fa-solid fa-dice" aria-hidden="true" /> Try it</button></div>
    </section>
  );
}
