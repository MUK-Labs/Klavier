// Match written attacks to contiguous runs of performed strikes. The score is in
// quarter notes, the take in ms. No absolute tempo or common start is required.
const ROLL_MS = 180;
const MAX_CELLS = 48_000_000;

export function recordedStrikes(events) {
  return events.filter(({ data }) => (data[0] & 0xf0) === 0x90 && data[2] > 0)
    .map(({ t, data }) => ({ onset: t, pitch: data[1] })).sort((a, b) => a.onset - b.onset);
}

function chords(notes, first, last) {
  const groups = [];
  for (const [index, note] of notes.entries()) {
    if (note.bar < first || note.bar > last) continue;
    if (groups.at(-1)?.q !== note.q) groups.push({ q: note.q, keys: new Map(), size: 0 });
    const group = groups.at(-1);
    if (!group.keys.has(note.pitch)) group.keys.set(note.pitch, []);
    group.keys.get(note.pitch).push(index);
    group.size++;
  }
  return groups;
}

// Semi-global sequence alignment. Skips at either end of the score are free
// so a practised excerpt can be found inside a longer work. Internal skips
// cost one, then 0.25 per consecutive omission so an interrupted phrase can
// resume. Extra strikes cost one each and every exact pitch match earns two.
export function alignScore(notes, played, first = 0, last = Infinity) {
  const groups = chords(notes, first, last);
  if (!groups.length) throw Error("No score notes in these bars. Choose another range.");
  const width = played.length + 1;
  if (groups.length * width > MAX_CELLS) {
    throw Error("This alignment is too large. Narrow the score range.");
  }
  const trace = new Uint8Array(groups.length * width);
  const gap = new Float64Array(width).fill(-Infinity);
  let prev = Float64Array.from({ length: width }, (_, j) => -j);
  let row = new Float64Array(width);
  let best = -played.length, end = -1;
  const counts = new Uint16Array(128);
  const seen = new Uint16Array(128);

  for (let i = 0; i < groups.length; i++) {
    const { keys, size } = groups[i];
    const base = i * width;
    for (const [pitch, ids] of keys) counts[pitch] = ids.length;
    // Low 7 bits: miss, extra, matched span + 1 or 127 for a fresh start.
    // The high bit traces the separate option of continuing a score gap.
    for (let j = 0; j < width; j++) {
      if (gap[j] - .25 > prev[j] - 1) {
        gap[j] -= .25;
        trace[base + j] = 128;
      } else gap[j] = prev[j] - 1;
      row[j] = gap[j];
      if (row[j] <= -j) {
        row[j] = -j;
        trace[base + j] |= 127;
      }
    }
    for (let j = 0; j < played.length; j++) {
      if (row[j] - 1 > row[j + 1]) {
        row[j + 1] = row[j] - 1;
        trace[base + j + 1] = (trace[base + j + 1] & 128) | 1;
      }
      if (!counts[played[j].pitch]) continue;
      let matched = 0;
      if (size > 1) seen.fill(0);
      for (let k = j; k < played.length && k - j < 125; k++) {
        const spread = played[k].onset - played[j].onset;
        if (spread > ROLL_MS) break;
        const key = played[k].pitch;
        if (size > 1 && ++seen[key] > counts[key]) continue;
        matched++;
        const span = k - j + 1;
        const reward = 2 * matched - (size - matched) / size - (span - matched) - spread / 1000;
        if (prev[j] + reward > row[k + 1]) {
          row[k + 1] = prev[j] + reward;
          trace[base + k + 1] = (trace[base + k + 1] & 128) | (span + 1);
        }
        if (matched === size) break;
      }
    }
    for (const pitch of keys.keys()) counts[pitch] = 0;
    if (row[played.length] > best) {
      best = row[played.length];
      end = i;
    }
    [prev, row] = [row, prev];
  }

  const pairs = [];
  let j = played.length;
  let inGap = false;
  for (let i = end; i >= 0 && j > 0;) {
    const cell = trace[i * width + j];
    const code = inGap ? 0 : cell & 127;
    inGap = !code && !!(cell & 128);
    if (code === 127) break;
    if (code === 1) { j--; continue; }
    const group = groups[i--];
    if (!code) continue;
    const stop = j;
    j -= code - 1;
    seen.fill(0);
    for (let k = j; k < stop; k++) {
      const key = played[k].pitch;
      const index = group.keys.get(key)?.[seen[key]++];
      if (index != null) pairs.push([index, k]);
    }
  }
  return pairs.sort((a, b) => a[0] - b[0]);
}

// Project the fixed strike identities onto the currently displayed MIDI. Use
// the chord centre for each anchor. Do not extrapolate into unplayed bars.
export function projectScore(score, pairs, notes) {
  const anchors = [];
  const byStrike = new Array(notes.length);
  for (const [s, p] of pairs) {
    const written = score.notes[s];
    byStrike[p] = written;
    if (anchors.at(-1)?.q !== written.q) anchors.push({ q: written.q, t: 0, count: 0 });
    const anchor = anchors.at(-1);
    anchor.t += (notes[p].onset - anchor.t) / ++anchor.count;
  }
  const bars = [], missing = [];
  if (anchors.length) {
    let i = 0;
    function at(q) {
      if (q < anchors[0].q || q > anchors.at(-1).q) return null;
      while (anchors[i].q < q) i++;
      const a = anchors[i - 1], b = anchors[i];
      return q === b.q ? b.t : a.t + (b.t - a.t) * (q - a.q) / (b.q - a.q);
    }
    for (const bar of score.bars) {
      const t = at(+bar.q.toFixed(8));
      if (t != null) bars.push({ t, number: bar.number });
    }
    i = 0;
    const matched = new Set(pairs.map(([s]) => s));
    for (const [s, note] of score.notes.entries()) {
      if (matched.has(s)) continue;
      const t = at(note.q);
      if (t != null) missing.push({ t, pitch: note.pitch });
    }
  }
  return { bars, byStrike, missing };
}

export function pitchName(key) {
  return ["C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"][key % 12] +
    (Math.floor(key / 12) - 1);
}
