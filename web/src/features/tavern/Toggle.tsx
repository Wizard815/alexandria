// A switch with its words beside it. The shared Switch only carries its label for screen readers, so on the House screen
// the toggles showed no text at all.
import { Switch } from '../../ui/index.tsx';

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <div className="row tv-toggle">
      <Switch checked={checked} onChange={onChange} label={label} disabled={disabled} />
      <span className="small" aria-hidden="true" onClick={() => !disabled && onChange(!checked)}>{label}</span>
    </div>
  );
}
