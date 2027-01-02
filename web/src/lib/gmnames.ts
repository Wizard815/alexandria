// What every GM page is called, in one place: the menu, the side-screen and pop-out panel pickers, the Screens page and the
// page headers all read these, so a page has one short name, one icon and one line of description everywhere.
// A leaf module (no imports) so anything can use it without a cycle.

export type GMGroupId = 'run' | 'players' | 'world' | 'prep' | 'setup';

export interface GMName { label: string; icon: string; desc: string; group: GMGroupId }

export const GM_GROUPS: { id: GMGroupId; label: string; icon: string }[] = [
  { id: 'run', label: 'Play', icon: 'fa-dice-d20' },
  { id: 'players', label: 'Players', icon: 'fa-users' },
  { id: 'world', label: 'World', icon: 'fa-globe' },
  { id: 'prep', label: 'Prep', icon: 'fa-hammer' },
  { id: 'setup', label: 'Setup', icon: 'fa-gear' },
];

/** An area with a home page opens on it, not on the page last open there: Players opens on the Crew. */
export const GM_HUB: Partial<Record<GMGroupId, string>> = { players: 'crew' };

/** Keyed by the route under /w/:world/gm/ ('' is the table). The key order is the menu order inside a group. */
export const GM_NAMES: Record<string, GMName> = {
  '': { group: 'run', label: 'Table', icon: 'fa-table-cells-large', desc: 'Everything live in the world, at a glance.' },
  combat: { group: 'run', label: 'Combat', icon: 'fa-khanda', desc: 'Initiative, conditions and monster health.' },
  board: { group: 'run', label: 'Battle board', icon: 'fa-chess-knight', desc: 'Where every token stands, as Minerva reads it for creature turns.' },
  quick: { group: 'run', label: 'Quick events', icon: 'fa-bolt', desc: 'Timed prompts on the players’ screens.' },
  chat: { group: 'run', label: 'Table chat', icon: 'fa-comments', desc: 'Live chat for the whole table or just the party.' },
  sound: { group: 'run', label: 'Sound', icon: 'fa-music', desc: 'Music, ambience and sound effects.' },
  scenes: { group: 'run', label: 'Scenes', icon: 'fa-clapperboard', desc: 'One button sets the TV, sound, lights and map.' },
  encounters: { group: 'run', label: 'Encounters', icon: 'fa-person-walking', desc: 'An NPC walks up to a player: talk, small gifts, a shop or a game of chance in their app.' },
  generators: { group: 'run', label: 'Generators', icon: 'fa-dice', desc: 'NPCs, monsters, maps, taverns and names.' },
  factions: { group: 'world', label: 'Factions', icon: 'fa-chess-rook', desc: 'The groups that move the world: goals, progress clocks, standing, and faction turns.' },
  secrets: { group: 'world', label: 'Locks & finds', icon: 'fa-key', desc: 'Pages behind a code word, pages that belong to one player, and hidden things players find while they look around.' },
  rumours: { group: 'world', label: 'Rumours', icon: 'fa-comments', desc: 'What people say in each town, true or not, the mill after each session, and the broadsheet.' },
  weather: { group: 'world', label: 'Weather', icon: 'fa-cloud-sun', desc: 'Today’s weather in each region, what it does at the table, omens, and locks and nudges.' },
  delve: { group: 'run', label: 'Delve', icon: 'fa-dungeon', desc: 'Run a dungeon turn by turn: encounter checks, lights that burn down, rooms, restocking and traps.' },
  challenges: { group: 'run', label: 'Challenges', icon: 'fa-flag-checkered', desc: 'Chases, infiltrations, heists and debates as points toward a goal, with a bar on players’ screens.' },
  quests: { group: 'run', label: 'Quests', icon: 'fa-scroll', desc: 'The quest log and each town’s job board: steps, hidden steps, rewards, deadlines and the party’s votes.' },
  tables: { group: 'run', label: 'Tables', icon: 'fa-dice-d6', desc: 'Your own random tables and card decks: roll, draw, deal, and paste tables in.' },
  macros: { group: 'run', label: 'Macros', icon: 'fa-bolt-lightning', desc: 'Named sequences of actions, run from a button or key.' },
  recordings: { group: 'run', label: 'Recordings', icon: 'fa-record-vinyl', desc: 'Play, download and clear each session’s audio and transcript.' },
  stage: { group: 'run', label: 'Stage', icon: 'fa-image', desc: 'Prepare cards, then show them to the table.' },
  'screen-players': { group: 'run', label: 'Players’ TV', icon: 'fa-tv', desc: 'What the TV facing the players shows; queue videos and pictures.' },
  clock: { group: 'run', label: 'Clock', icon: 'fa-moon', desc: 'The in-world date and time.' },
  wrapup: { group: 'prep', label: 'Session wrap-up', icon: 'fa-flag-checkered', desc: 'The session that just ended: its recap, chat and recording, and your notes for the next sessions.' },
  'session-cache': { group: 'run', label: 'Session cache', icon: 'fa-box-archive', desc: 'What the assistants keep for themselves between questions, saved with each session. Review it before a session.' },
  active: { group: 'run', label: 'Active mode', icon: 'fa-ear-listen', desc: 'Let the assistant listen and act while a session records.' },

  safety: { group: 'players', label: 'Safety tools', icon: 'fa-shield-heart', desc: 'Session zero, lines and veils, the anonymous Pause and check-ins after a session.' },
  crew: { group: 'players', label: 'Crew', icon: 'fa-people-group', desc: 'Everyone in the party at a glance: players, pets, companions and mounts, then the party’s pouch and links.' },
  inbox: { group: 'players', label: 'Inbox', icon: 'fa-inbox', desc: 'Coin and item approvals, and what players ask for.' },
  'squire-notebook': { group: 'players', label: 'Squire notebooks', icon: 'fa-book-bookmark', desc: 'What each player’s Squire remembers for them: their notes and pages (read only).' },
  party: { group: 'players', label: 'Party', icon: 'fa-sack-dollar', desc: 'Each player’s gold and pack, then the party’s: give or take in one tap.' },
  sheets: { group: 'players', label: 'Player sheets', icon: 'fa-id-card', desc: 'Each player’s quick sheet, and every HP and mana change.' },
  downtime: { group: 'players', label: 'Downtime', icon: 'fa-hourglass-half', desc: 'Downtime activities: press Downtime when days pass, track tasks from common to legendary, give rewards.' },
  shops: { group: 'players', label: 'Shops', icon: 'fa-store', desc: 'Shops players can buy from: open, close, stock and price them, and approve purchases.' },
  messages: { group: 'players', label: 'Messages', icon: 'fa-envelope', desc: 'Private chats between people in this world.' },
  broker: { group: 'players', label: 'Broker', icon: 'fa-scale-balanced', desc: 'Information players can buy, and your price tiers.' },
  calendar: { group: 'players', label: 'Game nights', icon: 'fa-calendar-days', desc: 'Real-life sessions: RSVPs and rescheduling.' },
  whiteboard: { group: 'players', label: 'Whiteboard', icon: 'fa-chalkboard', desc: 'One shared board that stays between sessions.' },

  library: { group: 'world', label: 'Library', icon: 'fa-book', desc: 'Every page in the world, searchable. Share pages, files and folders with players.' },
  people: { group: 'world', label: 'People', icon: 'fa-user-group', desc: 'Everyone the party has met.' },
  relations: { group: 'world', label: 'Relations', icon: 'fa-diagram-project', desc: 'Who is related to, or a member of, whom.' },
  map: { group: 'world', label: 'Map', icon: 'fa-map', desc: 'Pins and notes on the map; hide or erase any.' },
  travel: { group: 'run', label: 'Travel', icon: 'fa-route', desc: 'Where the party is, routes with terrain, the travel log and points of interest.' },
  compendium: { group: 'world', label: 'Compendium', icon: 'fa-book-atlas', desc: 'Every spell, weapon, item, monster and rule: core rules, add-on books, mods and homebrew, with sources.' },
  items: { group: 'world', label: 'Items', icon: 'fa-box-open', desc: 'The item database shops stock from: SRD items, your own and imports.' },
  money: { group: 'world', label: 'Money', icon: 'fa-coins', desc: 'Which coins the world uses and how dear things are, with example prices.' },
  'house-rules': { group: 'world', label: 'Mods & rules', icon: 'fa-dice', desc: 'Mods and your table’s own rules: rerolls, hero points, spell points, whole systems like DownTime. Turn them on, grant and track them here.' },
  codex: { group: 'world', label: 'Codex', icon: 'fa-book-journal-whills', desc: 'Every spell, mana, and spells players learn by combining others.' },
  biblio: { group: 'world', label: 'Biblio', icon: 'fa-book-atlas', desc: 'Your world’s own library, kept in Alexandria: articles, templates, timeline and history.' },

  sculpt: { group: 'prep', label: 'Sculpting', icon: 'fa-wand-magic-sparkles', desc: 'Fill a few blanks; the rest is made to fit your world.' },
  sessionlog: { group: 'prep', label: 'Recaps', icon: 'fa-clock-rotate-left', desc: 'What happened, session by session; draft and publish summaries.' },
  clueboard: { group: 'prep', label: 'Clue board', icon: 'fa-thumbtack', desc: 'Session notes on a cork board: cards for threads, clues, people and places, tied together with red string.' },
  handwriting: { group: 'prep', label: 'Handwritten notes', icon: 'fa-pen-nib', desc: 'Handwritten notes read in by Oracle: check each page next to its picture, then save it to the library.' },
  templates: { group: 'prep', label: 'Templates & guides', icon: 'fa-compass-drafting', desc: 'Guides the assistant follows for a kind of task, and templates for generators, macros, panels, shops and pages.' },
  bible: { group: 'prep', label: 'Story bible', icon: 'fa-book-open', desc: 'What the library says about the world, as facts.' },
  minerva: { group: 'prep', label: 'Minerva', icon: 'fa-brain', desc: 'The campaign’s memory: status, arc, who knows what.' },
  worldlore: { group: 'prep', label: 'WorldLore', icon: 'fa-feather-pointed', desc: 'The AI’s own wiki for this world.' },
  knowledge: { group: 'prep', label: 'Knowledge', icon: 'fa-arrows-rotate', desc: 'How current the AI’s knowledge of the world is; refresh it all in one step.' },

  settings: { group: 'setup', label: 'Settings', icon: 'fa-gear', desc: 'Visibility, invites and options for this world.' },
  sharing: { group: 'setup', label: 'Sharing & keys', icon: 'fa-share-nodes', desc: 'Share pages with players, invite people, and give out API and AI keys.' },
  models: { group: 'setup', label: 'Models', icon: 'fa-microchip', desc: 'The model behind each AI role and its backup; switch one on the fly when it goes down.' },
  screens: { group: 'setup', label: 'Screens', icon: 'fa-display', desc: 'Open the side, TV and table screens on your monitors.' },
  accessibility: { group: 'setup', label: 'Accessibility', icon: 'fa-universal-access', desc: 'Fonts, contrast, colours, reading aloud and one-hand use for you, and more time on timed prompts for players.' },
  app: { group: 'setup', label: 'This device', icon: 'fa-mobile-screen-button', desc: 'Install the app, link the Android widget, change server.' },
  audio: { group: 'setup', label: 'Microphones', icon: 'fa-microphone', desc: 'Choose the mics the table transcript listens to.' },
  lights: { group: 'setup', label: 'Lights', icon: 'fa-lightbulb', desc: 'Lights on your network that follow the game.' },
  phone: { group: 'setup', label: 'Phone', icon: 'fa-mobile-screen', desc: 'Your pocket remote and assistant.' },
  connect: { group: 'setup', label: 'Connect AI', icon: 'fa-plug', desc: 'Make a key to link an AI app to this world.' },
  foundry: { group: 'setup', label: 'Foundry VTT', icon: 'fa-chess-rook', desc: 'Keep a Foundry world in step: maps, tokens, fog, HP and conditions.' },
  roll20: { group: 'setup', label: 'Roll20', icon: 'fa-dice-d20', desc: 'Keep a Roll20 game in step: HP, conditions, rolls and handouts.' },
  owlbear: { group: 'setup', label: 'Owlbear Rodeo', icon: 'fa-chess-board', desc: 'Play online on an Owlbear Rodeo table with your maps and fog of war.' },
  'audit-log': { group: 'setup', label: 'Audit log', icon: 'fa-clipboard-list', desc: 'What the app did, session by session: errors, slow pages, model calls and app errors, to check a night went well or find a bug.' },
  tablelink: { group: 'setup', label: 'Table Link', icon: 'fa-tv', desc: 'Arkenforge and real minis: a companion app on your PC tells Alexandria where everything stands.' },
};

/**
 * The small, settings-like pages of each area. After you pick an area, every other page is one tab away on its strip (the strip
 * may scroll); these sit one tap further, under the area's More button, with a line on what each does. The page you are on and a
 * starred page always get a tab, so nothing you need is hidden.
 */
export const GM_MORE = new Set<string>([
  'clock', 'active', 'stage', 'screen-players',
  'knowledge', 'money',
  'lights', 'phone', 'foundry', 'roll20', 'owlbear', 'discord', 'tablelink', 'board', 'atlas', 'pbp', 'audit-log', 'accessibility',
  // The table and story addons: one tap away under More (star one to keep it on the strip).
  'tables', 'quests', 'challenges', 'delve', 'safety', 'weather', 'rumours', 'factions', 'secrets',
]);

/** The page's name, for a page header or a picker: the same words as the menu. */
export const gmLabel = (route: string): string => GM_NAMES[route]?.label ?? route;
