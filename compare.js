import { TakeComparison } from "./takes.js";
import { pedals } from "./pedals.mjs";

const $ = id => document.getElementById(id);
const selectors = ["A", "B"].map(key => $("compare" + key));
const metrics = {
  velocity: ["Velocity", "Note-on velocity", "MIDI"],
  pace: ["Pace", "60,000 divided by the recorded inter-onset interval in milliseconds", "BPM"],
  interval: ["Pace", "Time between consecutive attack centers", "ms"],
  length: ["Articulation", "Time from key press to release", "ms"],
  ratio: ["Articulation", "Note length divided by time to the next attack", "ratio"],
  density: ["Density", "Notes in each attack divided by seconds to the next attack", "notes/s"],
  ...Object.fromEntries(pedals.map(({ key, label, cc }) =>
    [key, [label, "CC" + cc + " depth at each key strike", "MIDI"]])),
};
const units = {
  pace: [["pace", "BPM proxy"], ["interval", "Interval (ms)"]],
  articulation: [["length", "Note length (ms)"], ["ratio", "Duration ratio"]],
  pedals: pedals.map(({ key, label }) => [key, label]),
};
const format = value => String(+value.toFixed(2));
const average = values => values.reduce((a, b) => a + b, 0) / values.length;
const pitch = n => ["C","C♯","D","E♭","E","F","F♯","G","A♭","A","B♭","B"][n % 12] + (Math.floor(n / 12) - 1);

function plottedPoints(samples, key, width) {
  const valid = samples.filter(row => row[key]);
  const radius = Math.floor(width / 2);
  return valid.map((row, i) => {
    const window = valid.slice(Math.max(0, i - radius), i + radius + 1);
    const values = [0, 1].map(side => average(window.map(point => point[key][side])));
    return { x: row.x, pitches: row.pitches, values, raw: row[key] };
  });
}

function tickScale(points) {
  let lo = Infinity, hi = -Infinity;
  for (const { values } of points) {
    lo = Math.min(lo, ...values);
    hi = Math.max(hi, ...values);
  }
  const span = Math.max(.1, (hi - lo) || Math.max(1, hi * 0.1));
  const step = Math.pow(10, Math.floor(Math.log10(span / 5)));
  const interval = [1, 2, 2.5, 5, 10].find(n => n * step >= span / 5) * step;
  const min = Math.max(0, Math.floor((lo - span * .07) / interval) * interval);
  const max = Math.ceil((hi + span * .07) / interval) * interval;
  const ticks = [];
  for (let t = min; t <= max + interval * .001; t += interval) ticks.push(t);
  return { min, max, ticks };
}

export class Comparison {
  constructor(worker, load, examples, download) {
    this.worker = worker;
    this.load = load;
    this.examples = examples;
    this.id = 0;
    this.measure = "velocity";
    this.choices = [];
    this.takes = new TakeComparison(worker, examples, download);
    $("pairMode").onclick = () => this.setMultiple(false);
    $("takesMode").onclick = () => this.setMultiple(true);
    selectors.forEach(select => select.onchange = () => this.compare());
    $("compareSwap").onclick = () => {
      [selectors[0].value, selectors[1].value] = [selectors[1].value, selectors[0].value];
      this.compare();
    };
    $("compareExample").onclick = () => {
      this.choices = this.choices.filter(t => !t.demo);
      this.choices.push(...this.examples());
      this.populate(this.choices.slice(-2).map(t => t.id));
    };
    $("compareLanes").onclick = e => {
      const key = e.target.dataset.key;
      if (!key || key === this.measure) return;
      this.measure = key;
      for (const button of $("compareLanes").children) button.setAttribute("aria-pressed", String(button.dataset.key === key));
      $("compareUnitLabel").hidden = !units[key];
      $("compareUnit").replaceChildren(...(units[key] || []).map(([id, label]) => new Option(label, id)));
      this.draw();
    };
    $("compareUnit").onchange = $("compareDetail").onchange = () => this.draw();
    $("comparePrint").onclick = () => window.print();
    const chart = $("compareChart");
    chart.onpointermove = chart.onpointerdown = event => {
      if (!this.points?.length) return;
      const bounds = chart.getBoundingClientRect();
      const x = (event.clientX - bounds.left) * this.width / bounds.width;
      const index = this.points.reduce((best, point, i) =>
        Math.abs(point.px - x) < Math.abs(this.points[best].px - x) ? i : best, 0);
      this.inspect(index);
    };
    chart.onpointerleave = chart.onblur = () => this.inspect(null);
    chart.onkeydown = event => {
      if (event.key === "Escape") this.inspect(null);
      if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
      event.preventDefault();
      const next = this.cursor == null ? 0 : this.cursor + (event.key === "ArrowRight" ? 1 : -1);
      this.inspect(Math.max(0, Math.min(next, this.points.length - 1)));
    };
    window.addEventListener("resize", () => this.draw());
    window.addEventListener("beforeprint", () => this.draw(true));
    window.addEventListener("afterprint", () => this.draw());
  }

  get active() { return !$("compareView").hidden; }

  setMultiple(multiple) {
    $("pairView").hidden = multiple;
    $("takesView").hidden = !multiple;
    $("pairMode").setAttribute("aria-pressed", String(!multiple));
    $("takesMode").setAttribute("aria-pressed", String(multiple));
    if (multiple) this.takes.draw();
    else this.draw();
  }

  setView(open) {
    $("compareView").hidden = !open;
    $("performanceView").hidden = open;
    $("compareTab").setAttribute("aria-pressed", String(open));
    $("timelineTab").setAttribute("aria-pressed", String(!open));
    document.body.classList.toggle("comparing", open);
  }

  async open(current, reference) {
    this.setView(true);
    $("takesMode").disabled = true;
    $("compareStorage").hidden = true;
    $("compareSwap").disabled = true;
    for (const select of selectors) select.disabled = true;
    this.notice("Loading saved performances…", false);
    const id = ++this.id;
    const sessions = await this.load().catch(() => null);
    if (!this.active || id !== this.id) return;
    $("compareStorage").hidden = sessions !== null;
    const choices = [], edits = [];
    for (const take of sessions ?? []) {
      const name = take.title + (take.createdAt ? " · " + new Date(take.createdAt).toLocaleString() : " · Dataset");
      const tailMs = take.settings?.tailMs ?? 0;
      choices.push({ id: take.id, name, events: take.events, tailMs, reference: take.scoreReference });
      if (take.analysis?.edited_events) {
        edits.push({ id: take.id + "-edit", name: name + " · Saved variation", events: take.analysis.edited_events, tailMs });
      }
    }
    if (current) {
      const original = choices.findIndex(t => t.id === current.id);
      if (original >= 0) {
        const [saved] = choices.splice(original, 1);
        choices.unshift({ ...saved, current: true });
      } else choices.unshift({ ...current, reference, id: "timeline", current: true });
      if (current.edited) edits.unshift({ ...current, id: "live-edit", name: current.name + " · Variation", events: current.edited });
    }
    $("takesMode").disabled = false;
    this.takes.load(choices, reference);
    this.choices = choices.concat(edits);
    const previous = selectors.map(select => select.value);
    this.populate(previous.every(id => this.choices.some(t => t.id === id)) ? previous : []);
  }

  close() {
    this.id++;
    this.takes.close();
    this.data = this.points = null;
    this.choices = [];
    this.setView(false);
  }

  populate(preferred) {
    selectors.forEach((select, i) => {
      select.replaceChildren(...this.choices.map(t => new Option(t.name, t.id)));
      const found = this.choices.some(t => t.id === preferred[i]);
      const choice = found ? preferred[i] : this.choices[i]?.id;
      if (choice) select.value = choice;
      else select.add(new Option("Choose a performance", "", true, true));
      select.disabled = this.choices.length < 2;
    });
    this.compare();
  }

  compare() {
    const id = ++this.id;
    this.data = null;
    const selected = selectors.map(select => this.choices.find(t => t.id === select.value));
    $("compareSwap").disabled = this.choices.length < 2;
    if (selected.some(t => !t)) {
      this.notice("Save two performances of the same notes, or compare the current recording with a variation.");
      return;
    }
    if (selected[0] === selected[1]) {
      this.notice("Choose two different performances.");
      return;
    }
    this.notice("Matching notes…", false);
    this.worker.postMessage({ type: "compare", id, takes: selected.map(({ events, tailMs }) => ({ events, tailMs })) });
  }

  receive({ id, result, error }) {
    if (!this.active || id !== this.id) return;
    if (error) {
      this.notice(error + " To compare performances with extra or missing notes, use Multiple takes with a shared score.");
      return;
    }
    this.data = result;
    this.draw();
  }

  notice(message, example = true) {
    $("compareNotice").hidden = false;
    $("compareExample").hidden = !example;
    $("compareMessage").textContent = message;
    $("comparePaper").hidden = true;
    $("comparePrint").disabled = true;
  }

  draw(print = false) {
    if (!this.active || $("pairView").hidden || !this.data) return;
    const key = $("compareUnit").value || this.measure;
    const [title, description, unit] = metrics[key];
    const timed = ["pace", "interval", "density"].includes(key);
    const samples = timed ? this.data.intervals : this.data.notes;
    const width = Number($("compareDetail").value);
    const points = plottedPoints(samples, key, width);
    if (!points.length) {
      this.notice(this.measure === "pedals" ? title + " data must be recorded in both takes." :
        "This measurement needs " + (key === "length" ? "a completed note in each take." : "two distinct matching attacks."));
      return;
    }
    this.points = points;
    this.unit = unit;
    $("compareNotice").hidden = true;
    $("comparePaper").hidden = false;
    $("comparePrint").disabled = false;
    $("compareTitle").textContent = title;
    $("compareDescription").textContent = description + " · " + unit;
    const count = this.data.notes.length, attacks = this.data.intervals.length + 1;
    $("compareCount").textContent = count + " matched note" + (count === 1 ? "" : "s") +
      " · " + attacks + " attack" + (attacks === 1 ? "" : "s");
    const diff = average(points.map(({ raw }) => Math.abs(raw[0] - raw[1])));
    $("compareDifference").innerHTML = `<span>Mean absolute difference</span><strong>${format(diff)} <small>${unit}</small></strong>`;
    selectors.forEach((select, i) => {
      const side = i ? "B" : "A";
      $("compareName" + side).textContent = select.selectedOptions[0].textContent;
      $("compareMean" + side).textContent = "Mean " + format(average(points.map(point => point.raw[i])));
    });
    $("compareMethod").textContent = "Each horizontal position averages the two relative onsets, measured from first to last strike. Values come from each take before alignment.";
    $("compareDetailNote").textContent = (width === 1 ? "Individual values" : width + "-point moving average") +
      " · " + points.length + (points.length === 1 ? " pair." : " pairs.") + " Statistics use the individual values.";
    this.chart(print);
  }

  chart(print) {
    const chart = $("compareChart");
    const width = this.width = print ? 1100 : Math.max(360, Math.round(chart.clientWidth));
    const height = print ? 360 : Math.max(315, Math.min(440, width * .33));
    const left = 60, right = width - 18, top = 20, bottom = height - 58;
    const { min, max, ticks } = this.measure === "pedals" ?
      { min: 0, max: 127, ticks: [0, 32, 64, 96, 127] } : tickScale(this.points);
    const x = t => left + t * (right - left);
    const y = v => bottom - (v - min) / (max - min) * (bottom - top);
    chart.setAttribute("viewBox", `0 0 ${width} ${height}`);
    const markup = [];
    for (const tick of ticks) {
      markup.push(`<path class="guide" d="M${left} ${y(tick)}H${right}"/>
        <text x="${left - 12}" y="${y(tick) + 4}" text-anchor="end">${format(tick)}</text>`);
    }
    const steps = width < 600 ? 4 : 10;
    for (let i = 0; i <= steps; i++) {
      const px = x(i / steps);
      markup.push(`<path class="guide vertical" d="M${px} ${top}V${bottom}"/>
        <text x="${px}" y="${bottom + 21}" text-anchor="middle">${100 * i / steps}%</text>`);
    }
    markup.push(`<text x="${(left + right) / 2}" y="${height - 5}" text-anchor="middle">Mean relative position</text>`);
    for (const p of this.points) {
      p.px = x(p.x);
      p.py = p.values.map(y);
    }
    for (const side of [0, 1]) {
      const path = this.points.map(p => p.px.toFixed(2) + " " + p.py[side].toFixed(2)).join("L");
      markup.push(`<g class="trace-${side}"><path class="trace" d="M${path}"/>`);
      if (this.points.length < width / 10) {
        for (const point of this.points) markup.push(`<circle cx="${point.px}" cy="${point.py[side]}" r="${side ? 2.6 : 4.2}"/>`);
      }
      markup.push("</g>");
    }
    markup.push(`<path id="compareGuide" d="M0 ${top}V${bottom}" visibility="hidden"/>`);
    chart.innerHTML = markup.join("");
    this.inspect(null);
  }

  inspect(index) {
    this.cursor = index;
    const tip = $("compareReadout");
    tip.hidden = index == null;
    const guide = $("compareGuide");
    if (!guide) return;
    guide.setAttribute("visibility", index == null ? "hidden" : "visible");
    if (index == null) return;
    const { px, pitches, x, values } = this.points[index];
    guide.setAttribute("transform", "translate(" + px + " 0)");
    tip.style.left = (100 * px / this.width) + "%";
    tip.classList.toggle("flip", px > this.width / 2);
    tip.textContent = pitches.map(pitch).join(" ") + " · " + format(100 * x) + "%\nA  " + format(values[0]) +
      "   B  " + format(values[1]) + "  " + this.unit + "\nB − A   " + format(values[1] - values[0]);
  }
}
