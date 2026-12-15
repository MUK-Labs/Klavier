// All positions are in the displayed performance's milliseconds. Zoom never
// changes the playback bounds or the selected notes.
const clamp = (n, low, high) => Math.max(low, Math.min(n, high));
const minimum = 500;
const $ = id => document.getElementById(id);

export function timeWindow(total, span, anchor, fraction = 0.5) {
  span = clamp(span, Math.min(minimum, total), total);
  const start = clamp(anchor - span * fraction, 0, total - span);
  return { start, end: start + span, span };
}

export class TimelineZoom {
  total = 1000;
  view = timeWindow(1000, 1000, 0);

  constructor(redraw, selection, playing) {
    this.redraw = redraw;
    this.selection = selection;
    this.playing = playing;
    $("zoomIn").onclick = () => this.scale(0.5);
    $("zoomOut").onclick = () => this.scale(2);
    $("zoomReset").onclick = () => this.move(this.total, 0);
    $("zoomFit").onclick = () => {
      const range = selection();
      if (range) this.move((range.endMs - range.startMs) * 1.12, (range.startMs + range.endMs) / 2);
    };
    const track = $("zoomTrack");
    let grab;
    const time = event => {
      const bounds = track.getBoundingClientRect();
      return this.total * (event.clientX - bounds.left) / bounds.width;
    };
    track.onpointerdown = event => {
      if (!event.isPrimary || event.button || this.view.span === this.total) return;
      const pos = time(event);
      track.setPointerCapture(event.pointerId);
      grab = pos >= this.view.start && pos <= this.view.end ? pos - this.view.start : this.view.span / 2;
      this.pan(pos - grab);
    };
    track.onpointermove = event => {
      if (track.hasPointerCapture(event.pointerId)) this.pan(time(event) - grab);
    };
    track.onkeydown = event => {
      const { start, span } = this.view;
      const step = span * (event.shiftKey ? 0.9 : 0.1);
      const targets = { ArrowLeft: start - step, ArrowRight: start + step, Home: 0, End: this.total };
      if (!Object.hasOwn(targets, event.key)) return;
      event.preventDefault();
      this.pan(targets[event.key]);
    };
    $("timeline").addEventListener("wheel", event => {
      if ($("timelineZoom").hidden || $("timeline").parentElement.classList.contains("selecting")) return;
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const fraction = clamp((event.offsetX - this.left) / (this.right - this.left), 0, 1);
        const delta = event.deltaY * (event.deltaMode ? 16 : 1);
        this.scale(2 ** clamp(delta / 240, -1, 1), fraction);
      } else if (this.view.span < this.total && (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY))) {
        event.preventDefault();
        const delta = (event.deltaX || event.deltaY) * (event.deltaMode ? 16 : 1);
        this.pan(this.view.start + delta / (this.right - this.left) * this.view.span);
      }
    }, { passive: false });
  }

  move(span, anchor, fraction = 0.5) {
    this.view = timeWindow(this.total, span, anchor, fraction);
    this.redraw();
  }

  pan(start) {
    if (this.playing() != null) $("zoomFollow").checked = false;
    this.move(this.view.span, start, 0);
  }

  scale(factor, fraction) {
    const { start, end, span } = this.view;
    const range = this.selection();
    const focus = this.playing() ?? (range && (range.startMs + range.endMs) / 2);
    if (fraction == null && focus != null && focus >= start && focus <= end) {
      this.move(span * factor, focus);
    } else {
      fraction ??= 0.5;
      this.move(span * factor, start + span * fraction, fraction);
    }
  }

  follow(ms) {
    if (ms == null || !$("zoomFollow").checked || this.view.span === this.total) return;
    if (ms < this.view.start || ms > this.view.end) this.move(this.view.span, ms, 0.1);
  }

  update(analysis) {
    const duration = analysis?.summary.duration_ms || 0;
    $("timelineZoom").hidden = duration <= minimum;
    const full = !analysis || this.view.span === this.total;
    this.total = Math.max(duration, minimum);
    this.view = timeWindow(this.total, full ? this.total : this.view.span, this.view.start, 0);
    if ($("timelineZoom").hidden) return;
    const canvas = $("zoomOverview");
    canvas.width = canvas.clientWidth;
    canvas.height = canvas.clientHeight;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#94b8b2";
    for (const note of analysis.notes) {
      const height = Math.max(1, (canvas.height - 4) * note.velocity / 127);
      ctx.fillRect(Math.floor(note.onset / duration * canvas.width), (canvas.height - height) / 2, 1, height);
    }
  }

  layout(left, right) {
    this.left = left;
    this.right = right;
    if (this.rendered === this.view) return this.view;
    this.rendered = this.view;
    const { start, end, span } = this.view;
    const full = span === this.total;
    const track = $("zoomTrack");
    const digits = span < 10000 ? 3 : 1;
    const times = (start / 1000).toFixed(digits) + " – " + (end / 1000).toFixed(digits) + " s";
    $("zoomTimes").textContent = times;
    $("zoomLevel").textContent = +(this.total / span).toFixed(1) + "×";
    $("zoomIn").disabled = span <= minimum;
    $("zoomOut").disabled = $("zoomReset").disabled = $("zoomFollow").disabled = full;
    track.tabIndex = full ? -1 : 0;
    track.setAttribute("aria-disabled", full);
    track.setAttribute("aria-valuemin", 0);
    track.setAttribute("aria-valuemax", this.total - span);
    track.setAttribute("aria-valuenow", start);
    track.setAttribute("aria-valuetext", times);
    const thumb = $("zoomThumb");
    thumb.style.width = 100 * span / this.total + "%";
    thumb.style.left = "min(" + 100 * start / this.total + "%, calc(100% - 4px))";
    return this.view;
  }
}
