import { pitchName } from "./alignment.mjs";
import { demoScore, scoreBytes } from "./score.js";
import { sameScore, savedPairs, takeSummary, profile, takeCsv } from "./take-data.mjs";
import { pedals, scorePedal } from "./pedals.mjs";

const $ = id => document.getElementById(id);
const format = value => value == null ? "—" : String(+value.toFixed(2));
const metrics = {
  deviation_ms: ["Timing deviations", "ms", "Positive values are late. Negative values are early."],
  velocity: ["Velocity", "MIDI", "Note-on velocity for each matched key."],
  duration: ["Key length", "ms", "Time from key press to release, independent of the pedal."],
  ...Object.fromEntries(pedals.map(({ key, label, cc }) => [key, [label + " · CC" + cc, "MIDI",
    "Depth from 0 to 127. The dashed line marks 64. Changes between matched onsets use estimated score positions."]])),
};
const palette = ["#07746f", "#bf5130", "#7351ab", "#2676b9", "#986508", "#a93879", "#60812a"];
const color = i => palette[i] ?? "hsl(" + (i * 137.5 % 360) + " 55% 40%)";

export class TakeComparison {
  constructor(worker, examples, download) {
    this.worker = worker;
    this.examples = examples;
    this.id = 0;
    this.metric = "deviation_ms";
    $("takeImport").onclick = () => $("takeFile").click();
    $("takeFile").onchange = e => {
      const file = e.target.files[0];
      if (file) this.read(file);
      e.target.value = "";
    };
    $("takeExample").onclick = () => {
      if (!this.demo) return this.read(null);
      const { references, index, first, last, selected } = this.demo;
      this.demo = null;
      this.references = references;
      this.selected = selected;
      this.populate(this.recordings, index);
      $("takeFrom").value = first;
      $("takeTo").value = last;
      this.invalidate();
    };
    $("takeScore").onchange = () => this.chooseScore();
    $("takeFrom").onchange = $("takeTo").onchange = () => this.invalidate();
    const rememberSelection = () => {
      this.selected = this.boxes.map(box => box.checked);
      this.invalidate();
    };
    $("takeList").onchange = rememberSelection;
    for (const id of ["takeAll", "takeNone"]) {
      $(id).onclick = () => {
        for (const box of this.boxes) box.checked = id === "takeAll";
        rememberSelection();
      };
    }
    $("takeAnalyze").onclick = () => this.run ? this.invalidate() : this.analyze();
    $("takeMetrics").onclick = e => {
      const key = e.target.dataset.key;
      if (!key || key === this.metric) return;
      this.metric = key;
      this.display();
    };
    $("takePrint").onclick = () => window.print();
    $("takeExport").onclick = () => download("score-takes.csv", takeCsv(this.score, this.notes, this.results), "text/csv");
    $("takePrev").onclick = () => this.inspect(this.cursor - 1);
    $("takeNext").onclick = () => this.inspect(this.cursor + 1);
    const chart = $("takeChart");
    chart.onpointerdown = chart.onpointermove = event => {
      if (!this.rows?.length) return;
      const bounds = chart.getBoundingClientRect();
      const px = (event.clientX - bounds.left) * this.width / bounds.width;
      const py = (event.clientY - bounds.top) * this.height / bounds.height;
      // Use the nearest written onset, then distinguish chord tones vertically.
      let nearest = 0, dx = Infinity, dy = Infinity;
      this.rows.forEach((row, i) => {
        const distance = Math.abs(row.x - px);
        if (distance > dx) return;
        const vertical = this.pedal ? Math.min(...row.values.map((v, j) =>
          v == null ? Infinity : Math.abs(this.pedalY(j, v) - py))) :
          row.mean == null ? Infinity : Math.abs(row.y - py);
        if (distance < dx || vertical < dy) {
          nearest = i;
          dx = distance;
          dy = vertical;
        }
      });
      if (this.cursor !== nearest) this.inspect(nearest);
    };
    chart.onkeydown = event => {
      if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
      event.preventDefault();
      this.inspect(this.cursor + (event.key === "ArrowRight" ? 1 : -1));
    };
    window.addEventListener("resize", () => this.draw());
    window.addEventListener("beforeprint", () => this.draw(true));
    window.addEventListener("afterprint", () => this.draw());
  }

  load(recordings, timeline) {
    this.recordings = recordings;
    this.timeline = timeline;
    this.demo = this.selected = null;
    this.references = [];
    for (const ref of [timeline, ...recordings.map(t => t.reference)]) {
      if (ref && !this.references.some(r => sameScore(r.score, ref.score))) this.references.push(ref);
    }
    this.populate(recordings);
  }

  close() {
    this.id++;
    this.run = this.results = this.rows = this.notes = this.score = this.traces = null;
    this.demo = this.selected = this.cells = null;
    this.recordings = this.timeline = this.sources = this.references = this.boxes = null;
    $("takeResults").hidden = true;
    $("takeChooser").hidden = true;
    $("takeStatus").textContent = "Loading saved performances…";
    for (const id of ["takeImport", "takeExample", "takeScore", "takeFrom", "takeTo", "takeAnalyze"]) $(id).disabled = true;
    $("takeList").replaceChildren();
    $("takeRows").replaceChildren();
    $("takeChart").replaceChildren();
  }

  async read(file) {
    const id = ++this.id;
    this.run = null;
    $("takeAnalyze").disabled = true;
    $("takeStatus").textContent = "Reading score…";
    this.importName = file?.name ?? "Demo phrase.musicxml";
    this.importDemo = !file;
    try {
      const bytes = await scoreBytes(file ?? await demoScore());
      if (id === this.id) this.worker.postMessage({ type: "takeScore", id, bytes }, [bytes.buffer]);
    } catch (error) {
      if (id === this.id) this.receive({ id, type: "takeScore", error: error.message });
    }
  }

  populate(sources, index = 0) {
    this.sources = sources;
    $("takeExample").textContent = this.demo ? "Back to recordings" : "Try 3 demo takes";
    $("takeExample").disabled = false;
    $("takeImport").disabled = !!this.demo;
    const select = $("takeScore");
    select.replaceChildren(...this.references.map(({ score }, i) =>
      new Option(score.name + " · " + score.notes.length + " notes", i)));
    if (!this.references.length) select.add(new Option("Import MusicXML or MIDI", ""));
    select.selectedIndex = index;
    select.disabled = this.references.length < 2;
    $("takeChooser").hidden = sources.length === 0;
    const list = $("takeList");
    list.replaceChildren();
    this.boxes = sources.map(source => {
      const label = document.createElement("label");
      const box = document.createElement("input");
      box.type = "checkbox";
      label.append(box, source.name);
      list.append(label);
      return box;
    });
    this.chooseScore();
  }

  chooseScore() {
    const ref = this.references[$("takeScore").value];
    this.score = ref?.score;
    for (const id of ["takeFrom", "takeTo"]) {
      const select = $(id);
      select.replaceChildren(...(this.score?.bars ?? []).map((bar, i) => new Option(bar.number, i)));
      select.disabled = !this.score;
      if (ref) select.value = id === "takeFrom" ? ref.first : ref.last;
    }
    this.boxes.forEach((box, i) => {
      const source = this.sources[i];
      const linked = sameScore(source.reference?.score, this.score) ||
        (source.current && sameScore(this.timeline?.score, this.score));
      box.checked = this.selected?.[i] ?? (!!this.demo || this.sources.length === 2 || !!(this.score && linked));
    });
    $("takeChooser").open = true;
    this.invalidate();
  }

  invalidate() {
    this.id++;
    this.run = this.results = this.rows = this.traces = null;
    $("takeResults").hidden = true;
    const count = this.boxes.filter(box => box.checked).length;
    $("takeCount").textContent = count + " of " + this.boxes.length + " takes selected";
    const problem = this.sources.length < 2 ? "Record and save two or more takes, or try the demo." :
      !this.score ? "Import one reference score for all selected recordings." :
      +$("takeFrom").value > +$("takeTo").value ? "Choose an end bar at or after the first bar." :
      count < 2 ? "Choose at least two recordings." : "";
    $("takeStatus").textContent = problem || "Each recording gets its own best-fit tempo.";
    $("takeAnalyze").disabled = !!problem;
    $("takeAnalyze").textContent = "Analyze takes";
  }

  analyze() {
    const first = +$("takeFrom").value, last = +$("takeTo").value;
    this.notes = [];
    this.score.notes.forEach((note, index) => {
      if (note.bar >= first && note.bar <= last) this.notes.push({ ...note, index });
    });
    if (!this.notes.length) {
      $("takeStatus").textContent = "No written notes in this range. Choose different bars.";
      return;
    }
    const selected = this.sources.filter((_, i) => this.boxes[i].checked);
    this.run = { first, last, selected, completed: [] };
    $("takeAnalyze").textContent = "Cancel";
    this.request();
  }

  // Queue one alignment at a time so that cancelling a batch only leaves one
  // request in flight. Results from older selections cannot replace a new run.
  request() {
    const { selected, completed, first, last } = this.run;
    const next = selected[completed.length];
    const reference = next.current ? this.timeline : next.reference;
    $("takeStatus").textContent = "Aligning take " + (completed.length + 1) + " of " + selected.length + "…";
    this.worker.postMessage({ type: "take", id: ++this.id, first, last,
      pairs: savedPairs(reference, this.score, first, last),
      notes: this.score.notes, events: next.events });
  }

  receive({ type, id, result, error }) {
    if (id !== this.id) return;
    if (type === "takeScore") {
      if (error) {
        if (this.results) {
          $("takeAnalyze").textContent = "Analyze takes";
          $("takeAnalyze").disabled = false;
        } else this.invalidate();
        $("takeStatus").textContent = error;
        return;
      }
      const score = { ...result, name: this.importName };
      const ref = { score, first: 0, last: score.bars.length - 1 };
      if (this.importDemo) {
        this.demo = { references: this.references, index: $("takeScore").selectedIndex,
          first: $("takeFrom").value, last: $("takeTo").value, selected: this.selected };
        this.selected = null;
        this.references = [ref];
      } else {
        this.references = [ref, ...this.references.filter(r => !sameScore(r.score, score))];
      }
      this.populate(this.demo ? this.examples(true) : this.recordings);
      if (this.demo) this.analyze();
      return;
    }
    const { selected, completed } = this.run;
    completed.push(takeSummary(selected[completed.length].name, result, this.notes.length, error));
    if (completed.length < selected.length) return this.request();
    this.results = completed;
    this.run = null;
    this.cursor = 0;
    $("takeAnalyze").textContent = "Analyze takes";
    $("takeChooser").open = false;
    const showGap = this.demo && selected.some(t => t.id === "example-c") && this.notes.some(n => n.index === 5);
    $("takeStatus").textContent = showGap ? "Demo take C substitutes one note to illustrate a gap." :
      "Aligned " + completed.filter(t => t.byNote.size).length + " of " + selected.length + " takes.";
    $("takeResults").hidden = false;
    this.display();
  }

  display() {
    for (const button of $("takeMetrics").children) {
      const key = button.dataset.key;
      button.hidden = pedals.some(p => p.key === key) && !this.results.some(t => t.pedals?.[key]?.length);
      if (button.hidden && key === this.metric) this.metric = "deviation_ms";
    }
    for (const button of $("takeMetrics").children) button.setAttribute("aria-pressed", button.dataset.key === this.metric);
    this.pedal = pedals.find(p => p.key === this.metric);
    this.traces = this.pedal ? this.results.map(t => scorePedal(this.notes, t, this.metric)) : null;
    $("takeMean").hidden = !!this.pedal;
    this.rows = profile(this.notes, this.results, this.metric);
    const [title, unit, subtitle] = metrics[this.metric];
    const count = this.results.length;
    const shared = this.rows.filter(row => row.count === count).length;
    $("takeTitle").textContent = title;
    $("takeDescription").textContent = unit + " · " + subtitle;
    $("takeValue").textContent = this.pedal ? "Depth at strike" : "At note (" + unit + ")";
    const first = $("takeFrom").selectedOptions[0], last = $("takeTo").selectedOptions[0];
    const range = first.value === last.value ? "Bar " + first.text : "Bars " + first.text + "–" + last.text;
    $("takeCaption").textContent = this.score.name + " · " + range + " · " + count + " takes · " + shared + " of " +
      this.rows.length + " notes measured in every take";
    const warnings = [...(this.score.warnings ?? [])];
    if (this.pedal && this.results.some(t => !t.error && !t.pedals?.[this.metric]?.length)) {
      warnings.push("A dash indicates missing pedal data or an unmatched note.");
    }
    if (this.results.some(t => !t.error && t.low)) warnings.push("Low match coverage. Check the highlighted takes and bar range.");
    if (this.metric === "deviation_ms" && this.results.some(t => t.rms == null && !t.error)) {
      warnings.push("Timing needs three matched strikes spanning at least two score positions in each take.");
    }
    if (!this.rows.some(row => row.count >= 2)) warnings.push("No notes have this measurement in two takes.");
    $("takeWarning").textContent = warnings.join(" ");
    $("takeWarning").hidden = !warnings.length;
    $("takeRows").replaceChildren();
    this.cells = this.results.map((take, i) => {
      const row = $("takeRows").insertRow();
      row.classList.toggle("low", !!(take.error || take.low));
      const name = row.insertCell();
      const line = document.createElement("span");
      line.className = "sample-line";
      line.style.color = color(i);
      name.append(line, (this.pedal ? (i + 1) + " · " : "") + take.name);
      if (take.error) {
        const cell = row.insertCell();
        cell.colSpan = 6;
        cell.textContent = take.error;
        return null;
      }
      for (const value of [take.byNote.size, take.missed, take.extra, format(take.fit?.bpm), format(take.rms)]) {
        row.insertCell().textContent = value;
      }
      const current = row.insertCell();
      for (const cell of row.cells) {
        cell.dataset.label = row.closest("table").tHead.rows[0].cells[cell.cellIndex].textContent;
      }
      return current;
    });
    this.draw();
  }

  inspect(index) {
    if (!this.rows?.length) return;
    const i = this.cursor = Math.max(0, Math.min(this.rows.length - 1, index));
    const { note, count, mean, values, iqr, x } = this.rows[i];
    $("takePrev").disabled = i === 0;
    $("takeNext").disabled = i === this.rows.length - 1;
    $("takeNote").textContent = "Bar " + this.score.bars[note.bar].number + " · Beat " + format(note.beat) +
      " · " + pitchName(note.pitch) + " · Note " + (note.index + 1);
    $("takeStats").textContent = count + "/" + this.results.length + " takes · Mean " + format(mean) +
      " · IQR " + format(iqr) + " " + metrics[this.metric][1];
    this.cells.forEach((cell, j) => {
      if (cell) cell.textContent = format(values[j]);
      if (this.pedal) {
        const dot = $("pedalDot" + j);
        dot.setAttribute("visibility", values[j] == null ? "hidden" : "visible");
        if (values[j] != null) dot.setAttribute("cy", this.pedalY(j, values[j]));
      }
    });
    $("takeGuide")?.setAttribute("transform", "translate(" + x + " 0)");
  }

  draw(print = false) {
    if (!this.rows || $("takesView").hidden) return;
    const chart = $("takeChart");
    const width = this.width = print ? 1100 : Math.max(325, chart.clientWidth);
    const height = this.height = this.pedal ? 74 + this.results.length * (print ? 72 : 98) :
      print ? 300 : Math.max(250, Math.min(370, width * .28));
    const left = 55, right = width - 22, top = 14;
    const first = this.notes[0].q, span = this.notes.at(-1).q - first;
    const x = q => span ? left + (q - first) / span * (right - left) : (left + right) / 2;
    // On short single-line passages such as scales, label every written pitch.
    const pitches = this.notes.every((n, i) => !i || x(n.q) - x(this.notes[i - 1].q) >= 38);
    const bottom = height - (pitches ? 52 : 35);
    let peak = 1;
    for (const row of this.rows) {
      for (const value of row.values) if (value != null) peak = Math.max(peak, Math.abs(value));
    }
    const unit = 10 ** Math.floor(Math.log10(peak));
    const max = this.metric === "velocity" ? 128 : Math.ceil(peak / unit * 2) * unit / 2;
    const min = this.metric === "deviation_ms" ? -max : 0;
    const y = v => bottom - (v - min) / (max - min) * (bottom - top);
    const markup = [];
    for (let i = 0; !this.pedal && i <= 4; i++) {
      const tick = min + i * (max - min) / 4;
      markup.push('<path class="' + (tick === 0 ? 'zero' : 'guide') + '" d="M' + left + ' ' + y(tick) +
        'H' + right + '"/><text x="' + (left - 8) + '" y="' + (y(tick) + 4) + '" text-anchor="end">' + format(tick) + '</text>');
    }
    let labelX = -Infinity;
    for (const bar of this.score.bars) {
      if (bar.q < first || bar.q > first + span || x(bar.q) - labelX < 64) continue;
      labelX = x(bar.q);
      markup.push('<path class="guide" d="M' + labelX + ' ' + top + 'V' + bottom + '"/>');
      // Bar numbers can be arbitrary strings in an imported score.
      const label = document.createElement("span");
      label.textContent = "Bar " + bar.number;
      markup.push('<text x="' + labelX + '" y="' + (height - 11) + '" text-anchor="middle">' + label.innerHTML + '</text>');
    }
    for (const row of this.rows) {
      row.x = x(row.note.q);
      row.y = row.mean == null ? null : y(row.mean);
      if (pitches) markup.push('<text x="' + row.x + '" y="' + (bottom + 21) +
        '" text-anchor="middle">' + pitchName(row.note.pitch) + '</text>');
    }
    const series = this.results.length;
    for (let j = 0; !this.pedal && j <= series; j++) {
      const isMean = j === series;
      const path = [], dots = [];
      let join = false;
      for (const row of this.rows) {
        const v = isMean ? row.mean : row.values[j];
        if (v == null) { join = false; continue; }
        const px = row.x.toFixed(2), py = y(v).toFixed(2);
        path.push((join ? "L" : "M") + px + " " + py);
        join = true;
        if (this.rows.length < width / 8) dots.push('<circle cx="' + px + '" cy="' + py + '" r="3"/>');
      }
      markup.push('<g class="' + (isMean ? 'mean' : 'take') + '" color="' + (isMean ? '#192c33' : color(j)) +
        '"><path d="' + path.join("") + '"/>' + dots.join("") + '</g>');
    }
    if (this.pedal) this.drawPedals(markup, x, left, right, top, bottom);
    else markup.push('<path id="takeGuide" d="M0 ' + top + 'V' + bottom + '"/>');
    chart.setAttribute("viewBox", "0 0 " + width + " " + height);
    chart.innerHTML = markup.join("");
    this.inspect(this.cursor);
  }

  drawPedals(markup, x, left, right, top, bottom) {
    const height = (bottom - top) / this.results.length;
    const y = this.pedalY = (j, v) => top + (j + 1) * height - 8 - v / 127 * (height - 16);
    const dots = [];
    this.traces.forEach((segments, j) => {
      const mid = y(j, 64), floor = y(j, 0), tint = color(j);
      markup.push(`<g color="${tint}">
        <path class="guide" d="M${left} ${floor}H${right}"/>
        <path class="zero" d="M${left} ${mid}H${right}"/>
        <text x="12" y="${mid + 4}" class="pedal-index">${j + 1}</text>
        <text x="${left - 7}" y="${y(j, 127) + 4}" text-anchor="end">127</text>
        <text x="${left - 7}" y="${floor + 4}" text-anchor="end">0</text>`);
      if (!segments.length) markup.push(`<text x="${left + 6}" y="${mid - 8}">No data</text>`);
      for (const segment of segments) {
        const start = x(segment[0][0]);
        const path = segment.map(([q, v], i) => (i ? "H" : "M") + x(q).toFixed(2) +
          (i ? "V" : " ") + y(j, v).toFixed(2)).join("");
        if (segment.length === 1) {
          markup.push(`<circle cx="${start}" cy="${y(j, segment[0][1])}" r="2" fill="currentColor"/>`);
        } else {
          markup.push(`<path class="pedal-fill" d="${path}V${floor}H${start}Z"/>
            <path stroke-width="1.5" d="${path}"/>`);
        }
      }
      markup.push("</g>");
      dots.push(`<circle id="pedalDot${j}" r="4" fill="${tint}" stroke="white" stroke-width="1.5"/>`);
    });
    markup.push(`<g id="takeGuide"><path d="M0 ${top}V${bottom}"/>${dots.join("")}</g>`);
  }
}
