import { isChannelMessage, trackHeldNotes } from "./midi.mjs";

// A short queue keeps Stop responsive even on ports without clear().
const LOOKAHEAD_MS = 20;
const PEDALS = new Set([64, 66, 67, 69]);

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

// A cancelled future release must not hide a currently held key. Rebuild
// the delivered part of the current pass, including overlapping strikes.
function release(run, now, interrupted) {
  const { port, events, start } = run;
  let until = interrupted ? now : start + run.duration;
  if (interrupted && run.index) {
    until = Math.max(now, start + events[run.index - 1].t);
    if (typeof port.clear === "function") {
      try {
        port.clear();
        until = now;
      } catch { /* Treat an unavailable clear as a non-cancellable queue. */ }
    }
  }
  const keys = new Map(), pedals = new Map(), channels = new Set();
  let index = 0;
  while (index < run.index && start + events[index].t <= until) {
    const { data } = events[index++];
    const [status, pitch, velocity] = data;
    const channel = status & 15, kind = status & 0xf0;
    channels.add(channel);
    if (kind === 0x90 || kind === 0x80) {
      const id = channel * 128 + pitch;
      if (kind === 0x90 && velocity) {
        if (!keys.has(id)) keys.set(id, []);
        keys.get(id).push(data);
      } else {
        keys.get(id)?.shift();
      }
    }
    rememberPedal(pedals, data);
  }
  const held = [...keys.values()].flat();
  for (const [status, pitch] of held) port.send([0x80 | (status & 15), pitch, 0], until);
  for (const [status, key] of pedals.values()) port.send([status, key, 0], until);
  if (interrupted) {
    for (const channel of channels) port.send([0xb0 | channel, 123, 0], until);
  }
  return { index, restore: [...pedals.values(), ...held] };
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
      port, events: playbackEvents(events, range),
      offset: range?.startMs ?? 0, duration: range ? range.endMs - range.startMs : duration,
      index: 0, start: null, pausedAt: null, resumeAt: 0, restore: [],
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
        port.send(data, run.start + t);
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
