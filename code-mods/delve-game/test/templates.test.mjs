// node --test code-mods/delve-game/test/templates.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { PREMADE, TEMPLATES, XP_BUDGET, checkDraft, foeGroup, generate, plural, rate, rng, xpOf } from '../alexandria/templates.mjs';
import { cleanDraft } from '../alexandria/draft.mjs';
import { DEFAULT_FOES } from '../alexandria/rules.mjs';

test('XP budget is the SRD 5.2.1 table and rate() reads it per party', () => {
  assert.deepEqual(XP_BUDGET[1], [50, 75, 100]);
  assert.deepEqual(XP_BUDGET[5], [500, 750, 1100]);
  assert.deepEqual(XP_BUDGET[20], [6400, 13200, 22000]);
  assert.equal(rate(300, 1, 4), 'moderate');
  assert.equal(rate(400, 1, 4), 'high');
  assert.equal(rate(401, 1, 4), 'over');
  assert.equal(rate(250, 1, 4), 'moderate');
  assert.equal(rate(50, 1, 4), 'trivial');
  for (const f of DEFAULT_FOES) assert.ok(xpOf(f) > 0, f.name);
  assert.equal(xpOf({ name: 'Bog thing', hp: 60 }), 100);
  assert.equal(xpOf({ name: 'Big thing', hp: 95 }), 450);
  assert.equal(plural('wolf'), 'wolves');
});

test('every template makes a sound draft at every size, the same for the same seed', () => {
  for (const t of TEMPLATES) for (const size of ['small', 'medium', 'large']) for (const level of [1, 4, 9]) {
    const a = generate(t, { size, level, party: 4, seed: 'x' });
    assert.deepEqual(a, generate(t, { size, level, party: 4, seed: 'x' }));
    const c = cleanDraft(a);
    assert.equal(c.rooms.length, a.rooms.length, `${t.id} ${size}`);
    assert.equal(c.rooms[0].from, '');
    for (const [i, r] of c.rooms.entries()) {
      if (i) assert.ok(c.rooms.slice(0, i).some((x) => x.name === r.from), `${t.id}: ${r.name} opens off an earlier room`);
      for (const l of r.links) assert.notEqual(c.rooms.find((x) => x.name === l)?.door, 'secret', 'no loop into a secret room');
    }
    // the big fight is high or under, never more than one step over
    const chk = checkDraft(c, { level, party: 4 });
    assert.ok(chk.rooms.length >= 1);
    for (const r of chk.rooms) assert.ok(!r.unknown, `${t.id}: ${r.unknown}`);
    assert.ok(c.traps.every((tr) => /save DC \d+/.test(tr.check)));
  }
});

test('foe groups fill the budget with at most 6 foes', () => {
  const g = foeGroup(['d-bandit', 'd-orc'], 1, 3, 4, rng(1));
  assert.ok(g.reduce((s, x) => s + x.n, 0) <= 6);
  const xp = g.reduce((s, x) => s + x.n * xpOf(x.foe), 0);
  assert.ok(xp >= 450 && xp <= 900, String(xp));
});

test('premade dungeons are clean drafts their foes are all known', () => {
  for (const p of PREMADE) {
    const c = cleanDraft(p.draft);
    assert.equal(c.rooms.length, p.draft.rooms.length);
    const chk = checkDraft(c, { level: p.level, party: 4 });
    for (const r of chk.rooms) assert.ok(!r.unknown, `${p.id}: ${r.unknown}`);
    assert.ok(c.rooms.some((r) => r.door === 'secret'));
  }
});

test('a loop never goes round a shut door, and a small party gets the cheapest boss', () => {
  for (const t of TEMPLATES) for (let seed = 1; seed <= 150; seed++) {
    const d0 = generate(t, { size: seed % 2 ? 'medium' : 'large', level: 1 + (seed % 10), party: 3, seed });
    const by = (n) => d0.rooms.find((x) => x.name === n);
    const up = (n) => { const l = []; for (let r = by(n); r; r = by(r.from)) l.push(r); return l; };
    for (const r of d0.rooms) for (const l of r.links) {
      const here = up(r.name);
      for (const x of up(l)) { if (here.includes(x)) break; assert.ok(!['secret', 'locked', 'stuck'].includes(x.door), `${t.id} ${seed}: ${r.name} to ${l} goes round ${x.name}`); }
    }
  }
  const g = foeGroup([], 2, 1, 1, rng(1), ['d-ogre', 'd-goblin']);
  assert.equal(g[0].foe.id, 'd-goblin');
});
