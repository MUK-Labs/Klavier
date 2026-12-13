export function isChannelMessage({ data }) {
  return data[0] >= 0x80 && data[0] < 0xf0;
}

// Count overlapping strikes separately, including releases sent as note-on 0.
export function trackHeldNotes(held, [status, key, value]) {
  const kind = status & 0xf0;
  if (kind !== 0x90 && kind !== 0x80) return;
  const id = (status & 15) * 128 + key;
  const count = (held.get(id) || 0) + (kind === 0x90 && value ? 1 : -1);
  if (count > 0) held.set(id, count);
  else held.delete(id);
}

export function* noteOffs(held) {
  for (const [id, count] of held) {
    for (let i = 0; i < count; i++) yield [0x80 | (id >> 7), id & 127, 0];
  }
}

// Format 0 at 120 BPM and 1000 ticks/quarter. Round absolute timestamps to
// half-milliseconds before differencing, so a long performance stays in sync.
export function midiFile(events, duration = events.at(-1)?.t ?? 0) {
  const track = [0, 0xff, 0x51, 3, 0x07, 0xa1, 0x20];
  let tick = 0;
  function advance(ms) {
    const next = Math.round(ms * 2);
    let delta = next - tick;
    const bytes = [delta & 0x7f];
    while ((delta = Math.floor(delta / 128)) > 0) bytes.unshift(0x80 | (delta & 0x7f));
    track.push(...bytes);
    tick = next;
  }

  const held = new Map();
  for (const event of events) {
    if (!isChannelMessage(event)) continue;
    advance(event.t);
    track.push(...event.data);
    trackHeldNotes(held, event.data);
  }
  advance(duration);
  for (const off of noteOffs(held)) track.push(...off, 0);
  track.push(0xff, 0x2f, 0);
  const size = track.length;
  return new Uint8Array([
    0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0x03, 0xe8,
    0x4d, 0x54, 0x72, 0x6b, size >>> 24, size >>> 16, size >>> 8, size,
    ...track,
  ]);
}
