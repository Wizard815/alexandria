# Adding a feature

New work goes in its own folder, on the server and in the app. You don't
edit the central files (`app.ts`, `db.ts`, `policy.ts`, `mcpServer.ts`,
`App.tsx`, the layouts, World settings, the home pages); the registries
pick features up on their own.

## Server: `librarian/src/features/<id>/index.ts`

Default-export a `Feature` (`librarian/src/features/types.ts`):

```ts
import { Router } from 'express';
import type { Feature } from '../types.ts';
import { ctx, settings, isGM } from '../../routes/_shared.ts';
import { featureSetting } from '../../core/policy.ts';

const feature: Feature = {
  id: 'clock',
  schema: `CREATE TABLE IF NOT EXISTS world_clock (world_id TEXT PRIMARY KEY REFERENCES worlds(id) ON DELETE CASCADE, minutes INTEGER NOT NULL DEFAULT 0);`,
  migrate(db) { /* ALTER TABLE ... ADD COLUMN after a PRAGMA table_info check */ },
  settings: { longRestMode: { type: 'enum', values: ['8h', 'morning'], default: 'morning' } },
  worldMount: 'clock',                      // /api/worlds/:world/clock
  worldRoutes: (d) => { const r = Router(); r.get('/', (_req, res) => res.json({ /* ... */ })); return r; },
  adminMount: 'models',                     // /api/admin/models (admins only)
  adminRoutes: (d) => Router(),
  appRoutes: (app, d) => { /* public routes, e.g. /admin/login API */ },
  mcpTools: [{ name: 'get_world_date', description: '…', props: {}, call: () => ({ method: 'GET', path: '/clock' }) }],
  start: (d) => { const t = setInterval(() => {}, 60_000); return () => clearInterval(t); },
  dataDirs: ['audio'],                      // under ALX_DATA_DIR; included in backups
  houseRules: ['night-watch'],             // rule files in the repo's mods/ folder; see MODS.md
};
export default feature;
```

- **Tables:**
  - Use `CREATE TABLE IF NOT EXISTS`.
  - Prefix table names with the feature, e.g. `clock_`, `audio_`.
  - Reference `worlds(id) ON DELETE CASCADE`.
- **Settings:** read them with `featureSetting(settings(res), 'key')`. The
  GM changes them through the normal `PATCH /settings`, which validates
  them from your spec.
- **House rules:** a system a GM may switch on (a variant rule, a whole
  subsystem) puts a rule file in the repo's `mods/` folder and claims it by
  id in `houseRules`, so it shows under World → Mods & rules next to the GMs'
  own. See [MODS.md](MODS.md).
- **Live updates:** `d.hub.emit(worldId, 'type', payload, filter)`. Use a
  filter for anything not everyone may see.
- **Models:** always go through `librarian/src/core/ai.ts`: `chat`,
  `chatJson`, `transcribe`, `speak`, `embed`. They throw `ModelUnavailable`
  when a job has no model; catch it and fall back.
- **Players never see GM-only content.**
  - Anything you return to a player must be built from player copies
    (`player_blocks`, `player_md`, player properties) or from rows the
    player may see.
  - Add a test that tries to leak GM text and fails to.
  - Add a marker for each secret your feature stores to
    `librarian/test/security-world.ts` (see `docs/SECURITY.md`). The leak
    crawler then reads every route, live stream and MCP tool as each kind of
    viewer, and the AI crawler checks no model request carries a classified
    one. Your routes are found by themselves.
  - A route players may call to change something goes on the
    `PLAYER_ROUTES` list in `librarian/test/security-crawl.test.ts`; every
    other write route must refuse a player (401, 403 or 404) before it
    reads the body.
  - Model calls go through `core/ai.ts`, which refuses any request that
    repeats classified text. Answers your routes give to a caller that
    sends `X-Alexandria-Caller: model` are checked the same way.
- **Import `app.ts` as a type only** (`import type { Deps } from '../../app.ts'`).
  A runtime import of `app.ts` from a feature hangs startup: the registry
  loads features with a top-level `await`. Write audit rows with `run()`
  from `core/db.ts`.
- **Tests:** `librarian/test/<id>.test.ts` (node:test). Use
  `createApp({ noScheduler: true })` and fake models with
  `createApp({ fetch })`.

## App: `web/src/features/<id>/index.tsx`

Default-export a `WebFeature` (`web/src/features/registry.ts`):

```tsx
import type { WebFeature } from '../registry.ts';
const feature: WebFeature = {
  id: 'clock',
  gmRoutes: [{ path: 'clock', element: <ClockPage /> }],        // /w/:world/gm/clock
  playerRoutes: [{ path: 'log', element: <SessionLog /> }],     // /w/:world/log
  gmNav: [{ to: 'clock' }],                                     // group, name and icon come from web/src/lib/gmnames.ts
  playerNav: [{ to: 'log', label: 'Session log', icon: 'fa-scroll' }],
  settings: { title: 'World clock', component: ClockSettings }, // a tab in World settings
  gmTable: [{ id: 'clock', label: 'World clock', zone: 'now', component: TableNow }], // a block on the GM's Table
  gmHome: [ReadyCard], playerHome: [TodayCard],                 // notice cards on the GM's Table; cards on the player's home
  topbar: WorldDate,                                            // next to the world name
  overlay: TranscriptIsland,                                    // on every GM and player page
  gmBand: PartyStatusBar,                                       // across the top of every GM page
};
export default feature;
```

- **Keep the menu shallow.** After a GM picks an area on the rail, every page of it is one tab away on the strip (the strip may
  scroll); only small settings-like pages go one tap further, under that area's **More** button (`GM_MORE` in
  `web/src/lib/gmnames.ts`). Put your page in the area that matches when it is used: Play (live at the table), Players (the
  people and their things), World (lore and rules), Prep (before and after a session), Setup (devices and settings). Inside a
  page, keep the things people use on the page or one tab down, and only small settings a level deeper. Players see the same few tabs on every device (`tabsFor`/`desktopTabs` in `lib/playerNav.ts`) and the
  rest under More, so file a new player page in a group there (`put(...)`), or it lands in the catch-all "More" group.
- **Clue boards** (`features/clueboard`): notes as a cork board, cards tied with red string. Boards: `gm` (Prep → Clue
  board, GM only), `party` (everyone at the table) and each player's own (My journal → Clue board; the GM reads it, nobody
  else does). Pass `board` to every call. A card links a library page, Compendium entry, vault note (`note`: a player's
  own journal, notes and goals only) or map mark (`mark`, as the map shows it to that reader); `PinButton` drops a linked
  card from any page. Goals carry `parent` (the goal they branch from); pinning them up ties the two with string.
- **Player notes connect.** `NoteEditor` (features/clueboard) is the note box: [[ closes itself and searches pages,
  Compendium and own notes; words that name a page or entry (POST /compendium/match) get a dashed line with a card, Link
  or No (No is kept per world on the device); select words and right-click to link them. Links are `[[Title]]` (library)
  or Markdown links (Compendium, notes); `NoteText` renders them in the app. My journal has search, a list of sessions and
  notes, titled notes (POST /minerva/me/note), goals as a sorted branch list; Share with the party picks lines.
- **An area can open on a home page.** `GM_HUB` in `lib/gmnames.ts` names it (Players opens on the Crew: a card per
  player, pet, companion and mount, the party pouch, then a tile for every other page in the area). The tabs stay; the home
  page is the overview and the way in for someone who does not know the tab names yet.
- Call your endpoints with `const { w } = useWorld(); w.call('GET', '/clock')`.
- Use `useLoad(fn, deps, ['event-type'])` so screens update live.
- UI pieces are in `web/src/ui/index.tsx`.
- **The GM's Table** (`pages/gm/Table.tsx`, the GM's splash page) has four zones: `now` (the band across the top: the
  world's date, the session, who is at the table), `main` (the play: the fight, the map on the table, scenes), `side`
  (what waits on the GM: inbox, encounters, world events, messages) and `world` (shops, the party pouch, the library).
  A feature adds a block with `gmTable: [{ id, label, zone, order?, component }]`; build it with `TableCard` from
  `ui/TableCard.tsx` and pass `quiet="..."` when there is nothing going on, so it shrinks to one line. The zone and order
  are only the defaults: in *Arrange* the GM drags blocks (or uses the arrows and place picker) to any zone, makes a block
  wide in the top band or the world row, hides it, or brings it back. The layout is kept per device
  (`alx.gm.table.layout.<world>`). `gmHome` cards still show at the top of the side column, unhideable.
