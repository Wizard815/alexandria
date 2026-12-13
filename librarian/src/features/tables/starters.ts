// Starter tables and a deck, written for Alexandria (no outside text). The GM installs them from the Tables page;
// names that already exist in the world are skipped, so installing twice changes nothing.
import type { Die } from './engine.ts';

interface Starter { name: string; die: Die; tags: string[]; visibility: 'gm' | 'party'; rows: (string | [number, number, string])[] }

/** A plain list of n texts becomes rows 1..n. */
const list = (texts: string[]) => texts.map((t, i) => [i + 1, i + 1, t] as [number, number, string]);

export const STARTER_TABLES: Starter[] = [
  { name: 'Tavern tonight', die: 'd8', tags: ['town', 'tavern'], visibility: 'gm', rows: list([
    'A bard is badly out of tune, and proud of it',
    'Two farmers argue over a stolen goat: [[Townsfolk]] swears they saw it',
    'A card game in the corner: the dealer is cheating',
    'The cook is missing, and the stew smells strange',
    'A stranger pays for every round, then asks about the old road',
    'Guards drinking off duty, loud about a prisoner who escaped',
    'A wedding party spills in from the street',
    'Quiet night. The owner wants to sell the place, cheap',
  ]) },
  { name: 'Townsfolk', die: 'd10', tags: ['town', 'npc'], visibility: 'gm', rows: list([
    'a nervous baker', 'a one-eyed ferryman', 'a retired soldier with a limp', 'a young scribe who knows everyone',
    'a widow who runs the stables', 'a travelling tinker', 'a priest with muddy boots', 'a fishwife with a loud laugh',
    'twin children selling apples', 'a rich merchant in borrowed clothes',
  ]) },
  { name: 'Trinkets', die: 'd12', tags: ['loot'], visibility: 'party', rows: list([
    'A tin whistle that plays one note only', 'A glass eye that is always warm', 'A map of a town that is not there any more',
    'A child\'s wooden horse with a name carved in it', 'A locket holding a lock of blue hair', 'A coin with two heads',
    'A key that fits no lock you have found', 'A tiny bell that rings before rain', 'A letter sealed with black wax',
    'A pressed flower from a mountain top', 'A die that always lands on 3', 'A feather as long as your arm',
  ]) },
  { name: 'Gems', die: 'd6', tags: ['loot'], visibility: 'gm', rows: [[1, 2, 'a chip of quartz (`1d4` sp)'], [3, 4, 'a small garnet (`2d6` gp)'], [5, 5, 'a clear topaz (`5d10` gp)'], [6, 6, 'a deep red ruby (`1d4`00 gp)']] },
  { name: 'Small treasure', die: 'd6', tags: ['loot'], visibility: 'gm', rows: [[1, 2, '`3d6` silver pieces'], [3, 4, '`2d6` gold pieces and [[Trinkets]]'], [5, 5, '[[Gems]]'], [6, 6, '2x [[Gems]] and a sealed letter']] },
  { name: 'Wilderness sign', die: 'd8', tags: ['travel'], visibility: 'gm', rows: list([
    'Fresh tracks of something large', 'A cold campfire, still smoking an hour ago', 'A broken cart with one wheel missing',
    'Birds go silent all at once', 'A shrine with a fresh offering', 'Bones picked clean and stacked neatly',
    'A torn banner caught in a tree', 'A signpost turned to point the wrong way',
  ]) },
  { name: 'Dungeon dressing', die: 'd10', tags: ['dungeon'], visibility: 'gm', rows: list([
    'Water drips from a crack in the ceiling', 'Scratch marks on the floor, as if something was dragged',
    'An old torch bracket, still warm', 'Chalk arrows that point back the way you came', 'A smell of wet fur',
    'Bones of a small animal in a neat pile', 'A collapsed shelf of rotten books', 'A draught from under one stone',
    'Faint singing from far below', 'A painted eye on the wall, very new',
  ]) },
  { name: 'Weather words', die: '2d6', tags: ['weather'], visibility: 'party', rows: [
    [2, 2, 'a sudden storm'], [3, 4, 'heavy rain'], [5, 6, 'grey drizzle'], [7, 7, 'cloudy and still'], [8, 9, 'clear and mild'], [10, 11, 'bright and windy'], [12, 12, 'strange colours in the sky'],
  ] },
  { name: 'NPC mood', die: 'd6', tags: ['npc'], visibility: 'gm', rows: list(['Hostile', 'Wary', 'Busy', 'Neutral', 'Curious', 'Friendly']) },
  { name: 'Rumour seed', die: 'd8', tags: ['rumour', 'town'], visibility: 'gm', rows: list([
    '[[Townsfolk]] saw lights in the old mill', 'The bridge toll will double next week', 'A noble\'s heir has run away',
    'Wolves were seen inside the walls', 'The well water tastes of iron since the storm', 'A ship came in with no crew',
    'The temple is hiding a relic', 'Someone is buying every map in town',
  ]) },
  { name: 'Complication', die: 'd6', tags: ['scene'], visibility: 'gm', rows: list([
    'Someone sees you', 'Something breaks', 'It takes twice as long', 'It costs more than planned', 'An old enemy is nearby', 'A friend needs help right now',
  ]) },
  { name: 'Omen', die: 'd8', tags: ['sky', 'weather'], visibility: 'party', rows: list([
    'A red moon', 'A falling star to the north', 'Crows circling one house', 'A ring around the sun',
    'Fog that smells of flowers', 'Every candle gutters at midnight', 'A white stag on the hill', 'Silence at dawn',
  ]) },
];

export const STARTER_DECKS = [
  { name: 'Fortune deck', visibility: 'party' as const, playerDraw: true, cards: [
    'The Road: a journey starts or ends', 'The Tower: a plan falls apart', 'The Lantern: something hidden is found',
    'The Crown: someone wants power', 'The Hound: loyalty is tested', 'The Coin: a price must be paid',
    'The Mask: someone is not who they seem', 'The Seed: a small act grows', 'The Storm: change comes fast',
    'The Key: a way opens', 'The Wolf: danger close by', 'The Star: hope returns',
  ] },
];
