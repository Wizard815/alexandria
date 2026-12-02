// The spell tree's paths: each school's spells, level by level, with spells
// that share a theme (an element such as fire, or healing) gathered into small
// bubbles and every other spell standing on its own. A spell or bubble opens
// once the character knows a spell in the one before it on its school's path,
// or in a spell of the same theme one level lower in another school (fire
// evocation leads into fire conjuration; healing crosses every school).
// Themes: a spell's element, Healing, or for the rest what it does (moving,
// protecting, the mind, the senses, summoning, illusions, shaping elements). The
// lowest ones are open from the start, and a known spell opens the rest of its
// own bubble. Pure, no imports: the Spell Tree app copies this file.

export interface BubbleSpell { id: string; name: string; level: number; school: string; lines: string[]; text?: string }
export interface Bubble {
  id: string;
  school: string;
  level: number;
  /** A readable name: the bubble's first spell ("the Fireball bubble"), or the spell itself when it stands alone. */
  name: string;
  /** The shared theme (Fire, Healing...), or null for a spell with none. */
  theme: string | null;
  /** The one before it on its school's path; null for the first ones. */
  parent: string | null;
  /** Ones of the same theme in other schools, one level lower, that open it as well. */
  links: string[];
  spells: string[];
}

const ELEMENT_ORDER = ['Necrotic', 'Poison', 'Acid', 'Fire', 'Lightning', 'Thunder', 'Cold', 'Force', 'Radiant', 'Psychic'];
const HEALING = /\b(cure|heal|healing|restoration|revivify|regenerate|resurrection|raise dead|spare the dying|reincarnate|aura of vitality|aura of life|goodberry)\b/i;
/** Themes for spells that deal no damage, by name: the first that matches. */
const KINDS: [string, RegExp][] = [
  ['Elements', /\b(mold earth|shape water|control flames|gust|elementalism|control water|control winds|control weather|move earth|wall of (water|sand|stone|ice)|create or destroy water|fog cloud|stone shape|transmute rock|earthbind|wind wall|gust of wind|druidcraft|thaumaturgy)\b/i],
  ['Movement', /\b(step|teleport\w*|blink|fly|levitate|jump|feather fall|dimension door|passwall|spider climb|expeditious retreat|longstrider|haste|freedom of movement|water walk|water breathing|wind walk|plane shift|transport via plants|tree stride|gate|word of recall|teleportation circle|arcane gate|etherealness|far step|motivational speech)\b/i],
  ['Protection', /\b(shield|ward\w*|armor|protection|sanctuary|resistance|globe|aid|death ward|mind blank|nondetection|counterspell|dispel|blade ward|absorb elements|warding bond|beacon of hope|holy aura|antimagic|private sanctum|guardian|stoneskin|invulnerability|forcecage|resilient sphere)\b/i],
  ['Mind', /\b(charm\w*|command|suggestion|dominate|hold (person|monster)|calm emotions|friends|enthrall|confusion|feeblemind|modify memory|geas|compulsion|sleep|hypnotic|fear|hideous laughter|bane|bless|heroism|crown of madness|mind|psychic|telepath\w*|zone of truth|detect thoughts|sending|rary)\b/i],
  ['Senses', /\b(detect|identify|locate|see invisibility|true seeing|darkvision|scry\w*|clairvoyance|comprehend languages|tongues|find traps|find the path|legend lore|commune|augury|divination|contact other plane|foresight|speak with|guidance|arcane eye|guiding|beast sense|message|vision|alarm)\b/i],
  ['Summons', /\b(summon|conjure|find familiar|find steed|find greater steed|animate|create undead|spiritual weapon|unseen servant|mage hand|instant summons|planar ally|planar binding|create homunculus|magic jar|simulacrum|clone)\b/i],
  ['Illusions', /\b(illusion|image|disguise|invisibility|mirage|silent|phantasm\w*|seeming|mislead|minor illusion|dancing lights|color spray|blur|mirror|nystul|hallucinatory|dream|weird|programmed)\b/i],
];
const THEME_ORDER = [...ELEMENT_ORDER, 'Healing', ...KINDS.map((k) => k[0])];

/**
 * A spell's themes: its elements in a fixed order, Healing for spells named for healing or raising the dead,
 * then for a spell with neither, what its name says it does (Elements, Movement, Protection, Mind, Senses,
 * Summons, Illusions), and only then Healing for one whose text has a creature regain hit points.
 */
export function themesOf(s: BubbleSpell): string[] {
  const out = ELEMENT_ORDER.filter((e) => s.lines.includes(e));
  if (HEALING.test(s.name)) out.push('Healing');
  // What its name says it does wins over a line of its text: Find Steed summons a steed that may regain hit points.
  const k = out.length ? undefined : KINDS.find(([, re]) => re.test(s.name));
  if (k) return [k[0]];
  if (!out.includes('Healing') && /regains? (a number of |\d+ )?hit points/i.test(s.text ?? '')) out.push('Healing');
  return out;
}

/** What opens a bubble, in words: "a spell in the Fire Bolt bubble", or "Fireball" for a spell on its own. */
export const bubbleAsk = (b: Bubble) => (b.spells.length > 1 ? `a spell in the ${b.name}` : b.name);

/**
 * Every school's spells on their paths. Spells of a school and level that
 * share a theme sit in a bubble of up to `size` (more are split evenly); the
 * rest stand alone.
 */
export function makeBubbles(list: BubbleSpell[], size = 4): Bubble[] {
  const out: Bubble[] = [];
  const per = Math.max(2, Math.round(size));
  const theme = new Map(list.map((s) => [s.id, themesOf(s)[0] ?? null]));
  const rank = (t: string | null) => (t === null ? THEME_ORDER.length : THEME_ORDER.indexOf(t));
  const schools = [...new Set(list.map((s) => s.school || 'Others'))].sort();
  for (const school of schools) {
    let prev: Bubble[] = [];
    for (let lv = 0; lv <= 9; lv++) {
      const here = list.filter((s) => (s.school || 'Others') === school && s.level === lv);
      if (!here.length) continue;
      const groups = new Map<string | null, BubbleSpell[]>();
      for (const s of here.sort((a, b) => a.name.localeCompare(b.name))) groups.set(theme.get(s.id)!, [...(groups.get(theme.get(s.id)!) ?? []), s]);
      const units: { theme: string | null; spells: BubbleSpell[] }[] = [];
      for (const [t, g] of [...groups].sort((a, b) => rank(a[0]) - rank(b[0]))) {
        if (t === null || g.length === 1) { for (const s of g) units.push({ theme: t, spells: [s] }); continue; }
        // As even as can be: 9 fire spells make 3 + 3 + 3, not 4 + 4 + 1.
        const k = Math.ceil(g.length / per);
        let at = 0;
        for (let i = 0; i < k; i++) {
          const n = Math.floor(g.length / k) + (i < g.length % k ? 1 : 0);
          units.push({ theme: t, spells: g.slice(at, at + n) });
          at += n;
        }
      }
      const mine = units.map((u, i): Bubble => {
        // The way in: the same theme one level lower in this school, else the one at about the same place along the path.
        const kin = u.theme ? prev.find((p) => p.theme === u.theme) : undefined;
        const parent = kin ?? (prev.length ? prev[Math.min(prev.length - 1, Math.floor((i * prev.length) / units.length))] : null);
        return { id: `${school}:${lv}:${i}`, school, level: lv, name: u.spells.length > 1 ? `${u.spells[0].name} bubble` : u.spells[0].name, theme: u.theme, parent: parent?.id ?? null, links: [], spells: u.spells.map((s) => s.id) };
      });
      out.push(...mine);
      prev = mine;
    }
  }
  // Across schools: a themed spell or bubble is also opened by the same theme one level lower anywhere else.
  for (const b of out) {
    if (!b.theme || b.level === 0) continue;
    const from = out.filter((x) => x.school !== b.school && x.theme === b.theme && x.level === b.level - 1);
    b.links = from.slice(0, 2).map((x) => x.id);
  }
  return out;
}

/** Which bubble each spell is in. */
export const bubbleOf = (bubbles: Bubble[]): Map<string, Bubble> => {
  const m = new Map<string, Bubble>();
  for (const b of bubbles) for (const id of b.spells) m.set(id, b);
  return m;
};

/** The ones that open it: the one before it on its path, then its links to other schools. */
export const bubbleSources = (b: Bubble, byId: Map<string, Bubble>): Bubble[] =>
  [b.parent, ...(b.links ?? [])].map((id) => (id ? byId.get(id) : undefined)).filter((x): x is Bubble => !!x);

/** What opens it, in words: "Fireball or a spell in the Fire Bolt bubble". */
export const bubbleNeed = (b: Bubble, byId: Map<string, Bubble>): string => bubbleSources(b, byId).map(bubbleAsk).join(' or ');

/**
 * Open: the first ones always; any other once a spell is known in the one
 * before it, in a linked one of the same theme, or in the bubble itself (a
 * spell gained some other way, a gift or a level-up pick, opens the rest).
 */
export function bubbleOpen(b: Bubble, byId: Map<string, Bubble>, known: Set<string>): boolean {
  if (!b.parent || b.spells.some((id) => known.has(id))) return true;
  const from = bubbleSources(b, byId);
  return !from.length || from.some((p) => p.spells.some((id) => known.has(id)));
}

/** Near: open, or one step away (one of the ones that open it is open). Further away the tree keeps it dark. */
export const bubbleNear = (b: Bubble, byId: Map<string, Bubble>, known: Set<string>): boolean =>
  bubbleOpen(b, byId, known) || bubbleSources(b, byId).some((p) => bubbleOpen(p, byId, known));
