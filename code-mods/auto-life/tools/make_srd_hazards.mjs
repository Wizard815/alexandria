// Builds alexandria/data/srd-hazards.json: the travel hazards the 5e layer can name on a road leg, each one a short
// summary in the kit's own words of a rule that is in Alexandria's built-in SRD modules, with the Compendium id of the
// full card. No rules text is copied.
//
//   node tools/make_srd_hazards.mjs <alexandria>/librarian/src/features/modules/data
//
// The sources are srd-2014.json (SRD 5.1) and srd-2024.json (SRD 5.2.1), both CC BY 4.0. Every hazard below names the
// words its source card must hold (the numbers the summary repeats); if a card is missing or says otherwise, this stops
// and writes nothing, so a summary can never drift from the SRD or be made up. Topics that are not in either file
// (extreme cold, strong wind...) are checked to be absent and listed as such: the Game Master rules those.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
if (!dir) { console.error('usage: node tools/make_srd_hazards.mjs <path to the folder holding srd-2014.json and srd-2024.json>'); process.exit(2); }
const load = (f) => JSON.parse(readFileSync(join(dir, f), 'utf8'));
const FILES = { '5.1': 'srd-2014.json', '5.2.1': 'srd-2024.json' };
const MODS = Object.fromEntries(Object.entries(FILES).map(([srd, f]) => [srd, load(f)]));
if (MODS['5.1'].version !== '5.1' || MODS['5.1'].license !== 'CC-BY-4.0') { console.error('srd-2014.json is not the SRD 5.1 module'); process.exit(1); }
if (MODS['5.2.1'].version !== '5.2.1' || MODS['5.2.1'].license !== 'CC-BY-4.0') { console.error('srd-2024.json is not the SRD 5.2.1 module'); process.exit(1); }
const RULES = JSON.parse(readFileSync(new URL('../alexandria/data/srd5e-rules.json', import.meta.url), 'utf8'));

// [srd, Compendium id, words the card must hold]
const HAZARDS = [
  { id: 'falling', name: 'Falling',
    refs: [['5.1', 'rule-falling', [/1d6 bludgeoning damage for every 10 feet/i, /20d6/, /prone/i]],
           ['5.2.1', 'rule-falling', [/1d6 Bludgeoning damage for every 10 feet/i, /20d6/, /Prone/]]],
    damage: '1d6 bludgeoning per 10 ft fallen, at most 20d6', save: null,
    summary: 'A fall deals 1d6 bludgeoning per 10 feet (at most 20d6); the faller lands prone unless it took no damage.' },
  { id: 'difficult-terrain', name: 'Difficult terrain',
    refs: [['5.1', 'rule-difficult-terrain', [/costs 1 extra foot/, /undergrowth/, /rubble/, /snow/, /shallow bogs/]]],
    damage: null, save: null,
    summary: 'Each foot of movement costs 1 extra foot. The SRD lists undergrowth, rubble, snow and shallow bogs among its examples.' },
  { id: 'climbing', name: 'Climbing',
    refs: [['5.1', 'rule-special-types-of-movement', [/climbing or swimming, each foot of movement costs 1 extra foot \(2 extra feet in difficult terrain\)/, /slippery vertical surface/, /Strength \(Athletics\) check/]]],
    damage: null, save: { check: 'Strength (Athletics)', dc: null, when: "slippery or few handholds, at the Game Master's option" },
    summary: "Without a climbing speed, each foot climbed costs 1 extra foot (2 in difficult terrain). A slippery face or one with few holds can call for a Strength (Athletics) check; the SRD sets no DC." },
  { id: 'swimming', name: 'Swimming and rough water',
    refs: [['5.1', 'rule-special-types-of-movement', [/climbing or swimming, each foot of movement costs 1 extra foot/, /rough water might require a successful Strength \(Athletics\) check/]]],
    damage: null, save: { check: 'Strength (Athletics)', dc: null, when: 'to gain distance in rough water' },
    summary: 'Without a swimming speed, each foot swum costs 1 extra foot (2 in difficult terrain). Making headway in rough water can call for a Strength (Athletics) check; the SRD sets no DC.' },
  { id: 'suffocating', name: 'Suffocating',
    refs: [['5.1', 'rule-suffocating', [/1 \+ its Constitution modifier \(minimum of 30 seconds\)/, /rounds equal to its Constitution modifier \(minimum of 1 round\)/, /0 hit points/]]],
    damage: null, save: null,
    summary: 'Breath holds for 1 + Con modifier minutes (at least 30 s). Out of air, a creature lasts Con modifier rounds (at least 1), then drops to 0 hit points and is dying.' },
  { id: 'obscured', name: 'Obscured areas',
    refs: [['5.1', 'rule-vision-and-light', [/lightly obscured/, /heavily obscured/, /moderate foliage/, /dense foliage/, /disadvantage on Wisdom \(Perception\) checks that rely on sight/, /blinded/, /darkness outdoors at night/]]],
    damage: null, save: null,
    summary: 'Lightly obscured (dim light, patchy fog, moderate foliage): disadvantage on sight-based Wisdom (Perception). Heavily obscured (darkness, opaque fog, dense foliage): effectively blinded. Night outdoors is darkness.' },
  { id: 'water', name: 'Water (thirst)',
    refs: [['5.1', 'rule-food-and-water', [/one gallon of water per day, or two gallons per day if the weather is hot/, /DC 15 Constitution saving throw/, /automatically suffers one level of exhaustion/, /takes two levels/]]],
    damage: null, save: { check: 'Constitution saving throw', dc: 15, when: 'drank only half the water needed that day' },
    summary: 'Needs 1 gallon of water a day, 2 if the weather is hot. On half that: DC 15 Constitution save or 1 exhaustion level at day end; on less: 1 level, no save. Already exhausted: 2 levels.' },
  { id: 'food', name: 'Food (hunger)',
    refs: [['5.1', 'rule-food-and-water', [/one pound of food per day/, /3 \+ his or her Constitution modifier \(minimum 1\)/, /one level of exhaustion/]]],
    damage: null, save: null,
    summary: 'Needs 1 lb of food a day (half rations count as half a day without). After 3 + Con modifier days without (at least 1), 1 exhaustion level each further day.' },
  { id: 'temperature', name: 'Freezing or scorching temperatures',
    refs: [['5.1', 'condition-exhaustion', [/long-term effects of freezing or scorching temperatures/]]],
    damage: null, save: null,
    summary: 'The SRD 5.1 names long exposure to freezing or scorching temperatures as a cause of exhaustion, but gives no DC or schedule: the Game Master sets them.' },
];

// What the hazards lead to: the same conditions, as each SRD words them.
const EFFECTS = [
  { id: 'exhaustion', name: 'Exhaustion',
    refs: [['5.1', 'condition-exhaustion', [/six levels/, /Speed halved/, /6 - Death/]], ['5.2.1', 'condition-exhaustion', [/2 times your Exhaustion level/, /5 times your Exhaustion level/, /die if your Exhaustion level is 6/]]],
    by: { '5.1': 'Six levels, each adding to the last: disadvantage on checks, speed halved, disadvantage on attacks and saves, HP max halved, speed 0, death. A long rest with food and drink removes 1.',
          '5.2.1': 'Each level takes 2 from every d20 test and 5 ft from speed; level 6 is death. A long rest removes 1 level.' } },
  { id: 'prone', name: 'Prone', refs: [['5.1', 'condition-prone', [/crawl/]], ['5.2.1', 'condition-prone', [/crawl/]]],
    by: { '5.1': 'Crawls or spends movement to stand; disadvantage on attacks; nearby attackers have advantage.', '5.2.1': 'Crawls or spends half its speed to stand; disadvantage on attacks; attackers within 5 ft have advantage.' } },
  { id: 'blinded', name: 'Blinded', refs: [['5.1', 'condition-blinded', [/can't see/]], ['5.2.1', 'condition-blinded', [/can't see/]]],
    by: { '5.1': 'Fails sight checks; attacks against it have advantage, its own disadvantage.', '5.2.1': 'Fails sight checks; attacks against it have advantage, its own disadvantage.' } },
];

// Environment topics that are NOT in the bundled SRD files. Checked, not assumed.
const ABSENT = ['extreme cold', 'extreme heat', 'strong wind', 'heavy precipitation', 'high altitude', 'frigid water', 'thin ice', 'slippery ice'];

const bad = [];
function cite(entry) {
  return entry.refs.map(([srd, id, need]) => {
    const card = MODS[srd].terms.find((t) => t.id === id);
    if (!card) { bad.push(`${entry.id}: no ${id} in SRD ${srd}`); return null; }
    for (const re of need) if (!re.test(card.text ?? '')) bad.push(`${entry.id}: SRD ${srd} ${id} does not say ${re}`);
    return { srd, id, term: card.term };
  }).filter(Boolean);
}
const hazards = HAZARDS.map((h) => {
  if (h.summary.length > 260) bad.push(`${h.id}: summary too long`);
  const refs = cite(h);
  return { id: h.id, name: h.name, srd: [...new Set(refs.map((r) => r.srd))], refs, save: h.save, damage: h.damage, summary: h.summary };
});
const effects = EFFECTS.map((e) => ({ id: e.id, name: e.name, refs: cite(e), by: e.by }));
// A topic counts as in the SRD only if a rule or condition card covers it. Gear that merely mentions it (a blanket's
// edge against extreme cold) is kept as gear, so the Game Master sees what helps; spells and monsters are left out.
const RULE_KINDS = new Set(['rule', 'condition', 'action']);
const not_in_srd = ABSENT.map((topic) => {
  const gear = [];
  for (const [srd, m] of Object.entries(MODS)) {
    for (const t of m.terms) {
      if (!(t.term + ' ' + (t.text ?? '')).toLowerCase().includes(topic)) continue;
      if (RULE_KINDS.has(t.kind) || t.term.toLowerCase().includes(topic)) bad.push(`"${topic}" has a rule in SRD ${srd} (${t.id}): add it as a hazard instead`);
      else if (t.kind === 'item' && (t.text ?? '').toLowerCase().includes(`against ${topic}`)) gear.push({ srd, id: t.id, term: t.term });
    }
  }
  return { topic, gear };
});
if (bad.length) { console.error(bad.join('\n')); process.exit(1); }

const out = {
  _read_me: 'Made by tools/make_srd_hazards.mjs from Alexandria\'s built-in SRD 5.1 and SRD 5.2.1 modules. Short summaries in the kit\'s own words, each checked against the card it cites (refs: the Compendium id); the full rule is that card. not_in_srd: environment topics neither file has; the Game Master rules those. Which hazard fits which land is the kit\'s default, in alexandria/hazards5e.mjs.',
  license: 'CC-BY-4.0',
  attribution: [...RULES.attribution],
  sources: Object.fromEntries(Object.entries(MODS).map(([srd, m]) => [srd, { file: FILES[srd], version: m.version, license: m.license }])),
  hazards, effects, not_in_srd,
};
writeFileSync(new URL('../alexandria/data/srd-hazards.json', import.meta.url), JSON.stringify(out, null, '\t') + '\n');
console.log(`${hazards.length} hazards, ${effects.length} effects, ${not_in_srd.length} topics not in the SRD files`);
