// A place in a Base System page that addons fill (WebFeature.slots in features/registry.ts). The base names the slot
// and passes its props; every feature that fills it draws there, and nothing shows when none does. This is how a page
// in the base shows an addon's button without importing the addon.
import * as F from '../features/registry.ts';

export function Slot({ name, ...props }: { name: string; [prop: string]: unknown }) {
  const list = F.slots.filter((s) => s.name === name);
  if (!list.length) return null;
  return <>{list.map((s) => <s.component key={s.id} {...props} />)}</>;
}

/** Does any feature fill this slot? */
export const hasSlot = (name: string) => F.slots.some((s) => s.name === name);
