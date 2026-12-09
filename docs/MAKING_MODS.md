# Making mods: a short guide for Game Masters

Mods are your table's own rules. You find them under **World → Mods & rules**. There
are two sizes, and both live in the same list.

## House rule or full mod?

Ask yourself one question: **does the rule need to keep count of something?**

| If you would say... | Make a... | Examples |
| --- | --- | --- |
| "You can do X" | **House rule** | A weapon attack with your bonus action, at disadvantage. Drinking a potion is a bonus action. Crits on a natural 19 for everyone. |
| "Each player has X of these" | **Full mod** | Inspiration rerolls (tokens to grant and spend), hero points, spell points, downtime days. |

A house rule is the rule in words. It can add a roll button, and it can flip a
switch Alexandria already has (like how much mana a long rest gives back), but
it never keeps count of anything. A full mod can add counters, lists, buttons, prompts and options.

Neither one is a code change. Both are small settings files that switch on
pieces Alexandria already has, so a mod someone shares with you is safe to
add. Whole systems that need new code, such as MANA or DownTime, are built
into Alexandria by developers. A mod only turns them on.

You can start small. Every house rule has **Grow into a full mod**, which keeps
the same mod and adds what it needs.

## Make a house rule (about a minute)

1. Go to **Mods & rules → Make or add one → New house rule**, or use **＋ New house rule**
   in the Rules list.
2. Give it a name, then write the rule the way players should read it.
   **Start from** fills in an example.
3. Press **Save and turn on**. It opens straight away and asks the assistant
   for **suggested extras**. Press **Add** on any you want:
   - **A roll button.** It goes on the sheet, the home page, or both. Choose a
     weapon attack or a check, and plain, advantage or disadvantage.
   - **A chat word**, such as `/bastrike`.
   - **A note only Minerva sees**, for edge cases.
   - **A change in Alexandria**, when the rule changes something the app
     already does. For example, "half their mana back on a long rest" sets
     *Mana back on a long rest: half*. Alexandria then does it on every
     **Long rest**, and turning the rule off puts it back. You can pick one
     yourself under **Changes in Alexandria → Change a setting**.
4. **What players see**, beside the form, shows exactly how it will look.

The roll button and **What players see** also work without an assistant
model. You flip **A roll button** on yourself.

## Make a full mod

1. Go to **Mods & rules → Make or add one** and describe the rule to the assistant,
   for example: "hero points: each player starts with 1, I grant them for
   good play, spend one to add a d6 to a roll."
2. The assistant writes the mod, checks it, and tells you in plain words what
   it will do.
3. Say yes and it is saved. Turn it on in the Rules list.

You can also add a mod file someone shared with you (`.alxmod.json`) on the
same tab.

## Asking the assistant

Minerva can make both sizes in chat:

- *"Make a house rule: you can swing with your bonus action at disadvantage,
  with a roll button."* Minerva proposes it, and you approve the card.
- *"Make a mod for hero points."* Minerva writes, checks and proposes
  a full mod.

## On the phone

A roll button can also go on the phone's home-screen widget: tick **On the
phone's home-screen widget**. Some mods bring their own panel, for example
Luck points (your luck, with a Use button) and Inspiration rerolls (your
rerolls on the Character widget).

## Who knows about your mods

- **Players** see every mod that is on, on their **Mods** page. A house rule
  has a *House rule* badge.
- **Minerva, Squire, the table helper and the Broker** know about house rules
  on every question, even when nobody names the rule. They know about a full
  mod when a question is about it.
- Every mod shows a **Shows up in** line, so you can see where it appears.

## What goes wrong

- A roll says *No session is running* until you start a session.
- Pick a chat word that is not already used (`/reroll` is taken by
  inspiration rerolls).
- Weapons in the roll button come from an imported character. Without one,
  players type their bonus.
- A mod that is off is hidden from players and from the assistants.

For the file format and the API, see [MODS.md](MODS.md).
