// Voices one mic only overheard (merge.ts dropOverheard) and the level frames devices send.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeLevels, dropOverheard, dropOverheardWords, encodeLevels, groupUtterances, LevelTrack, utterances, type Word } from '../src/features/audio/merge.ts';

const say = (text: string, s: number, e: number): Word[] => { const ws = text.split(' '); const step = (e - s) / ws.length; return ws.map((w, i) => ({ w, s: s + i * step, e: s + (i + 1) * step, c: 0.9, l: 0.5 })); };
/** A voice's loudness: on and off in 300 ms syllables, scaled by distance. */
const voice = (t: LevelTrack, s: number, e: number, k: number, phase = 0) => { const f: number[] = []; for (let x = s; x < e; x += 100) f.push(k * (Math.floor((x + phase) / 300) % 2 ? 0.9 : 0.25)); t.add(s, f); };

test('Overheard_LevelFramesRoundTrip', () => {
  const back = decodeLevels(encodeLevels([0, 0.01, 0.25, 1]));
  assert.equal(back.length, 4);
  for (const [a, b] of [[0, back[0]], [0.01, back[1]], [0.25, back[2]], [1, back[3]]]) assert.ok(Math.abs(a - b) < 0.02, `${a} ~ ${b}`);
});

test('Overheard_AQuietCopyOfAnotherMicsSpeakerGoes', () => {
  const gm = new LevelTrack(), p1 = new LevelTrack();
  voice(p1, 0, 4000, 1); voice(gm, 0, 4000, 0.12); // the player speaks; the GM's mic hears it faintly
  const utts = [...utterances('p1', say('Anselm draws his longsword and steps toward the goblin', 200, 3800)), ...utterances('gm', say('and sometimes as long as it is not the dog', 250, 3700))];
  const { kept, dropped } = dropOverheard(groupUtterances(utts), new Map([['gm', gm], ['p1', p1]]));
  assert.equal(dropped.length, 1);
  assert.equal(dropped[0].members[0].mic, 'gm');
  assert.equal(kept.length, 1);
});

test('Overheard_TwoPeopleTalkingAtOnceBothStay', () => {
  const gm = new LevelTrack(), p2 = new LevelTrack();
  // Each speaks into their own mic; their syllables rise and fall at different times.
  const f = (k: number, seed: number) => Array.from({ length: 40 }, (_, i) => k * (0.2 + 0.8 * Math.abs(Math.sin(i * seed))));
  gm.add(0, f(0.5, 0.7)); p2.add(0, f(1, 1.9));
  const utts = [...utterances('gm', say('Brother Ulric warned us about the Whispering Crypt', 100, 3900)), ...utterances('p2', say('Can I use my reaction to cast shield', 300, 3600))];
  const { kept } = dropOverheard(groupUtterances(utts), new Map([['gm', gm], ['p2', p2]]));
  assert.equal(kept.length, 2, 'a quieter speaker on their own mic is not an echo when the loudness does not follow');
});

test('Overheard_NoLevelFramesNothingDropped', () => {
  const utts = [...utterances('p1', say('Anselm draws his longsword', 0, 2000)), ...utterances('gm', say('and some drives as long', 0, 2000))];
  assert.equal(dropOverheard(groupUtterances(utts), new Map()).kept.length, 2);
});

test('Overheard_WordsInAMixedLineSplitOut', () => {
  const gm = new LevelTrack(), p1 = new LevelTrack();
  // 0-3 s the GM speaks (loud on the GM's mic, faint on the player's); 3-6 s the player speaks.
  voice(gm, 0, 3000, 1); voice(p1, 0, 3000, 0.1);
  voice(p1, 3000, 6000, 1, 150); voice(gm, 3000, 6000, 0.1, 150);
  const mixed = [...say('roll a dexterity saving throw', 0, 2800), ...say('I cast fireball at the cultists', 3200, 5800)];
  const { words, dropped } = dropOverheardWords(new Map([['p1', mixed]]), new Map([['gm', gm], ['p1', p1]]));
  assert.ok(dropped >= 3, `dropped ${dropped}`);
  const left = words.get('p1')!.map((w) => w.w).join(' ');
  assert.match(left, /fireball/);
  assert.doesNotMatch(left, /dexterity/);
});
