// The strike order survives timing and articulation changes. Store each
// handle as a gap between strikes plus its fractional position in that gap.
function gap(notes, duration, index) {
  return [notes[index - 1]?.onset ?? 0, notes[index]?.onset ?? duration];
}

export function anchorPassage(range, notes, duration) {
  if (!range) return null;
  const edge = time => {
    let index = 0;
    while (index < notes.length && notes[index].onset < time) index++;
    const [left, right] = gap(notes, duration, index);
    const fraction = right > left ? (time - left) / (right - left) : 0;
    return [index, Math.max(0, Math.min(1, fraction))];
  };
  const [firstNote, startFraction] = edge(range.startMs);
  const [endNote, endFraction] = edge(range.endMs);
  return { firstNote, endNote, startFraction, endFraction };
}

export function passageRange(selection, analysis) {
  if (!selection || !analysis) return null;
  const { firstNote, endNote, startFraction, endFraction } = selection;
  function position(index, fraction) {
    const [left, right] = gap(analysis.notes, analysis.summary.duration_ms, index);
    return fraction === 1 ? right : left + fraction * (right - left);
  }
  return {
    startMs: position(firstNote, startFraction),
    endMs: position(endNote, endFraction),
  };
}
