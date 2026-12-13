import assert from "node:assert/strict";
import test from "node:test";
import { midiFile } from "../midi.mjs";

test("format 0 file keeps channel events at absolute half-millisecond resolution", () => {
  const file = Buffer.from(midiFile([
    { t: 0, data: [0xc1, 0x05] },
    { t: 0, data: [0x91, 60, 64] },
    { t: 1, data: [0xf8] },
    { t: 50.24, data: [0xb1, 64, 127] },
    { t: 937.5, data: [0x91, 60, 0] },
    { t: 937.5, data: [0xb1, 64, 0] },
  ]));
  assert.equal(file.toString("ascii", 0, 4), "MThd");
  assert.equal(file.readUInt16BE(8), 0);
  assert.equal(file.readUInt16BE(10), 1);
  assert.equal(file.readUInt16BE(12), 1000);
  assert.equal(file.toString("ascii", 14, 18), "MTrk");
  assert.equal(file.readUInt32BE(18), file.length - 22);
  assert.deepEqual([...file.subarray(22)], [
    0, 0xff, 0x51, 3, 0x07, 0xa1, 0x20,
    0, 0xc1, 5,
    0, 0x91, 60, 64,
    100, 0xb1, 64, 127,
    0x8d, 0x6f, 0x91, 60, 0,
    0, 0xb1, 64, 0,
    0, 0xff, 0x2f, 0,
  ]);
});

test("releases held keys on their original channels at the end of the take", () => {
  const file = midiFile([
    { t: 0, data: [0x90, 60, 64] },
    { t: 2, data: [0x91, 60, 50] },
    { t: 25, data: [0x80, 60, 0] },
    { t: 40, data: [0xfe] },
  ]);
  assert.deepEqual([...file.slice(-8)], [30, 0x81, 60, 0, 0, 0xff, 0x2f, 0]);
});

test("export keeps the rest between the last release and the recording stop", () => {
  const file = midiFile([
    { t: 0, data: [0x90, 60, 64] },
    { t: 100, data: [0x80, 60, 0] },
  ], 350);
  // 250 ms of rest at two ticks per millisecond.
  assert.deepEqual([...file.slice(-5)], [0x83, 0x74, 0xff, 0x2f, 0]);
});
