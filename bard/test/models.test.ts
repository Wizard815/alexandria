// Bard's request checks (no model is loaded here).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveModel, splitClips, SAMPLE_RATE, MODELS } from '../src/models.ts';

const pcm = (seconds: number, clips = 1) => new Uint8Array(new Float32Array(Math.round(seconds * SAMPLE_RATE) * clips).fill(0.1).buffer);

test('TestBard_ResolveModel', () => {
  assert.equal(resolveModel('music-speech'), MODELS['music-speech']);
  assert.equal(resolveModel('xenova/larger_clap_general'), 'Xenova/larger_clap_general');
  assert.equal(resolveModel('someone/else'), null);
  assert.equal(resolveModel(''), null);
});

test('TestBard_SplitClips', () => {
  const three = splitClips(pcm(10, 3), 3);
  assert.equal(three.length, 3);
  assert.equal(three[0].length, 10 * SAMPLE_RATE);
  // A buffer that starts at an odd offset still reads.
  const raw = pcm(1);
  const odd = new Uint8Array(raw.length + 1);
  odd.set(raw, 1);
  assert.equal(splitClips(odd.subarray(1), 1)[0][0], new Float32Array([0.1])[0]);
});

test('TestBard_SplitClipsRefusesBadAudio', () => {
  assert.throws(() => splitClips(new Uint8Array(7), 1), /multiple of 4/);
  assert.throws(() => splitClips(new Uint8Array(new Float32Array(SAMPLE_RATE * 3 + 1).buffer), 3), /same length/);
  assert.throws(() => splitClips(pcm(0.2), 1), /half a second/);
  assert.throws(() => splitClips(pcm(31), 1), /at most 30/);
  assert.throws(() => splitClips(pcm(1), 9), /clips must be/);
  const nan = new Float32Array(SAMPLE_RATE).fill(0); nan[5] = NaN;
  assert.throws(() => splitClips(new Uint8Array(nan.buffer), 1), /not a number/);
});
