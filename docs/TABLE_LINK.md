# Table Link: Arkenforge and real minis

Arkenforge is a desktop app with no web API, so Alexandria cannot ask it where its tokens are. **Table Link** is a small companion app that runs on the GM's PC beside Arkenforge and tells Alexandria where everything stands, for the [battle board](BATTLE_BOARD.md). Two apps on one PC working together; nothing goes through a cloud.

It has two ways in:

- **Material Plane** (real minis on IR bases over the TV): the companion connects straight to the Material Plane sensor on your home network, the same connection Foundry's Material Plane module uses, and sends where each base stands. You name each base once (Brindle, Goblin 2...). A mini keeps its last place when its light goes off.
- **Screen look** (tokens moved in Arkenforge, by mouse or by its IR touch frame): when you press *Look at the table now*, or Minerva asks with `look_at_table`, the companion takes a picture of the screen Arkenforge's player view is on and your Oracle (Map vision) model reads which token stands on which square. The picture is not kept.

- **IR touch table** (an IR frame or touch table that speaks TUIO, such as reacTIVision or most IR touch frames' TUIO bridge): start the companion with `--tuio 3333`. Fiducial markers under minis count as bases; plain touches (a finger or a mini's foot on the frame) become *Mini 1, Mini 2...* and take the name of the token a screen look sees there, or the name they had a moment ago within 2 squares.
- **Camera or photo** (minis on a real battlemat, no screen): `--look photo --camera http://camera/snapshot.jpg` (or `--camera webcam`, read with ffmpeg) takes a picture when you look. Or, with no companion at all, **GM → Setup → Table Link → Read a picture** takes a phone photo, a VTT screenshot or a 3D game screenshot (kind *photo*, *screen* or *game*). For photos and 3D games Oracle names the four corners of the grid and each figure's feet; Alexandria flattens the floor from the corners, so a photo taken at an angle still lands on squares.

**Corner markers (best for photos).** On the Table Link page, *Print corner markers* prints four square markers (ArUco, read on the server with the open-source js-aruco2). Lay each with its middle on that corner of the grid (0 front-left, 1 front-right, 2 back-right, 3 back-left; front is the side nearest the camera) and set *Across* and *Down* to the mat's squares. When all four are in the photo, Alexandria knows the grid exactly, draws it onto the picture with numbered rows and columns, and the vision model only has to say which numbered square each mini is on. In our tests this took an angled photo from about 5 ft off to about half a foot. Without markers, a photo or 3D game screenshot gets a second look: the grid the model found is drawn on and it reads the squares again.

A named base wins over a screen look for the same name. A picture read from the page shows up as its own board, *Photo of the table* or *3D game screenshot*.

## Set up

1. **GM → Setup → Table Link.** Download `tablelink.mjs` and make a key.
2. On the Arkenforge PC, install [Node.js](https://nodejs.org) 22 or newer, then in the folder with the file run:

   ```
   node tablelink.mjs --alexandria https://your-alexandria --key alx_tl_... --sensor ws://192.168.1.50 --screen 2
   ```

   Leave out `--sensor` without Material Plane. `--screen` is the screen the player view is on (1, 2, ...). The same settings can go in `tablelink.json` next to the file: `{"alexandria": "...", "key": "...", "sensor": "ws://...", "screen": 2}`. The address and key are also read from `ALX_URL` and `ALX_TABLELINK_KEY`. `--once-look` sends one screen picture and stops (a test).
3. **The TV's grid**: how many map squares the TV shows across and down (down 0: from a 16:9 TV), the map square in its top left, feet per square (setting `tablelinkGrid`). Keep Arkenforge's player view still while you play; if you pan, change *Left square* and *Top square*.
4. **Bases**: pick up and put down each mini once, then name each base on the page (setting `tablelinkBases`), using the names on the combat tracker.

Screen pictures need a model that can see on Oracle (Admin → Models). Screenshots use PowerShell on Windows, `screencapture` on macOS, and `grim`, `gnome-screenshot` or ImageMagick's `import` on Linux.

## What goes wrong

- **"The companion is not running"**: the window with `node tablelink.mjs` was closed, or the key was remade (start it with the new key).
- **Bases at the wrong squares**: calibrate the Material Plane sensor to the TV first (its own setup), then check *Across*, *Down* and the top left square.
- **The sensor does not connect**: use the address Material Plane's own web page shows, with `ws://` in front (and its port, if it shows one). Through Material Companion, use the companion's address.
- **A look finds nothing or the wrong names**: the vision model cannot see, or labels are hidden. Turn token names on in Arkenforge's player view, or name bases instead.
- **A photo is off by a square or two**: lay the corner markers, take it from higher up so all four show, and put a name flag on each mini.
- **"corner markers found" is missing from the note**: one marker is out of the picture, covered, folded or too small (print them about 5 cm wide). Without names a photo cannot tell two player minis apart. In our tests a straight-down screenshot was about 1 ft off, an angled photo with flags about 5 ft, and a photo without flags was not usable.
- **Touches named Mini 1, Mini 2**: no look has run yet; press *Look at the table now* once.
- Alexandria cannot move Arkenforge tokens or real minis: a creature turn card says where to move them.
