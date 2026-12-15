export const pedals = [
  { key: "pedal", label: "Sustain", cc: 64, output: "livePedal" },
  { key: "soft_pedal", label: "Soft pedal", cc: 67, output: "liveSoft" },
  { key: "sostenuto", label: "Sostenuto", cc: 66, output: "liveSostenuto" },
];

// MIDI controller messages set the depth until the next change, including
// brief releases that may occur entirely between two analysis frames.
export function after(changes, t) {
  let lo = 0, hi = changes.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (changes[mid].t <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function depthAt(changes, t) {
  return changes?.length ? changes[after(changes, t) - 1]?.value ?? 0 : null;
}

export function downPercent(changes, start, end) {
  if (!changes?.length || end <= start) return null;
  let down = 0, last = start, value = depthAt(changes, start);
  for (let i = after(changes, start); i < changes.length && changes[i].t < end; i++) {
    if (value >= 64) down += changes[i].t - last;
    last = changes[i].t;
    value = changes[i].value;
  }
  if (value >= 64) down += end - last;
  return 100 * down / (end - start);
}

// Map controller changes to the written axis between consecutive matched
// onsets. Chords have one time anchor, but the per-note table keeps the
// actual strike times. Never bridge missing or reversed anchors.
export function scorePedal(notes, take, key) {
  const changes = take.pedals?.[key];
  if (!changes?.length) return [];
  const segments = [];
  let previous, segment;
  for (let i = 0; i < notes.length;) {
    const q = notes[i].q;
    let total = 0, count = 0;
    while (i < notes.length && notes[i].q === q) {
      const point = take.byNote.get(notes[i++].index);
      if (point) { total += point.onset; count++; }
    }
    if (!count) { previous = null; continue; }
    const t = total / count;
    if (!previous || t <= previous.t) {
      segment = [];
      segments.push(segment);
    } else {
      for (let j = after(changes, previous.t); j < changes.length && changes[j].t < t; j++) {
        const change = changes[j];
        const position = previous.q + (q - previous.q) * (change.t - previous.t) / (t - previous.t);
        segment.push([position, change.value]);
      }
    }
    segment.push([q, depthAt(changes, t)]);
    previous = { q, t };
  }
  return segments;
}
