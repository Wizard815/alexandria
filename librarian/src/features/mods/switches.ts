// Switches a house rule may flip: world settings that already change how Alexandria plays, each said in plain words
// so a Game Master (or the assistant, from the rule's sentence) can pick one. "Half mana back on a long rest" becomes
// the switch mana-long-rest = half, which is stored on the rule as a preset (spellManaRest.long) and applied while the
// rule is on; turning the rule off puts the old value back (mods/store.ts setEnabled).
//
// Only settings listed here can be picked this way: a rule whose words match no switch stays a rule in words, and a
// developer can add a switch for it. Pure: no database.

export interface Switch {
  id: string;
  /** What it changes, in a Game Master's words. */
  label: string;
  /** The values, each said in words. */
  values: { value: string; label: string }[];
  /** The world setting, and for a json setting the field inside it. */
  setting: string;
  field?: string;
  /** Booleans are stored as true/false; the values are then "on" and "off". */
  bool?: boolean;
  /** A setting this switch only makes sense with (e.g. MANA on). */
  needs?: string;
  /** Words that point to it, for the suggestion without a model. */
  words: RegExp;
}

const GAIN = [{ value: 'none', label: 'nothing' }, { value: 'quarter', label: 'a quarter' }, { value: 'half', label: 'half' }, { value: 'full', label: 'all of it' }];
const ONOFF = (on: string, off: string) => [{ value: 'on', label: on }, { value: 'off', label: off }];

export const SWITCHES: Switch[] = [
  { id: 'mana-long-rest', label: 'Mana back on a long rest', values: GAIN, setting: 'spellManaRest', field: 'long', needs: 'spellMana', words: /\bmana\b.*\blong rest|\blong rest\b.*\bmana\b/ },
  { id: 'mana-short-rest', label: 'Mana back on a short rest', values: GAIN, setting: 'spellManaRest', field: 'short', needs: 'spellMana', words: /\bmana\b.*\bshort rest|\bshort rest\b.*\bmana\b/ },
  { id: 'mana-overdraw', label: 'Casting with more mana than you have', values: ONOFF('allowed (it costs hit points)', 'not allowed'), setting: 'spellManaOverdraw', bool: true, needs: 'spellMana', words: /\b(overdraw|more mana than|below zero mana|negative mana)\b/ },
  { id: 'long-rest-length', label: 'A long rest on the world clock', values: [{ value: '8h', label: 'takes 8 hours' }, { value: 'morning', label: 'lasts until the next morning' }], setting: 'longRestMode', words: /\blong rests?\b.*\b(8|eight) hours|\blong rests?\b.*\bmorning|\bdawn\b/ },
  { id: 'rest-length', label: 'How long rests take', values: [{ value: 'standard', label: 'a short rest 1 hour, a long rest overnight' }, { value: 'gritty', label: 'a short rest 8 hours, a long rest 7 days' }], setting: 'restLength', words: /\bgritty\b|\blong rests?\b.*\b(7|seven) days|\bshort rests?\b.*\b(8|eight) hours/ },
  { id: 'long-rest-hp', label: 'Hit points back on a long rest', values: [{ value: 'none', label: 'the GM heals by hand' }, { value: 'all', label: 'all of them' }], setting: 'restRefillHp', words: /\blong rests?\b.*\b(hp|hit points|heal)|\b(hp|hit points|heal)\b.*\blong rests?\b/ },
  { id: 'long-rest-hit-dice', label: 'Hit dice back on a long rest', values: [{ value: 'none', label: 'the GM sets them by hand' }, { value: 'half', label: 'half of them' }, { value: 'all', label: 'all of them' }], setting: 'restRefillHitDice', words: /\bhit dice\b.*\blong rests?\b|\blong rests?\b.*\bhit dice\b/ },
  { id: 'death-saves', label: 'Death saving throws', values: ONOFF('hidden from players (the GM rolls them)', 'shown to the table'), setting: 'deathSavesHidden', bool: true, words: /\b(hidden|secret)\b.*\bdeath sav|\bdeath sav.*\b(hidden|secret|in secret)\b/ },
  { id: 'carry-weight', label: 'Carrying weight', values: ONOFF('counted (encumbrance)', 'not counted'), setting: 'trackWeight', bool: true, words: /\b(encumbrance|encumbered|carry(ing)? weight|carrying capacity)\b/ },
  { id: 'monster-health', label: 'What players see of a monster\'s health', values: [{ value: 'none', label: 'nothing' }, { value: 'words', label: 'words like "bloodied"' }, { value: 'bar', label: 'a bar' }, { value: 'exact', label: 'exact hit points' }], setting: 'monsterHealth', words: /\b(bloodied|monster'?s? (hp|hit points|health))\b/ },
  { id: 'turn-order', label: 'The turn order', values: ONOFF('shown to players', 'hidden from players'), setting: 'initiativeVisible', bool: true, words: /\b(hidden|secret|blind) initiative\b|\binitiative\b.*\b(hidden|secret)\b|\bturn order\b/ },
  { id: 'player-trades', label: 'Players giving each other coin and items', values: ONOFF('allowed without asking', 'needs the GM'), setting: 'playerTransfers', bool: true, words: /\b(trade|give|pass)\b.*\b(coin|gold|items?)\b.*\b(each other|another player|between players)\b/ },
];

export const switchById = (id: string) => SWITCHES.find((s) => s.id === id) ?? null;

/** The switches as a GM-facing list (for the UI and the assistant's suggestion prompt). */
export const switchList = () => SWITCHES.map(({ words: _w, ...s }) => s);

/** The value a switch has in these world settings, or null when unset. */
export function switchValue(sw: Switch, settings: Record<string, unknown>): string | null {
  const v = settings[sw.setting];
  const x = sw.field ? (v && typeof v === 'object' ? (v as any)[sw.field] : undefined) : v;
  if (x === undefined || x === null) return null;
  return sw.bool ? (x ? 'on' : 'off') : String(x);
}

/** The presets for a set of picked switches ({ switchId: value }). Unknown switches or values are refused in words. */
export function switchPresets(picked: Record<string, string>, _settings: Record<string, unknown> = {}): { presets: Record<string, unknown>; needs: string[] } {
  const presets: Record<string, unknown> = {};
  const needs = new Set<string>();
  for (const [id, value] of Object.entries(picked)) {
    const sw = switchById(id);
    if (!sw) throw new Error(`There is no switch "${id}"`);
    if (!sw.values.some((v) => v.value === value)) throw new Error(`${sw.label} can be ${sw.values.map((v) => v.value).join(', ')}`);
    const raw: unknown = sw.bool ? value === 'on' : value;
    // A field of an object setting is stored alone: the store merges it into the world's value (mods/store.ts).
    if (sw.field) presets[sw.setting] = { ...((presets[sw.setting] as Record<string, unknown>) ?? {}), [sw.field]: raw };
    else presets[sw.setting] = raw;
    if (sw.needs) needs.add(sw.needs);
  }
  return { presets, needs: [...needs] };
}

/** The switches a rule file's presets amount to (to show and edit them again). */
export function switchesOf(presets: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const sw of SWITCHES) {
    if (!(sw.setting in presets)) continue;
    const v = switchValue(sw, presets);
    if (v !== null) out[sw.id] = v;
  }
  return out;
}

/** Without a model: the switch the rule's words point to, with a value when the words say one. */
export function ruleSwitches(text: string): { id: string; value: string; why: string }[] {
  const t = ` ${text} `.toLowerCase();
  const out: { id: string; value: string; why: string }[] = [];
  for (const sw of SWITCHES) {
    if (!sw.words.test(t)) continue;
    let value: string | null = null;
    if (sw.values === GAIN) value = /\bhalf\b/.test(t) ? 'half' : /\bquarter\b/.test(t) ? 'quarter' : /\b(no|none|nothing|don'?t|do not|never)\b/.test(t) ? 'none' : /\b(all|full)\b/.test(t) ? 'full' : null;
    else if (sw.id === 'long-rest-length') value = /\b(8|eight) hours\b/.test(t) ? '8h' : 'morning';
    else if (sw.id === 'rest-length') value = /\b(standard|normal|usual)\b/.test(t) ? 'standard' : 'gritty';
    else if (sw.id === 'long-rest-hp') value = /\b(no|none|never|don'?t|do not)\b/.test(t) ? 'none' : 'all';
    else if (sw.id === 'long-rest-hit-dice') value = /\bhalf\b/.test(t) ? 'half' : /\b(no|none|never)\b/.test(t) ? 'none' : 'all';
    else if (sw.id === 'death-saves') value = /\b(shown|show|open|visible)\b/.test(t) && !/\b(hidden|secret)\b/.test(t) ? 'off' : 'on';
    else if (sw.bool) value = /\b(no|not|never|without|hidden|secret|blind|ask|asks)\b/.test(t) ? 'off' : 'on';
    if (value) out.push({ id: sw.id, value, why: `The rule's words match "${sw.label}" in Alexandria.` });
  }
  return out.slice(0, 3);
}

/** What a rule changes in Alexandria, said in words ("Hit dice back on a long rest: all of them"), from its presets. */
export function switchChanges(presets: Record<string, unknown>): { id: string; label: string; value: string; says: string }[] {
  return Object.entries(switchesOf(presets)).map(([id, value]) => {
    const sw = switchById(id)!;
    const says = sw.values.find((v) => v.value === value)?.label ?? value;
    return { id, label: sw.label, value, says };
  });
}
