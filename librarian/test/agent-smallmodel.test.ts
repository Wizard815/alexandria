// What code works out for small models: travel times summed from the pages, and names an answer made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { route, travelContext, travelLegs } from '../src/features/agent/travelfacts.ts';
import { namesIn, unseenNames } from '../src/features/agent/grounding.ts';

const PAGES = [
  { title: 'Saltmarsh', aliases: [], body: '# Saltmarsh\nThe [[Greywater Ferry]] crosses twice a day. The river road runs upriver to [[Kelpford]], two days by cart. The cliff road runs east to [[Fort Brindle]], about six hours on foot.\nVelmira lands her shipment in two days.' },
  { title: 'Kelpford', aliases: [], body: '# Kelpford\nA village two days by cart upriver from [[Saltmarsh]]. [[Ashgrove]] lies one day\'s ride north of Kelpford.' },
  { title: 'Ashgrove', aliases: ['the Ashwood village'], body: '# Ashgrove\nA village one day north of [[Kelpford]].' },
  { title: 'Greywater Ferry', aliases: [], body: '# Greywater Ferry' },
  { title: 'Fort Brindle', aliases: [], body: '' },
  { title: 'The Dark Lighthouse', aliases: ['the lighthouse'], body: '' },
];

test('TravelFacts: legs come from travel sentences only, and routes add up', () => {
  const legs = travelLegs(PAGES);
  assert.deepEqual(legs.map((l) => `${l.a}-${l.b} ${l.days}`), ['Saltmarsh-Kelpford 2', 'Saltmarsh-Fort Brindle 0.75', 'Kelpford-Saltmarsh 2', 'Kelpford-Ashgrove 1', 'Ashgrove-Kelpford 1'], '"twice a day" and a shipment are not legs');
  assert.equal(route(legs, 'Saltmarsh', 'Ashgrove')?.days, 3);
  assert.equal(route(legs, 'Ashgrove', 'Fort Brindle')?.days, 3.75);
  assert.equal(route(legs, 'Saltmarsh', 'The Dark Lighthouse'), null);
});

test('TravelFacts: the context sums the trip, the round trip and checks it against a deadline', () => {
  const t = travelContext(PAGES, 'Can the party ride to Ashgrove and be back at the lighthouse before the shipment lands?', { partyAt: 'Saltmarsh', events: [{ title: "Velmira's shipment lands", daysAway: 2 }] });
  assert.match(t, /Saltmarsh \(where the party is now\) to Ashgrove: 3 days in all \(Saltmarsh - Kelpford: 2 days \[Saltmarsh\]; Kelpford - Ashgrove: 1 day \[Kelpford\]\); there and back 6 days/);
  assert.match(t, /"Velmira's shipment lands" is in 2 days; the trip there and back takes 6 days, so they would NOT make it: 4 days too late/);
  assert.match(travelContext(PAGES, 'How long from Saltmarsh to Ashgrove?'), /Saltmarsh to Ashgrove: 3 days in all/);
  assert.equal(travelContext(PAGES, 'Who runs Ashgrove?'), '', 'not a travel question');
  assert.equal(travelContext(PAGES, 'How long to the lighthouse?'), '', 'no stated legs, no made-up time');
});

test('Grounding: names an answer made up are found, names it was given are not', () => {
  assert.deepEqual(namesIn('Velmira\'s ship is called "The Black Serpent".'), ['Black Serpent']);
  assert.deepEqual(namesIn('The high priestess is [Alondra Wyn](People/Alondra Wyn.md).'), ['Alondra Wyn']);
  assert.deepEqual(unseenNames('Captain Brask commands the *Sea Dog*. Ilsa Marrow commands the Wavecutter.', 'Captain Brask, honest. Captain Ilsa Marrow commands the Wavecutter.'), ['Sea Dog']);
  assert.deepEqual(unseenNames('It is not recorded. However, Bessa Thorn might know.', 'Bessa Thorn keeps the inn.'), []);
});
