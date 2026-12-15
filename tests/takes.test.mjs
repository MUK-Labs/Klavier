import assert from "node:assert/strict";
import test from "node:test";
import { recordedStrikes, alignScore } from "../alignment.mjs";
import { sameScore, savedPairs, takeSummary, profile, takeCsv } from "../take-data.mjs";

const notes = [60, 62, 64, 62, 60].map((pitch, index) =>
  ({ index, pitch, q: index, beat: index + 1, bar: 0, duration: 1 }));
const score = { name: "Exercise", bars: [{ number: "1", q: 0, unit: 1 }], notes };

test("comparison preserves a saved restart only for the corresponding score and bar range", () => {
  const ref = { score, first: 0, last: 0, pairs: [[0, 5], [1, 6]] };
  assert.deepEqual(savedPairs(ref, structuredClone(score), 0, 0), ref.pairs);
  assert.equal(savedPairs(ref, score, 0, 1), undefined);
  assert.equal(savedPairs(ref, { ...score, notes: notes.slice(1) }, 0, 0), undefined);
  assert.equal(savedPairs(null, score, 0, 0), undefined);
});

test("a score is identified by its music and measures, independently of the filename", () => {
  const other = structuredClone(score);
  other.name = "Copy";
  assert.ok(sameScore(other, score));
  other.notes[2].pitch++;
  assert.ok(!sameScore(other, score));
  other.notes[2].pitch--;
  other.bars[0].number = "2";
  assert.ok(!sameScore(other, score));
  assert.ok(!sameScore(undefined, score));
  assert.ok(!sameScore(undefined, undefined));
});

test("repeated pitches keep their written identity after a missed note, extra key and pedal", () => {
  const events = [
    { t: 0, data: [176, 64, 127] }, { t: 100, data: [145, 60, 66] },
    { t: 202, data: [145, 60, 0] }, { t: 720, data: [144, 62, 61] },
    { t: 220, data: [144, 63, 70] }, { t: 490, data: [144, 64, 75] },
    { t: 880, data: [144, 60, 94] }, { t: 910, data: [128, 60, 0] },
  ];
  const strikes = recordedStrikes(events);
  assert.deepEqual(strikes.map(s => s.pitch), [60, 63, 64, 62, 60]);
  assert.deepEqual(alignScore(notes, strikes), [[0, 0], [2, 2], [3, 3], [4, 4]]);
});

test("profiles omit missing values and retain individual zeros, counts, mean and IQR", () => {
  const takes = [-8, 0, 2, 10].map((value, i) => takeSummary("Take " + i, { strikes: 3, points: [
    { score: 2, deviation_ms: value }, ...(i === 0 ? [{ score: 1, deviation_ms: 4 }] : []),
  ] }, notes.length));
  const rows = profile(notes, takes, "deviation_ms");
  assert.deepEqual(rows[1].values, [4, null, null, null]);
  assert.equal(rows[1].mean, 4);
  assert.equal(rows[1].iqr, null);
  assert.equal(rows[0].mean, null);
  assert.equal(rows[2].count, 4);
  assert.equal(rows[2].mean, 1);
  assert.equal(rows[2].iqr, 6);
  assert.equal(takes[0].rms, Math.sqrt(40));
  assert.equal(takes[0].missed, 3);
  assert.equal(takes[0].extra, 1);
  assert.equal(takes[0].low, true);
});

test("CSV has one row per written note per take with blanks and original score numbering", () => {
  const take = takeSummary('=test "A"', { strikes: 1, fit: { bpm: 120 }, points: [
    { score: 3, strike: 0, onset: 40, expected_ms: 50, deviation_ms: -10, velocity: 62, duration: 90 },
  ] }, 2);
  const failed = takeSummary("B", null, 2, "Unavailable");
  const lines = takeCsv(score, notes.slice(3), [take, failed]).split("\r\n");
  assert.equal(lines.length, 5);
  assert.ok(lines[1].startsWith('1,"\'=test ""A""","Exercise",4,'));
  assert.ok(lines[0].endsWith("sustain_cc64,soft_cc67,sostenuto_cc66"));
  assert.ok(lines[1].endsWith('"Matched",1,40,50,-10,62,90,120,1,1,0,10,,,'));
  assert.ok(lines[2].endsWith('"Unplayed",,,,,,,120,1,1,0,10,,,'));
  assert.ok(lines[3].includes('"Unavailable"'));
  assert.equal(failed.rms, null);
});
