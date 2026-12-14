// Which version of each part is in use right now. Parts from addon packages come and go while the server runs
// (core/addons.ts, features/registry.ts): routes, hooks and assistant tools stay registered with Express and the hook
// runner, so each one checks here that its feature object is still the one in use. A part that was turned off, removed
// or replaced by a newer version simply stops answering. Kept apart from the registry so anything can import it.
const current = new Map<string, object>();

export const setPartInUse = (id: string, f: object | null) => { if (f) current.set(id, f); else current.delete(id); };
/** True while this exact feature object is the part in use (false once it is off or replaced). */
export const partInUse = (id: string, f: object) => current.get(id) === f;
export const isPartOn = (id: string) => current.has(id);
