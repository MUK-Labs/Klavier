import test from "node:test";
import assert from "node:assert/strict";
import { depthAt, downPercent, scorePedal } from "../pedals.mjs";
import { takeCsv, takeSummary, profile } from "../take-data.mjs";
import { timeWindow } from "../zoom.mjs";

test("pedal depth and down time use actual changes, clipping held pedals at both view edges", () => {
  const changes = [{t: 50, value: 64}, {t: 100, value: 80}, {t: 100, value: 63}, {t: 110, value: 122}];
  assert.equal(depthAt([], 0), null);
  assert.equal(depthAt(changes, 49), 0);
  assert.equal(depthAt(changes, 100), 63);
  assert.equal(downPercent(changes, 60, 160), 90);
  assert.equal(downPercent(changes, 60, 85), 100);
  assert.equal(downPercent(changes, 100, 110), 0);
  assert.equal(downPercent([], 0, 50), null);
});

test("two takes with different tempi place a brief release at the same score position", () => {
  const notes = [0, 0, 1, 2, 3].map((q, index) => ({ q, index }));
  for (const beat of [400, 700]) {
    const take = takeSummary("Test", {
      pedals: { pedal: [{t: 0, value: 127}, {t: 100 + beat / 2, value: 0}, {t: 100 + beat * .75, value: 64}] },
      points: [90, 110, 100 + beat, null, 100 + 3 * beat].flatMap((onset, score) => onset == null ? [] : [{score, onset}]),
    }, 5);
    assert.deepEqual(scorePedal(notes, take, "pedal"),
      [[[0, 127], [.5, 0], [.75, 64], [1, 64]], [[3, 64]]]);
    assert.deepEqual(scorePedal(notes, take, "soft_pedal"), []);
  }
});

test("pedal columns preserve real zeros and omit absent readings and unmatched notes", () => {
  const notes = [{ index: 0, bar: 0 }, { index: 1, bar: 0 }];
  const take = takeSummary("Take", { strikes: 1, points: [{ score: 0, strike: 0, pedal: 0, soft_pedal: 72 }] }, 2);
  assert.deepEqual(profile(notes, [take], "pedal").map(r => r.mean), [0, null]);
  const lines = takeCsv({ name: "Study", bars: [{number: "1"}] }, notes, [take]).split("\r\n");
  assert.ok(lines[1].endsWith(",0,72,"));
  assert.ok(lines[2].endsWith(",,,"));
});

test("horizontal zoom preserves the anchor and keeps both ends inside a performance", () => {
  assert.deepEqual(timeWindow(10000, 2000, 3500, .25), {start: 3000, end: 5000, span: 2000});
  assert.deepEqual(timeWindow(10000, 100, 0), {start: 0, end: 500, span: 500});
  assert.deepEqual(timeWindow(10000, 2500, 9999), {start: 7500, end: 10000, span: 2500});
  assert.deepEqual(timeWindow(10000, 16000, 9800), {start: 0, end: 10000, span: 10000});
});
