// The map tabs (Map page, Fog panel, table screen, scenes) are remembered on each device in
// localStorage (`alx.maps.<world id>`). The server knows every map that has marks, fog or is on
// the table screen (GET /map/ids), so a new phone, a reinstalled app or the app after the server
// moved address gets the old maps back, and a map someone made on another device shows up too.
// Tabs only ever get added here: a tab the person opened on this device stays.

export const mapsKey = (worldId: string) => `alx.maps.${worldId}`;

/** Tabs saved on this device plus the ones the server lists, in order, no duplicates. */
export function mergeMapIds(local: string[], server: string[]): string[] {
  const out = [...local];
  for (const id of server) if (typeof id === 'string' && /^[\w:.-]{1,60}$/.test(id) && !out.includes(id)) out.push(id);
  return out.length ? out : ['world'];
}

/** Add the server's maps to this device's list; returns the list when it changed, else null. */
export function rememberMapIds(worldId: string, server: string[]): string[] | null {
  let local: string[] = [];
  try { const m = JSON.parse(localStorage.getItem(mapsKey(worldId)) ?? '[]'); if (Array.isArray(m)) local = m.map(String); } catch { /* none */ }
  const merged = mergeMapIds(local.length ? local : ['world'], server);
  if (merged.length === local.length && merged.every((m, i) => m === local[i])) return null;
  try { localStorage.setItem(mapsKey(worldId), JSON.stringify(merged)); } catch { /* storage full or off */ }
  return merged;
}
