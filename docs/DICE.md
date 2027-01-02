# Dice

Every roll has one prompt: **Roll** lets the app roll, **I rolled at the table…** lets you tap the face your real
die showed. When the app rolls, 3D dice drop in at the top of the screen, tumble and land on your number, and the
total shows under them. They go away by themselves after about two seconds and never block a tap.

The dice only show a roll that is already made, mostly by the server. They never pick the number.

## Where they show

- Quick checks, encounter checks, scene challenges, haggling, downtime events and Sleight of Hand
- Initiative from the phone, hit dice on a short rest, the Squire's your-turn rolls and History recall
- The day's Arcana roll, level-up recipes and the final spell check
- `/roll` in the table and party chat, for the person who rolled
- The GM's own dice on the Table page, which players never see

Dice you tapped in yourself show no 3D dice: you just saw the real ones. Nobody else's screen shows your dice.
The Arcana check that starts a spell study, and the tavern's cheating and watching checks, still answer in words.

## Plain numbers, or none

**This device → Dice** has three choices, kept on that device:

| Choice | What you see |
| --- | --- |
| 3D dice | Dice drop in, tumble and land on your roll |
| Plain numbers | The same numbers on flat tiles, at once. Easier on a slow phone |
| No dice | Only the result in words |

A device that reports 2 GB of memory or less starts on plain numbers. Plain numbers also apply to the tavern's dice.
If your device is set to reduce motion, the dice appear already landed.

## For addons

`showDice({ dice: [{ sides, faces }], bonus, total, label })` from `web/src/ui/DiceTray.tsx` shows a roll your addon
has made. `Die3D` in `web/src/ui/Dice3D.tsx` is a single die. Both follow the device's choice.
