// Match saved references by their parsed music. Filenames alone are ambiguous.
export function sameScore(a, b) {
  if (!a || !b) return false;
  return a === b || (a.notes.length === b.notes.length && a.bars.length === b.bars.length &&
    a.bars.every((bar, i) => bar.q === b.bars[i].q && bar.unit === b.bars[i].unit && bar.number === b.bars[i].number) &&
    a.notes.every(({ q, pitch, bar, duration }, i) => {
      const other = b.notes[i];
      return q === other.q && pitch === other.pitch && bar === other.bar && duration === other.duration;
    }));
}

// Preserve the reviewed occurrence of a repeated passage for the same score and range.
export function savedPairs(reference, score, first, last) {
  if (reference && reference.first === first && reference.last === last && sameScore(reference.score, score)) {
    return reference.pairs;
  }
}

export function takeSummary(name, result, noteCount, error) {
  const { points = [], fit, strikes = 0 } = result ?? {};
  const measured = points.filter(p => p.deviation_ms != null);
  const rms = measured.length ?
    Math.sqrt(measured.reduce((sum, p) => sum + p.deviation_ms ** 2, 0) / measured.length) : null;
  return { name, error, fit, rms, pedals: result?.pedals, byNote: new Map(points.map(p => [p.score, p])),
    missed: noteCount - points.length, extra: strikes - points.length,
    low: points.length < .6 * Math.max(noteCount, strikes) };
}

function quantile(sorted, p) {
  const index = (sorted.length - 1) * p;
  const left = Math.floor(index);
  return sorted[left] + (index - left) * (sorted[Math.ceil(index)] - sorted[left]);
}

// Every written note keeps its own identity, including notes in a chord.
// Unplayed notes and unavailable measurements never contribute a zero.
export function profile(notes, takes, key) {
  return notes.map(note => {
    const values = takes.map(take => take.byNote.get(note.index)?.[key] ?? null);
    const valid = values.filter(v => v != null).sort((a, b) => a - b);
    const count = valid.length;
    return { note, values, count,
      mean: count ? valid.reduce((a, b) => a + b, 0) / count : null,
      iqr: count > 1 ? quantile(valid, .75) - quantile(valid, .25) : null };
  });
}

// Keep numeric measurements numeric. Titles and measure labels are user-supplied.
function cell(value) {
  if (value == null) return "";
  if (typeof value !== "string") return String(value);
  const prefix = /^[\s=+@-]/.test(value) ? "'" : "";
  return '"' + prefix + value.replaceAll('"', '""') + '"';
}

export function takeCsv(score, notes, takes) {
  const lines = ["take,take_name,score,score_note,bar,beat,quarter,pitch,status,strike,onset_ms,expected_ms,deviation_ms,velocity,key_length_ms,fit_bpm,matched,unplayed,extra,rms_ms,sustain_cc64,soft_cc67,sostenuto_cc66"];
  takes.forEach((take, i) => {
    for (const note of notes) {
      const point = take.byNote.get(note.index);
      lines.push([i + 1, take.name, score.name, note.index + 1, score.bars[note.bar].number,
        note.beat, note.q, note.pitch, take.error || (point ? "Matched" : "Unplayed"),
        point && point.strike + 1, point?.onset, point?.expected_ms, point?.deviation_ms,
        point?.velocity, point?.duration, take.fit?.bpm, take.error ? null : take.byNote.size,
        take.error ? null : take.missed, take.error ? null : take.extra, take.rms,
        point?.pedal, point?.soft_pedal, point?.sostenuto].map(cell).join(","));
    }
  });
  return lines.join("\r\n");
}
