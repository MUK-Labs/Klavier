import { isChannelMessage, trackHeldNotes } from "./midi.mjs";

// A short queue keeps Stop responsive even on ports without clear().
const LOOKAHEAD_MS = 20;
const PEDALS = new Set([64, 66, 67, 69]);
const isStrike = ({ data }) => (data[0] & 0xf0) === 0x90 && data[2] > 0;
const keyId = ([status, pitch]) => (status & 15) * 128 + pitch;

function rememberPedal(pedals, data) {
  const [status, key, value] = data;
  if ((status & 0xf0) !== 0xb0 || !PEDALS.has(key)) return;
  const id = (status & 15) * 128 + key;
  if (value) pedals.set(id, data);
  else pedals.delete(id);
}

// Start in the existing pedal state, without replaying keys struck before
// the left edge or their later releases. The right edge is exclusive.
export function playbackEvents(events, range) {
  if (!range) return events.filter(isChannelMessage);
  const { startMs, endMs } = range;
  const priorKeys = new Map(), pedals = new Map(), clip = [];
  for (const { t, data } of events) {
    if (t >= endMs) break;
    if (!isChannelMessage({ data })) continue;
    if (t < startMs) {
      rememberPedal(pedals, data);
      trackHeldNotes(priorKeys, data);
      continue;
    }
    const [status, key, velocity] = data;
    const kind = status & 0xf0;
    if ((kind === 0x80 || (kind === 0x90 && !velocity)) && priorKeys.has((status & 15) * 128 + key)) {
      trackHeldNotes(priorKeys, data);
      continue;
    }
    clip.push({ t: t - startMs, data });
  }
  return [...pedals.values()].map(data => ({ t: 0, data })).concat(clip);
}

function makeClip(events, range, duration) {
  return {
    events: playbackEvents(events, range),
    offset: range?.startMs ?? 0,
    duration: range ? range.endMs - range.startMs : duration,
  };
}

// Keep the same fraction of the interval between consecutive strikes. Count
// already scheduled strikes so even a chord exactly at the cut plays once.
function mapCursor(run, clip, elapsed) {
  let count = 0, left = 0, right = run.duration;
  for (let i = 0; i < run.events.length; i++) {
    if (!isStrike(run.events[i])) continue;
    if (i >= run.index) {
      right = run.events[i].t;
      break;
    }
    count++;
    left = run.events[i].t;
  }
  const fraction = right > left ? Math.max(0, Math.min(1, (elapsed - left) / (right - left))) : 0;
  let index = 0;
  while (count && index < clip.events.length) {
    if (isStrike(clip.events[index++])) count--;
  }
  let next = index;
  while (next < clip.events.length && !isStrike(clip.events[next])) next++;
  const from = clip.events[index - 1]?.t ?? 0;
  const to = clip.events[next]?.t ?? clip.duration;
  const position = from === left && to === right ? elapsed : from + fraction * (to - from);
  while (index < next && clip.events[index].t <= position) index++;
  return { index, position };
}

// Reconstruct key and pedal state up to the last committed output message.
// Track strike indices so overlapping notes on one key stay in FIFO order.
function snapshot(run, until = Infinity) {
  const keys = new Map(), pedals = new Map(), channels = new Set();
  let index = 0;
  while (index < run.index && run.start + run.events[index].t <= until) {
    const i = index++;
    if (run.ignored.has(i)) continue;
    const { data } = run.events[i];
    const kind = data[0] & 0xf0;
    channels.add(data[0] & 15);
    if (isStrike(run.events[i])) {
      const id = keyId(data);
      if (!keys.has(id)) keys.set(id, []);
      keys.get(id).push(i);
    } else if (kind === 0x80 || kind === 0x90) {
      keys.get(keyId(data))?.shift();
    }
    rememberPedal(pedals, data);
  }
  const held = [...keys.values()].flat().map(i => run.events[i].data);
  return { index, keys, pedals, channels, held, restore: [...pedals.values(), ...held] };
}

// A longer articulation cannot bring back a released key. Ignore that
// strike and its matching release for this pass only, including on resume.
function ignoreReleased(run, before, after) {
  const pending = new Map();
  for (const [id, indices] of after.keys) {
    const missing = indices.length - (before.keys.get(id)?.length ?? 0);
    if (missing <= 0) continue;
    for (let i = 0; i < missing; i++) run.ignored.add(indices[i]);
    pending.set(id, missing);
  }
  for (let i = run.index; pending.size && i < run.events.length; i++) {
    const event = run.events[i];
    const kind = event.data[0] & 0xf0;
    if (kind !== 0x80 && (kind !== 0x90 || isStrike(event))) continue;
    const id = keyId(event.data);
    if (!pending.has(id)) continue;
    run.ignored.add(i);
    trackHeldNotes(pending, event.data);
  }
}

function release(run, now, interrupted) {
  const { port, events, start } = run;
  let until = interrupted ? now : start + run.duration;
  if (interrupted && run.index) {
    until = Math.max(now, start + run.resumeAt, start + events[run.index - 1].t);
    // A live edit can depend on messages from the preceding version that
    // are still in the port's short queue. Let those finish in order.
    if (typeof port.clear === "function" && run.committedUntil <= now) {
      try {
        port.clear();
        until = now;
      } catch { /* Treat an unavailable clear as a non-cancellable queue. */ }
    }
  }
  const { index, held, pedals, channels, restore } = snapshot(run, until);
  for (const [status, pitch] of held) port.send([0x80 | (status & 15), pitch, 0], until);
  for (const [status, key] of pedals.values()) port.send([status, key, 0], until);
  if (interrupted) {
    for (const channel of channels) port.send([0xb0 | channel, 123, 0], until);
  }
  return { index, restore };
}

export class MidiPlayer {
  constructor(onEnd, clock = globalThis) {
    this.onEnd = onEnd;
    this.clock = clock;
    this.run = null;
    this.loop = false;
  }

  get active() { return this.run !== null; }
  get paused() { return this.run?.pausedAt != null; }
  get playing() { return this.active && !this.paused; }

  get positionMs() {
    const run = this.run;
    if (!run) return 0;
    const elapsed = run.start == null ? 0 : this.clock.performance.now() - run.start;
    return run.offset + (run.pausedAt ?? Math.min(run.duration, Math.max(run.resumeAt, elapsed)));
  }

  async play(port, events, range = null, duration = events.at(-1)?.t ?? 0) {
    if (this.active) return;
    const run = {
      port, ...makeClip(events, range, duration), ignored: new Set(),
      index: 0, start: null, pausedAt: null, resumeAt: 0, committedUntil: 0, restore: [],
    };
    this.run = run;
    try {
      if (!run.events.length) throw new Error("No MIDI channel messages in this take.");
      await port.open?.();
      if (this.run !== run) return;
      run.open = true;
      if (!this.paused) this.startClock(run);
    } catch (error) {
      if (this.run === run) this.stop("Cannot start MIDI playback. " + error.message);
    }
  }

  // Keep the existing port and clock running while the worker calculates.
  // Swap only the unsent part of this pass, then loop the complete new clip.
  revise(events, range = null, duration = events.at(-1)?.t ?? 0) {
    const run = this.run;
    if (!run) return;
    const clip = makeClip(events, range, duration);
    if (run.start == null) {
      Object.assign(run, clip);
      return;
    }
    this.clock.clearTimeout(run.timer);
    try {
      const before = snapshot(run);
      const elapsed = Math.max(this.positionMs - run.offset, run.events[run.index - 1]?.t ?? 0);
      const when = run.start + elapsed;
      const { index, position } = mapCursor(run, clip, elapsed);
      const next = {
        ...run, ...clip, index, ignored: new Set(),
        start: when - position, resumeAt: position, committedUntil: when,
      };
      const after = snapshot(next);
      ignoreReleased(next, before, after);
      if (this.paused) {
        next.pausedAt = position;
        next.restore = snapshot(next).restore;
      } else {
        // Release notes shortened past the cursor without retriggering any
        // sounding keys or lifting a pedal that has not changed.
        for (const [id, held] of before.keys) {
          const keep = after.keys.get(id)?.length ?? 0;
          for (let i = keep; i < held.length; i++) run.port.send([0x80 | (id >> 7), id & 127, 0], when);
        }
        for (const [id, data] of before.pedals) {
          if (!after.pedals.has(id)) run.port.send([data[0], data[1], 0], when);
        }
        for (const [id, data] of after.pedals) {
          if (before.pedals.get(id)?.[2] !== data[2]) run.port.send(data, when);
        }
      }
      this.run = next;
      if (!this.paused) this.schedule(next);
    } catch (error) {
      this.stop("Cannot update MIDI playback. " + error.message);
    }
  }

  startClock(run) {
    const when = this.clock.performance.now() + LOOKAHEAD_MS;
    run.start = when - run.resumeAt;
    try {
      for (const data of run.restore) run.port.send(data, when);
      run.restore = [];
      this.schedule(run);
    } catch (error) {
      this.stop("Cannot resume MIDI playback. " + error.message);
    }
  }

  pause() {
    if (!this.playing) return;
    const run = this.run;
    this.clock.clearTimeout(run.timer);
    const position = this.positionMs - run.offset;
    try {
      const { index, restore } = release(run, this.clock.performance.now(), true);
      run.index = index;
      run.restore = restore;
      run.pausedAt = position;
    } catch (error) {
      this.stop("Cannot pause MIDI playback. " + error.message);
    }
  }

  resume() {
    if (!this.paused) return;
    const run = this.run;
    run.resumeAt = run.pausedAt;
    run.pausedAt = null;
    if (run.open) this.startClock(run);
  }

  schedule(run) {
    if (this.run !== run || this.paused) return;
    const { port, events } = run;
    const now = this.clock.performance.now();
    try {
      if (port.state === "disconnected") throw new Error("Output disconnected.");
      // Don't send a burst of missed notes after sleep or tab suspension.
      const due = run.start + (events[run.index]?.t ?? run.duration);
      if (now - due > 200) throw new Error("Playback fell behind. Keep this tab active and try again.");
      while (run.index < events.length) {
        const { t, data } = events[run.index];
        if (run.start + t > now + LOOKAHEAD_MS) break;
        if (!run.ignored.has(run.index)) port.send(data, run.start + t);
        run.index++;
      }
      const end = run.start + run.duration;
      if (now >= end) {
        if (!this.loop || run.duration <= 0) {
          this.finish("Playback complete.", false);
          return;
        }
        release(run, now, false);
        // Keep passes on one clock, including any silence at either edge.
        run.start = Math.max(end, run.start + 50);
        run.resumeAt = run.index = 0;
        run.ignored.clear();
        this.schedule(run);
        return;
      }
      const wake = run.index < events.length ? run.start + events[run.index].t - LOOKAHEAD_MS / 2 : end;
      run.timer = this.clock.setTimeout(() => this.schedule(run), Math.max(1, wake - now));
    } catch (error) {
      this.stop("Playback stopped. " + error.message);
    }
  }

  stop(message = "Playback stopped.") {
    this.finish(message, true);
  }

  finish(message, interrupted) {
    const run = this.run;
    if (!run) return;
    this.run = null;
    this.clock.clearTimeout(run.timer);
    try {
      if (run.pausedAt == null) release(run, this.clock.performance.now(), interrupted);
    } catch {
      message += " Check the instrument for held notes or pedals.";
    }
    this.onEnd(message);
  }
}
