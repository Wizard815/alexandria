// The tags a world starts with. The GM can add, rename, reword or turn off any of them (Sound → Tags). The prompt is
// what Bard compares the music with, so it describes how the music sounds, not only what it is for.
//
// Groups: category (what the scene is), subcategory (a kind of one category: `parent`), type (what the music is made
// of), mood, setting (where it fits) and extra (anything else). `x`/`y` place a mood tag on the sound board's mood map
// (x: threat, y: action), so the tagger can put an untagged track on the map.

export const GROUPS = ['category', 'subcategory', 'type', 'mood', 'setting', 'extra'] as const;
export type Group = (typeof GROUPS)[number];

export interface VocabTag { id: string; group: Group; name: string; prompt: string; parent?: string; x?: number; y?: number }

const t = (group: Group, id: string, name: string, prompt: string, more: Partial<VocabTag> = {}): VocabTag => ({ id, group, name, prompt, ...more });

export const DEFAULT_VOCAB: VocabTag[] = [
  // Category: what the scene is.
  t('category', 'combat', 'Combat', 'intense fast battle music with pounding drums and brass'),
  t('category', 'boss', 'Boss fight', 'epic dramatic boss battle music with choir and full orchestra'),
  t('category', 'exploration', 'Exploration', 'adventurous music for exploring a wide open land'),
  t('category', 'town', 'Town', 'lively cheerful music for a busy medieval town'),
  t('category', 'tavern', 'Tavern', 'merry tavern folk music with fiddle and lute'),
  t('category', 'dungeon', 'Dungeon', 'dark echoing music for creeping through a dungeon'),
  t('category', 'travel', 'Travel', 'steady journeying music for a long road trip on horseback'),
  t('category', 'rest', 'Rest', 'soft peaceful music for resting by a campfire'),
  t('category', 'mystery', 'Mystery', 'curious mysterious music for solving a puzzle'),
  t('category', 'horror', 'Horror', 'creepy unsettling horror music with dissonant strings'),
  t('category', 'victory', 'Victory', 'triumphant victorious fanfare music'),
  t('category', 'sorrow', 'Sad moment', 'slow sad mournful music for a loss'),
  // Subcategory: a kind of one category.
  t('subcategory', 'skirmish', 'Skirmish', 'quick light action music for a small fight', { parent: 'combat' }),
  t('subcategory', 'war', 'Big battle', 'huge war music with marching drums and a massive orchestra', { parent: 'combat' }),
  t('subcategory', 'market', 'Market', 'bustling playful market music', { parent: 'town' }),
  t('subcategory', 'court', 'Royal court', 'elegant stately music for a royal court', { parent: 'town' }),
  t('subcategory', 'crypt', 'Crypt', 'cold hollow music for an ancient crypt', { parent: 'dungeon' }),
  t('subcategory', 'cave', 'Cave', 'dripping deep cave ambience music', { parent: 'dungeon' }),
  t('subcategory', 'voyage', 'Sea voyage', 'rolling sea shanty music for sailing', { parent: 'travel' }),
  t('subcategory', 'wilds', 'Wilderness', 'wild open nature music with flutes', { parent: 'travel' }),
  // Type: what the music is made of.
  t('type', 'orchestral', 'Orchestral', 'full symphony orchestra music'),
  t('type', 'folk', 'Folk', 'acoustic folk music with fiddle, flute and guitar'),
  t('type', 'celtic', 'Celtic', 'celtic music with tin whistle and bodhran'),
  t('type', 'choir', 'Choir', 'music with a choir singing'),
  t('type', 'ambient', 'Ambient drone', 'slow ambient drone music with no beat'),
  t('type', 'electronic', 'Electronic', 'electronic synthesizer music'),
  t('type', 'piano', 'Piano', 'solo piano music'),
  t('type', 'strings', 'Strings', 'string ensemble music with violins and cellos'),
  t('type', 'drums', 'Drums', 'heavy percussion and drum music'),
  // Mood.
  t('mood', 'calm', 'Calm', 'calm relaxing gentle music', { x: 0, y: 0 }),
  t('mood', 'tense', 'Tense', 'tense suspenseful music', { x: 1, y: 0 }),
  t('mood', 'sneaky', 'Sneaky', 'sneaky quiet plucked music for sneaking around', { x: 0, y: 1 }),
  t('mood', 'action', 'Action', 'fast exciting action music', { x: 1, y: 1 }),
  t('mood', 'epic', 'Epic', 'epic heroic grand music'),
  t('mood', 'dark', 'Dark', 'dark ominous menacing music'),
  t('mood', 'joyful', 'Joyful', 'happy joyful upbeat music'),
  t('mood', 'eerie', 'Eerie', 'eerie haunting ghostly music'),
  t('mood', 'sad', 'Sad', 'sad melancholic music'),
  t('mood', 'wonder', 'Wonder', 'magical music full of wonder and awe'),
  // Setting.
  t('setting', 'forest', 'Forest', 'music for an enchanted forest'),
  t('setting', 'castle', 'Castle', 'music for a grand stone castle'),
  t('setting', 'desert', 'Desert', 'middle eastern desert music'),
  t('setting', 'snow', 'Snow', 'cold icy winter music'),
  t('setting', 'temple', 'Temple', 'sacred holy temple music'),
  t('setting', 'underdark', 'Deep underground', 'alien deep underground music'),
  // Extra.
  t('extra', 'vocals', 'Has singing', 'a song with lyrics and a singer'),
  t('extra', 'instrumental', 'Instrumental', 'instrumental music with no singing'),
  t('extra', 'loop', 'Background loop', 'quiet steady background music that loops'),
];

/** Words the play_music tool, cues and signals may use for a tag (its id, its name, a few plain words). */
export const ALIASES: Record<string, string> = {
  battle: 'combat', fight: 'combat', fighting: 'combat', boss: 'boss', explore: 'exploration', exploring: 'exploration',
  city: 'town', village: 'town', inn: 'tavern', pub: 'tavern', caves: 'cave', cavern: 'cave', sea: 'voyage', sailing: 'voyage',
  ocean: 'voyage', woods: 'forest', spooky: 'eerie', creepy: 'horror', scary: 'horror', peaceful: 'calm', relaxing: 'calm',
  happy: 'joyful', suspense: 'tense', stealth: 'sneaky', heroic: 'epic', grand: 'epic', sneaking: 'sneaky', sorrowful: 'sad',
  magic: 'wonder', magical: 'wonder', winter: 'snow', church: 'temple', triumph: 'victory', won: 'victory', camp: 'rest',
  resting: 'rest', journey: 'travel', road: 'travel', war: 'war', crypt: 'crypt', tomb: 'crypt', royal: 'court',
};
