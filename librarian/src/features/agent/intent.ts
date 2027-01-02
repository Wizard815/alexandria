// Cheap, deterministic reading of what the user typed, so most messages need
// no extra model round: which tools to offer (at most MAX_TOOLS), what to
// search the library for, and the commands that are answered by a rule with
// no model at all (rolling dice, the date, next turn, adding creatures).
import { randomInt } from 'node:crypto';

export const MAX_TOOLS = 16;
/** Offered to the player harness for every message. */
export const CORE_TOOLS = ['search_library', 'read_page', 'ask_broker_quote'];
/** Offered to the GM harness for every message: the tools of a GM's working day. `more_tools` is the harness's own meta tool. */
export const GM_CORE_TOOLS = ['search_library', 'read_page', 'save_page', 'context_for', 'who_is', 'memory_log', 'status_update', 'get_combat', 'lookup_rule', 'more_tools'];

interface Category { re: RegExp; tools: string[] }

// Most specific first: when the cap is reached, the categories at the end are the ones left out.
// A message may match several. Each list is in order of usefulness.
const CATEGORIES: Category[] = [
  // The assistant's session cache (features/sessioncache): its live notes come with every message.
  { re: /\b(cache|cached|last (session|time|week)|earlier sessions?|(you|we) (noted|kept|found) (before|earlier))\b/i, tools: ['cache_lookup', 'cache_drop', 'cache_keep'] },
  { re: /\b(d&d ?beyond|dnd ?beyond|dndbeyond\.com|ddb|import (my|his|her|their|a|the) (character|sheet))\b/i, tools: ['import_ddb_character', 'read_sheet'] },
  { re: /\b(npc voices?|voices? (for|of) (the )?(npcs?|encounters?)|give .{1,40} an? \b.{0,20}voice|(npcs?|encounters?|quick events?) .{0,30}(aloud|voiced?|speak|talk out loud)|sounds? like)\b/i, tools: ['list_npc_voices', 'set_npc_voice', 'set_npc_voices', 'list_voice_presets'] },
  { re: /\b(notes? for (the )?next session|next[- ]session notes?|note for next session|remember (this |that )?next session|wrap(-| )?up (the |tonight'?s |this )?session|session wrap(-| )?up|session (is )?(still )?ending|approve (the |a )?recap)\b/i, tools: ['add_next_session_note', 'session_wrapup', 'session_closing_state', 'approve_session_recap'] },
  { re: /\b(session prep|prep (for|notes?|messages?)|before (the|our) next session|(send|write|draft) .{0,30}\bprep|recap for each player|catch (them|everyone|the players) up)\b/i, tools: ['draft_session_prep', 'list_session_prep', 'edit_session_prep', 'send_session_prep'] },
  { re: /\bwhat('?s| is| has been)? new\b|\bwhat (have|did) (i|we|you) (just |recently )?(add|import|install|made|make)\w*|\b(added|imported|installed) (lately|recently)\b|\b(recently|lately) added\b|\bnew (house ?rules?|mods?|items?|templates?|guides?|modules?|stuff)\b(?! (for|to|called|named))/i, tools: ['whats_new', 'house_rules', 'search_items', 'list_gm_templates'] },
  { re: /\b(mini-?mods?|homebrew( rules?)?)\b|\b(make|add|let|allow|change)\b.{0,30}\b(rule|house rule)\b.{0,60}\b(bonus action|reaction|advantage|disadvantage|attack|save|check|rest)\b/i, tools: ['make_house_rule', 'house_rules'] },
  { re: /\b(make|write|build|create|draft|design|add|change|edit|fix|copy|import)\b.{0,40}\b(house ?rules?|mods?|rule files?|homebrew (rule|system)s?|variant rules?|table rules?)\b|\b(house ?rule|mod) (file|studio|kit)\b/i, tools: ['make_house_rule', 'house_rule_guide', 'house_rule_file', 'house_rule_check', 'house_rule_save', 'house_rules'] },
  { re: /\b(house ?rules?|table rules?|variant rules?|re-?rolls?|inspiration|hero points?|luck (tokens?|points?)|reward (the |their |good )?(rp|roleplay|role-play))\b/i, tools: ['house_rule_grant', 'house_rules', 'house_rule_counters', 'house_rule_spend', 'house_rule_check', 'house_rule_save'] },
  { re: /\b((add|make|write|change|edit|remove|delete|share|export|list|show)\b.{0,30}\b(random |downtime |quick[- ]?time )?events?\b.{0,30}\b(to|on|for|of|from)\b.{0,40}\b(cellar|job|work|activit\w*|carous\w*|craft\w*|research|vigil|stronghold|festival|expedition|pit fight\w*|down ?time)|event packs?)\b/i, tools: ['downtime_activity_events', 'downtime_event_edit', 'downtime_event_pack', 'downtime_activities'] },
  { re: /\b(tavern games?|dice games?|gambl\w*|(at|to) the tavern|king'?s gambit|dragon'?s hoard|troll'?s dice|bones and bluff|giant'?s twenty-?one|wyrm'?s wheel|gnome reels|who('?s| is) winning)\b/i, tools: ['start_tavern_game', 'tavern_status'] },
  // DownTime (the feature) and a house rule's own data system can both answer "downtime": a plain mention offers the core of each.
  { re: /\b(pass|advance|skip|move|spend|spent)\b.{0,40}\b(\d+|two|three|four|five|six|seven|eight|nine|ten|a few|several)\s+days?\b.{0,100}\b(down ?time|travel\w*|on the road|shopping|steal\w*|rest\w*)\b|\bsplit (the|these|those) days\b/i, tools: ['downtime_days', 'downtime_round', 'downtime', 'get_world_date'] },
  { re: /\b(down ?time|downtime activit\w*|between (adventures|sessions))\b/i, tools: ['downtime', 'downtime_round', 'downtime_time', 'house_rule_prompt', 'house_rule_records', 'house_rule_record_act'] },
  { re: /\b(lost (\w+ )?days?|(days?|weeks?|months?) (of|off) (rest|work|crafting|training|research)|carous\w*|work(ing)? a job|stronghold|legendary (task|vigil)|group (task|activit\w*)|(reward|finish(ed)?|stop|remove|close|assign|log|spent \w+ days?)\b.{0,40}\b(down ?time|task|crafting|research|training|round))\b/i, tools: ['downtime_time', 'downtime_work', 'downtime_assign', 'downtime_reward', 'downtime_update', 'downtime_remove', 'downtime_close_round', 'downtime_log'] },
  { re: /\b(suggest|recommend|what (can|should) i do|pick (my|for)|my downtime|join (the|a) (group|party)|(start|begin) (an? )?(activit\w*|task|project))\b/i, tools: ['downtime_activities', 'downtime_suggest', 'downtime_pick', 'downtime_start', 'downtime_log'] },
  { re: /\b(random event|quick[- ]?time|what happened (in|during) (my |their |the )?down ?time|roll (for |my |the )?(event|check)|rats? in the cellar)\b/i, tools: ['downtime_events', 'downtime_event_roll', 'downtime_event_decide'] },
  { re: /\b(down ?time|activit(y|ies)|tasks?|projects?|crafting queue|reputation|a (downtime )?day passes|house rule (list|records?))\b/i, tools: ['house_rules', 'house_rule_records', 'house_rule_record_act', 'house_rule_prompt', 'house_rule_my_record'] },
  // The battle board (features/battlemap, tablelink): where everyone stands, distances, reach, real minis.
  { re: /\b(battle ?(board|map|grid)|how far|distance|in (reach|range)|within (reach|range|\d+ ?(ft|feet))|next to|adjacent|(closest|nearest) (to|enemy|foe|creature|monster)|flank\w*|where (is|are) (everyone|everybody|the \w+)|positions?|squares? away|minis?\b|miniatures?|material plane|arkenforge|table link|ir bases?|ir (frame|table)|tuio|camera|photo of the table)\b/i, tools: ['read_board', 'board_move_token', 'link_token', 'look_at_table', 'tablelink_status', 'get_combat'] },
  { re: /\bfoundry\b|\bvtt\b|\b(move|drag|put) (the |my |our )?[\w' -]{0,30}token\b|\btokens?\b.*\b(scene|map)\b/i, tools: ['foundry_status', 'foundry_move_token', 'foundry_send_map', 'foundry_send_handout', 'foundry_say', 'list_pages'] },
  { re: /\broll ?20\b/i, tools: ['roll20_status', 'roll20_send_handout', 'roll20_say', 'list_pages'] },
  { re: /\bowlbear\b|\bvtt\b|\bvirtual table(top)?\b/i, tools: ['owlbear_status', 'owlbear_link'] },
  { re: /\b(share|unshare)\b|\bshared with\b|\bwho can (see|read|open)\b|\bnew from the [dg]m\b|\bsend (this|that|the|a|my) (\w+ )?(page|file|folder|handout|picture|image) (to|with)\b/i, tools: ['share_library_item', 'library_sharing', 'list_pages', 'read_page'] },
  { re: /\b(open|close|start|end|begin|finish)\b.*\b(the table|a game session|tonight'?s game|game session)\b|\bgame session (open|closed)\b/i, tools: ['start_game_session', 'end_game_session', 'get_game_session'] },
  { re: /\b(accept|reject|decline|approve)\b.*\bdate (change|the draft)|\bdate change\b/i, tools: ['decide_session_date', 'list_session_log_drafts', 'read_session_log_draft'] },
  { re: /\b(own (codex )?page|keeps? coming up|promote (him|her|them|it)|give (him|her|them) (a |his |her |their )?(own )?(codex )?page)\b/i, tools: ['promote', 'who_is', 'codex_upsert', 'context_for'] },
  { re: /\blink\b.*\b(to|with)\b.*\b(page|item)\b|\b(item|dagger|sword|ring)\b.*\bown (library )?page\b/i, tools: ['link_item_page', 'get_inventory', 'get_item_card'] },
  { re: /\b(goals?|heat|ongoing|simmering)\b.*\b(goal|heat|ongoing|simmering|bump|raise|mark|update|cool)|\b(bump|raise|cool|mark)\b.*\bgoal\b/i, tools: ['goal_update', 'context_for', 'who_is'] },
  { re: /\b(youtube|video|slideshow|slide show|(players'?|table) (tv|screen|display)|(on|to) the (tv|big screen))\b/i, tools: ['queue_media', 'show_media', 'show_on_stage'] },
  { re: /\b(show|put|bring up|display|throw)\b.*\b(whole table|to everyone|for everyone|(to|for) the (players|table|party)|on the (stage|screen))\b|\b(cards?|what('s| is)) (is )?on the (table )?(screen|stage|board)\b|\b(table|stage) screen\b/i, tools: ['show_on_stage', 'get_stage', 'hide_stage_card'] },
  { re: /\b(tell|message|post to|say to|announce to|let)\b.*\b(the table|the players|everyone|the party)\b.*\b(chat|know|that)\b|\bover (the )?(table )?chat\b/i, tools: ['send_table_chat', 'read_table_chat'] },
  { re: /\b(recap|summary)\b.*\b(draft|session)\b|\bdraft\b.*\b(recap|summary)\b/i, tools: ['draft_session_summary', 'list_session_log_drafts', 'list_session_log'] },
  { re: /\b(quickly note|note this (idea|down)|jot this|an idea\b|idea:)/i, tools: ['memory_capture', 'memory_log'] },
  { re: /\b(close in theme|similar (in theme )?to|like the .* page|read like|same vibe)\b/i, tools: ['related_pages', 'search_world', 'read_page'] },
  { re: /\b(magic items?|a few items|some items|items? (suitable|for) (a )?level|loot (table|roll))\b/i, tools: ['generate_items', 'generate_coins', 'add_item'] },
  { re: /\b(next (real[- ]life )?(game|session)|game session scheduled|session scheduled|when (is|are) (we|the next))\b/i, tools: ['list_calendar', 'schedule_session'] },
  { re: /\b(trad(e|ed|es|ing)|swapp?(ed)?|exchang(e|ed))\b/i, tools: ['list_transfers', 'list_my_trades', 'get_inventory'] },
  { re: /\b(all (our|the) players|players and (the )?characters|who plays|characters (they|the players) play|list (the )?(players|members))\b/i, tools: ['list_members', 'get_live'] },
  { re: /\b(sign[- ]?off|pending|waiting (for|on) (me|my)|needs? my (ok|ok|approval|attention))\b/i, tools: ['list_approvals', 'list_requests', 'list_broker_requests'] },
  { re: /\b(release|deliver|hand over|let (it|that|the answer) (through|out|go)|waiting for (my )?review|needs my review|refuse|decline)\b.*\b(broker|answer|question)|\bbroker (answer|question)s?\b.*\b(release|deliver|review|refuse|decline)/i, tools: ['broker_deliver', 'broker_refuse', 'list_broker_requests', 'broker_answer'] },
  { re: /\b(ally|rival|neutral|attitude|let the (whole )?party (see|know)|make \w+( \w+)? (an? )?(ally|rival)|has been met|mark .* as met)\b/i, tools: ['update_person', 'list_people', 'add_person'] },
  { re: /\b(journal draft|draft (my|a) journal|write up (my|the) (session|journal)|(summari[sz]e|write) (the|my) (session|night) for my (journal|notes))\b/i, tools: ['my_journal_draft', 'my_memory_log', 'my_context'] },
  { re: /\b(catch me up|previously|what happened (last|in the last|so far)|recap (of )?(the )?(last|previous))\b/i, tools: ['my_recap', 'list_session_log', 'search_transcript'] },
  { re: /\b(fog( of war)?|uncover|reveal (the |a |an )?(room|area|map|part|corridor|hall)|cover (it|that|the \w+) (up|again)|table (screen|display)|which map|(open|uncover|reveal|show) the (\w+ ){0,2}(room|crypt|hall|chamber|cave|vault|cellar|tower|courtyard|throne room|dungeon)|where (is|are) the \w+ on the map|look at the map)\b/i, tools: ['look_at_map', 'reveal_fog', 'get_fog', 'set_fog', 'get_table_display', 'list_map_marks'] },
  { re: /\b(lights?|lamps?|lighting|leds?|wled|hue|dim the|brighten)\b/i, tools: ['run_light_scene', 'list_light_scenes', 'lights_off', 'activate_scene'] },
  { re: /\b(activate|run|trigger|switch to|go to|start|cue) (the |a |my )?([\w' -]{1,30} )?(scene|preset)\b|\b(saved|my) scenes?\b|\bset the (whole )?room\b|\bone[- ]button\b/i, tools: ['activate_scene', 'list_scenes'] },
  { re: /\b(play|mood|tense|ambience|ambient|sound|sounds|music|scene|layer|soundtrack|sound ?board|sound effects?|sfx|thunder|rain|creak|hush|eerie|spooky|creepy|ominous|haunting|battle music)\b/i, tools: ['get_sound_now', 'play_music', 'play_ambience', 'send_scene', 'play_sfx', 'stop_music', 'list_sound_library', 'list_sound_scenes'] },
  { re: /\b(templates?|sculpt\w*)\b/i, tools: ['list_templates', 'sculpt_templates', 'sculpt', 'create_template'] },
  { re: /\b(guides?|[dg]m templates?|templates? (?:and|&) guides?|web research|research (?:the|a|an|it|on)|search the web|look (?:it |that )?up online|on the (?:web|internet)|irl|real[- ]world)\b/i, tools: ['list_gm_templates', 'get_gm_template', 'create_gm_template', 'update_gm_template', 'web_research'] },
  { re: /\b(initiative|end (the )?(fight|combat|battle|encounter)|flee|fled|flees|run away|remove|removed|kill(ed)?|dead|dies|died|defeated|slain)\b/i, tools: ['set_initiative', 'remove_combatant', 'set_combat', 'damage_combatant', 'add_combatant', 'next_turn'] },
  { re: /\b(concentrat\w*|temp(orary)? (hp|hit points)|death sav\w*|saving throws? (at|on) 0|stabili[sz]e\w*|unconscious|dying|nat(ural)? (20|1)|crit(ical)?)\b/i, tools: ['give_temp_hp', 'set_concentration', 'concentration_save', 'death_save', 'set_combatant_state', 'damage_combatant', 'heal_combatant', 'get_combat'] },
  { re: /\b(my (hp|health|hit points|sheet|conditions?|mana|re-?rolls?|inspiration|armou?r class|ac|initiative|passive \w+|spell (save )?dc|spell attack|speed|stats|ability scores|saving throws?|proficiency( bonus)?)|how (hurt|healthy) am i|(hp|health|hit points|mana|re-?rolls?|inspiration) (do )?i (have|got)|(have|got) i (got )?left|(am i|i am|i'm) (hurt|wounded|poisoned|prone|stunned|low)|what (conditions|goals) (do|did) i|(goals?|notes?) (has|have|did) the gm|the gm (gave|give|has given|set|wrote|put)|on my sheet|from the gm)\b/i, tools: ['read_sheet', 'sheet_log', 'my_spell_codex'] },
  // Skills and bonuses (features/sheet/bonuses.ts): what a player adds to a roll and why; the GM's edits to them.
  { re: /\b((my|your|his|her|their|\w+'s) (skills?|checks?|saves?|saving throws?|bonus(es)?|modifiers?|proficienc\w*|expertise|(acrobatics|animal handling|arcana|athletics|deception|history|insight|intimidation|investigation|medicine|nature|perception|performance|persuasion|religion|sleight of hand|stealth|survival|strength|dexterity|constitution|intelligence|wisdom|charisma))|(acrobatics|animal handling|arcana|athletics|deception|history|insight|intimidation|investigation|medicine|nature|perception|performance|persuasion|religion|sleight of hand|stealth|survival|strength|dexterity|constitution|intelligence|wisdom|charisma) (checks?|bonus|rolls?|modifier|saves?|saving throws?)|proficien\w*|expertise|(dis)?advantage on|what (do|should) i add)\b/i, tools: ['sheet_bonuses', 'read_sheet', 'add_sheet_bonus', 'remove_sheet_bonus', 'set_sheet_proficiency'] },
  { re: /\b(spells? (do |did )?i (know|have|learn\w*)|my (spells?|codex|spell ?book|recipes?)|(can|could|may) i learn|i (can|could|may) learn|(ask|request) (the gm )?(to|if|whether|about) (i )?(can )?learn|learn (a |the |next )?\w* ?spells?|what (do|would) i need (for|to learn)|requirements? for|how (do|can) i learn|ready to learn)\b/i, tools: ['my_spell_codex', 'request_spell_learning', 'read_spell', 'list_spells'] },
  { re: /\b(quests?|my (goals?|objectives?|missions?|tasks?)|what (am i|are we) (doing|after|supposed to)|open (threads|leads)|loose ends|what'?s next for (me|us))\b/i, tools: ['my_context', 'read_sheet', 'my_recap', 'list_session_log', 'my_goal_update'] },
  { re: /\b(clue ?board|detective board|cork ?board|red string|clues?|session notes|theor(y|ies)|my board|party board|tie (them|these|it) together|connect the dots)\b/i, tools: ['read_clue_board', 'add_clue_card', 'tie_clue_cards', 'read_my_clue_board', 'add_my_clue_card', 'tie_my_clue_cards'] },
  // Random tables and decks (features/tables): "roll on the trinkets table", "draw a card from the fortune deck".
  { re: /\b(delves?|delving|dungeon (crawl|turns?)|crawl(ing)?|torch(es)?|lanterns?|light sources?|encounter (die|check)|wandering monsters?|traps?|restock(ed)?|exploration turns?)\b/i, tools: ['delve_status', 'delve_turn'] },
  { re: /\b(factions?|guilds?|cults?|houses? (of|and)|threats?|clocks?|cabals?|orders?|syndicates?|thieves'? guild|the (crown|church|council)|standing with|faction turns?|standing|likes? (us|the party)|hates? (us|the party)|trusts? (us|the party))\b/i, tools: ['list_factions', 'faction_turn', 'tick_faction', 'set_person_standing'] },
  { re: /\b(lock(s|ed|ing)?|unlock(s|ed|ing)?|code ?words?|pass ?(word|phrase|code)s?|riddles?|hidden (finds?|marks?|things?|secrets?)|easter eggs?|treasure hunts?|scavenger hunts?|(private|own) pages?|hide (a|an|the|some(thing)?) |hidden parts?|(give|show|let) .{0,40}\b(secrets?|only)\b|(share|sharing|ready) .{0,60}\bplayers?\b|hidden pages?)/i, tools: ['find_hidden_to_share', 'list_locks_and_finds', 'lock_page', 'hide_find', 'give_page_to_player', 'list_hidden_parts', 'give_hidden_part'] },
  { re: /\b(rumou?rs?|gossip|hearsay|word (on|in) the street|broadsheet|newspaper|news ?sheet|town crier|what (people|folk|they) (are )?say(ing)?)\b/i, tools: ['list_rumours', 'make_rumour'] },
  { re: /\b(weather|forecast|rain(ing|s)?|snow(ing|s)?|storms?|blizzard|fog(gy)?|wind(y)?|climate|seasons?|sky|omens?)\b/i, tools: ['get_weather', 'set_weather', 'weather_source'] },
  { re: /\b((scene |skill )?challenges?|chases?|pursuit|infiltrat\w*|heists?|montage|victory points?|skill checks? (race|scene)|debate|research (scene|challenge)|influence (scene|challenge)|alarm)\b/i, tools: ['list_challenges', 'start_challenge', 'score_challenge'] },
  { re: /\b(quests?|quest ?log|job ?board|jobs?|bount(y|ies)|missions?|errands?|contracts? (on|from)|side ?quests?|objectives?|deadline|reward(s|ed)?|hooks? for the party)\b/i, tools: ['list_quests', 'make_quest', 'set_quest_status'] },
  { re: /\b(safety (tools?|check|list)|lines? and veils?|veils?|x-?card|session zero|content (warnings?|notes?)|comfort(able)?|triggers?|tone of (the|our) (game|campaign))\b/i, tools: ['safety_summary'] },
  { re: /\b(random tables?|roll (on|for) (the |a |my )?[\w' -]{1,30} tables?|(\w+ )?tables? (of|for) \w+|my tables|roll ?tables?|decks?( of cards)?|draw (a |\d+ )?cards?|shuffle( the)?|tarot|fortune|d66)\b/i, tools: ['list_tables', 'roll_table', 'make_table', 'draw_card'] },
  { re: /\b(crew|pets?|companions?|mounts?|horses?|familiars?|animal companions?|sidekicks?|who travels with|travell?ing with)\b/i, tools: ['list_crew', 'add_crew_member'] },
  { re: /\b(party (status|health|hp|mana)|(player|character|their|his|her)'?s? (hp|health|hit points|mana|sheet|goals?|notes?)|how (hurt|healthy) is|sheets?|re-?rolls?|inspiration|mana|hp (log|history)|who (healed|hurt|damaged))\b/i, tools: ['party_status', 'read_sheet', 'change_player_hp', 'change_player_mana', 'give_reroll', 'add_sheet_note', 'update_sheet_note', 'sheet_log'] },
  { re: /\b(open5e|dnd5e ?api|5e (srd )?api|srd|tome of (beasts|heroes)|creature codex|deep magic|vault of magic|black flag|a5e|(import|pull)( in)? (more |new )?(spells|monsters|creatures|magic items|items|books?|content|feats|backgrounds|species)|(more|new) (monsters|spells|magic items) from|third[- ]party (books?|content|monsters|spells))\b/i, tools: ['list_content_books', 'import_content', 'lookup_term'] },
  { re: /\b(stat ?blocks?|stats? for|cr \d|challenge rating)\b/i, tools: ['make_statblock', 'lookup_term', 'read_term', 'add_combatant'] },
  // A creature's turn (features/active/turns.ts): "what does the goblin do?", "run the ogre's turn".
  { re: /\b(dry run|how (hard|deadly|tough|dangerous) (is|would|will) (this|that|the) (fight|encounter|battle)|encounter difficulty|too (hard|deadly|easy)|balance (the |this |that )?(fight|encounter)|simulat(e|or|ion)|(well|properly) (built|balanced))\b/i, tools: ['battle_simulator', 'encounter_dry_run', 'get_combat'] },
  { re: /\b(play[- ]by[- ]post|pbp|(the |this |that )?scene threads?|sum (up )?(the |this |that )?scene|close (the |this |that )?scene|whose turn (is it )?in the scene)\b/i, tools: ['list_pbp_threads', 'read_pbp_thread', 'close_pbp_thread'] },
  { re: /\b(what (does|will|should|would|could) (the |that |this |each |every )?[\w' -]{1,30} do( now| next| this turn)?|(creature|monster|enemy|enemies|foe|npc)'?s? turns?|(its|their) turn|run (the |this |that )?[\w' -]{1,30}'s turn|play (the |this )?(creature|monster)s?)\b/i, tools: ['creature_turn', 'get_combat'] },
  { re: /\b(combat|turn|round|fight|battle|damage|damaged|hit|hits|heal|heals|healed|hp|hit points|condition|prone|poisoned|stunned|grappled|frightened|encounter|attack|add \d|goblins?|orcs?|ogres?|kobolds?|skeletons?|zombies?|wolf|wolves|bandits?|cultists?|takes \d+)\b/i, tools: ['add_combatant', 'damage_combatant', 'heal_combatant', 'next_turn', 'set_initiative', 'set_conditions', 'remove_combatant', 'set_combat'] },
  { re: /\b(start a mystery|new mystery|a mystery:|create a mystery)\b/i, tools: ['revelation_create', 'revelation_mark', 'context_for'] },
  { re: /\b(add (an? )?(npc|person)|npc called|new person)\b/i, tools: ['add_person', 'update_person', 'add_quote', 'list_people'] },
  { re: /\b(record that .* said|said ["“]|quotes?)\b/i, tools: ['add_quote', 'list_people', 'add_person'] },
  { re: /\b(tried to recall|recall(ed)? what|add a recall)\b/i, tools: ['add_recall', 'list_people', 'update_person'] },
  { re: /\b(voice presets?|presets?)\b/i, tools: ['list_voice_presets', 'speak'] },
  { re: /\b(which world|world settings|settings do we have|switched on)\b/i, tools: ['world_info', 'world_sources'] },
  { re: /\b(refresh (the )?world|resync|re-?sync|sync (everything|all|the sources)|update (the )?(index|knowledge)|rebuild (the )?(index|knowledge))\b/i, tools: ['refresh_world', 'world_sources'] },
  { re: /\b(quick events?|recall check|vote|poll|reaction|twist|saving throw for the party)\b/i, tools: ['list_quick_events', 'send_quick_event', 'resolve_quick_event', 'cancel_quick_event'] },
  { re: /\b(encounters?|npc (walks|comes) up|walks up to|approaches|wander(ing)?|street gambler|shell game|coin toss|dice duel|peddler|mini-?games?)\b/i, tools: ['list_encounters', 'list_encounter_templates', 'send_encounter', 'encounter_say', 'end_encounter'] },
  { re: /\b(quick[- ]?events?|random events?|(?:town|city|road|woods|forest|cave|dungeon|tavern|market|wilderness|travel) events?|something happens|pickpocket|undervalued gem)\b/i, tools: ['list_encounter_templates', 'send_encounter', 'save_encounter_template', 'list_encounters', 'list_gm_templates', 'get_gm_template'] },
  { re: /\b(handwrit\w*|my (handwritten )?notes|notebook|remarkable|scrybble|transcri\w+ (my|the) (notes|pages?|notebook)|scanned (notes|pages?))\b/i, tools: ['handwriting_list', 'handwriting_read', 'save_page'] },
  { re: /\b(new spell|homebrew spell|make (?:a|me a) spell|design (?:a )?spell|invent (?:a )?spell|spell template|cantrip)\b/i, tools: ['save_homebrew_spell', 'list_spells', 'read_spell', 'list_gm_templates', 'get_gm_template'] },
  { re: /\b((?:event|story|encounter|custom|my|own|reusable) blocks?|blocks? for (?:events?|encounters?)|build (?:my|your|our) own blocks?|save (?:it|this|that) as a block)\b/i, tools: ['list_event_blocks', 'save_event_block', 'list_encounter_templates', 'save_encounter_template'] },
  { re: /\b(arcs?|close the (current )?arc|new arc|start an arc)\b/i, tools: ['arc_close', 'arc_start', 'context_for', 'codex_upsert'] },
  { re: /\b(jot|jot down|note down|write (this |that |it )?down|an idea|idea:|log that|log this|file (this )?conversation|by speaker)\b/i, tools: ['memory_capture', 'conversation_log', 'memory_log'] },
  { re: /\b(broker|special offers?|offers?|information for sale|sell (this|that|the) (fact|info)|may sell)\b/i, tools: ['add_broker_note', 'send_broker_offer', 'list_broker_requests', 'broker_answer', 'list_broker_offers', 'ask_broker_quote', 'broker_pay_options', 'broker_deliver', 'broker_refuse'] },
  { re: /\b(item cards?|link .* (to )?(a )?page|magic items?)\b/i, tools: ['get_item_card', 'link_item_page'] },
  { re: /\b(related pages?|similar pages?|read like|other pages|everything we have|search everything)\b/i, tools: ['related_pages', 'search_world', 'story_bible'] },
  { re: /\b(relations?|relationships?|family links?|links between|connections between)\b/i, tools: ['list_relations', 'list_people'] },
  { re: /\b(who is (online|here|present)|online right now|presence|who('s| is) at the table)\b/i, tools: ['get_live', 'list_members'] },
  { re: /\b(rumou?rs? table|rumou?rs? the sailors|as a rumou?r|travel events?|boxed text|prep checklist)\b/i, tools: ['sculpt', 'list_templates', 'sculpt_templates', 'send_scene'] },
  { re: /\b(save (that|it|this|the) (generated |tavern |npc |map |monster )?(to|as|in)|save_generated)\b/i, tools: ['save_generated', 'generate', 'generate_map', 'save_page'] },
  { re: /\b(shops?|shopkeepers?|store|stores|merchants?|blacksmiths?|weaponsmiths?|armou?rers?|enchanters?|alchemists?|scribes?|craftsm[ae]n|artisans?|smithy|fence|curios?|trinkets?|for sale|restock|item database|items? db|wares|haggle|haggling|barter|discount|price level|inflat\w*)\b/i, tools: ['generate_shop', 'list_shops', 'read_shop', 'search_items', 'stock_shop', 'set_shop_status', 'create_shopkeeper', 'create_item', 'edit_item', 'present_shop', 'shop_memory', 'give_shop_deal', 'list_towns', 'set_town', 'list_shop_templates', 'set_party_location'] },
  { re: /\b(arriv\w*|reach(?:ed|es)?|enter(?:ed|s)?|got to|gets? to|leav(?:e|es|ing)|left)\b.{0,40}\b(town|city|village|hamlet|port|market)\b|\bparty is (?:now )?in\b/i, tools: ['set_party_location', 'list_towns', 'list_shops'] },
  { re: /\b(towns?|market|reputation|standing)\b/i, tools: ['list_towns', 'set_town', 'shop_memory'] },
  { re: /\b(transfers?|who (gave|has given)|has given|given what|trades?)\b/i, tools: ['list_transfers', 'list_my_trades', 'get_inventory'] },
  { re: /\b(answer .*question|(player|players|anselm|jess\w*|tomas?)['’]?s? questions?|requests?|approvals?|approve)\b/i, tools: ['list_requests', 'decide_request', 'list_approvals', 'decide_approval'] },
  { re: /\b(promote|arcs?|goals?|mystery|mysteries|revelations?|capture|transcript|clues?|campaign status|status doc|hooks?|threads?|accrete|codex|memory)\b/i, tools: ['codex_upsert', 'revelation_mark', 'goal_update', 'promote', 'search_transcript', 'memory_capture', 'revelation_create', 'arc_close', 'arc_start', 'conversation_log'] },
  { re: /\b(names?|name for|naming)\b/i, tools: ['generate_names'] },
  { re: /\b(inflation|econom(?:y|ic)|prices?|price level|money scale|cost of living|electrum|silver standard|(?:more|less) expensive|how much (?:does|is|would|do)|costs?|wages?|which coins|coin types?)\b/i, tools: ['money_scale', 'set_money_scale'] },
  { re: /\b(coins?|gold|loot|hoard|treasure|copper|silver|platinum)\b/i, tools: ['generate_coins', 'add_coin', 'generate_items'] },
  { re: /\b(inventory|stash|items?|give|gave|given|pouch|purse|coins?|gold|money|carr(y|ies|ying)|holding|potions?)\b/i, tools: ['get_inventory', 'add_item', 'add_coin', 'move_item', 'list_transfers', 'generate_items', 'list_my_trades'] },
  { re: /\b(npc|npcs|villain|monster|boss|creature|dungeon|cave|castle|keep|battle ?map|town map|city map|world map|region map|forest map|wilderness|floor ?plan|map of|homebrew|generat(e|or|ors)|random(ly)?|roll up)\b/i, tools: ['generate', 'generate_map', 'save_generated', 'make_statblock'] },
  { re: /\b(what (spells? )?can i (learn|study)|(learn|study)(ing)? (a |the |this |that )?(new )?spells?|how long (to|does it take to|will it take to) (learn|study)|spell tree|my stud(y|ies)|downtime (days? )?(study|studying)|study (days?|points?|plan)|final check|scroll of)\b|\bwhat do i need (for|to (learn|cast))\b|\b(cost|mana) to cast\b|\bhow much mana\b|\bcan i cast\b/i, tools: ['my_spell_tree', 'my_study_plan', 'my_studies', 'my_start_study', 'my_study_days', 'my_study_check', 'my_cast_quote', 'my_spell_codex'] },
  { re: /\b(spell ?(list|recipes?|crafting|codex)|recipes?|craft(ing)?|combine|mana|spell points?|learn(able)?|tiers?)\b|\bspells?\b.*\b(level|school|cantrips?|ritual|concentration|damage|save)\b/i, tools: ['list_spells', 'read_spell', 'list_spell_recipes', 'draft_spell_recipe', 'my_spell_codex'] },
  // The Weaving bench: two known spells woven for the recipe of a new one; the GM's tools say who could weave what.
  { re: /\b(weav\w*|bench|catalyst|weaves? (left|a day|today))\b/i, tools: ['my_weave_bench', 'weave_bench', 'weave_ways', 'my_spell_codex', 'list_spells', 'read_spell'] },
  // Versions of a spell: the newest book is in use, older copies are alternatives the GM may allow.
  { re: /\b(components?|materials?|costly|consumed|used up|gp worth)\b/i, tools: ['list_spells', 'read_spell'] },
  { re: /\b(alternatives?|versions?|2014|2024|older (copy|rules?|spell)|which (book|edition))\b/i, tools: ['list_spells', 'read_spell'] },
  // The Compendium: one list of everything the world has (books, mods, homebrew), so "what weapons do we have" finds it.
  { re: /\bcompendium\b|\b(homebrew|custom|our own|made[- ]up)\b.{0,30}\b(spells?|weapons?|items?|armou?r|monsters?|gear)\b|\b(what|which|any|list|show)\b.{0,30}\b(spells|weapons|armou?r|items|monsters|creatures|gear)\b.{0,40}\b(have|got|in (this|the|our) (world|game|campaign)|available|exist|are there)\b|\b(from|in) (the |which )?(book|add-?on|supplement|source)s?\b/i, tools: ['search_compendium', 'read_compendium_entry'] },
  { re: /\b(rules?|spell|spells|how (does|do|many|much)|dc \d|advantage|disadvantage|grapple|opportunity attack|saving throw|cast|concentration|cover|rest rules?|feat|class feature)\b/i, tools: ['lookup_rule', 'lookup_term', 'read_term', 'search_compendium'] },
  { re: /\b(session (log|summary|recap)|summary of the (last )?session|draft (a |the )?(summary|title)|the draft|published|publish|the log|date change|approve (the |a )?recap|session (is )?(still )?ending|ending session|close the session|finish the session)\b/i, tools: ['list_session_log', 'publish_session_log', 'approve_session_recap', 'session_closing_state', 'draft_session_summary', 'list_session_log_drafts', 'read_session_log_draft', 'edit_session_log_draft', 'decide_session_date'] },
  { re: /\b(session|last (time|session|game)|recap|happened|said|told|heard|remember|earlier|yesterday|we (met|found|fought|saw|decided))\b/i, tools: ['search_transcript', 'list_session_log', 'recall_moments'] },
  { re: /\b(biblio|world library|our (own )?library|articles?|infobox|timeline)\b/i, tools: ['biblio_find', 'biblio_read', 'biblio_list', 'biblio_write', 'biblio_timeline', 'biblio_templates', 'biblio_move', 'biblio_trash', 'biblio_suggest'] },
  { re: /\b(world ?lore|llm wiki|your (own )?wiki|workspace)\b/i, tools: ['lore_write', 'lore_list', 'lore_read', 'lore_move', 'lore_delete'] },
  // The Squire's own notebook (a player's helper chat): keep, recall or drop a note.
  { re: /\b(notebooks?|squire notes?|(player|their|his|her|party'?s?) (notes|plans?|pages?)|planning|what (are|is) .{0,30} (planning|plotting|up to)|session prep|prep (the|for) )/i, tools: ['player_notebook'] },
  { re: /\b(remember|remind me|don'?t forget|keep (a )?note|note (that|this)|i owe|owes me|forget (that|it|this)|never ?mind (that|it)|done with (that|it)|what did i (tell|ask) you|notebook|my (notes|pages?)|squire notes?|(keep|save|store|file|jot) (this|that|it|our|my|a|the)\b|as a (note|page)|(our|my|the) plan)\b/i, tools: ['squire_remember', 'squire_forget', 'squire_search', 'squire_read'] },
  { re: /\b(my (goals?|journal|notes?|knowledge|clues?|bonds?)|write (this |that )?down|jot|remember (this|that)|what do i know|what have i (learned|found))\b/i, tools: ['my_context', 'my_goal_update', 'my_memory_log', 'my_memory_capture', 'my_who_is'] },
  { re: /\b(who is|who was)\b/i, tools: ['who_is', 'context_for', 'story_bible'] },
  { re: /\b(pages?|save|write|draft|create|make a note|note|lore|wiki|library|folder|rewrite|edit|update|summari[sz]e|summary|outline)\b/i, tools: ['save_page', 'list_pages', 'list_relations'] },
  { re: /\b(people|person|quote|quotes|talk(ed)? to|met)\b/i, tools: ['list_people', 'add_person', 'add_quote', 'update_person', 'add_recall'] },
  { re: /\b(requests?|approve|approvals?|change request|reject)\b/i, tools: ['list_approvals', 'decide_approval', 'list_requests', 'decide_request'] },
  { re: /\b(tags?|tagged|search (the )?(calendar|events?)|find (the |an |that )?(event|festival|deadline|quest)|when (is|was|did|does) (the |our |we )?|where did (we|i|the party|they) go|what did (we|i|the party|they) do|(this|next|last) (week|year)|that day)\b/i, tools: ['search_world_events', 'list_event_tags', 'world_calendar_days', 'list_world_events', 'get_world_date'] },
  { re: /\b(day[- ]by[- ]day|timeline|where (we|the party) went|session log)\b/i, tools: ['edit_session_log_timeline', 'read_session_log_draft', 'list_session_log_drafts', 'search_world_events', 'world_calendar_days'] },
  { re: /\b(moons?|full moon|new moon|lunar|moon ?phases?|quarter moon)\b/i, tools: ['next_moon_phases', 'world_calendar_month', 'get_world_date'] },
  { re: /\b(my (event|plan|reminder|calendar)s?|remind me|put (it|this|that) on (the|my) calendar|add (it |this |that )?to (the |my )?calendar|share (it|this|that|my event)|(on|in) (\d+|a|two|three|four|five|six|seven) (days?|weeks?|months?))\b/i, tools: ['list_world_events', 'my_add_calendar_event', 'my_update_calendar_event', 'my_remove_calendar_event', 'get_world_date'] },
  { re: /\b(date|time|day|days|week|month|calendar|clock|long rest|short rest|rest|dawn|dusk|midnight|holiday|festival|deadline|quest deadline|someday|no date|events?)\b/i, tools: ['get_world_date', 'advance_world_time', 'list_world_events', 'add_world_event', 'update_world_event', 'remove_world_event', 'world_calendar_month', 'world_calendar_days', 'search_world_events', 'list_someday_events', 'add_someday_event', 'remove_someday_event', 'my_add_calendar_event', 'my_update_calendar_event', 'my_remove_calendar_event'] },
  { re: /\b(broker|offer|offers|information for sale|rumou?rs?)\b/i, tools: ['list_broker_requests', 'list_broker_offers', 'ask_broker_quote', 'send_broker_offer', 'add_broker_note', 'broker_answer', 'broker_deliver', 'broker_refuse'] },
  { re: /\b(game night|schedule|rsvp|next game|real[- ]life)\b/i, tools: ['list_calendar', 'schedule_session'] },
  { re: /\b(stage|spotlight|handout|show (it |this |that |the )?(to |on )?(the )?(table|players|screen|party)|put (it |this |that )?on (the )?(stage|screen|board))\b/i, tools: ['show_on_stage', 'get_stage', 'hide_stage_card', 'sculpt', 'speak'] },
  { re: /\b(set the scene|describe (the|a) (scene|room|place|tavern|shop)|read[- ]aloud|boxed text|rumou?rs? table|travel event|riddle|monologue|prep checklist|loot hoard|handout)\b/i, tools: ['sculpt', 'send_scene', 'sculpt_templates', 'list_templates', 'speak', 'show_on_stage', 'send_table_chat'] },
  { re: /\b(speak|say (it )?aloud|voice|narrat\w*|read aloud|aloud)\b/i, tools: ['speak', 'list_voice_presets'] },
  { re: /\b(chat|tell the (table|players|party)|message the (table|players|party)|announce|post to)\b/i, tools: ['send_table_chat', 'read_table_chat', 'read_party_chat', 'get_game_session'] },
  { re: /\b(audit log|bugs?|crash(ed|es)?|errors? (in|during|last|tonight)|something broke|(session|night|it) went (well|wrong)|what went wrong|slow pages?|model calls? failed|problem reports?|reported (a )?(bug|problem))\b/i, tools: ['audit_report', 'audit_sessions', 'audit_entries', 'audit_problem_reports'] },
  { re: /\b(pre-?flight|get (the table |everything |us )?ready|ready for (tonight|the session|game night)|warm (up )?the models|is everything ready)\b/i, tools: ['preflight_run', 'preflight_status'] },
  { re: /\b(record(ing)?|start (the |a )?(session|game|game night)|end (the |a )?(session|game|game night)|open the table|close the table|game session)\b/i, tools: ['start_recording', 'stop_recording', 'recording_status', 'start_game_session', 'end_game_session', 'get_game_session'] },
  { re: /\b(macros?|hotkeys?|shortcuts?|trigger)\b/i, tools: ['list_macros', 'run_macro'] },
  { re: /\b(map|pins?|marks?|markers?|route|waypoints?)\b/i, tools: ['list_map_marks', 'add_map_mark', 'hide_map_mark', 'delete_map_mark'] },
  { re: /\b(travel\w*|journey|on the road|where (is|are) (the party|we|they)|where we are|route|destination|arriv\w*|set (out|off)|camp(ed|ing)?|days? (of travel|on the road)|how far|miles|km|kilomet\w*|points? of interest|pois?|landmarks?|what'?s around|nearby|along the (way|road|route))\b/i, tools: ['travel_where', 'travel_overview', 'travel_around', 'travel_log_add', 'travel_move_party', 'travel_day', 'poi_list', 'poi_add', 'poi_update', 'poi_reveal'] },
  { re: /\b(item cards?|link .* (to )?(a )?page|magic items?)\b/i, tools: ['get_item_card', 'link_item_page'] },
  { re: /\b(sources?|connections?|connected|sync(ed|s)?|imported|where (does|did) .*(library|lore|pages?) come from)\b/i, tools: ['world_sources'] },
  { re: /\b(story bible|bible|what do we know|what is|tell me about|history of|related|similar)\b/i, tools: ['story_bible', 'related_pages', 'search_world'] },
  { re: /\b(find|search|look up|where)\b/i, tools: ['search_world', 'world_info', 'source_lookup'] },
  { re: /\b(kanka|legendkeeper|my key|source lookup|live (lookup|search)|in the source|my (own )?(character|backstory|sheet))\b/i, tools: ['source_lookup'] },
  { re: /\b(who is in|players|party members|character|characters|members)\b/i, tools: ['list_members', 'get_live'] },
];
const DEFAULTS = ['search_transcript', 'list_pages', 'lookup_rule', 'get_world_date', 'list_people', 'get_live'];

/** Every tool name some message can get offered (the categories, the defaults and the always-on ones). */
export const offerableTools = (): Set<string> => new Set([...CORE_TOOLS, ...GM_CORE_TOOLS, ...DEFAULTS, ...CATEGORIES.flatMap((c) => c.tools)]);

/**
 * At most `max` tool names for this message, from the ones a harness may use
 * (`available`). The GM gets a fixed core (GM_CORE_TOOLS) then the matching
 * categories, most specific first, and never the player-only `my_*` tools; a
 * player gets search_library and read_page then the categories. A tool that is
 * not offered but exists is still run if the model asks for it, and
 * `more_tools` lets the model fetch the schemas of others.
 */
export function selectTools(text: string, available: string[], max = MAX_TOOLS, gm = available.includes('save_page')): string[] {
  const have = new Set(available);
  if (gm) have.add('more_tools');
  const out: string[] = [];
  const add = (n: string) => { if (have.has(n) && !out.includes(n) && !(gm && n.startsWith('my_'))) out.push(n); };
  for (const n of gm ? GM_CORE_TOOLS : CORE_TOOLS) add(n);
  let matched = false;
  for (const c of CATEGORIES) if (c.re.test(text)) { matched = true; for (const n of c.tools) add(n); }
  // Combat words are common in plain questions ("what turn is it"): the combat list leaves room for the others.
  if (!matched || (!gm && out.length < max)) for (const n of DEFAULTS) add(n);
  // The core always stays; what does not fit among the categories is left out.
  return out.slice(0, max);
}

const STOP = new Set(('a an the and or of to in on at for with from by about is are was were be been am do does did can could would should will what whats who whom whose which when where why how that this these those there their them they it its you your yours we our us i me my mine he she his her him not no yes please tell show give find any some all more most much many also just like need want know really very into out up down over than then so if as but have has had get got say said says make made tell told ask asked remind explain describe list summari[sz]e').split(/\s+/));

/** The words worth searching the library for, longest first (more specific words rank better). */
export function searchTerms(text: string, max = 8): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const w of text.toLowerCase().replace(/[’]/g, "'").match(/[\p{L}\p{N}_]+/gu) ?? []) {
    if (w.length < 3 || STOP.has(w) || seen.has(w)) continue;
    seen.add(w);
    out.push(w);
  }
  // Keep the order they were typed in, but only the most specific few.
  const keep = new Set([...out].sort((a, b) => b.length - a.length).slice(0, max));
  return out.filter((w) => keep.has(w));
}

// ---- commands with no model ------------------------------------------------

export interface Roll { notation: string; parts: { sign: 1 | -1; count: number; sides: number; rolls: number[] }[]; modifier: number; total: number; text: string }

/** Roll dice like 2d6+3 or d20-1 or 1d8+1d4+2. Returns null if it is not dice notation or is absurd. */
export function rollDice(notation: string, rng: (n: number) => number = (n) => randomInt(1, n + 1)): Roll | null {
  const src = notation.replace(/\s+/g, '').toLowerCase();
  const tokens = src.match(/[+-]?[^+-]+/g);
  if (!tokens || tokens.join('') !== src) return null;
  const parts: Roll['parts'] = [];
  let modifier = 0;
  let dice = 0;
  for (const tok of tokens) {
    const sign: 1 | -1 = tok.startsWith('-') ? -1 : 1;
    const body = tok.replace(/^[+-]/, '');
    let m: RegExpMatchArray | null;
    if ((m = body.match(/^(\d*)d(\d+)$/))) {
      const count = m[1] === '' ? 1 : Number(m[1]);
      const sides = Number(m[2]);
      if (count < 1 || count > 100 || sides < 2 || sides > 1000) return null;
      dice += count;
      if (dice > 200) return null;
      parts.push({ sign, count, sides, rolls: Array.from({ length: count }, () => rng(sides)) });
    } else if (/^\d{1,6}$/.test(body)) modifier += sign * Number(body);
    else return null;
  }
  if (!parts.length) return null;
  const total = parts.reduce((s, p) => s + p.sign * p.rolls.reduce((a, b) => a + b, 0), 0) + modifier;
  const shown = parts.map((p, i) => `${i ? (p.sign < 0 ? '- ' : '+ ') : p.sign < 0 ? '-' : ''}${p.rolls.length > 1 ? `(${p.rolls.join(' + ')})` : p.rolls[0]}`).join(' ');
  const mod = modifier ? ` ${modifier < 0 ? '-' : '+'} ${Math.abs(modifier)}` : '';
  return { notation: src, parts, modifier, total, text: `**${src}**: ${shown}${mod} = **${total}**` };
}

export type FastPlan =
  | { kind: 'reply'; text: string; what: string }
  | { kind: 'date'; what: string }
  | { kind: 'calls'; calls: { tool: string; args: Record<string, unknown> }[]; intro: string; what: string }
  | { kind: 'combat'; verb: 'damage' | 'heal' | 'who' | 'init'; target?: string; amount?: number; what: string }
  | { kind: 'pc'; name: string; initiative?: number; what: string };

const clean = (s: string) => s.trim().replace(/^(hey|ok|okay|so)[,\s]+/i, '').replace(/^(please|pls|can you|could you|would you)\s+/i, '').replace(/\s*(please|pls|thanks|thank you)?[.!?]*\s*$/i, '').trim();

const NOT_CREATURE = /\b(page|note|notes|item|items|person|people|npc|quote|coin|coins|gold|silver|copper|session|event|offer|request|to the (library|party|inventory)|about|for the|that|which|who)\b/i;
const singular = (w: string) => (/ies$/i.test(w) ? w.replace(/ies$/i, 'y') : /(ses|xes|ches|shes)$/i.test(w) ? w.replace(/es$/i, '') : /[^s]s$/i.test(w) ? w.replace(/s$/i, '') : w);
const title = (w: string) => w.replace(/\b\p{L}/gu, (c) => c.toUpperCase());

/**
 * A command that needs no model: rolling dice, the date, next turn, adding
 * creatures, "who's up", damage and healing by name. Null if it is something
 * else (and the model should answer). Writes are only planned here: the agent
 * still asks the GM to confirm them. `gm` is false for a player, who only
 * gets dice and the date.
 */
export function fastPlan(raw: string, gm: boolean, rng: (n: number) => number = (n) => randomInt(1, n + 1)): FastPlan | null {
  if (raw.length > 120) return null;
  const t = clean(raw);
  let m: RegExpMatchArray | null;

  if ((m = t.match(/^(?:roll|r|throw)\s+(?:me\s+)?(?:a\s+|an\s+)?(.+)$/i))) {
    let spec = m[1].replace(/^(dice|the dice)\s+/i, '');
    const adv = /\b(with )?(advantage|adv)\b/i.test(spec) ? 'adv' : /\b(with )?(disadvantage|dis)\b/i.test(spec) ? 'dis' : '';
    spec = spec.replace(/\b(with )?(advantage|adv|disadvantage|dis)\b/gi, '').trim();
    if (adv) {
      const base = spec.match(/^d20\s*([+-]\s*\d+)?$/i);
      if (!base) return null;
      const a = rng(20), b = rng(20);
      const mod = base[1] ? Number(base[1].replace(/\s+/g, '')) : 0;
      const pick = adv === 'adv' ? Math.max(a, b) : Math.min(a, b);
      return { kind: 'reply', what: 'roll', text: `**d20 with ${adv === 'adv' ? 'advantage' : 'disadvantage'}**: ${a}, ${b} → ${pick}${mod ? ` ${mod < 0 ? '-' : '+'} ${Math.abs(mod)}` : ''} = **${pick + mod}**` };
    }
    const r = rollDice(spec, rng);
    return r ? { kind: 'reply', what: 'roll', text: r.text } : null;
  }
  // A bare "2d6+3" is a roll too.
  if (/^\d*d\d+(\s*[+-]\s*(\d*d\d+|\d+))*$/i.test(t)) { const r = rollDice(t, rng); return r ? { kind: 'reply', what: 'roll', text: r.text } : null; }

  if (/^(what('?s| is| was)?|tell me|show me|whats)\s+(the\s+)?(current\s+|today'?s\s+)?(in[- ]game\s+|world\s+|game\s+)?(date|time|day)(\s+(today|now|is it|is it now))?$/i.test(t) || /^what\s+(day|date|time)\s+is\s+it(\s+now)?$/i.test(t)) return { kind: 'date', what: 'date' };

  if (!gm) return null;

  if (/^(next(\s+turn)?|end(\s+the)?\s+turn|next up|advance(\s+the)?\s+(turn|initiative)|go to the next (turn|creature|combatant))$/i.test(t)) return { kind: 'calls', what: 'next_turn', intro: 'Moving to the next turn.', calls: [{ tool: 'next_turn', args: {} }] };
  if (/^(who'?s|who is|whose)\s+(up|next|turn)(\s+(is it|now|next))?$/i.test(t) || /^whose turn( is it)?$/i.test(t)) return { kind: 'combat', verb: 'who', what: 'whose_turn' };

  if (/^(?:end|stop|finish)\s+(?:the\s+)?(?:combat|fight|battle|encounter)$/i.test(t) || /^(?:the\s+)?(?:combat|fight|battle|encounter)\s+is\s+over$/i.test(t)) return { kind: 'calls', what: 'end_combat', intro: 'Ending the fight.', calls: [{ tool: 'set_combat', args: { active: false } }] };

  if ((m = t.match(/^(?:damage|hit|hurt|deal)\s+(.+?)\s+(?:for|by|with)\s+(\d{1,4})(?:\s*(?:damage|hp|points?))?$/i)) || (m = t.match(/^(.+?)\s+(?:takes?|took)\s+(\d{1,4})(?:\s+(?:points?\s+of\s+)?(?:[a-z]+\s+)?(?:damage|hp))?(?:\s+(?:from|by|with|to)\s+.+|\s*\(.*\))?$/i))) return { kind: 'combat', verb: 'damage', target: m[1], amount: Number(m[2]), what: 'damage' };
  // "set Goblin 2 initiative to 14", "Goblin 2 initiative 14"
  if ((m = t.match(/^(?:set\s+)?(.+?)(?:'s)?\s+initiative\s+(?:to\s+|is\s+|=\s*)?(\d{1,2})$/i)) && !/^add\b/i.test(t)) return { kind: 'combat', verb: 'init', target: m[1], amount: Number(m[2]), what: 'set_initiative' };
  // "add Tom to combat with initiative 17", "Tom rolled 17 for initiative": a player character with the roll the player made.
  if ((m = t.match(/^add\s+(.+?)\s+(?:to\s+(?:the\s+)?(?:combat|initiative|fight|tracker|encounter)\s+)?(?:with|at|on)\s+(?:an?\s+)?(?:initiative|init)\s+(?:of\s+)?(\d{1,2})$/i)) || (m = t.match(/^(.+?)\s+rolled\s+(?:a\s+)?(\d{1,2})\s+(?:for\s+|on\s+)?initiative$/i))) {
    if (!NOT_CREATURE.test(m[1]) && !/^\d/.test(m[1])) return { kind: 'pc', name: m[1].replace(/^the\s+/i, ''), initiative: Number(m[2]), what: 'add_pc' };
  }
  if ((m = t.match(/^heal\s+(.+?)\s+(?:for|by)?\s*(\d{1,4})(?:\s*(?:hp|points?))?$/i))) return { kind: 'combat', verb: 'heal', target: m[1], amount: Number(m[2]), what: 'heal' };

  // "add 1d4 goblins", "add 3 orcs to combat", "add a goblin to initiative"
  if ((m = t.match(/^add\s+(\d*d\d+(?:\s*[+-]\s*\d+)?|\d{1,2}|an?)\s+([\p{L}][\p{L}'-]*(?:\s+[\p{L}][\p{L}'-]*){0,2}?)(?:\s+to\s+(?:the\s+)?(?:combat|initiative|fight|battle|encounter|tracker))?$/iu))) {
    const toCombat = /\bto\s+(?:the\s+)?(?:combat|initiative|fight|battle|encounter|tracker)$/i.test(t);
    const noun = m[2].trim();
    if (NOT_CREATURE.test(noun)) return null;
    if (/^an?$/i.test(m[1]) && !toCombat) return null;
    let n = 1;
    let rolled = '';
    if (/d/i.test(m[1])) { const r = rollDice(m[1], rng); if (!r || r.total < 1) return null; n = r.total; rolled = ` (rolled ${r.notation}: ${r.parts.flatMap((p) => p.rolls).join(', ')}${r.modifier ? ` ${r.modifier > 0 ? '+' : '-'} ${Math.abs(r.modifier)}` : ''})`; }
    else if (!/^an?$/i.test(m[1])) n = Number(m[1]);
    if (n < 1 || n > 20) return null;
    const base = title(n === 1 ? singular(noun) : singular(noun));
    const calls = Array.from({ length: n }, (_, i) => ({ tool: 'add_combatant', args: { name: n === 1 ? base : `${base} ${i + 1}`, initiative: rng(20) } }));
    return { kind: 'calls', what: 'add_combatants', calls, intro: `Adding ${n} ${base}${n === 1 ? '' : 's'}${rolled}, each with a rolled d20 initiative. I don't know their HP: tell me, or ask me to make a statblock for them.` };
  }
  return null;
}

/** "Goblin 3" -> the combatant it names, if exactly one does. */
export function matchCombatant<T extends { id: string; name: string }>(list: T[], name: string): T | null {
  const n = name.trim().toLowerCase().replace(/^the\s+/, '');
  if (!n) return null;
  const exact = list.filter((c) => c.name.toLowerCase() === n);
  if (exact.length === 1) return exact[0];
  const starts = list.filter((c) => c.name.toLowerCase().startsWith(n));
  if (starts.length === 1) return starts[0];
  const has = list.filter((c) => c.name.toLowerCase().includes(n));
  return has.length === 1 ? has[0] : null;
}
