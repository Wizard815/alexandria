// The packed vector scan finds the same best chunk per page as a plain loop.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalize, packRows, scanBest, type VectorRow } from '../src/features/search/vectorstore.ts';

test('TestVectorScan_PackedScanMatchesAPlainLoop', () => {
  let seed = 3; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648 - 0.5;
  const rows: VectorRow[] = [];
  for (let p = 0; p < 40; p++) for (let i = 0; i < 5; i++) rows.push({ page: `pg${p}`, idx: i, text: `p${p}c${i}`, v: normalize(Array.from({ length: 30 }, rnd)) });
  rows.push({ page: 'odd', idx: 0, text: 'other model', v: normalize([1, 0, 0]) }); // another length: skipped
  const qv = normalize(Array.from({ length: 30 }, rnd));
  const plain = new Map<string, { sim: number; text: string }>();
  for (const r of rows) {
    if (r.v.length !== qv.length) continue;
    let dot = 0; for (let i = 0; i < qv.length; i++) dot += qv[i] * r.v[i];
    if (dot < 0.1) continue;
    const prev = plain.get(r.page);
    if (!prev || dot > prev.sim) plain.set(r.page, { sim: dot, text: r.text });
  }
  const pk = packRows(rows, qv.length);
  assert.equal(packRows(rows, qv.length), pk, 'packed once per rows array');
  const got = scanBest(pk, qv, 0.1);
  assert.equal(got.length, plain.size);
  for (const h of got) { assert.equal(h.text, plain.get(h.page)!.text); assert.ok(Math.abs(h.sim - plain.get(h.page)!.sim) < 1e-5); }
  assert.ok(scanBest(pk, qv, 0.1, (p) => p === 'pg1').every((h) => h.page === 'pg1'), 'a filter keeps only allowed pages');
});

test('TestVectorScan_TheWorkerScanMatchesTheInlineScanAndRowsShareOneBuffer', async () => {
  const { scanBestAsync } = await import('../src/features/search/vectorstore.ts');
  let seed = 9; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648 - 0.5;
  const rows: VectorRow[] = [];
  for (let p = 0; p < 60; p++) for (let i = 0; i < 4; i++) rows.push({ page: `pg${p}`, idx: i, text: `p${p}c${i}`, v: normalize(Array.from({ length: 32 }, rnd)) });
  const pk = packRows(rows, 32);
  assert.equal(rows[5].v.buffer, pk.mat.buffer, "a row's vector is a view into the packed buffer (held once)");
  const qv = normalize(Array.from({ length: 32 }, rnd));
  const inline = scanBest(pk, qv, 0);
  const viaWorker = await scanBestAsync(pk, qv, 0, undefined, 0);
  assert.equal(viaWorker.length, inline.length);
  for (let i = 0; i < inline.length; i++) { assert.equal(viaWorker[i].page, inline[i].page); assert.equal(viaWorker[i].text, inline[i].text); }
});
