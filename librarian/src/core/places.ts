// Kinds of place (Base System): where a quick event can happen, and what travel calls the party's surroundings.
// Encounters and travel both use them, so neither imports the other for them.

/** Where a quick event can happen. A template lists the places it fits; the GM picks a place to get one. */
export const PLACES = ['town', 'city', 'village', 'market', 'tavern', 'road', 'woods', 'cave', 'dungeon', 'ruins', 'coast', 'mountains', 'swamp'] as const;
export type Place = (typeof PLACES)[number];
export const PLACE_LABEL: Record<Place, string> = {
  town: 'Town', city: 'City', village: 'Village', market: 'Market', tavern: 'Tavern', road: 'Open road', woods: 'Woods', cave: 'Cave',
  dungeon: 'Dungeon', ruins: 'Ruins', coast: 'Coast', mountains: 'Mountains', swamp: 'Swamp',
};
/** A list of places from a request or the database: known ones only, each once, in PLACES order. */
export const cleanPlaces = (v: unknown): Place[] => {
  const raw = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,\s]+/) : [];
  const want = new Set(raw.map((x) => String(x).toLowerCase().trim()));
  // "open road", "forest" and the like, as a GM or a model writes them.
  if (want.has('forest') || want.has('wilderness')) want.add('woods');
  if (want.has('open road') || want.has('open-road') || want.has('roads')) want.add('road');
  if (want.has('caves')) want.add('cave');
  if (want.has('dungeons')) want.add('dungeon');
  return PLACES.filter((p) => want.has(p));
};
