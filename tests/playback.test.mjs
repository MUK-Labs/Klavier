import assert from "node:assert/strict";
import test from "node:test";
import { MidiPlayer } from "../playback.mjs";

function setup() {
  let now = 1000;
  let timer;
  const clock = {
    performance: { now: () => now },
    setTimeout(callback, delay) {
      timer = { callback, at: now + delay };
      return timer;
    },
    clearTimeout(handle) { if (handle === timer) timer = null; },
  };
  function advance(ms) {
    const target = now + ms;
    while (timer && timer.at <= target) {
      const current = timer;
      timer = null;
      now = current.at;
      current.callback();
    }
    now = target;
  }
  const sent = [], messages = [];
  const port = { send: (data, t) => sent.push({ data, t }) };
  const player = new MidiPlayer(message => messages.push(message), clock);
  return { player, port, advance, sent, messages, stall: ms => { now += ms; timer.callback(); } };
}

const phrase = [
  { t: 0, data: [0xf8] },
  { t: 12.25, data: [0x93, 60, 42] },
  { t: 12.25, data: [0x93, 65, 77] },
  { t: 22, data: [0xb3, 64, 127] },
  { t: 75.5, data: [0x83, 60, 4] },
  { t: 123, data: [0x93, 65, 0] },
  { t: 138.75, data: [0xb3, 64, 0] },
  { t: 400, data: [0xc1, 7] },
];

test("preserves initial silence, simultaneous strikes, channels, intervals and pedal timing", async () => {
  const { player, port, advance, sent, messages } = setup();
  await player.play(port, phrase);
  assert.equal(sent.length, 0);
  advance(40);
  assert.equal(sent.length, 3);
  assert.equal(player.positionMs, 20);
  advance(500);
  assert.deepEqual(sent, phrase.slice(1).map(({ t, data }) => ({ t: 1020 + t, data })));
  assert.equal(player.playing, false);
  assert.deepEqual(messages, ["Playback complete."]);
});

test("releases overlapping and held notes plus pedals at natural completion", async () => {
  const { player, port, advance, sent } = setup();
  await player.play(port, [
    { t: 0, data: [0x90, 60, 55] },
    { t: 30, data: [0xb0, 66, 127] },
    { t: 40, data: [0x90, 60, 30] },
    { t: 50, data: [0xb1, 67, 55] },
  ]);
  advance(100);
  assert.deepEqual(sent.slice(4).map(e => e.data), [
    [0x80, 60, 0], [0x80, 60, 0], [0xb0, 66, 0], [0xb1, 67, 0],
  ]);
});

test("stop on a port without clear schedules releases after already queued strikes", async () => {
  const { player, port, advance, sent, messages } = setup();
  await player.play(port, phrase);
  advance(35);
  player.stop();
  player.stop();
  advance(2000);
  assert.equal(sent.length, 7);
  assert.equal(sent[3].t, sent[2].t);
  assert.deepEqual(sent.slice(3).map(e => e.data), [
    [0x83, 60, 0], [0x83, 65, 0], [0xb3, 64, 0], [0xb3, 123, 0],
  ]);
  assert.equal(messages.length, 1);
});

test("clear cancels a queued release so stop explicitly releases the key", async () => {
  const { player, port, advance, sent } = setup();
  let clears = 0;
  port.clear = () => { clears++; };
  await player.play(port, phrase);
  advance(90);
  assert.equal(sent.at(-1).t, 1095.5);
  player.stop();
  assert.equal(clears, 1);
  assert.deepEqual(sent[4], { t: 1090, data: [0x83, 60, 0] });
  advance(500);
  assert.equal(sent.length, 8);
});

test("a slow port opening cannot restart a cancelled playback", async () => {
  const { player, port, advance, sent } = setup();
  let open;
  port.open = () => new Promise(resolve => { open = resolve; });
  const pending = player.play(port, phrase);
  player.stop();
  open();
  await pending;
  advance(1000);
  assert.deepEqual(sent, []);
  assert.equal(player.playing, false);
});

test("a failed output or delayed timer stops the run and reports a reason", async () => {
  const { player, port, messages, stall, sent } = setup();
  await player.play(port, phrase);
  stall(1000);
  assert.match(messages[0], /fell behind/);
  assert.deepEqual(sent, []);
  port.open = async () => { throw new Error("busy"); };
  await player.play(port, phrase);
  assert.match(messages[1], /busy/);
  assert.equal(player.playing, false);
});
