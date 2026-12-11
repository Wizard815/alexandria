# Table Link: Arkenforge and real minis

Arkenforge is a desktop app with no web API, so Alexandria cannot ask it where its tokens are. **Table Link** is a small companion app that runs on the GM's PC beside Arkenforge and tells Alexandria where everything stands, for the [battle board](BATTLE_BOARD.md). Two apps on one PC working together; nothing goes through a cloud.

It has two ways in:

- **Material Plane** (real minis on IR bases over the TV): the companion connects straight to the Material Plane sensor on your home network, the same connection Foundry's Material Plane module uses, and sends where each base stands. You name each base once (Brindle, Goblin 2...). A mini keeps its last place when its light goes off.
- **Screen look** (tokens moved in Arkenforge, by mouse or by its IR touch frame): when you press *Look at the table now*, or Minerva asks with `look_at_table`, the companion takes a picture of the screen Arkenforge's player view is on and your Oracle (Map vision) model reads which token stands on which square. The picture is not kept.

A named base wins over a screen look for the same name.

## Set up

1. **GM → Setup → Table Link.** Download `tablelink.mjs` and make a key.
2. On the Arkenforge PC, install [Node.js](https://nodejs.org) 22 or newer, then in the folder with the file run:

   ```
   node tablelink.mjs --alexandria https://your-alexandria --key alx_tl_... --sensor ws://192.168.1.50 --screen 2
   ```

   Leave out `--sensor` without Material Plane. `--screen` is the screen the player view is on (1, 2, ...). The same settings can go in `tablelink.json` next to the file: `{"alexandria": "...", "key": "...", "sensor": "ws://...", "screen": 2}`. `--once-look` sends one screen picture and stops (a test).
3. **The TV's grid**: how many map squares the TV shows across and down (down 0: from a 16:9 TV), the map square in its top left, feet per square (setting `tablelinkGrid`). Keep Arkenforge's player view still while you play; if you pan, change *Left square* and *Top square*.
4. **Bases**: pick up and put down each mini once, then name each base on the page (setting `tablelinkBases`), using the names on the combat tracker.

Screen pictures need a model that can see on Oracle (Admin → Models). Screenshots use PowerShell on Windows, `screencapture` on macOS, and `grim`, `gnome-screenshot` or ImageMagick's `import` on Linux.

## What goes wrong

- **"The companion is not running"**: the window with `node tablelink.mjs` was closed, or the key was remade (start it with the new key).
- **Bases at the wrong squares**: calibrate the Material Plane sensor to the TV first (its own setup), then check *Across*, *Down* and the top left square.
- **The sensor does not connect**: use the address Material Plane's own web page shows, with `ws://` in front (and its port, if it shows one). Through Material Companion, use the companion's address.
- **A look finds nothing or the wrong names**: the vision model cannot see, or labels are hidden. Turn token names on in Arkenforge's player view, or name bases instead.
- Alexandria cannot move Arkenforge tokens or real minis: a creature turn card says where to move them.
