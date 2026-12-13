# World calendar

Every world has one in-world clock (Game Master: **Clock**; players: **World calendar**
under More). It is separate from the real-life game night calendar (**Calendar**).

## What moves the clock

| Action | Time |
|---|---|
| Short rest | +1 hour |
| Long rest | to 07:00 next morning, or +8 hours (World settings → World clock) |
| Next day | to 07:00 tomorrow |
| DownTime days, travel, broker waits, shop restocks, session recap rests | the days or hours they take |

A rest also refills mana and runs house rules set to "on long rest" or "on short
rest". Every change is in the Clock log and can be undone.

## The calendar page

A month at a time: weekdays, seasons, every moon drawn at its phase on each day,
and the events you may see. Tap a day for its moons and events. The **Moons**
card lists each moon's next new, quarter and full moon.

Moons are set on **Clock → Calendar setup**: a name, a cycle length in days, and
an offset (days into the cycle at the start of the calendar).

## Events and who sees them

| Who sees it | Who can make it |
|---|---|
| GMs only | a GM |
| Everyone (party) | a GM or a player |
| Private: the maker, plus the people they pick | a GM (for a secret only some players know) or a player (a player can tick "The GM" too) |

- The maker edits and deletes their own events.
- A GM edits any event a player did not make, and can delete any event they can see.
  A GM cannot rewrite a player's event, and never sees a player's private event
  unless it is shared with the GM.
- Guests can read the calendar but cannot add to it.
- Kinds: holiday, deadline, quest, travel, rest, session, reminder, custom. Use
  quest for a quest's deadline or start.

## The assistants

Minerva reads and writes events with `list_world_events`, `world_calendar_month`,
`next_moon_phases`, `add_world_event`, `update_world_event` and
`remove_world_event` (writes wait for approval like any other). A player's helper
uses `my_add_calendar_event`, `my_update_calendar_event` and
`my_remove_calendar_event` for that player's own events, only when they ask. Both
go through the same checks as the page, so neither can see or change more than the
person it works for.
