import test from "node:test";
import assert from "node:assert/strict";
import { blindRound, gainSteps, variationControls, variationGrid } from "../variations.mjs";

const velocity = { key: "velocity", min: 0, max: 2 };
const pace = { key: "pace", min: 0.4, max: 1.8 };

test("four alternatives span the full slider with an additional original in the center", () => {
  const { columns, rows, cells } = variationGrid(4, velocity);
  assert.deepEqual(columns, [0, 0.5, 1, 1.5, 2]);
  assert.deepEqual(rows, [1]);
  assert.equal(cells.length, 5);
  assert.equal(cells[2].original, true);
});

test("microtiming spans 0–5× on either axis and cells retain the score clock", () => {
  const timing = { key: "microtiming", min: 0, max: 5 };
  assert.deepEqual(variationGrid(4, timing).columns, [0, .5, 1, 3, 5]);
  assert.deepEqual(variationGrid(4, velocity, timing).rows, [5, 3, 1, .5, 0]);
  assert.throws(() => variationGrid(4, { ...timing, max: 5.01 }), RangeError);
  assert.throws(() => variationGrid(4, { ...velocity, max: 5 }), RangeError);
  const curve = { enabled: true, points: [[0, 0], [1, 5]] };
  const controls = { microtiming: { reference: "bars", gain: 0, curve } };
  assert.deepEqual(variationControls(controls, { microtiming: 5 }).microtiming,
    { reference: "bars", gain: 5, curve: { ...curve, enabled: false } });
  assert.equal(curve.enabled, true);
});

test("two dimensions form the Cartesian product, increasing right and up", () => {
  const { rows, cells } = variationGrid(4, velocity, pace);
  assert.deepEqual(rows, [1.8, 1.4, 1, 0.7, 0.4]);
  assert.equal(cells.length, 25);
  assert.equal(new Set(cells.map(cell => JSON.stringify(cell.values))).size, 25);
  assert.deepEqual(cells.filter(cell => cell.original), [cells[12]]);
  assert.deepEqual(cells[12].values, { velocity: 1, pace: 1 });
  assert.deepEqual(cells[4].values, { velocity: 2, pace: 1.8 });
  assert.deepEqual(cells[20].values, { velocity: 0, pace: 0.4 });
});

test("custom and one-sided ranges keep the reference and unique 0.01× steps", () => {
  assert.deepEqual(gainSteps(4, 0, 1), [0, 0.25, 1, 0.5, 0.75]);
  assert.deepEqual(gainSteps(4, 1, 2), [1.25, 1.5, 1, 1.75, 2]);
  for (const [min, max] of [[0, 2], [.4, .9], [1.02, 1.8], [.98, 1.45]]) {
    for (let count = 1; count <= 24; count++) {
      const steps = gainSteps(count, min, max);
      assert.equal(new Set(steps).size, count + 1);
      assert.equal(steps[Math.floor(count / 2)], 1);
      const samples = steps.filter(x => x !== 1);
      assert.ok(samples.every(x => x >= min && x <= max));
      assert.deepEqual(samples, [...samples].sort((a, b) => a - b));
    }
  }
});

test("rejects duplicate measurements, impossible ranges and invalid counts", () => {
  assert.throws(() => variationGrid(4, velocity, velocity), RangeError);
  for (const count of [NaN, 0, -1, 3.5, 25]) assert.throws(() => variationGrid(count, velocity), RangeError);
  for (const [min, max] of [[0, 0], [1.4, 1.2], [0, 2.1], [.99, 1.01], [NaN, 2]]) {
    assert.throws(() => gainSteps(4, min, max), RangeError);
  }
});

test("applying a cell preserves the axes and neutralizes all other gains without mutating the take", () => {
  const controls = { velocity: { axis: 78, gain: 2 }, pace: { axis: 120, gain: 0 }, density: { axis: null, gain: 0.7 } };
  const cell = variationControls(controls, { velocity: 0.5, density: 1.4 });
  assert.deepEqual(cell, { velocity: { axis: 78, gain: 0.5 }, pace: { axis: 120, gain: 1 }, density: { axis: null, gain: 1.4 } });
  assert.equal(controls.pace.gain, 0);
});

const original = { original: true };
const pool = variationGrid(4, velocity, pace).cells.filter(cell => !cell.original);

test("blind samples use only eligible variations without replacement or grid mutation", () => {
  const eligible = pool.slice(3, 10);
  const previous = eligible.slice();
  const round = blindRound(eligible, original, 4, "exclude", () => 0);
  assert.deepEqual(round.map(s => s.letter), ["A", "B", "C", "D"]);
  assert.equal(new Set(round.map(s => s.cell)).size, 4);
  assert.ok(round.every(s => eligible.includes(s.cell)));
  assert.notDeepEqual(round.map(s => s.cell), eligible.slice(0, 4));
  assert.deepEqual(eligible, previous);
});

test("the original occupies exactly one random slot when required", () => {
  for (const position of [0, 1, 2, 3]) {
    const round = blindRound(pool.slice(0, 3), original, 4, "include", () => (position + 0.5) / 4);
    assert.equal(round.length, 4);
    assert.equal(round[position].cell, original);
    assert.equal(round.filter(s => s.cell.original).length, 1);
  }
});

test("random makes one independent 50/50 choice, keeping the count constant", () => {
  for (const coin of [0.499, 0.5]) {
    const round = blindRound(pool, original, 4, "random", () => coin);
    assert.equal(round.length, 4);
    assert.equal(round.some(s => s.cell.original), coin < 0.5);
  }
});

test("invalid sizes cannot force a random inclusion and large rounds keep unique letter labels", () => {
  assert.throws(() => blindRound(pool, original, 25, "random"), RangeError);
  assert.throws(() => blindRound(pool, original, 25, "exclude"), RangeError);
  assert.throws(() => blindRound(pool, original, 0, "include"), RangeError);
  assert.throws(() => blindRound(pool, original, 3.5, "random"), RangeError);
  const all = variationGrid(24, velocity, pace).cells.filter(c => !c.original);
  const labels = blindRound(all, original, 625, "include").map(s => s.letter);
  assert.deepEqual(labels.slice(24, 28), ["Y", "Z", "AA", "AB"]);
  assert.equal(new Set(labels).size, 625);
});
