// A new item for the world's item database, opened from the Compendium's menu (a Base System page) through the
// newItem slot (ui/Slot.tsx), so the Compendium works without the Shop addon.
import { useLoad, useWorld } from '../../lib/world.tsx';
import { ItemModal } from './ItemsGM.tsx';

export default function NewItem({ onClose, onDone }: { onClose: () => void; onDone: (m: string) => void }) {
  const { w } = useWorld();
  const cfg = useLoad<any>(() => w.call('GET', '/shop/config'), [w]);
  return cfg.data ? <ItemModal item={null} cfg={cfg.data} onClose={onClose} onDone={onDone} /> : null;
}
