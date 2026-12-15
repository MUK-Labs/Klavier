// The handles always operate on the currently displayed version of the take.
const $ = id => document.getElementById(id);
const canvas = $("timeline");
const chart = canvas.parentElement;
const overlay = $("selection");
const action = $("selectionAction");
const handles = { startMs: $("selectionStart"), endMs: $("selectionEnd") };
let geometry;
let range = null;
let drag = null;
let enabled = false;
let count;
let commit;

const clamp = (v, min, max) => Math.max(min, Math.min(v, max));
const labelTime = ms => (ms / 1000).toFixed(3) + " s";

export function selectionRange() {
  return range;
}

export function layoutSelection(left, right, duration, start, end) {
  const x = canvas.offsetLeft + left;
  const width = right - left;
  if (geometry?.x === x && geometry.width === width &&
      geometry.duration === duration && geometry.start === start && geometry.end === end) return;
  geometry = { x, width, duration, start, end };
  render(drag?.draft ?? range);
}

export function showSelection(value, editable, noteCount) {
  range = value;
  count = noteCount;
  enabled = editable && geometry?.duration > 0;
  action.disabled = !enabled;
  $("zoomFit").disabled = !value || !enabled;
  canvas.classList.toggle("selectable", enabled);
  if (!drag) render(range);
}

function render(value) {
  overlay.hidden = !value;
  $("variationScope").hidden = !value;
  action.textContent = value ? "Clear selection" : "Select section";
  action.title = value ? "Apply the current variation to the entire take" : "Select the middle of the take";
  if (!value) {
    $("selectionLabel").textContent = "Drag across the timeline to select a section.";
    return;
  }
  const { x, width, duration, start, end } = geometry;
  const { startMs, endMs } = value;
  const left = width * (clamp(startMs, start, end) - start) / (end - start);
  const span = width * (clamp(endMs, start, end) - start) / (end - start) - left;
  overlay.hidden = endMs < start || startMs > end;
  handles.startMs.hidden = startMs < start;
  handles.endMs.hidden = endMs > end;
  overlay.style.left = (x + left) + "px";
  overlay.style.width = span + "px";
  overlay.classList.toggle("narrow", span < 22);
  const notes = drag || count == null ? "" : ` · ${count} note${count === 1 ? "" : "s"}`;
  $("selectionLabel").textContent = `${labelTime(startMs)} – ${labelTime(endMs)}${notes}`;
  for (const [key, handle] of Object.entries(handles)) {
    handle.setAttribute("aria-valuemin", key === "startMs" ? 0 : startMs);
    handle.setAttribute("aria-valuemax", key === "endMs" ? duration : endMs);
    handle.setAttribute("aria-valuenow", value[key]);
    handle.setAttribute("aria-valuetext", labelTime(value[key]));
  }
}

function timeAt(event) {
  const { left } = canvas.getBoundingClientRect();
  const local = event.clientX - left - (geometry.x - canvas.offsetLeft);
  return Math.min(geometry.duration, geometry.start + clamp(local / geometry.width, 0, 1) * (geometry.end - geometry.start));
}

function resize(key, ms) {
  const min = Math.min(1, geometry.duration);
  return key === "startMs"
    ? { ...range, startMs: clamp(ms, 0, range.endMs - min) }
    : { ...range, endMs: clamp(ms, range.startMs + min, geometry.duration) };
}

function finish(event, cancel = false) {
  if (!drag || drag.id !== event.pointerId) return;
  const { draft, moved, edge } = drag;
  drag = null;
  chart.classList.remove("selecting");
  if (chart.hasPointerCapture(event.pointerId)) chart.releasePointerCapture(event.pointerId);
  if (!cancel && moved && draft.endMs > draft.startMs) commit(draft, !edge);
  else render(range);
}

export function setupSelection(onChange) {
  commit = onChange;
  action.onclick = () => {
    const quarter = (Math.min(geometry.duration, geometry.end) - geometry.start) / 4;
    commit(range ? null : { startMs: geometry.start + quarter, endMs: geometry.start + 3 * quarter });
  };
  chart.addEventListener("pointerdown", event => {
    if (!enabled || drag || event.button !== 0 || !event.isPrimary) return;
    const edge = Object.keys(handles).find(key => handles[key] === event.target);
    if (!edge && event.target !== canvas) return;
    const anchor = timeAt(event);
    event.preventDefault();
    chart.setPointerCapture(event.pointerId);
    chart.classList.add("selecting");
    drag = { id: event.pointerId, edge, anchor, x: event.clientX, draft: range, moved: false };
  });
  chart.addEventListener("pointermove", event => {
    if (!drag || drag.id !== event.pointerId) return;
    if (!drag.moved && Math.abs(event.clientX - drag.x) < 2) return;
    drag.moved = true;
    const t = timeAt(event);
    const { edge, anchor } = drag;
    drag.draft = edge ? resize(edge, range[edge] + t - anchor) :
      { startMs: Math.min(t, anchor), endMs: Math.max(t, anchor) };
    render(drag.draft);
  });
  chart.addEventListener("pointerup", event => finish(event));
  chart.addEventListener("lostpointercapture", event => finish(event, true));
  chart.addEventListener("pointercancel", event => finish(event, true));
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && drag) finish({ pointerId: drag.id }, true);
  });
  for (const [edge, handle] of Object.entries(handles)) {
    handle.onkeydown = event => {
      if (!range || drag) return;
      const step = event.shiftKey ? 100 : 10;
      const targets = {
        ArrowLeft: range[edge] - step, ArrowRight: range[edge] + step,
        ArrowUp: range[edge] + step, ArrowDown: range[edge] - step,
        Home: 0, End: geometry.duration,
      };
      if (!Object.hasOwn(targets, event.key)) return;
      event.preventDefault();
      commit(resize(edge, targets[event.key]));
    };
  }
}
