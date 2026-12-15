// Each Salamander layer contains 30 stereo samples, A0 to C8 in minor thirds.
// Fetch the same five files for every performance, regardless of its contents.
const layers = [2, 6, 9, 11, 15];
const sampleRate = 32000;
const maxVoices = 96;

export function pianoSample(key, velocity, soft = 0) {
  const index = Math.max(0, Math.min(29, Math.round((key - 21) / 3)));
  const group = Math.floor(index / 10);
  const length = [8, 6, 4][group];
  const offset = [0, 80, 140][group] + (index % 10) * length;
  const touch = velocity * (1 - 0.18 * soft / 127);
  const layer = touch < 40 ? 2 : touch < 59 ? 6 : touch < 78 ? 9 : touch < 101 ? 11 : 15;
  return {
    layer, offset, length,
    rate: 2 ** ((key - (21 + 3 * index)) / 12),
    gain: (touch / 100) ** 1.45,
  };
}

export class VirtualPiano {
  id = "klavier-virtual-piano";
  name = "Virtual piano";
  volume = 0.75;
  buffers = new Map();
  voices = new Set();
  pedals = new Map();

  constructor(onProgress) {
    this.onProgress = onProgress;
  }

  // Call from the gesture, even if a variation still needs to be calculated.
  async unlock() {
    if (!this.context) {
      const ctx = this.context = new AudioContext({ latencyHint: "interactive" });
      this.master = ctx.createGain();
      this.master.gain.value = this.volume ** 2;
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -5;
      limiter.knee.value = 3;
      limiter.ratio.value = 18;
      limiter.attack.value = 0.002;
      limiter.release.value = 0.15;
      this.master.connect(limiter).connect(ctx.destination);
    }
    if (this.context.state !== "running") await this.context.resume();
  }

  setVolume(value) {
    this.volume = value;
    this.master?.gain.setTargetAtTime(value ** 2, this.context.currentTime, 0.01);
  }

  async load() {
    // Keep decoded audio at the source rate even on a 96 kHz audio interface.
    const decoder = new OfflineAudioContext(2, 1, sampleRate);
    const todo = layers.filter(v => !this.buffers.has(v));
    const next = async () => {
      while (todo.length) {
        const layer = todo.shift();
        const url = new URL("./piano/v" + layer + ".mp3", import.meta.url);
        url.search = new URL(import.meta.url).search;
        const response = await fetch(url, {
          credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(60000),
        });
        if (!response.ok) throw Error("Piano download failed.");
        const buffer = await decoder.decodeAudioData(await response.arrayBuffer());
        if (buffer.duration < 179.9 || buffer.duration > 180.2) throw Error("Incomplete piano samples.");
        this.buffers.set(layer, buffer);
        this.onProgress?.();
      }
    };
    // Bound the number of large decodes in progress and let both settle before retry.
    await Promise.allSettled([next(), next()]);
    if (this.buffers.size !== layers.length) {
      throw Error("Piano samples unavailable. Check your connection and press Play to retry.");
    }
  }

  get progress() {
    return this.loading ? "Loading piano · " + this.buffers.size + "/" + layers.length : "";
  }

  async open() {
    await this.unlock();
    if (this.buffers.size !== layers.length) {
      this.loading ??= this.load().finally(() => {
        this.loading = null;
        this.onProgress?.();
      });
      this.onProgress?.();
      await this.loading;
    }
    this.origin = this.context.currentTime - performance.now() / 1000;
  }

  // Translate the Web MIDI performance clock once, preserving chord simultaneity.
  send([status, key, value], timestamp = performance.now()) {
    const channel = status & 15, type = status & 0xf0;
    const now = this.context.currentTime;
    const origin = now - performance.now() / 1000;
    if (Math.abs(origin - this.origin) > 0.008) this.origin = origin;
    const when = Math.max(now, this.origin + timestamp / 1000);
    if (!this.pedals.has(channel)) this.pedals.set(channel, { sustain: 0, soft: 0, sostenuto: false });
    const pedals = this.pedals.get(channel);
    if (type === 0x90 && value) {
      this.strike(channel, key, value, pedals.soft, when);
    } else if (type === 0x80 || type === 0x90) {
      for (const voice of this.voices) {
        if (voice.channel !== channel || voice.key !== key || !voice.held) continue;
        voice.held = false;
        this.damp(voice, pedals, when);
        break;
      }
    } else if (type === 0xb0) {
      this.control(channel, key, value, pedals, when);
    }
  }

  strike(channel, key, velocity, soft, when) {
    const ctx = this.context;
    const { layer, offset, length, rate, gain } = pianoSample(key, velocity, soft);
    if (this.voices.size >= maxVoices) {
      const oldest = this.voices.values().next().value;
      this.fade(oldest, when, 0.015);
      this.voices.delete(oldest);
    }
    const source = ctx.createBufferSource(), envelope = ctx.createGain();
    source.buffer = this.buffers.get(layer);
    source.playbackRate.value = rate;
    envelope.gain.value = gain;
    source.connect(envelope).connect(this.master);
    const voice = { source, envelope, key, channel, held: true, caught: false, when, gain };
    this.voices.add(voice);
    source.onended = () => {
      this.voices.delete(voice);
      source.disconnect();
      envelope.disconnect();
    };
    source.start(when, offset);
    // Never let a transposed sample run into the next note in the file.
    voice.end = when + (length - 0.06) / rate;
    source.stop(voice.end);
  }

  control(channel, key, value, pedals, when) {
    if (key === 67) { pedals.soft = value; return; }
    if (key === 64) {
      const wasDown = pedals.sustain >= 64;
      pedals.sustain = value;
      if (!wasDown || value >= 64) return;
    } else if (key === 66) {
      if (pedals.sostenuto === (value >= 64)) return;
      pedals.sostenuto = value >= 64;
    } else if (key === 121) {
      pedals.sustain = pedals.soft = 0;
      pedals.sostenuto = false;
    } else if (key !== 120 && key !== 123) return;
    for (const voice of this.voices) {
      if (voice.channel !== channel) continue;
      if (key === 120 || key === 123) this.fade(voice, when, 0.018);
      else {
        if (key === 66 || key === 121) voice.caught = pedals.sostenuto && voice.held;
        this.damp(voice, pedals, when);
      }
    }
  }

  damp(voice, pedals, when) {
    if (voice.held || voice.caught || voice.released || pedals.sustain >= 64) return;
    const release = voice.key >= 89 ? 1.4 : 0.28 + Math.max(0, 60 - voice.key) * 0.006;
    this.fade(voice, when, release * (1 + pedals.sustain / 64));
  }

  fade(voice, when, seconds) {
    voice.held = false;
    const end = Math.min(voice.end, when + seconds);
    if ((voice.released && end >= voice.end) || when >= voice.end) return;
    const param = voice.envelope.gain;
    // If Stop interrupts a release, continue from its current level.
    const age = voice.released ? Math.max(0, when - voice.released.at) : 0;
    const gain = voice.released ? voice.gain * Math.exp(-age / voice.released.tau) : voice.gain;
    param.cancelScheduledValues(when);
    param.setValueAtTime(when <= voice.when ? 0 : gain, when);
    param.setTargetAtTime(0, when, seconds / 6);
    voice.released = { at: when, tau: seconds / 6 };
    voice.gain = gain;
    voice.end = end;
    voice.source.stop(end);
  }

  clear() {
    for (const voice of this.voices) this.fade(voice, this.context.currentTime, 0.015);
    this.pedals.clear();
  }
}
