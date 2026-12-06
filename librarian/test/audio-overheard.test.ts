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

// ---- the splicer ----
import { clockLags, mergeGroup, splice, speakerTurns } from '../src/features/audio/merge.ts';

/** A voice's loudness at one mic over [s, e): syllables of `syl` ms, `k` loud; frames from `at` (other frames 0.01). */
function room(len: number, talk: { s: number; e: number; k: number; syl?: number }[]): number[] {
  return Array.from({ length: len / 100 }, (_, i) => {
    const t = i * 100;
    let v = 0.01;
    for (const x of talk) if (t >= x.s && t < x.e) v += x.k * (Math.floor(t / (x.syl ?? 300)) % 2 ? 0.9 : 0.3);
    return v;
  });
}

test('Splice_ATableMicHearingEveryoneIsNotASecondSpeaker', () => {
  // Jess talks 0-3 s, the GM 3.5-6.5 s; the GM's table mic hears Jess at 70% of her own mic.
  const jess = new LevelTrack(), gm = new LevelTrack();
  jess.add(0, room(7000, [{ s: 0, e: 3000, k: 0.9 }, { s: 3500, e: 6500, k: 0.25 }]));
  gm.add(0, room(7000, [{ s: 0, e: 3000, k: 0.63 }, { s: 3500, e: 6500, k: 0.9, syl: 250 }]));
  const turns = speakerTurns(new Map([['jess', jess], ['gm', gm]]), 0, 7000);
  assert.deepEqual(turns.map((t) => t.mic), ['jess', 'gm'], JSON.stringify(turns));
});

test('Splice_EveryMicVotesOnOneLineForEachThingSaid', () => {
  const jess = new LevelTrack(), gm = new LevelTrack(), tom = new LevelTrack();
  jess.add(0, room(4000, [{ s: 0, e: 3000, k: 0.9 }]));
  gm.add(0, room(4000, [{ s: 0, e: 3000, k: 0.5 }]));
  tom.add(0, room(4000, [{ s: 0, e: 3000, k: 0.4 }]));
  const raw = new Map([
    ['jess', say('I cast fireball at the three coldest by the altar', 100, 2900)],
    ['gm', say('I cast fireball at the three cultists by the altar', 150, 2900)],
    ['tom', say('I cast fireball at three cultists by the alter', 200, 2950)],
  ]);
  const { groups } = splice(raw, new Map([['jess', jess], ['gm', gm], ['tom', tom]]), 0, 4000);
  assert.equal(groups.length, 1, 'one line, not three');
  const line = mergeGroup(groups[0]);
  assert.equal(line.text, 'I cast fireball at the three cultists by the altar', 'two mics outvote the speaker\'s own mic on a word');
  assert.deepEqual(line.mics, ['jess'], 'only the speaker\'s mic decides who may read it');
});

test('Splice_TwoPeopleAtOnceStayTwoLines', () => {
  const jess = new LevelTrack(), tom = new LevelTrack();
  jess.add(0, room(4000, [{ s: 0, e: 3000, k: 0.9, syl: 300 }, { s: 500, e: 3500, k: 0.3, syl: 170 }]));
  tom.add(0, room(4000, [{ s: 500, e: 3500, k: 0.9, syl: 170 }, { s: 0, e: 3000, k: 0.3, syl: 300 }]));
  const raw = new Map([['jess', say('I want to persuade the captain', 100, 2900)], ['tom', say('can I use my reaction to cast shield', 600, 3400)]]);
  const { groups } = splice(raw, new Map([['jess', jess], ['tom', tom]]), 0, 4000);
  assert.equal(groups.length, 2);
});

test('Splice_ClockLagsFoundAndLinedUp', () => {
  const a = new LevelTrack(), b = new LevelTrack();
  const f = room(20000, [{ s: 1000, e: 4000, k: 0.9 }, { s: 6000, e: 7000, k: 0.9 }, { s: 9000, e: 13000, k: 0.9, syl: 200 }, { s: 15000, e: 17000, k: 0.9, syl: 400 }]);
  a.add(0, f);
  b.add(300, f.map((v) => v * 0.4)); // the same room, 300 ms late
  assert.equal(clockLags(new Map([['a', a], ['b', b]]), 0, 20000).get('b'), 300);
});

import { joinPieces } from '../src/core/ai.ts';
test('Splice_WhisperCppTokenPiecesBecomeWords', () => {
  const w = (word: string, start: number, p = 0.9) => ({ word, start, end: start + 0.2, probability: p });
  const out = joinPieces([w(' The', 0), w(' s', 0.3), w('es', 0.4, 0.5), w('levine', 0.5), w(' still', 0.9), w(',', 1.0)]);
  assert.deepEqual(out.map((x) => x.word.trim()), ['The', 'seslevine', 'still', ',']);
  assert.equal(out[1].probability, 0.5);
  assert.deepEqual(joinPieces([w('The', 0), w('cat', 0.3)]).map((x) => x.word), ['The', 'cat'], 'OpenAI words are left alone');
});
