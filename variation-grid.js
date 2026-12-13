import { variationGrid, variationControls } from "./variations.mjs";
import { BlindTest } from "./blind-test.js";

const $ = id => document.getElementById(id);
const gain = n => Number(n.toFixed(2)) + "×";
const units = { velocity: "Velocity", pace: "Attack intervals", articulation: "Note lengths", density: "Notes per second at each attack", microtiming: "Deviation from score timing (ms)" };

function axisFields(id, label, lanes) {
  const box = document.createElement("div");
  box.className = "grid-axis";
  const name = "grid" + id;
  box.innerHTML = `
    <label class="axis-name">${label}
      <select id="${name}" aria-label="${label} measurement">
        ${id === "Y" ? '<option value="">None</option>' : ""}
        ${lanes.map(lane => `<option value="${lane.key}">${lane.label}</option>`).join("")}
      </select>
    </label>
    <div class="grid-range">
      <div class="range-ends">
        <label>From <input type="number" step=".01" min="0" max="2" value="0" required aria-label="${label} minimum gain"></label>
        <label>To <input type="number" step=".01" min="0" max="2" value="2" required aria-label="${label} maximum gain"></label>
      </div>
      <div class="dual-slider">
        <input type="range" min="0" max="2" step=".01" value="0" aria-label="${label} range start">
        <input type="range" min="0" max="2" step=".01" value="2" aria-label="${label} range end">
      </div>
    </div>`;
  $("gridAxes").append(box);
  const select = $(name);
  const [min, max, lower, upper] = box.querySelectorAll("input");
  function paint() {
    box.style.setProperty("--from", lower.value / lower.max * 100 + "%");
    box.style.setProperty("--to", upper.value / upper.max * 100 + "%");
  }
  for (const [field, slider] of [[min, lower], [max, upper]]) {
    field.oninput = () => { slider.value = field.value; paint(); };
    slider.oninput = () => {
      slider.value = slider === lower ? Math.min(+slider.value, +upper.value - .01) :
        Math.max(+slider.value, +lower.value + .01);
      field.value = slider.value;
      paint();
    };
  }
  return {
    select,
    refresh(other) {
      const limit = select.value === "microtiming" ? 5 : 2;
      if (+upper.max !== limit) {
        for (const field of [min, max, lower, upper]) field.max = limit;
        min.value = lower.value = 0;
        max.value = upper.value = limit;
      }
      paint();
      for (const option of select.options) option.disabled = option.hidden || option.value === other.value;
      box.style.setProperty("--lane", select.value ? `var(--${select.value})` : "var(--muted)");
      box.querySelector(".grid-range").hidden = !select.value;
      for (const field of [min, max, lower, upper]) field.disabled = !select.value;
    },
    read: () => select.value ? { key: select.value, min: min.valueAsNumber, max: max.valueAsNumber } : null,
  };
}

// For odd counts, balance the space on either side of the reference.
function tracks(values) {
  if (values.length === 1) return "1fr";
  const center = values.indexOf(1);
  const left = center, right = values.length - center - 1;
  const half = Math.max(left, right);
  const side = n => n ? `repeat(${n}, minmax(0, ${half / n}fr))` : "1fr";
  return side(left) + " minmax(0, 1fr) " + side(right);
}

function sparkline(values, peak, signed) {
  if (!values.length) return "";
  const points = values.length === 1 ? [values[0], values[0]] : values;
  return points.map((value, i) => (i ? "L" : "M") + (100 * i / (points.length - 1)).toFixed(2) +
    " " + (signed ? 12.5 - 10.5 * value / peak : 23 - 21 * value / peak).toFixed(2)).join("");
}

export class VariationGrid {
  constructor(lanes, worker, callbacks) {
    this.worker = worker;
    this.callbacks = callbacks;
    this.blind = new BlindTest({
      pick: (cell, play) => this.pick(cell, play),
      stop: callbacks.stop,
      back: () => this.backToGrid(),
    });
    $("blindSetup").onclick = () => {
      this.beforeTest = this.selected;
      this.blind.configure(this.cells);
    };
    this.names = Object.fromEntries(lanes.map(lane => [lane.key, lane.label]));
    this.x = axisFields("X", "Horizontal", lanes);
    this.y = axisFields("Y", "Vertical", lanes);
    this.id = 0;
    this.refreshAxes = () => {
      this.x.refresh(this.y.select);
      this.y.refresh(this.x.select);
    };
    this.x.select.onchange = this.y.select.onchange = this.refreshAxes;
    this.refreshAxes();
    $("gridSetupToggle").onclick = () => {
      const expanded = $("gridForm").classList.toggle("expanded");
      $("gridSetupToggle").setAttribute("aria-expanded", String(expanded));
    };
    $("gridForm").onsubmit = event => {
      event.preventDefault();
      this.generate();
    };
    $("gridForm").oninput = () => { $("gridError").hidden = true; };
    $("useVariation").onclick = () => callbacks.apply(variationControls(this.settings.controls, this.selected.values));
    $("gridMatrix").onkeydown = event => {
      const current = this.cells.find(c => c.button === event.target);
      if (!current) return;
      const delta = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] }[event.key];
      if (!delta) return;
      event.preventDefault();
      this.cells.find(c => c.column === current.column + delta[0] && c.row === current.row + delta[1])?.button.focus();
    };
  }

  get active() { return !$("gridView").hidden || this.blind.active; }
  get analysis() { return this.selected?.analysis; }

  backToGrid() {
    this.callbacks.stop();
    this.blind.end();
    this.pick(this.beforeTest, false);
    $("blindSetup").focus();
  }

  setView(open) {
    $("gridView").hidden = !open;
    $("performanceView").hidden = open;
    $("timelineTab").setAttribute("aria-pressed", String(!open));
    $("gridTab").setAttribute("aria-pressed", String(open));
    document.body.classList.toggle("in-grid", open);
  }

  open(events, settings, title, noteCount) {
    this.events = events;
    this.settings = settings;
    for (const { select } of [this.x, this.y]) {
      const option = select.querySelector('[value="microtiming"]');
      option.hidden = !settings.positions;
      if (option.hidden && option.selected) {
        select.value = select === this.y ? "" : (this.y.select.value === "velocity" ? "pace" : "velocity");
      }
    }
    this.refreshAxes();
    this.setView(true);
    $("gridTake").textContent = title + " · " + noteCount + (settings.selection ? " selected" : "") +
      (noteCount === 1 ? " note" : " notes");
    this.generate();
  }

  close() {
    this.id++;
    this.worker.postMessage({ type: "grid", close: true });
    this.blind.reset();
    this.beforeTest = null;
    this.cells = this.selected = this.events = this.settings = this.busy = null;
    $("gridMatrix").replaceChildren();
    // Discard incomplete field edits so reopening always has a usable grid.
    for (const [field, value] of this.lastInputs) if (field.tagName === "SELECT") field.value = value;
    this.refreshAxes();
    for (const [field, value] of this.lastInputs) if (field.tagName === "INPUT") field.value = value;
    this.refreshAxes();
    this.setView(false);
  }

  generate() {
    const x = this.x.read(), y = this.y.read();
    let layout;
    try {
      layout = variationGrid($("gridCount").valueAsNumber, x, y);
    } catch (error) {
      $("gridError").hidden = false;
      $("gridError").textContent = error.message;
      return;
    }
    $("gridError").hidden = true;
    this.blind.reset();
    this.beforeTest = null;
    $("gridForm").classList.remove("expanded");
    $("gridSetupToggle").setAttribute("aria-expanded", "false");
    this.lastInputs = [...$("gridForm").querySelectorAll("input, select")].map(field => [field, field.value]);
    this.keys = y ? [x.key, y.key] : [x.key];
    this.cells = layout.cells;
    this.selected = this.cells.find(cell => cell.original);
    this.busy = null;
    this.remaining = this.cells.length;
    this.cacheAll = this.cells.length * this.events.length <= 60000;
    this.peaks = { velocity: 127, pace: 1, density: 1, articulation: 1, microtiming: 1 };
    this.build(layout);
    this.pick(this.selected, false);
  }

  build({ columns, rows, cells }) {
    const matrix = $("gridMatrix");
    const two = rows.length > 1;
    matrix.replaceChildren();
    matrix.classList.toggle("two", two);
    matrix.style.gridTemplateColumns = (two ? "var(--tick-width) " : "") + tracks(columns);
    matrix.style.gridTemplateRows = "26px " + tracks(rows);
    matrix.style.setProperty("--columns", Math.max(3, columns.length));
    matrix.style.setProperty("--rows", two ? Math.max(3, rows.length) : 1);
    $("gridLegend").innerHTML = this.keys.map((key, i) =>
      `<span class="${key}" title="${units[key]}">${this.names[key]} ${i ? "↑" : "→"}</span>`).join("");
    const startX = (two ? 2 : 1) + (columns[0] === 1 ? 1 : 0);
    const label = (n, key, column, row) => {
      const node = document.createElement("span");
      node.className = "grid-tick " + key + (row === 1 ? " top" : " side");
      node.textContent = gain(n);
      node.style.gridArea = row + " / " + column;
      matrix.append(node);
    };
    columns.forEach((value, i) => label(value, this.keys[0], startX + i, 1));
    if (two) rows.forEach((value, i) => label(value, this.keys[1], 1, 2 + i));
    for (const cell of cells) {
      const button = document.createElement("button");
      cell.button = button;
      cell.label = cell.original ? "Original recording" : this.keys.map(key =>
        this.names[key] + " " + gain(cell.values[key])).join(" · ");
      button.className = "grid-cell" + (cell.original ? " reference" : "");
      button.setAttribute("aria-label", cell.label);
      button.setAttribute("aria-pressed", "false");
      button.title = cell.label;
      button.style.gridArea = (2 + cell.row) + " / " + (startX + cell.column);
      button.innerHTML = `<span class="cell-action"><span class="cell-play" aria-hidden="true">▶</span>` +
        (cell.original ? "<strong>Original</strong>" : "") + "</span>" +
        `<span class="cell-series" aria-hidden="true">${this.keys.map(key =>
          `<svg class="${key}" viewBox="0 0 100 25" preserveAspectRatio="none"><path /></svg>`).join("")}</span>`;
      button.onclick = () => this.pick(cell, true);
      matrix.append(button);
    }
    const scroll = matrix.parentElement;
    scroll.scrollLeft = (scroll.scrollWidth - scroll.clientWidth) / 2;
    scroll.scrollTop = (scroll.scrollHeight - scroll.clientHeight) / 2;
    this.updateTotal();
  }

  pick(cell, play) {
    if (play && this.selected === cell && this.callbacks.toggleActive()) return;
    // Keep the grid's last visible selection unchanged during blind listening.
    if (!this.blind.active) {
      const previous = this.selected.button;
      previous.setAttribute("aria-pressed", "false");
      previous.querySelector(".cell-play").textContent = "▶";
      previous.style.removeProperty("--progress");
      cell.button.setAttribute("aria-pressed", "true");
      $("gridPicked").textContent = cell.label;
    }
    if (!this.cacheAll && this.selected !== cell) this.selected.analysis = null;
    this.selected = cell;
    this.callbacks.pick(play);
    this.request();
  }

  // At most one background thumbnail is in flight. A clicked cell takes
  // priority, and on long recordings only the selected cell keeps its MIDI.
  request() {
    if (this.busy || !this.active) return;
    const cell = !this.analysis ? this.selected : this.cells.find(c => !c.series);
    if (!cell) return;
    const first = this.remaining === this.cells.length;
    this.busy = cell;
    const controls = variationControls(this.settings.controls, cell.values);
    this.worker.postMessage({
      type: "grid", id: ++this.id,
      events: first ? this.events : undefined, settings: first ? this.settings : undefined,
      controls: Object.fromEntries(this.keys.map(key => [key, controls[key]])),
      includeMidi: cell === this.selected || this.cacheAll,
    });
  }

  receive({ id, result, error }) {
    if (!this.active || id !== this.id) return;
    const cell = this.busy;
    this.busy = null;
    if (error) {
      $("gridError").hidden = false;
      $("gridError").textContent = "Could not generate this variation. " + error;
      this.callbacks.stop();
      if (this.blind.active) $("blindHint").textContent = "Could not prepare this sample. Choose it again to retry.";
      return;
    }
    const newPreview = !cell.series;
    if (newPreview) this.remaining--;
    cell.series = result.series;
    cell.limited = result.limited;
    for (const key of this.keys) this.peaks[key] = Math.max(this.peaks[key], ...cell.series[key].map(Math.abs));
    if (result.summary && (this.cacheAll || cell === this.selected)) cell.analysis = result;
    this.plot(cell);
    if (!this.remaining && newPreview) {
      for (const other of this.cells) this.plot(other);
    }
    this.updateTotal();
    if (cell === this.selected && cell.analysis) this.callbacks.ready();
    this.request();
  }

  plot(cell) {
    cell.button.querySelectorAll("path").forEach((path, i) => {
      const key = this.keys[i];
      path.setAttribute("d", sparkline(cell.series[key], this.peaks[key], key === "microtiming"));
    });
    cell.button.classList.add("ready");
  }

  updateTotal() {
    const n = this.cells.length - 1;
    $("gridTotal").textContent = this.remaining ? `Generating ${this.cells.length - this.remaining} / ${this.cells.length}` :
      `${n} variation${n === 1 ? "" : "s"} + original`;
  }

  transport(player, output, pending) {
    if (!this.selected) return;
    if (this.blind.active) return this.blind.transport(player, output, pending);
    const { button, limited, series } = this.selected;
    button.querySelector(".cell-play").textContent = player.playing ? "Ⅱ" : pending ? "…" : "▶";
    if (!player.active) button.style.removeProperty("--progress");
    const empty = series && this.keys.some(key => !series[key].length);
    $("gridHint").textContent = !output ? "Choose a MIDI output to play a cell." :
      pending ? "Preparing playback…" : empty ? "Pace and density need two complete attacks." :
      limited ? `${limited} adjustment${limited === 1 ? "" : "s"} limited.` :
      "Click a cell to play. Use Space to pause or resume.";
  }

  progress(position, range) {
    if (this.blind.active) return;
    const start = range?.startMs ?? 0;
    const end = range?.endMs ?? this.analysis.summary.duration_ms;
    this.selected.button.style.setProperty("--progress", (position - start) / Math.max(1, end - start) * 100 + "%");
  }
}
