import { layoutSelection } from "./selection.js";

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

// Move a separate line so playback never redraws thousands of MIDI marks per frame.
export function setPlayhead(ms) {
  const head = $("playhead");
  head.hidden = ms == null;
  if (!head.hidden) head.style.transform = `translateX(${playheadX(ms)}px)`;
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
  if (!analysis) ranges.clear();
  drawTimeline();
  if (!$("wormCard").hidden) drawWorm();
}

function updateReadouts(frames, selected) {
  for (const lane of lanes) {
    const key = field(lane);
    const frame = selected || frames.findLast(f => f.t <= analysis.summary.duration_ms && f[key] != null);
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

function dot(ctx, x, y, radius) {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();
}

// Fill one path per lane so overlapping notes never obscure the curve.
function drawEvents(ctx, key, x, y, bottom) {
  if (!analysis || !$("showEvents").checked) return;
  const { notes, attacks } = analysis;
  const marks = new Path2D();
  function point(px, py) {
    marks.moveTo(px + 3.5, py);
    marks.arc(px, py, 3.5, 0, Math.PI * 2);
  }
  if (rates || key === "pace" || key === "density") {
    // Include each strike, even in a spread chord or the final attack without an IOI.
    for (const note of notes) marks.rect(x(note.onset) - 1, bottom - 6, 2, 6);
  }
  if (!rates && key === "velocity") {
    for (const note of notes) {
      const px = x(note.onset), py = y(note.velocity);
      marks.rect(px - 0.7, py, 1.4, bottom - py);
      point(px, py);
    }
  } else if (!rates && key === "articulation") {
    for (const note of notes) {
      const px = x(note.onset);
      const py = note.articulation == null ? bottom - 2 : y(note.articulation);
      marks.rect(px, py - 2.5, Math.max(1, x(note.offset) - px), 5);
      marks.rect(px, py - 5, 2, 10);
    }
  } else if (!rates) {
    for (const attack of attacks) {
      if (!attack.ioi_ms) continue;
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
  const left = w < 360 ? 26 : 40, right = w - 12, top = 8, bottom = h - 28;
  const laneHeight = (bottom - top) / lanes.length;
  const end = Math.max(1000, analysis?.summary.duration_ms || 0);
  layoutSelection(left, right, analysis?.summary.duration_ms || 0, end);
  const x = t => left + t / end * (right - left);
  const offset = $("timeline").offsetLeft;
  playheadX = t => offset + x(Math.min(t, end));
  const step = analysis?.analysis.step_ms || 200;
  const selected = cursor == null || cursor < left || cursor > right ? null :
    frames[Math.min(Math.floor(end / step), Math.round((cursor - left) / (right - left) * end / step))];
  updateReadouts(frames, selected || playbackFrame);
  const muted = css("--muted");
  ctx.font = "11px system-ui";
  ctx.textBaseline = "middle";
  const ticks = Math.max(2, Math.min(12, Math.floor((right - left) / 95)));
  for (let i = 0; i <= ticks; i++) {
    const t = end * i / ticks;
    ctx.strokeStyle = "#252930";
    line(ctx, x(t), top, x(t), bottom);
    ctx.fillStyle = muted;
    ctx.textAlign = i === ticks ? "right" : i ? "center" : "left";
    ctx.fillText((t / 1000).toFixed(end < 10000 ? 1 : 0) + "s", x(t), h - 14);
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
    ctx.rect(left - 4, start, right - left + 8, laneHeight);
    ctx.clip();
    ctx.fillStyle = ctx.strokeStyle = color;
    drawEvents(ctx, lane.key, x, y, floor);
    ctx.lineWidth = 2.3;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.beginPath();
    let started = false;
    for (const frame of frames) {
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
  if (selected) {
    const px = x(selected.t);
    ctx.strokeStyle = "#b8c2d298";
    line(ctx, px, top, px, bottom);
    const labelX = Math.max(left, Math.min(right - 58, px - 29));
    ctx.fillStyle = "#343b46";
    ctx.fillRect(labelX, bottom + 3, 58, 21);
    ctx.textAlign = "center";
    ctx.fillStyle = "#fff";
    ctx.fillText((selected.t / 1000).toFixed(1) + " s", labelX + 29, h - 14);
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
$("showEvents").onchange = $("showWorm").onchange = updateView;
$("curvesView").onclick = () => { rates = false; updateView(); };
$("variabilityView").onclick = () => { rates = true; updateView(); };
window.addEventListener("resize", () => { cursor = null; drawAll(); });
updateView();
