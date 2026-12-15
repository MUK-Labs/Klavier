import { layoutSelection, selectionRange } from "./selection.js";
import { pitchName, projectScore } from "./alignment.mjs";
import { pedals, depthAt, downPercent, after } from "./pedals.mjs";
import { TimelineZoom } from "./zoom.mjs";

const $ = (id) => document.getElementById(id);
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export const lanes = [
  { key: "velocity", label: "Velocity", unit: "MIDI", digits: 0, min: 1, max: 127 },
  { key: "pace", label: "Pace", unit: "BPM proxy", digits: 0, min: 0, max: 240 },
  { key: "articulation", label: "Articulation", unit: "ratio", digits: 2, min: 0, max: 2 },
  { key: "density", label: "Density", unit: "notes/s", digits: 1, min: 0, max: 4 },
];

let analysis = null;
let rates = false;
let cursor = null;
// Keep scales stable when comparing the original with compressed variations.
const ranges = new Map();
export function resetScale(key) {
  ranges.delete(key);
  ranges.delete(key + "_rate");
}
const field = lane => rates ? lane.key + "_rate" : lane.key;
let playheadX;
let playbackFrame = null;
let scoreMap = null;
let projection = null;
let playingAt = null;
let timingScale = 0;
let timingRms = null;
let visiblePedals = [];
const zoom = new TimelineZoom(() => {
  cursor = null;
  drawTimeline();
}, selectionRange, () => playingAt);

export function setScoreMap(reference) {
  if (scoreMap === reference) return;
  scoreMap = reference;
  resetScale("microtiming");
  $("timeline").parentElement.classList.toggle("scored", !!reference);
  $("scorePosition").textContent = "";
  drawAll();
}

function showScorePosition(ms, nearest = false) {
  if (!projection || !analysis.notes.length) return;
  const { notes } = analysis;
  const target = ms ?? zoom.view.start;
  let lo = 0, hi = notes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (notes[mid].onset <= target) lo = mid + 1;
    else hi = mid;
  }
  let index = Math.max(0, lo - 1);
  if (ms == null && notes[index].onset < target && notes[lo]?.onset <= zoom.view.end) index = lo;
  if (nearest && lo < notes.length && notes[lo].onset - ms < ms - notes[index].onset) index = lo;
  const note = projection.byStrike[index];
  const delta = notes[index].deviation_ms;
  const value = ms == null ? timingRms : delta;
  const readout = $("liveTiming");
  const label = value == null ? "—" : Math.abs(value) < .05 ? "0.0" :
    (ms != null && value > 0 ? "+" : "") + value.toFixed(1);
  const unit = ms == null ? "ms RMS" : "ms";
  if (readout.textContent !== label) readout.textContent = label;
  if (readout.nextElementSibling.textContent !== unit) readout.nextElementSibling.textContent = unit;
  const position = note ? "Bar " + scoreMap.score.bars[note.bar].number + " · beat " + +note.beat.toFixed(3) : "Extra note";
  const text = position + " · " + pitchName(notes[index].pitch) + " · " + (notes[index].onset / 1000).toFixed(3) + " s";
  if ($("scorePosition").textContent !== text) $("scorePosition").textContent = text;
  return notes[index];
}

// Move a separate line so playback never redraws thousands of MIDI marks per frame.
function positionHead(ms) {
  const head = $("playhead");
  head.hidden = ms == null || ms < zoom.view.start || ms > zoom.view.end;
  if (!head.hidden) head.style.transform = `translateX(${playheadX(ms)}px)`;
}

export function setPlayhead(ms) {
  playingAt = ms;
  zoom.follow(ms);
  if (cursor == null) {
    showScorePosition(ms);
    updatePedals(ms);
  }
  positionHead(ms);
  const frame = ms == null ? null : analysis.frames[Math.floor(ms / analysis.analysis.step_ms)];
  if (playbackFrame !== frame) {
    playbackFrame = frame;
    if (cursor == null) updateReadouts(analysis.frames, frame);
  }
}

function setupCanvas(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  const width = Math.round(w * dpr), height = Math.round(h * dpr);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

export function drawAll(result = analysis) {
  analysis = result;
  zoom.update(analysis);
  visiblePedals = pedals.filter(({ key, output }) => {
    const show = $("showPedals").checked && !!analysis?.[key]?.length;
    $(output).parentElement.hidden = !show;
    return show;
  });
  $("pedalNote").hidden = !visiblePedals.length;
  $("timeline").parentElement.style.setProperty("--pedal-count", visiblePedals.length);
  projection = scoreMap && analysis ? projectScore(scoreMap.score, scoreMap.pairs, analysis.notes) : null;
  const timing = !!(projection && analysis.edits?.timing?.matched);
  $("timeline").parentElement.classList.toggle("timed", timing);
  timingScale = 0;
  timingRms = null;
  if (timing) {
    let squares = 0, count = 0, peak = 1;
    for (const note of analysis.notes) {
      if (note.deviation_ms == null) continue;
      squares += note.deviation_ms ** 2;
      count++;
      peak = Math.max(peak, Math.abs(note.deviation_ms), Math.abs(note.base_deviation_ms));
    }
    const unit = 10 ** Math.floor(Math.log10(peak));
    timingScale = Math.max(ranges.get("microtiming") || 0, Math.ceil(peak / unit * 2) * unit / 2);
    ranges.set("microtiming", timingScale);
    timingRms = count ? Math.sqrt(squares / count) : null;
  }
  if (!analysis) ranges.clear();
  drawTimeline();
  if (!$("wormCard").hidden) drawWorm();
}

function updateReadouts(frames, selected) {
  for (const lane of lanes) {
    const key = field(lane);
    const frame = selected || frames.findLast(f => f.t >= zoom.view.start && f.t <= zoom.view.end &&
      f.t <= analysis.summary.duration_ms && f[key] != null);
    const value = frame?.[key];
    const output = $("live" + lane.label);
    output.textContent = value == null ? "—" : (rates && value > 0 ? "+" : "") +
      (rates ? String(+value.toFixed(3)) : value.toFixed(lane.digits));
    output.nextElementSibling.textContent = !rates ? lane.unit : lane.key === "density" ? "notes/s²" : lane.unit + "/s";
  }
}

function line(ctx, x1, y1, x2, y2) {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

function updatePedals(ms) {
  for (const { key, cc, output } of visiblePedals) {
    const changes = analysis[key];
    const readout = $(output);
    const depth = ms == null ? null : depthAt(changes, ms);
    const percent = ms == null ? downPercent(changes, zoom.view.start, Math.min(zoom.view.end, analysis.summary.duration_ms)) : null;
    const text = depth != null ? String(depth) : percent == null ? "—" : Math.round(percent) + "%";
    const unit = "CC" + cc + (ms == null ? " down" : " MIDI");
    if (readout.textContent !== text) readout.textContent = text;
    if (readout.nextElementSibling.textContent !== unit) readout.nextElementSibling.textContent = unit;
  }
}

function drawPedal(ctx, key, x, left, right, top, height, hoverMs) {
  const { start, end } = zoom.view;
  const changes = analysis[key];
  const y = value => top + height - 8 - value / 127 * (height - 16);
  ctx.save();
  ctx.lineWidth = 1;
  ctx.strokeStyle = "#2b3038";
  line(ctx, left, top, right, top);
  ctx.textAlign = "right";
  ctx.fillStyle = css("--muted");
  for (const v of [127, 64, 0]) ctx.fillText(v, left - 7, y(v), left - 8);
  ctx.strokeStyle = "#566478";
  ctx.setLineDash([4, 4]);
  line(ctx, left, y(64), right, y(64));
  ctx.setLineDash([]);
  ctx.fillStyle = ctx.strokeStyle = css("--" + key);
  let value = depthAt(changes, start);
  const path = new Path2D();
  path.moveTo(left, y(value));
  for (let i = after(changes, start); i < changes.length && changes[i].t <= end; i++) {
    const change = changes[i];
    if (value === change.value) continue;
    const px = x(change.t);
    path.lineTo(px, y(value));
    value = change.value;
    path.lineTo(px, y(value));
  }
  const edge = x(Math.min(end, analysis.summary.duration_ms));
  path.lineTo(edge, y(value));
  ctx.lineWidth = 1.5;
  ctx.lineJoin = "round";
  ctx.stroke(path);
  path.lineTo(edge, y(0));
  path.lineTo(left, y(0));
  ctx.globalAlpha = .17;
  ctx.fill(path);
  ctx.globalAlpha = 1;
  if (hoverMs != null) dot(ctx, x(hoverMs), y(depthAt(changes, hoverMs)), 4);
  ctx.restore();
}

function dot(ctx, x, y, radius) {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();
}

function drawAlignedNotes(ctx, x) {
  const { notes } = analysis;
  const { byStrike, missing } = projection;
  let low = 127, high = 0;
  for (const list of [notes, missing]) {
    for (const { pitch } of list) {
      low = Math.min(low, pitch);
      high = Math.max(high, pitch);
    }
  }
  const y = pitch => 49 - (pitch - (low + high) / 2) * 40 / Math.max(8, high - low);
  const extra = css("--velocity");
  ctx.save();
  ctx.lineWidth = 3;
  ctx.lineCap = "round";
  ctx.fillStyle = ctx.strokeStyle = css("--accent");
  for (const [i, note] of notes.entries()) {
    if (!byStrike[i] || note.offset < zoom.view.start || note.onset > zoom.view.end) continue;
    const px = x(note.onset), py = y(note.pitch);
    ctx.globalAlpha = .45;
    line(ctx, px, py, x(note.offset), py);
    ctx.globalAlpha = 1;
    dot(ctx, px, py, 2.5);
  }
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = extra;
  for (const [i, note] of notes.entries()) {
    if (byStrike[i] || note.onset < zoom.view.start || note.onset > zoom.view.end) continue;
    const px = x(note.onset), py = y(note.pitch);
    line(ctx, px - 3, py - 3, px + 3, py + 3);
    line(ctx, px - 3, py + 3, px + 3, py - 3);
  }
  for (const { t, pitch } of missing) {
    if (t < zoom.view.start || t > zoom.view.end) continue;
    ctx.beginPath();
    ctx.arc(x(t), y(pitch), 3.5, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

// One mark per matched strike. Timing is independent of the smoothing window
// and remains in milliseconds in both views.
function drawTiming(ctx, x, left, right, top, height, hovered) {
  const middle = top + (height - 8) / 2;
  const y = ms => middle - ms / timingScale * (height / 2 - 13);
  ctx.save();
  ctx.strokeStyle = "#2b3038";
  line(ctx, left, top, right, top);
  ctx.fillStyle = "#a4abb8";
  ctx.textAlign = "right";
  for (const v of [timingScale, 0, -timingScale]) {
    ctx.fillText((v > 0 ? "+" : "") + v, left - 6, y(v), left - 7);
  }
  ctx.strokeStyle = "#566478";
  ctx.setLineDash([4, 4]);
  line(ctx, left, middle, right, middle);
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.rect(left, top, right - left, height);
  ctx.clip();
  ctx.strokeStyle = ctx.fillStyle = css("--microtiming");
  const trace = new Path2D();
  let joined = false;
  for (const note of analysis.notes) {
    if (note.deviation_ms == null) { joined = false; continue; }
    const px = x(note.onset), py = y(note.deviation_ms);
    if (Math.abs(note.base_deviation_ms - note.deviation_ms) > .001) {
      ctx.globalAlpha = .35;
      dot(ctx, px, y(note.base_deviation_ms), 3);
    }
    ctx.globalAlpha = .38;
    line(ctx, px, middle, px, py);
    ctx.globalAlpha = 1;
    dot(ctx, px, py, 2.8);
    if (joined) trace.lineTo(px, py);
    else trace.moveTo(px, py);
    joined = true;
  }
  ctx.lineWidth = 1.5;
  ctx.stroke(trace);
  if (hovered?.deviation_ms != null) {
    ctx.beginPath();
    ctx.arc(x(hovered.onset), y(hovered.deviation_ms), 5, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

// Fill one path per lane so overlapping notes never obscure the curve.
function drawEvents(ctx, key, x, y, bottom) {
  if (!analysis || !$("showEvents").checked) return;
  const { notes, attacks } = analysis;
  const { start, end } = zoom.view;
  const marks = new Path2D();
  function point(px, py) {
    marks.moveTo(px + 3.5, py);
    marks.arc(px, py, 3.5, 0, Math.PI * 2);
  }
  if (rates || key === "pace" || key === "density") {
    // Include each strike, even in a spread chord or the final attack without an IOI.
    for (const note of notes) {
      if (note.onset >= start && note.onset <= end) marks.rect(x(note.onset) - 1, bottom - 6, 2, 6);
    }
  }
  if (!rates && key === "velocity") {
    for (const note of notes) {
      if (note.onset < start || note.onset > end) continue;
      const px = x(note.onset), py = y(note.velocity);
      marks.rect(px - 0.7, py, 1.4, bottom - py);
      point(px, py);
    }
  } else if (!rates && key === "articulation") {
    for (const note of notes) {
      if (note.offset < start || note.onset > end) continue;
      const px = x(note.onset);
      const py = note.articulation == null ? bottom - 2 : y(note.articulation);
      marks.rect(px, py - 2.5, Math.max(1, x(note.offset) - px), 5);
      marks.rect(px, py - 5, 2, 10);
    }
  } else if (!rates) {
    for (const attack of attacks) {
      if (!attack.ioi_ms || attack.t + attack.ioi_ms < start || attack.t > end) continue;
      const px = x(attack.t);
      const py = y(key === "pace" ? 60000 / attack.ioi_ms : attack.density);
      if (key === "pace") {
        marks.rect(px, py - 1.5, x(attack.t + attack.ioi_ms) - px, 3);
      } else {
        marks.rect(px - 2, py, 4, bottom - py);
      }
      point(px, py);
    }
  }
  ctx.globalAlpha = 0.32;
  ctx.fill(marks);
  ctx.globalAlpha = 1;
}

function drawTimeline() {
  const { ctx, w, h } = setupCanvas($("timeline"));
  const frames = analysis?.frames || [];
  const left = w < 360 ? 26 : 40, right = w - 12, top = projection ? 80 : 8, bottom = h - 28;
  if (right <= left || bottom <= top) return;
  const laneHeight = (bottom - top) / (lanes.length + visiblePedals.length + Number(!!timingScale));
  const { start: from, end, span } = zoom.layout(left, right);
  layoutSelection(left, right, analysis?.summary.duration_ms || 0, from, end);
  const x = t => left + (t - from) / span * (right - left);
  const offset = $("timeline").offsetLeft;
  playheadX = t => offset + x(Math.min(t, end));
  positionHead(playingAt);
  const step = analysis?.analysis.step_ms || 200;
  const hoverMs = cursor == null || cursor < left || cursor > right ? null : from + (cursor - left) / (right - left) * span;
  const selected = hoverMs == null ? null :
    frames[Math.min(Math.floor((analysis?.summary.duration_ms || 0) / step), Math.round(hoverMs / step))];
  updateReadouts(frames, selected || playbackFrame);
  updatePedals(hoverMs ?? playingAt);
  const muted = css("--muted");
  ctx.font = "11px system-ui";
  ctx.textBaseline = "middle";
  const ticks = Math.max(2, Math.min(12, Math.floor((right - left) / 95)));
  for (let i = 0; i <= ticks; i++) {
    const t = from + span * i / ticks;
    ctx.strokeStyle = "#252930";
    line(ctx, x(t), top, x(t), bottom);
    ctx.fillStyle = muted;
    ctx.textAlign = i === ticks ? "right" : i ? "center" : "left";
    ctx.fillText((t / 1000).toFixed(span < 2000 ? 2 : span < 20000 ? 1 : 0) + "s", x(t), h - 14);
  }
  let hovered;
  if (projection) {
    if (selected) hovered = showScorePosition(hoverMs, true);
    else showScorePosition(playingAt);
    ctx.fillStyle = css("--accent");
    ctx.textAlign = "left";
    ctx.fillText("Bar", 5, 17);
    let next = left;
    for (const bar of projection.bars) {
      const px = x(bar.t);
      if (px < next || px > right - 12) continue;
      ctx.strokeStyle = "#a7f3d04d";
      line(ctx, px, 11, px, bottom);
      ctx.fillText(bar.number, px + 5, 17, Math.min(42, right - px));
      next = px + Math.max(30, Math.min(42, ctx.measureText(bar.number).width) + 15);
    }
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, 22, right - left, top - 22);
    ctx.clip();
    drawAlignedNotes(ctx, x);
    ctx.restore();
  }
  lanes.forEach((lane, index) => {
    const key = field(lane), color = css("--" + lane.key);
    let max = rates ? 0 : lane.max;
    if (rates || lane.key === "density" || lane.key === "pace") {
      for (const frame of frames) max = Math.max(max, Math.abs(frame[key] || 0));
      if (!rates) {
        for (const attack of analysis?.attacks || []) {
          if (attack.ioi_ms) max = Math.max(max, lane.key === "pace" ? 60000 / attack.ioi_ms : attack.density);
        }
      }
      max = Math.max(ranges.get(key) || 0, max);
      if (max) {
        const unit = 10 ** (Math.floor(Math.log10(max)) - 1);
        max = Number((Math.ceil(max / unit) * unit).toPrecision(2));
        ranges.set(key, max);
      } else {
        max = 1;
      }
    }
    const min = rates ? -max : lane.min;
    const start = top + index * laneHeight, floor = start + laneHeight - 8;
    const y = v => floor - (v - min) / (max - min) * (laneHeight - 16);
    ctx.lineWidth = 1;
    ctx.strokeStyle = "#2b3038";
    line(ctx, left, start, right, start);
    ctx.textAlign = "right";
    ctx.fillStyle = "#9199a6";
    ctx.fillText(max, left - 7, y(max), left - 8);
    ctx.fillText(min, left - 7, y(min), left - 8);
    if (rates || lane.key === "articulation") {
      const ref = rates ? 0 : 1;
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = "#444b57";
      line(ctx, left, y(ref), right, y(ref));
      ctx.setLineDash([]);
      ctx.fillText(ref, left - 7, y(ref));
    }
    ctx.save();
    ctx.beginPath();
    ctx.rect(left - 1, start, right - left + 2, laneHeight);
    ctx.clip();
    ctx.fillStyle = ctx.strokeStyle = color;
    drawEvents(ctx, lane.key, x, y, floor);
    ctx.lineWidth = 2.3;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.beginPath();
    let started = false;
    for (let i = Math.max(0, Math.floor(from / step)); i < frames.length && i <= Math.ceil(end / step); i++) {
      const frame = frames[i];
      const value = frame[key];
      if (value == null) { started = false; continue; }
      const px = x(frame.t), py = y(value);
      if (!started) {
        ctx.moveTo(px, py);
        started = true;
      }
      ctx.lineTo(px, py);
    }
    ctx.stroke();
    if (selected?.[key] != null) dot(ctx, x(selected.t), y(selected[key]), 4);
    ctx.restore();
  });
  let rowTop = top + lanes.length * laneHeight;
  for (const { key } of visiblePedals) {
    drawPedal(ctx, key, x, left, right, rowTop, laneHeight, hoverMs);
    rowTop += laneHeight;
  }
  if (timingScale) drawTiming(ctx, x, left, right, rowTop, laneHeight, hovered);
  if (selected) {
    const px = cursor;
    ctx.strokeStyle = "#b8c2d298";
    line(ctx, px, 8, px, bottom);
    const labelX = Math.max(left, Math.min(right - 58, px - 29));
    ctx.fillStyle = "#343b46";
    ctx.fillRect(labelX, bottom + 3, 58, 21);
    ctx.textAlign = "center";
    ctx.fillStyle = "#fff";
    ctx.fillText((hoverMs / 1000).toFixed(3) + " s", labelX + 29, h - 14, 54);
  }
}

function drawWorm() {
  const { ctx, w, h } = setupCanvas($("worm"));
  const pad = 38;
  const frames = (analysis?.frames || []).filter(f => f.velocity != null && f.pace != null);
  const xMin = 40, xMax = 240, yMin = 1, yMax = 127;
  const sx = (v) => pad + (Math.max(xMin, Math.min(xMax, v)) - xMin) / (xMax - xMin) * (w - 2 * pad);
  const sy = (v) => h - pad - (Math.max(yMin, Math.min(yMax, v)) - yMin) / (yMax - yMin) * (h - 2 * pad);
  ctx.strokeStyle = "#2b3038"; ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const x = pad + i / 4 * (w - 2 * pad); ctx.beginPath(); ctx.moveTo(x, pad); ctx.lineTo(x, h - pad); ctx.stroke();
    const y = pad + i / 4 * (h - 2 * pad); ctx.beginPath(); ctx.moveTo(pad, y); ctx.lineTo(w - pad, y); ctx.stroke();
  }
  ctx.fillStyle = "#7f8794"; ctx.font = "11px system-ui";
  ctx.save(); ctx.translate(13, h / 2); ctx.rotate(-Math.PI / 2); ctx.textAlign = "center"; ctx.fillText("velocity →", 0, 0); ctx.restore();
  if (!frames.length) return;
  frames.forEach((f, i) => {
    if (i === 0) return;
    const alpha = 0.12 + 0.78 * (i / frames.length);
    ctx.strokeStyle = `rgba(167,243,208,${alpha})`;
    ctx.lineWidth = 1.5 + 2 * (i / frames.length);
    ctx.beginPath(); ctx.moveTo(sx(frames[i - 1].pace), sy(frames[i - 1].velocity)); ctx.lineTo(sx(f.pace), sy(f.velocity)); ctx.stroke();
  });
  const last = frames.at(-1);
  ctx.fillStyle = css("--accent"); ctx.beginPath(); ctx.arc(sx(last.pace), sy(last.velocity), 6, 0, Math.PI * 2); ctx.fill();
}

function updateView() {
  $("curvesView").setAttribute("aria-pressed", String(!rates));
  $("variabilityView").setAttribute("aria-pressed", String(rates));
  $("wormCard").hidden = !$("showWorm").checked;
  document.querySelector(".viz-grid").classList.toggle("with-worm", $("showWorm").checked);
  const events = $("showEvents").checked;
  $("viewNote").textContent = rates
    ? "Change per second above or below zero." + (events ? " Faint ticks mark note starts." : "")
    : events
      ? "Faint marks show individual velocities, attack intervals, note lengths and notes per second at each attack."
      : "Each line summarizes the notes in the smoothing window.";
  cursor = null;
  drawAll();
}

$("timeline").onpointermove = (event) => {
  cursor = event.offsetX;
  drawTimeline();
};
$("timeline").onpointerleave = () => {
  cursor = null;
  drawTimeline();
};
$("showEvents").onchange = $("showWorm").onchange = $("showPedals").onchange = updateView;
$("curvesView").onclick = () => { rates = false; updateView(); };
$("variabilityView").onclick = () => { rates = true; updateView(); };
window.addEventListener("resize", () => { cursor = null; drawAll(); });
updateView();
