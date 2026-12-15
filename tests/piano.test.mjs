import test from "node:test";
import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { pianoSample, VirtualPiano } from "../piano.mjs";

test("the 88 keys use five real layers and transpose at most a semitone", () => {
  const layers = new Set(), offsets = new Set();
  for (let key = 21; key <= 108; key++) {
    let last = 0;
    for (let v = 1; v <= 127; v++) {
      const { layer, offset, length, rate, gain } = pianoSample(key, v);
      assert.ok(gain > last);
      last = gain;
      assert.ok(Math.abs(12 * Math.log2(rate)) < 1.001);
      assert.ok(offset >= 0 && offset + length <= 180);
      layers.add(layer);
      offsets.add(offset);
    }
  }
  assert.equal(offsets.size, 30);
  assert.equal(layers.size, 5);
  for (const v of layers) {
    assert.ok(statSync(new URL("../piano/v" + v + ".mp3", import.meta.url)).size > 100000);
  }
  assert.equal(pianoSample(60, 80).rate, 1);
  assert.equal(pianoSample(108, 80).offset, 176);
});

function setup(t) {
  t.mock.method(performance, "now", () => 1000);
  const piano = new VirtualPiano();
  piano.origin = 1;
  piano.context = {
    currentTime: 2,
    createBufferSource() {
      return {
        playbackRate: {}, connect(node) { return node; }, disconnect() {},
        start(when, offset) { this.startAt = when; this.offset = offset; },
        stop(when) { this.stopAt = when; },
      };
    },
    createGain() {
      return { connect() {}, disconnect() {}, gain: {
        cancelScheduledValues() {}, setTargetAtTime() {}, setValueAtTime(value) { this.value = value; },
      } };
    },
  };
  for (const v of [2, 6, 9, 11, 15]) piano.buffers.set(v, v);
  return piano;
}

test("scheduled chords, per-channel sustain and FIFO releases include velocity-zero note-offs", t => {
  const p = setup(t);
  p.send([0xb0, 64, 127], 1001);
  p.send([0x90, 60, 40], 1010);
  p.send([0x91, 60, 60], 1010);
  p.send([0x90, 60, 78], 1011);
  const [a, b, c] = p.voices;
  assert.equal(a.source.startAt, 2.01);
  assert.equal(a.source.startAt, b.source.startAt);
  p.send([0x90, 60, 0], 1012);
  p.send([0x81, 60, 32], 1012);
  assert.ok(!a.held && !a.released && b.released && c.held);
  p.send([0xb0, 64, 0], 1015);
  assert.ok(Math.abs(a.released.at - 2.015) < 1e-9);
  assert.ok(c.held && !c.released);
  p.send([0xb0, 123, 0], 1016);
  assert.ok(c.released);
  c.source.onended();
  assert.ok(!p.voices.has(c));
});

test("sostenuto catches only keys down at the pedal edge and soft pedal changes touch", t => {
  const p = setup(t);
  p.send([144, 60, 83]);
  p.send([176, 66, 127]);
  p.send([176, 67, 127]);
  p.send([144, 64, 83]);
  p.send([176, 66, 110]);
  p.send([128, 60, 0], 1010);
  p.send([128, 64, 0], 1010);
  const [first, second] = p.voices;
  assert.ok(first.gain > second.gain && first.source.buffer > second.source.buffer);
  assert.ok(!first.released && second.released);
  p.send([176, 66, 0], 1015);
  assert.ok(first.released);
});

test("clearing a port silences both sounding and future notes, resets pedals and cuts release tails", t => {
  const p = setup(t);
  p.send([144, 48, 70]);
  p.send([128, 48, 20], 1003);
  p.send([176, 64, 127], 1004);
  p.send([144, 50, 80], 1005);
  p.send([144, 52, 92], 1019);
  p.context.currentTime = 2.01;
  p.clear();
  assert.equal(p.pedals.size, 0);
  for (const voice of p.voices) assert.ok(voice.source.stopAt <= 2.026);
  assert.equal([...p.voices][2].envelope.gain.value, 0);
});
