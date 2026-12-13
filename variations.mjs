// Work in the same 0.01× increments as the timeline sliders. The unedited
// take is a separate reference and never consumes a variation slot.
export function gainSteps(count, min, max, limit = 2) {
  const low = Math.round(min * 100), high = Math.round(max * 100);
  if (!Number.isInteger(count) || count < 1 || count > 24) {
    throw new RangeError("Choose 1 to 24 variations per measurement.");
  }
  if (!(low >= 0 && low < high && high <= limit * 100)) {
    throw new RangeError(`Choose a start below the end, between 0× and ${limit}×.`);
  }
  const below = Math.max(0, Math.min(99, high) - low + 1);
  const above = Math.max(0, high - Math.max(101, low) + 1);
  if (count > below + above) throw new RangeError("Widen the range or choose fewer variations.");

  const values = [];
  if (low <= 100 && high >= 100) {
    // Sample toward 1× from both ends, preserving the user's two endpoints.
    const left = Math.min(below, Math.max(count - above, Math.floor(count / 2)));
    const right = count - left;
    for (let i = 0; i < left; i++) values.push(Math.round(low + below * i / left) / 100);
    for (let i = 1; i <= right; i++) values.push(Math.round(100 + above * i / right) / 100);
  } else if (count === 1) {
    values.push((high < 100 ? low : high) / 100);
  } else {
    for (let i = 0; i < count; i++) values.push(Math.round(low + (high - low) * i / (count - 1)) / 100);
  }
  // A range entirely on one side of neutral still gets the original at its center.
  values.splice(Math.floor(count / 2), 0, 1);
  return values;
}

export function variationGrid(count, horizontal, vertical = null) {
  if (horizontal.key === vertical?.key) throw new RangeError("Choose two different measurements.");
  const gains = axis => gainSteps(count, axis.min, axis.max, axis.key === "microtiming" ? 5 : 2);
  const columns = gains(horizontal);
  const rows = vertical ? gains(vertical).reverse() : [1];
  const cells = rows.flatMap((y, row) => columns.map((x, column) => {
    const values = { [horizontal.key]: x };
    if (vertical) values[vertical.key] = y;
    return { row, column, values, original: x === 1 && y === 1 };
  }));
  return { columns, rows, cells };
}

export function variationControls(controls, values) {
  return Object.fromEntries(Object.entries(controls).map(([key, { curve, ...control }]) =>
    [key, { ...control, gain: values[key] ?? 1, ...(curve ? { curve: { ...curve, enabled: false } } : {}) }]));
}

function sampleLetter(index) {
  let label = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    label = String.fromCharCode(65 + (n - 1) % 26) + label;
  }
  return label;
}

export function blindRound(variations, original, count, policy, random = Math.random) {
  if (!["include", "exclude", "random"].includes(policy)) throw new RangeError("Choose an original policy.");
  // Random must be able to draw the full number even when the original is absent.
  const maximum = variations.length + (policy === "include" ? 1 : 0);
  if (!Number.isInteger(count) || count < 1 || count > maximum) {
    throw new RangeError("Choose a valid sample count for the selected variations.");
  }
  const include = policy === "include" || (policy === "random" && random() < 0.5);
  const pool = variations.slice();
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const chosen = pool.slice(0, count - Number(include));
  if (include) chosen.splice(Math.floor(random() * count), 0, original);
  return chosen.map((cell, index) => ({ cell, letter: sampleLetter(index) }));
}
