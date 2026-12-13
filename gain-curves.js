const $ = id => document.getElementById(id);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const round = value => Math.round(value * 100) / 100;

// Same segment interpolation as _gain_at in analyzer.py.
function valueAt({ points, shape }, x) {
  let i = points.findIndex(point => point[0] >= x);
  if (i <= 0) return points.at(i)[1];
  const [x0, y0] = points[i - 1], [x1, y1] = points[i];
  let t = (x - x0) / (x1 - x0);
  if (shape === "exponential") t = Math.expm1(t * Math.log(9)) / 8;
  if (shape === "logarithmic") t = Math.log1p(t * 8) / Math.log(9);
  if (shape === "reverseExp") t = 1 - Math.expm1((1 - t) * Math.log(9)) / 8;
  if (shape === "reverseLog") t = 1 - Math.log1p(8 * (1 - t)) / Math.log(9);
  return y0 + (y1 - y0) * t;
}

function path(curve, x, y) {
  return Array.from({ length: 101 }, (_, i) =>
    (i ? "L" : "M") + x(i / 100).toFixed(2) + " " + y(valueAt(curve, i / 100)).toFixed(2)).join("");
}

// Keep the hand-drawn line within 0.015× of the stroke using fewer editable knots.
function simplify(points) {
  if (points.length <= 2) return points;
  const [x0, y0] = points[0], [x1, y1] = points.at(-1);
  let split = 0, error = .015;
  for (let i = 1; i < points.length - 1; i++) {
    const [x, y] = points[i];
    const distance = Math.abs(y - y0 - (x - x0) * (y1 - y0) / (x1 - x0));
    if (distance > error) { error = distance; split = i; }
  }
  if (!split) return [points[0], points.at(-1)];
  return [...simplify(points.slice(0, split + 1)), ...simplify(points.slice(split)).slice(1)];
}

export class GainCurves {
  constructor(changed) {
    this.changed = changed;
    this.curves = {};
    this.labels = {};
    const plot = $("curvePlot");
    $("pointTool").onclick = () => this.setTool(false);
    $("drawTool").onclick = () => this.setTool(true);
    $("closeCurve").onclick = () => this.close();
    $("removePoint").onclick = () => this.remove();
    $("curvePreset").onchange = e => {
      const curve = this.current;
      const shape = e.target.value;
      let start = curve.points[0][1], end = curve.points.at(-1)[1];
      if (shape === "flat") start = end = $(this.key + "Gain").valueAsNumber;
      else if (start === end) [start, end] = [0, this.maximum];
      curve.points = [[0, start], [1, end]];
      curve.shape = shape === "flat" ? "linear" : shape;
      this.index = 0;
      this.commit();
    };
    $("reverseCurve").onclick = () => {
      const curve = this.current;
      curve.points = curve.points.map(([x, y]) => [round(1 - x), y]).reverse();
      curve.shape = ({ exponential: "reverseExp", reverseExp: "exponential",
        logarithmic: "reverseLog", reverseLog: "logarithmic" })[curve.shape] || "linear";
      this.index = curve.points.length - 1 - this.index;
      this.commit();
    };
    for (const id of ["curveTime", "curveGain"]) {
      $(id).onchange = () => {
        if ($(id).validity.valid && $(id).value !== "") this.move(+$("curveTime").value / 100, +$("curveGain").value);
        else this.render();
      };
    }
    plot.onpointerdown = event => this.begin(event);
    plot.onpointermove = event => this.drag(event);
    plot.onpointerup = plot.onpointercancel = plot.onlostpointercapture = () => { this.stroke = null; };
    plot.onkeydown = event => {
      const point = this.current.points[this.index];
      const next = { ArrowLeft: [-.01, 0], ArrowRight: [.01, 0], ArrowDown: [0, -.01], ArrowUp: [0, .01] }[event.key];
      if (next) {
        event.preventDefault();
        const step = event.shiftKey ? 10 : 1;
        this.move(point[0] + next[0] * step, point[1] + next[1] * step);
      } else if (["Backspace", "Delete"].includes(event.key)) {
        event.preventDefault();
        this.remove();
      }
    };
    new ResizeObserver(() => this.render()).observe(plot);
  }

  get current() { return this.curves[this.key]; }

  add(key, label) {
    this.labels[key] = label;
    const toggle = $(key + "Curve");
    toggle.oninput = event => {
      event.stopPropagation();
      const scalar = $(key + "Gain").valueAsNumber;
      this.curves[key] ??= { shape: "linear", points: [[0, scalar], [1, scalar]] };
      this.curves[key].enabled = toggle.checked;
      if (toggle.checked) this.open(key);
      else if (this.key === key) this.close();
      this.changed();
    };
    $(key + "EditCurve").onclick = () => this.open(key);
  }

  restore(key, saved) {
    if (this.key === key) this.close();
    if (saved) this.curves[key] = structuredClone(saved);
    else delete this.curves[key];
  }

  update(key) {
    const curve = this.curves[key];
    const on = Boolean(curve?.enabled);
    $(key + "Curve").checked = on;
    $(key + "Gain").disabled = on;
    $(key + "Gain").parentElement.hidden = on;
    $(key + "EditCurve").hidden = !on;
    if (on) {
      const max = Number($(key + "Gain").max);
      $(key + "EditCurve").querySelector("path").setAttribute("d", path(curve, t => t * 100, g => 26 - g * 24 / max));
    }
  }

  open(key) {
    this.key = key;
    this.maximum = Number($(key + "Gain").max);
    $("curveGain").max = this.maximum;
    this.index = 0;
    $("gainEditor").hidden = false;
    $("gainEditor").style.setProperty("--lane", "var(--" + key + ")");
    $("curveTitle").textContent = this.labels[key] + " curve";
    this.setTool(false);
    $("gainEditor").scrollIntoView({ block: "nearest" });
  }

  close() {
    this.key = null;
    this.stroke = null;
    $("gainEditor").hidden = true;
  }

  setTool(draw) {
    this.draw = draw;
    $("drawTool").setAttribute("aria-pressed", String(draw));
    $("pointTool").setAttribute("aria-pressed", String(!draw));
    $("pointFields").hidden = draw;
    $("curveHelp").textContent = draw ? "Drag across the plot to redraw any part of the curve." :
      "Click to add a point. Drag to move it, or use the arrow keys.";
    this.render();
  }

  commit() {
    this.render();
    this.changed();
  }

  move(x, y) {
    const points = this.current.points, i = this.index;
    const time = i === 0 || i === points.length - 1 ? points[i][0] :
      clamp(x, points[i - 1][0] + .01, points[i + 1][0] - .01);
    points[i] = [round(time), round(clamp(y, 0, this.maximum))];
    this.commit();
  }

  remove() {
    if (this.index === 0 || this.index === this.current.points.length - 1) return;
    this.current.points.splice(this.index--, 1);
    this.commit();
  }

  coordinates(event) {
    const bounds = $("curvePlot").getBoundingClientRect();
    const x = (event.clientX - bounds.left) * this.width / bounds.width;
    const y = (event.clientY - bounds.top) * 195 / bounds.height;
    return [round(clamp((x - 37) / (this.width - 61), 0, 1)), round(clamp((166 - y) / 152, 0, 1) * this.maximum)];
  }

  begin(event) {
    if (!event.isPrimary || event.button !== 0) return;
    const plot = $("curvePlot");
    plot.focus({ preventScroll: true });
    plot.setPointerCapture(event.pointerId);
    const [x, y] = this.coordinates(event);
    this.stroke = { id: event.pointerId, x, y };
    if (this.draw) {
      this.stroke.line = Array.from({ length: 101 }, (_, i) => [i / 100, round(valueAt(this.current, i / 100))]);
      this.drag(event);
      return;
    }
    const points = this.current.points;
    const hit = event.target.getAttribute("data-point");
    const i = points.findIndex(p => p[0] >= x);
    this.index = hit == null ? i : Number(hit);
    if (hit != null) {
      this.render();
      return;
    }
    if (points[i][0] !== x) points.splice(i, 0, [x, y]);
    this.move(x, y);
  }

  drag(event) {
    if (this.stroke?.id !== event.pointerId) return;
    const [x, y] = this.coordinates(event);
    if (!this.draw) return this.move(x, y);
    const { x: x0, y: y0, line } = this.stroke;
    const from = Math.round(Math.min(x0, x) * 100);
    const to = Math.round(Math.max(x0, x) * 100);
    for (let i = from; i <= to; i++) {
      line[i][1] = round(x === x0 ? y : y0 + (y - y0) * (i / 100 - x0) / (x - x0));
    }
    Object.assign(this.stroke, { x, y });
    this.current.shape = "linear";
    this.current.points = simplify(line);
    this.index = this.current.points.findIndex(point => point[0] >= x);
    this.commit();
  }

  render() {
    if (!this.key) return;
    const plot = $("curvePlot"), curve = this.current;
    const w = this.width = Math.max(300, plot.clientWidth);
    const x = t => 37 + (w - 61) * t, y = g => 166 - 152 * g / this.maximum;
    const { points } = curve;
    const [time, gain] = points[this.index];
    const edge = this.index === 0 || this.index === points.length - 1;
    $("removePoint").disabled = $("curveTime").disabled = edge;
    $("curveTime").value = Math.round(time * 100);
    $("curveGain").value = gain;
    $("curvePreset").value = points.length > 2 || curve.shape.startsWith("reverse") ? "custom" :
      points[0][1] === points[1][1] ? "flat" : curve.shape;
    const d = path(curve, x, y);
    plot.setAttribute("viewBox", `0 0 ${w} 195`);
    const levels = this.maximum === 5 ? [0, 1, 2, 3, 4, 5] : [0, .5, 1, 1.5, 2];
    plot.innerHTML = levels.map(n =>
      `<path class="guide ${n === 1 ? "neutral" : ""}" d="M37 ${y(n)}H${x(1)}"/><text x="0" y="${y(n) + 4}">${n}×</text>`).join("") +
      [0, .25, .5, .75, 1].map(n =>
        `<path class="guide" d="M${x(n)} 14V166"/><text x="${x(n)}" y="188" text-anchor="middle">${n * 100}%</text>`).join("") +
      `<path fill="var(--lane)" fill-opacity=".08" d="${d}L${x(1)} ${y(1)}H37Z"/><path class="gain-line" d="${d}"/>` +
      (this.draw ? "" : points.map(([t, g], i) =>
        `<circle data-point="${i}" cx="${x(t)}" cy="${y(g)}" r="${i === this.index ? 6 : 4}"/>`).join(""));
  }
}
