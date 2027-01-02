# Locks and Hidden Finds

Who may read what: pages and hidden parts for one player, pages behind a code word, and small things hidden around the app
for players who look around. It is part of the Base System, in every world. The Game Master works on **World → Locks & finds**, or on a library page with its **Hidden parts** and **Lock** buttons. Players have a
**Secrets** page.

## Something only one player reads

**A hidden part of a page.** A page everyone reads can hold parts only the Game Master sees: a LegendKeeper secret, a
`> [!secret]` block, a hidden fact. Press **Hidden parts** on the page (or **Give a hidden part** on Locks & finds) and press
a player's name under a part. That player now finds it at the top of the page, marked "Only you can see this". Everyone else
sees nothing of it, and every part you didn't give stays yours. A part can go to more than one player.

It stays given when the page syncs again, also when the part is reworded or moved at LegendKeeper. If a part was replaced so
that Alexandria can't be sure which one it was, nobody is shown anything and the list says to give it again.

**A whole page.** Open the **⋯** next to Lock and choose **Give to a player**. Only that player and the Game Master read it
from then on, also when it is hidden at its source. The player reads the players' version, so parts marked GM only inside it
stay hidden until you give them too.

### Let Minerva find what to share

On **Locks & finds**, under **For one player**, press **Ask Minerva**. She reads hidden pages and hidden parts that seem to
belong to one player, and what their character already knows or owns becomes a card for you, with why, and the exact words
that player would read.

- **Share with …** gives it, as if you had done it by hand. Press another name first to give it to someone else.
- **Keep it hidden** and she won't suggest it again, unless the text changes.
- **Names in your notes**: she finds a player's pages by their character's name and their own. If your notes call them
  something else, add it here. It also tells you which players have no page under any of their names.

Nothing is shared until you press it, and players never see that there was a suggestion. If the text changed after she read it,
nothing is shared and you can ask again.

She is strict on purpose, because a wrong suggestion costs a secret and a missed one costs nothing. These are never suggested:

- pages of a source whose audience is **GM only**, or whose source you removed (an old copy), and pages that are only listed;
- broker and classified pages, and anything hidden deeper inside a part;
- what calls itself a note for the Game Master (a heading such as "GM only" or "GM note"), and text that says what the
  character does not know, what is still to be decided, or what someone plans;
- text with a link to a page that player can't read, because "(hidden)" in its place is a hint. In a box of hidden facts only
  that fact is left out, also when you give the box by hand;
- another character's page. A page with a player's name in its title, or inside their page, is offered to them alone.

What is left she reads in full, and reads a second time only to look for reasons not to share it. She reads up to 24 things at
a time. She can still misjudge, and a small chat model does so more often, so read the words before you share them. Anything
she leaves alone you can still give by hand.

You can also ask in her chat, such as "which hidden pages could I share with the players?" She offers what passed here, and
asks for your approval there.

### What the player can do

On their **Secrets** page, under **Only for me**, each player finds what is theirs and can:

- **Show to everyone**: every player and guest can read it from then on. **Hide it again** takes it back. A sync changes
  neither. Nobody else can show it but the Game Master, and no assistant can.
- **Set a PIN or password**, for when they are not signed in as themselves. Anyone in the world can then enter it on the
  Secrets page, or in the library's side list, and read those pages and parts on the spot, such as from a guest account on
  a shared tablet. Closing them hides them again and nothing stays on that account. The player sees who used the PIN last.
  Without a PIN they open only when the player is signed in. The Game Master can clear a PIN, but never see it.

Five wrong PINs in 15 minutes and that person has to wait. Thirty from everyone together and everybody has to.

## Lock a page

Open the page in the library and press **Lock**. Give the door a name (the only thing players see, so mind what it gives
away), choose how it opens, and who it is for: the whole party once anyone solves it, or only the player who does.

| How it opens | What players do |
|---|---|
| Code word or riddle | Type a word, a pass phrase or an answer. Several answers can be right; capitals, spaces and punctuation don't matter |
| Shuffled letters | Put the letters of a word back in order |
| Cipher wheel | Turn a wheel until a scrambled message reads right |
| Runes | Press three to eight symbols in the right order |

Players see the door in the library's side list and on their Secrets page. A lock can cover the pages inside the page too,
also ones a later sync adds. It can give a reward as well: a text, an item, coins.

A page marked broker or classified, or marked GM-only in its own text or tags, can't be locked: change that mark first.

## Hide something to find

On **Hidden finds**, pick one to twelve places: library pages and pages of the app. Each place gets a small mark at its
end. One place is a find; with more, players must find every piece. A find can ask for a puzzle too, and gives a text, an
item, coins, or opens a page. Items and coins go to the finder, or to the party pouch when the world has one and the find is
for the party. Each find pays once.

The page says when a mark sits on a library page that not every player can open.

## Sell a clue through the Broker

**Sell a clue** on a lock or a find makes a Broker offer with a hint or the answer, for the party or one player. Players see
the offer, and what it says only after they pay.

## Changing your mind

- **Open it for…** gives the page and reward to the party or one player without solving it.
- **Close it again for everyone** makes players solve it once more. What they got stays theirs, and it pays again.
- **Put it away for now** hides the door or the marks. The page stays locked.
- **Take the lock off** and **Take back** put the page back to who could read it before.

## Good to know

- A locked page is GM only on the server until it opens: its text and title are in no player's list, search, links, files,
  assistant or offline copies.
- Shares made before a page was locked end with the lock. Someone it opened for can share it on, as with any page.
- A copy a player already saved on their own device, before the lock or while it was open, stays on that device.
- Guests can open a door with the right word and read it there. It doesn't open for the party, and gives no item or coins.
- Minerva can make locks and finds when you ask her (`lock_page`, `hide_find`, `give_page_to_player`,
  `find_hidden_to_share`, `list_hidden_parts`, `give_hidden_part`, `list_locks_and_finds`). No assistant can enter a PIN or an answer for a player.
