import { isChannelMessage, noteOffs, trackHeldNotes } from "./midi.mjs";

// A short queue preserves sub-millisecond offsets without committing the
// rest of the take to ports where clear() is unavailable.
const LOOKAHEAD_MS = 20;
const PEDALS = new Set([64, 66, 67, 69]);

function release(run, now, interrupted) {
  const { port, events, index, start } = run;
  if (!index) return;
  let until = start + events[index - 1].t;
  if (interrupted && typeof port.clear === "function") {
    try {
      port.clear();
      until = now;
    } catch { /* Treat an unavailable clear as a non-cancellable queue. */ }
  }
  // Reconstruct only the part that was or still will be delivered. A queued
  // note-off cancelled by clear() must not hide a currently held note.
  const held = new Map(), pedals = new Set(), channels = new Set();
  for (let i = 0; i < index && start + events[i].t <= until; i++) {
    const { data } = events[i];
    const [status, key, value] = data;
    const channel = status & 15;
    channels.add(channel);
    trackHeldNotes(held, data);
    if ((status & 0xf0) === 0xb0 && PEDALS.has(key)) {
      const id = channel * 128 + key;
      if (value) pedals.add(id);
      else pedals.delete(id);
    }
  }
  // On non-cancellable ports put releases after any already scheduled strikes.
  const when = Math.max(now, until);
  for (const off of noteOffs(held)) port.send(off, when);
  for (const id of pedals) port.send([0xb0 | (id >> 7), id & 127, 0], when);
  if (interrupted) {
    for (const channel of channels) port.send([0xb0 | channel, 123, 0], when);
  }
}

export class MidiPlayer {
  constructor(onEnd, clock = globalThis) {
    this.onEnd = onEnd;
    this.clock = clock;
    this.run = null;
  }

  get playing() { return this.run !== null; }

  get positionMs() {
    const start = this.run?.start;
    return start == null ? 0 : Math.max(0, this.clock.performance.now() - start);
  }

  async play(port, events) {
    if (this.playing) return;
    const run = {
      port, events: events.filter(isChannelMessage), duration: events.at(-1)?.t,
      index: 0, start: null,
    };
    this.run = run;
    try {
      if (!run.events.length) throw new Error("No MIDI channel messages in this take.");
      await port.open?.();
      if (this.run !== run) return; // stopped or switched ports while opening
      run.start = this.clock.performance.now() + LOOKAHEAD_MS;
      this.schedule(run);
    } catch (error) {
      if (this.run === run) this.stop("Cannot start MIDI playback. " + error.message);
    }
  }

  schedule(run) {
    if (this.run !== run) return;
    const { port, events, start } = run;
    const now = this.clock.performance.now();
    try {
      if (port.state === "disconnected") throw new Error("Output disconnected.");
      // Avoid firing a burst of missed notes after sleep or tab suspension.
      if (run.index < events.length && now - (start + events[run.index].t) > 200) {
        throw new Error("Playback fell behind. Keep this tab active and try again.");
      }
      while (run.index < events.length) {
        const { t, data } = events[run.index];
        if (start + t > now + LOOKAHEAD_MS) break;
        port.send(data, start + t);
        run.index++;
      }
      const end = start + run.duration;
      if (now >= end) {
        this.finish("Playback complete.", false);
        return;
      }
      const wake = run.index < events.length ? start + events[run.index].t - LOOKAHEAD_MS / 2 : end;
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
      release(run, this.clock.performance.now(), interrupted);
    } catch {
      message += " Check the instrument for held notes or pedals.";
    }
    this.onEnd(message);
  }
}
