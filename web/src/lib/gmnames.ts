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

/** Keyed by the route under /w/:world/gm/ ('' is the table). The key order is the menu order inside a group. */
export const GM_NAMES: Record<string, GMName> = {
  '': { group: 'run', label: 'Table', icon: 'fa-table-cells-large', desc: 'Everything live in the world, at a glance.' },
  combat: { group: 'run', label: 'Combat', icon: 'fa-khanda', desc: 'Initiative, conditions and monster health.' },
  downtime: { group: 'run', label: 'Downtime', icon: 'fa-hourglass-half', desc: 'Downtime activities: press Downtime when days pass, track tasks from common to legendary, give rewards.' },
  quick: { group: 'run', label: 'Quick events', icon: 'fa-bolt', desc: 'Timed prompts on the players’ screens.' },
  scenes: { group: 'run', label: 'Scenes', icon: 'fa-clapperboard', desc: 'One button sets the TV, sound, lights and map.' },
  stage: { group: 'run', label: 'Stage', icon: 'fa-image', desc: 'Prepare cards, then show them to the table.' },
  'screen-players': { group: 'run', label: 'Players’ TV', icon: 'fa-tv', desc: 'What the TV facing the players shows; queue videos and pictures.' },
  sound: { group: 'run', label: 'Sound', icon: 'fa-music', desc: 'Music, ambience and sound effects.' },
  clock: { group: 'run', label: 'Clock', icon: 'fa-moon', desc: 'The in-world date and time.' },
  active: { group: 'run', label: 'Active mode', icon: 'fa-ear-listen', desc: 'Let the assistant listen and act while a session records.' },

  inbox: { group: 'players', label: 'Inbox', icon: 'fa-inbox', desc: 'Coin and item approvals, and what players ask for.' },
  sharing: { group: 'players', label: 'Sharing & keys', icon: 'fa-share-nodes', desc: 'Share pages with players, invite people, and give out API and AI keys.' },
  sheets: { group: 'players', label: 'Player sheets', icon: 'fa-id-card', desc: 'Each player’s quick sheet, and every HP and mana change.' },
  party: { group: 'players', label: 'Party', icon: 'fa-sack-dollar', desc: 'Each player’s gold and pack, then the party’s: give or take in one tap.' },
  broker: { group: 'players', label: 'Broker', icon: 'fa-scale-balanced', desc: 'Information players can buy, and your price tiers.' },
  shops: { group: 'players', label: 'Shops', icon: 'fa-store', desc: 'Shops players can buy from: open, close, stock and price them, and approve purchases.' },
  encounters: { group: 'players', label: 'Encounters', icon: 'fa-person-walking', desc: 'An NPC walks up to a player: talk, small gifts, a shop or a game of chance in their app.' },
  chat: { group: 'players', label: 'Table chat', icon: 'fa-comments', desc: 'Live chat for the whole table or just the party.' },
  messages: { group: 'players', label: 'Messages', icon: 'fa-envelope', desc: 'Private chats between people in this world.' },
  calendar: { group: 'players', label: 'Game nights', icon: 'fa-calendar-days', desc: 'Real-life sessions: RSVPs and rescheduling.' },

  library: { group: 'world', label: 'Library', icon: 'fa-book', desc: 'Every page in the world, searchable. Share pages, files and folders with players.' },
  biblio: { group: 'world', label: 'Biblio', icon: 'fa-book-atlas', desc: 'Your world’s own library, kept in Alexandria: articles, templates, timeline and history.' },
  people: { group: 'world', label: 'People', icon: 'fa-user-group', desc: 'Everyone the party has met.' },
  relations: { group: 'world', label: 'Relations', icon: 'fa-diagram-project', desc: 'Who is related to, or a member of, whom.' },
  map: { group: 'world', label: 'Map', icon: 'fa-map', desc: 'Pins and notes on the map; hide or erase any.' },
  compendium: { group: 'world', label: 'Compendium', icon: 'fa-book-atlas', desc: 'Every spell, weapon, item, monster and rule: core rules, add-on books, mods and homebrew, with sources.' },
  'house-rules': { group: 'world', label: 'House rules', icon: 'fa-dice', desc: 'Your table’s own rules: rerolls, hero points, spell points and more. Grant and track them here.' },
  items: { group: 'world', label: 'Items', icon: 'fa-box-open', desc: 'The item database shops stock from: SRD items, your own and imports.' },
  codex: { group: 'world', label: 'Codex', icon: 'fa-book-journal-whills', desc: 'Every spell, mana, and spells players learn by combining others.' },
  whiteboard: { group: 'world', label: 'Whiteboard', icon: 'fa-chalkboard', desc: 'One shared board that stays between sessions.' },

  sculpt: { group: 'prep', label: 'Sculpting', icon: 'fa-wand-magic-sparkles', desc: 'Fill a few blanks; the rest is made to fit your world.' },
  generators: { group: 'prep', label: 'Generators', icon: 'fa-dice', desc: 'NPCs, monsters, maps, taverns and names.' },
  templates: { group: 'prep', label: 'Templates & guides', icon: 'fa-compass-drafting', desc: 'Guides the assistant follows for a kind of task, and templates for generators, macros, panels, shops and pages.' },
  knowledge: { group: 'prep', label: 'Knowledge', icon: 'fa-arrows-rotate', desc: 'How current the AI’s knowledge of the world is; refresh it all in one step.' },
  bible: { group: 'prep', label: 'Story bible', icon: 'fa-book-open', desc: 'What the library says about the world, as facts.' },
  minerva: { group: 'prep', label: 'Minerva', icon: 'fa-brain', desc: 'The campaign’s memory: status, arc, who knows what.' },
  worldlore: { group: 'prep', label: 'WorldLore', icon: 'fa-feather-pointed', desc: 'The AI’s own wiki for this world.' },
  sessionlog: { group: 'prep', label: 'Recaps', icon: 'fa-clock-rotate-left', desc: 'What happened, session by session; draft and publish summaries.' },
  recordings: { group: 'prep', label: 'Recordings', icon: 'fa-record-vinyl', desc: 'Play, download and clear each session’s audio and transcript.' },
  macros: { group: 'prep', label: 'Macros', icon: 'fa-bolt-lightning', desc: 'Named sequences of actions, run from a button or key.' },
  lights: { group: 'prep', label: 'Lights', icon: 'fa-lightbulb', desc: 'Lights on your network that follow the game.' },

  screens: { group: 'setup', label: 'Screens', icon: 'fa-display', desc: 'Open the side, TV and table screens on your monitors.' },
  audio: { group: 'setup', label: 'Microphones', icon: 'fa-microphone', desc: 'Choose the mics the table transcript listens to.' },
  phone: { group: 'setup', label: 'Phone', icon: 'fa-mobile-screen', desc: 'Your pocket remote and assistant.' },
  app: { group: 'setup', label: 'This device', icon: 'fa-mobile-screen-button', desc: 'Install the app, link the Android widget, change server.' },
  settings: { group: 'setup', label: 'Settings', icon: 'fa-gear', desc: 'Visibility, invites and options for this world.' },
  foundry: { group: 'setup', label: 'Foundry VTT', icon: 'fa-chess-rook', desc: 'Keep a Foundry world in step: maps, tokens, fog, HP and conditions.' },
  roll20: { group: 'setup', label: 'Roll20', icon: 'fa-dice-d20', desc: 'Keep a Roll20 game in step: HP, conditions, rolls and handouts.' },
  owlbear: { group: 'setup', label: 'Owlbear Rodeo', icon: 'fa-chess-board', desc: 'Play online on an Owlbear Rodeo table with your maps and fog of war.' },
  models: { group: 'setup', label: 'Models', icon: 'fa-microchip', desc: 'The model behind each AI role and its backup; switch one on the fly when it goes down.' },
  connect: { group: 'setup', label: 'Connect AI', icon: 'fa-plug', desc: 'Make a key to link an AI app to this world.' },
};

/**
 * The pages a Game Master uses most, about five per area. Only these sit on an area's strip of tabs; the rest of the area is
 * one tap away under its More button (and in the search box). A starred page, the page you are on and a page with something
 * waiting always get a tab as well, so nothing you need is hidden.
 */
export const GM_EVERYDAY = new Set<string>([
  '', 'combat', 'downtime', 'quick', 'scenes', 'sound',
  'inbox', 'party', 'sheets', 'chat', 'shops',
  'library', 'compendium', 'map', 'people', 'house-rules',
  'generators', 'sculpt', 'sessionlog', 'templates',
  'settings', 'models', 'screens', 'app',
]);

/** The page's name, for a page header or a picker: the same words as the menu. */
export const gmLabel = (route: string): string => GM_NAMES[route]?.label ?? route;
