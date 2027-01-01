// Builds alexandria/data/srd51-services.json: what the SRD 5.1 says labour, food and lodging cost, names and prices only.
//
//   node tools/make_srd_services.mjs <alexandria>/librarian/src/features/modules/data/srd-2014.json
//
// The source is Alexandria's built-in SRD 5.1 module (CC BY 4.0); the file keeps its licence and the attribution of
// alexandria/data/srd5e-rules.json. Only what that module holds is taken. It has no Services table and no Food, Drink
// and Lodging table, so their rows (messenger, toll, ship's passage, coach cab, inn stays by lifestyle, meals) are left
// out. What it does have: the priced gear that is a day's keep (rations, animal feed, stabling) and the coin examples of
// its Equipment rule (a laborer's half day, a skilled artisan's day, a night in a poor inn). Each row names its source.
import { readFileSync, writeFileSync } from 'node:fs';

const src = process.argv[2];
if (!src) { console.error('usage: node tools/make_srd_services.mjs <path to srd-2014.json>'); process.exit(2); }
const doc = JSON.parse(readFileSync(src, 'utf8'));
if (doc.license !== 'CC-BY-4.0' || !/SRD 5\.1/.test(doc.attribution)) { console.error('not the SRD 5.1 module'); process.exit(1); }
const rules = JSON.parse(readFileSync(new URL('../alexandria/data/srd5e-rules.json', import.meta.url), 'utf8'));

const TO_GP = { cp: 0.01, sp: 0.1, ep: 0.5, gp: 1, pp: 10 };
const COIN = { copper: 'cp', silver: 'sp', electrum: 'ep', gold: 'gp', platinum: 'pp' };
const gp = (q, unit) => Math.round(q * TO_GP[unit] * 100) / 100;
const term = (id) => doc.terms.find((t) => t.id === id);

// Priced gear that is a day's keep: the module's own cost.
const item = (id, kind, unit) => {
  const t = term(id);
  if (!t?.data?.cost || TO_GP[t.data.cost.unit] === undefined) throw new Error(`no priced ${id} in the module`);
  return { id, name: t.term, kind, unit, gp: gp(t.data.cost.quantity, t.data.cost.unit), source: `SRD 5.1 equipment: ${t.data.category}` };
};

// A coin example in a rule's text: the phrase must be there, and its coin ("one gold piece", "a silver piece") is the price.
const prose = (id, ruleId, pattern, name, kind, unit) => {
  const text = term(ruleId)?.text ?? '';
  const m = text.match(pattern);
  if (!m) throw new Error(`the phrase for ${id} is not in ${ruleId}`);
  const coin = COIN[m.groups.coin];
  const q = { one: 1, a: 1, 'a single': 1 }[m.groups.count.toLowerCase()];
  if (!coin || !q) throw new Error(`no coin in the phrase for ${id}`);
  return { id, name, kind, unit, gp: gp(q, coin), source: `SRD 5.1 rule: ${term(ruleId).term} (${ruleId})` };
};

const services = [
  prose('hire-untrained', 'rule-equipment', /(?<count>A|One) (?<coin>gold|silver|copper) piece buys a laborer's work for half a day/,
    "Laborer's work (untrained hireling)", 'untrained', 'half a day'),
  prose('hire-skilled', 'rule-equipment', /skilled \(but not exceptional\) artisan can earn (?<count>one|a) (?<coin>gold|silver|copper) piece a day/,
    "Skilled artisan's day (skilled hireling)", 'skilled', 'per day'),
];
const food_lodging = [
  prose('lodging-poor-inn', 'rule-equipment', /(?<count>A|One) (?<coin>gold|silver|copper) piece buys [^.]*a night's rest in a poor inn/,
    "Night's rest in a poor inn", 'lodging', 'per night'),
  item('item-rations-1-day', 'food', 'per day'),
  item('item-animal-feed-1-day', 'feed', 'per day'),
  item('item-stabling-1-day', 'stabling', 'per day'),
];

const out = {
  _read_me: 'Made by tools/make_srd_services.mjs from Alexandria\'s built-in SRD 5.1 module. Names and prices only. The module has no Services or Food, Drink and Lodging table, so only what it holds is here: priced gear that is a day\'s keep and the coin examples of its Equipment rule. A town\'s factor on these is the kit\'s estimate (alexandria/services5e.mjs).',
  source: doc.name, version: doc.version, license: doc.license, attribution: rules.attribution,
  missing: ['messenger', 'road or gate toll', "ship's passage", 'coach cab', 'inn stays by lifestyle', 'meals and drink'],
  services, food_lodging,
};
writeFileSync(new URL('../alexandria/data/srd51-services.json', import.meta.url), JSON.stringify(out, null, '\t') + '\n');
console.log(`${services.length} services, ${food_lodging.length} food and lodging rows`);
