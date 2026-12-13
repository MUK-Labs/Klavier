import test from "node:test";
import assert from "node:assert/strict";
import { anchorPassage, passageRange } from "../passage.mjs";

function take(onsets, duration_ms) {
  return { notes: onsets.map(onset => ({ onset })), summary: { duration_ms } };
}

test("the handles follow the selected strike identities through contraction, expansion and bypass", () => {
  const original = take([0, 500, 1000, 1500, 2000], 2400);
  const expanded = take([0, 500, 1700, 2900, 3400], 3800);
  const contracted = take([0, 500, 800, 1100, 1600], 2000);
  const range = { startMs: 400, endMs: 1800 };
  const anchors = anchorPassage(range, original.notes, 2400);
  assert.deepEqual(anchors, { firstNote: 1, endNote: 4, startFraction: 0.8, endFraction: 0.6 });
  assert.deepEqual(passageRange(anchors, expanded), { startMs: 400, endMs: 3200 });
  assert.deepEqual(passageRange(anchors, contracted), { startMs: 400, endMs: 1400 });
  assert.deepEqual(passageRange(anchors, original), range);
  assert.deepEqual(anchorPassage(passageRange(anchors, expanded), expanded.notes, 3800), anchors);
});

test("simultaneous notes and a final release follow their boundaries", () => {
  const source = take([0, 0, 800, 800], 1500);
  const anchors = anchorPassage({ startMs: 800, endMs: 1500 }, source.notes, 1500);
  assert.equal(anchors.firstNote, 2);
  assert.equal(anchors.endNote, 4);
  assert.deepEqual(passageRange(anchors, take([0, 0, 450, 450], 950)), { startMs: 450, endMs: 950 });
});
