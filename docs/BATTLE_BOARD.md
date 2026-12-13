# Battle board

Minerva plays a creature's turn from where everyone really stands: who it can reach this turn, how far it moves, who has an ally next to them, whether its bow is at long range. The positions come from the map you already fight on.

| Where you play | How positions reach Alexandria | Can Alexandria move a token? |
| --- | --- | --- |
| Alexandria's own map, no VTT | Put a square or hex grid on the map picture and place tokens on it (below) | Yes |
| Foundry VTT | The Alexandria Bridge module (1.1+) already sends tokens on linked scenes ([FOUNDRY.md](FOUNDRY.md)) | Yes |
| Foundry + real minis (Material Plane) | Material Plane moves the Foundry tokens; the bridge sends them on | Yes in Foundry (move the mini by hand) |
| Roll20 | The Mod script (1.1+) sends the players' page; without Pro, the bridge reads it from the GM's tab ([ROLL20.md](ROLL20.md)) | Yes |
| Owlbear Rodeo | The extension (1.1+) sends the Character and Mount layers ([OWLBEAR.md](OWLBEAR.md)) | Yes |
| Arkenforge, real minis on a TV | Table Link, a companion app on the GM's PC ([TABLE_LINK.md](TABLE_LINK.md)) | No: the card says where |

## A grid on Alexandria's map

Open **Map**, pick the map picture, and in the toolbar's **Grid** dropdown (or the **Grid** card) choose **Squares**, **Hexes, point up** or **Hexes, flat side up**. Set how many cells go across the picture and the feet per cell, then nudge it with **Shift across** and **Shift down** until the lines sit on the picture's own grid. **Lines** sets how strong they are, and **Players see the grid** hides it from players and the table screen (tokens still snap). The grid belongs to that map picture.

With a grid, the toolbar has a **Token** tool. Click a cell, name the token like the combatant ("Goblin 2"), and pick its side, size and the player who may move it. Tokens snap to the middle of a cell (a Large token on a square grid sits on a corner). A player places their own token on the party's side and drags only their own; the GM drags any. The map is then a battle board like a VTT's: Minerva reads it and can move tokens on it.

On hexes, distance counts hex steps (neighbours are 5 ft) and the diagonal setting does not apply. A Large or Huge creature fills one ring around its center hex, Gargantuan two.

## How it works

- **The board in use** is the map whose tokens moved last, or one you pin on **GM → Play → Battle board** (setting `battleBoard`).
- **Which token is which combatant:** the player's own token (Foundry, Roll20 and Owlbear know whose it is), then the same name, then numbered names ("Goblin 1", "Goblin 2") to tokens called "Goblin", in order. When a name does not match ("Big Grug" for the Ogre), pick the token on the Battle board page, or tell Minerva ("the Big Grug token is the ogre", tool `link_token`).
- **Distances** are measured edge to edge in squares, as 5e does: side by side is 5 ft. Diagonals (setting `boardDiagonals`): every diagonal 5 ft (default), 5-10-5, or a straight line. Walls and difficult terrain are not known; Minerva is told distances are as the crow flies.
- **A creature turn** (Active mode → Turn help) reads its speed, each action's reach and range from the stat block, and then:
  - picks a target it can reach this turn (in reach now, or after moving). A target the model names that is out of reach is not played: another attack that reaches, or the rules' pick;
  - moves only as far as it needs (or Dashes toward the closest foe when nobody is in reach; a hurt, cautious creature falls back);
  - rolls with advantage for Pack Tactics when an ally stands next to the target, and with disadvantage for long range or a ranged attack with a foe next to it;
  - notes an opportunity attack when it leaves someone's reach (or Disengages first with Nimble Escape).
- **Moving the token too** (setting `boardMoveTokens`, off by default): an approved card (or auto) moves the creature's token through the VTT, and Undo moves it back.
- **Transcript lines** (setting `creatureTurnLines`, default 8, 0 to 40): how many of the last lines said at the table go with each creature turn. More lines give the model more of what just happened, at the cost of a slower, costlier call.

Minerva can also read the board any time with `read_board` ("who can the ogre reach?") and move a token with `board_move_token`.

## What goes wrong

- **"No battle board"**: no map has tokens. On Alexandria's map, set a grid and place tokens with the Token tool. In Foundry the scene must be linked to an Alexandria map; in Roll20 tokens must be on the players' page; in Owlbear on the Character layer.
- **A creature walks through a wall**: the board has no walls. Reroll the card or move the creature yourself.
- **Wrong distances**: check the grid. On Alexandria's map, count the cells across the picture again. Foundry sends its grid size and distance per square; Roll20 its page scale; Owlbear its grid scale (feet or metres). Table Link needs the TV's grid set by hand.
- **Old bridges** (Foundry module, Roll20 Mod or bridge, Owlbear extension older than 1.1) send no positions or no grid distance. Update them from their Setup pages.
