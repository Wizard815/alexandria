// The Scenes box on the GM phone's Remote tab. The phone is in the Base System and scenes are part of the maps addon,
// so the phone draws this through the phoneScenes slot (ui/Slot.tsx) and shows nothing when the addon is not here.
import { useScenes } from './useScenes.ts';
import { OutcomeView } from './ScenePanel.tsx';
import { buzz } from '../gmphone/hooks.ts';

export default function PhoneScenes() {
  const sc = useScenes();
  return (
    <section className="c" aria-label="Scenes" data-testid="phone-scenes">
      <h3>Scenes</h3>
      {sc.scenes.length ? (
        <div className="grid g2">
          {sc.scenes.map((s) => (
            <button key={s.id} type="button" className="b big" data-testid="phone-scene" disabled={sc.busy} style={s.color ? { borderColor: s.color } : undefined}
              onClick={() => { buzz(15); void sc.activate(s); }}>{s.name}</button>
          ))}
        </div>
      ) : <div className="empty">No scenes yet. Make them on the Scenes page on the desktop.</div>}
      {sc.last?.canUndo && <button type="button" className="b full" data-testid="phone-scene-undo" disabled={sc.busy} onClick={() => void sc.undo(sc.last?.name ?? '')}>Undo scene ({sc.last.name})</button>}
      {sc.error && <div className="error-box" role="alert">{sc.error}</div>}
      {sc.outcome && <OutcomeView o={sc.outcome} onClose={sc.clearOutcome} />}
    </section>
  );
}
