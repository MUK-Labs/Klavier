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

test("selection plays only its strikes and restores the pedal at each loop boundary", async () => {
  const { player, port, advance, sent } = setup();
  const events = [
    { t: 10, data: [144, 60, 55] }, { t: 30, data: [176, 64, 110] },
    { t: 100, data: [144, 60, 89] }, { t: 120, data: [128, 60, 0] },
    { t: 300, data: [144, 67, 55] }, { t: 350, data: [128, 60, 0] },
  ];
  player.loop = true;
  await player.play(port, events, { startMs: 100, endMs: 300 });
  advance(460);
  assert.equal(player.positionMs, 140);
  assert.deepEqual(sent.filter(e => e.data[0] === 144).map(e => e.t), [1020, 1220, 1420]);
  assert.deepEqual(sent.slice(0, 6).map(e => e.data), [
    [176, 64, 110], [144, 60, 89], [128, 60, 0], [176, 64, 0], [176, 64, 110], [144, 60, 89],
  ]);
  player.loop = false;
  advance(500);
  assert.equal(player.active, false);
  assert.equal(sent.length, 12);
});

test("pause silences notes and pedals, freezes the cursor and resumes from that point", async () => {
  const { player, port, advance, sent } = setup();
  await player.play(port, phrase);
  advance(60);
  player.pause();
  assert.ok(player.paused && !player.playing);
  assert.equal(player.positionMs, 40);
  assert.deepEqual(sent.slice(-4).map(e => e.data), [[131, 60, 0], [131, 65, 0], [179, 64, 0], [179, 123, 0]]);
  const mark = sent.length;
  advance(5000);
  assert.equal(player.positionMs, 40);
  assert.equal(sent.length, mark);
  player.resume();
  assert.deepEqual(sent.slice(mark).map(e => e.data), [[179, 64, 127], [147, 60, 42], [147, 65, 77]]);
  advance(500);
  assert.equal(sent.at(-1).t, 6060 + 20 + 400 - 40);
  assert.ok(!player.active);
});

test("whole take loop respects trailing silence, Stop cancels a paused loop", async () => {
  const { player, port, advance, sent } = setup();
  await player.play(port, phrase, null, 550);
  player.loop = true;
  advance(1200);
  assert.deepEqual(sent.filter(e => e.data[2] === 42).map(e => e.t), [1032.25, 1582.25, 2132.25]);
  player.pause();
  player.stop();
  const count = sent.length;
  player.resume();
  advance(5000);
  assert.equal(sent.length, count);
  assert.equal(player.active, false);
});

test("a slightly late loop callback still releases before the next attack on the same clock", async () => {
  const { player, port, sent, stall } = setup();
  player.loop = true;
  await player.play(port, [{ t: 0, data: [144, 60, 55] }], null, 250);
  stall(275);
  assert.deepEqual(sent, [
    { t: 1020, data: [144, 60, 55] },
    { t: 1270, data: [128, 60, 0] },
    { t: 1270, data: [144, 60, 55] },
  ]);
  player.stop();
});

test("pausing while the port opens keeps playback silent until resume", async () => {
  const { player, port, advance, sent } = setup();
  let open;
  port.open = () => new Promise(resolve => { open = resolve; });
  const pending = player.play(port, phrase);
  player.pause();
  open();
  await pending;
  advance(1000);
  assert.equal(player.positionMs, 0);
  assert.equal(sent.length, 0);
  player.resume();
  advance(1000);
  assert.deepEqual(sent.map(e => e.data), phrase.slice(1).map(e => e.data));
});
