import assert from "node:assert/strict";
import test from "node:test";
import { alignScore, projectScore } from "../alignment.mjs";

const written = keys => keys.flatMap((pitches, q) =>
  [pitches].flat().map(pitch => ({ q, pitch, bar: Math.floor(q / 4) })));
const take = (keys, times) => keys.map((pitch, i) => ({ pitch, onset: times?.[i] ?? 500 * i }));
const identity = n => Array.from({ length: n }, (_, i) => [i, i]);

test("rubato, delayed start, short intervals and a pause keep every strike", () => {
  const keys = [60, 62, 64, 65, 64, 65, 64, 60];
  const played = take(keys, [2000, 2450, 2840, 2900, 2940, 3010, 3600, 8200]);
  const copy = structuredClone(played);
  assert.deepEqual(alignScore(written(keys), played), identity(keys.length));
  assert.deepEqual(played, copy);
});

test("rolls can reverse and include a wrong key without shifting the next attack", () => {
  const notes = written([[60, 64, 67], 69, [60, 65]]);
  const played = take([67, 63, 64, 60, 69, 65, 60], [5, 35, 83, 132, 294, 745, 782]);
  assert.deepEqual(alignScore(notes, played), [[0, 3], [1, 2], [2, 0], [3, 4], [4, 6], [5, 5]]);
});

test("insertions, omissions and substitutions leave unmatched notes on both sides", () => {
  const writtenKeys = written([60, 62, 64, 65, 67, 69, 71, 72]);
  const played = take([59, 60, 62, 63, 64, 67, 68, 71, 72]);
  assert.deepEqual(alignScore(writtenKeys, played), [[0, 1], [1, 2], [2, 4], [4, 5], [6, 7], [7, 8]]);
});

test("an excerpt can start mid-score and the bar range resolves repeated passages", () => {
  const score = written([60, 61, 62, 63, 64, 65, 66, 67, 64, 65, 66, 67, 68]);
  assert.deepEqual(alignScore(score, take([62, 63, 64])), [[2, 0], [3, 1], [4, 2]]);
  assert.deepEqual(alignScore(score, take([64, 65, 66]), 2, 2), [[8, 0], [9, 1], [10, 2]]);
  assert.throws(() => alignScore(score, take([64]), 4, 5), /No score notes/);
});

test("no common pitches, no strikes and single-note scores", () => {
  assert.deepEqual(alignScore(written([60]), take([61, 65])), []);
  assert.deepEqual(alignScore(written([60]), []), []);
  assert.deepEqual(alignScore(written([60]), take([60])), [[0, 0]]);
});

test("a written unison cannot claim a single played key twice", () => {
  const score = written([[60, 60, 65], 67]);
  assert.deepEqual(alignScore(score, take([60, 65, 67], [0, 50, 500])), [[0, 0], [2, 1], [3, 2]]);
  assert.deepEqual(alignScore(score, take([60, 65, 60, 67], [0, 50, 80, 500])),
    [[0, 0], [1, 2], [2, 1], [3, 3]]);
});

test("bar positions follow chord centres and interpolate only between anchors", () => {
  const score = { notes: written([[60, 64], 62, 65, 67, 69]),
    bars: [-2, 0, 2, 4, 6].map((q, i) => ({ number: String(i), q })) };
  const keys = [64, 60, 61, 69];
  const played = take(keys, [100, 140, 540, 2120]);
  const pairs = alignScore(score.notes, played);
  const a = projectScore(score, pairs, played);
  assert.deepEqual(a.bars.map(b => b.t), [120, 1120, 2120]);
  assert.equal(a.byStrike[0].pitch, 64);
  assert.equal(a.byStrike[2], undefined);
  assert.deepEqual(a.missing, [{ t: 620, pitch: 62 }, { t: 1120, pitch: 65 }, { t: 1620, pitch: 67 }]);
  const b = projectScore(score, pairs, take(keys, [100, 140, 860, 3120]));
  assert.deepEqual(b.bars.map(b => b.t), [120, 1620, 3120]);
  assert.deepEqual(b.byStrike, a.byStrike);
});
