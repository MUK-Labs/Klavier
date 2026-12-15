import { pitchName, recordedStrikes } from "./alignment.mjs";
import { setScoreMap } from "./timeline.js";

const $ = id => document.getElementById(id);
const pageSize = 10;
const display = value => value == null ? "—" : +value.toFixed(3);
const status = (s, p) => s == null ? "Extra" : p == null ? "Unplayed" : "Matched";

export async function demoScore() {
  const response = await fetch("./demo.musicxml" + new URL(import.meta.url).search);
  if (!response.ok) throw Error("Could not load the example score.");
  return response.blob();
}

export async function scoreBytes(file) {
  if (file.size > 16 * 1024 * 1024) throw Error("Choose a score smaller than 16 MB.");
  return new Uint8Array(await file.arrayBuffer());
}

export class ScorePanel {
  importId = 0;
  alignId = 0;
  played = [];
  current = [];
  reference = null;
  positions = null;
  demo = false;

  constructor(worker, download, timingChanged) {
    this.worker = worker;
    this.timingChanged = timingChanged;
    $("importScore").onclick = () => $("scoreFile").click();
    $("scoreFile").onchange = event => {
      const file = event.target.files[0];
      if (file) this.read(file.name, () => file);
      event.target.value = "";
    };
    $("demoScore").onclick = () => this.read("Demo phrase.musicxml", demoScore);
    $("removeScore").onclick = () => this.attach(null);
    $("reviewScore").onclick = () => {
      this.review($("scoreReview").hidden);
      if (!$("scoreReview").hidden) $("scoreReview").scrollIntoView({ block: "nearest" });
    };
    $("alignScore").onclick = () => {
      const first = Number($("scoreFrom").value), last = Number($("scoreTo").value);
      if (first > last) return this.message("Choose an end bar at or after the start bar.", true);
      this.reference = { score: this.reference.score, first, last };
      this.align();
    };
    $("scoreIssues").onchange = () => { this.page = 0; this.table(); };
    $("scorePrev").onclick = () => { this.page--; this.table(); };
    $("scoreNext").onclick = () => { this.page++; this.table(); };
    $("exportAlignment").onclick = () => download("score-alignment.csv", this.csv(), "text/csv");
  }

  message(text = "", error = false) {
    $("scoreMessage").setAttribute("role", error ? "alert" : "status");
    $("scoreMessage").textContent = text;
    $("scoreMessage").hidden = !text;
  }

  async read(name, getFile) {
    const id = ++this.importId;
    this.message("Reading " + name + "…");
    this.importName = name;
    try {
      const bytes = await scoreBytes(await getFile());
      if (id === this.importId) {
        this.importSource = bytes;
        this.worker.postMessage({ type: "score", id, bytes });
      }
    } catch (error) {
      if (id === this.importId) this.message(error.message, true);
    }
  }

  receive({ type, id, result, error }) {
    if (type === "score") {
      if (id !== this.importId) return;
      const source = this.importSource;
      this.importSource = null;
      if (error) return this.message(error, true);
      this.attach({ score: { ...result, name: this.importName, source }, first: 0, last: result.bars.length - 1 });
    } else if (id === this.alignId) {
      if (error) {
        this.message(error, true);
        $("scoreStatus").textContent = "Alignment unavailable";
        this.review(true);
        return;
      }
      this.reference = { ...this.reference, pairs: result };
      this.showMatches();
    }
  }

  // Starting another take keeps the reference but invalidates all strike indices.
  reset(keep, demo = false) {
    this.demo = demo;
    this.events = null;
    this.positions = null;
    this.current = this.played = [];
    if (!keep) return this.attach(null);
    // Let an import in progress finish even if the new take starts first.
    $("demoScore").hidden = !demo || !!this.reference;
    if (this.reference) {
      const { score, first, last } = this.reference;
      this.reference = { score, first, last };
      this.review(false);
      this.align();
    }
  }

  attach(reference) {
    this.importId++;
    this.importSource = null;
    this.alignId++;
    this.reference = reference;
    this.setPositions(null);
    this.rows = this.issues = [];
    this.review(false);
    this.message();
    setScoreMap(null);
    $("scoreStrip").hidden = !reference;
    $("scoreWarning").hidden = true;
    $("demoScore").hidden = !this.demo || !!reference;
    $("importScore").querySelector("span").textContent = reference ? "Replace score" : "Import score";
    $("scoreIssues").checked = false;
    if (!reference) {
      this.played = [];
      $("scoreStatus").textContent = "";
      $("scoreRows").replaceChildren();
      $("scoreFrom").replaceChildren();
      $("scoreTo").replaceChildren();
      return;
    }
    const { score } = reference;
    $("scoreName").textContent = $("scoreName").title = score.name;
    for (const select of [$("scoreFrom"), $("scoreTo")]) {
      const options = document.createDocumentFragment();
      score.bars.forEach((bar, i) => options.append(new Option(bar.number, i)));
      select.replaceChildren(options);
    }
    this.align();
  }

  update(events, notes) {
    this.current = notes;
    if (events !== this.events) {
      this.events = events;
      this.played = [];
      if (this.reference) this.align();
    } else if (this.reference?.pairs) {
      this.table();
    }
  }

  align() {
    const { score, first, last, pairs } = this.reference;
    $("scoreFrom").value = first;
    $("scoreTo").value = last;
    this.page = 0;
    this.alignId++;
    this.message();
    this.setPositions(null);
    setScoreMap(null);
    $("scoreWarning").textContent = score.warnings.join(" ");
    $("scoreWarning").hidden = !score.warnings.length;
    const bars = first === 0 && last === score.bars.length - 1 ?
      score.bars.length + (score.bars.length === 1 ? " bar" : " bars") :
      "bars " + score.bars[first].number + "–" + score.bars[last].number;
    $("scoreInfo").textContent = score.format + " · " + bars + " · " + score.notes.length +
      (score.notes.length === 1 ? " note" : " notes") + " total";
    $("scoreDetails").hidden = $("exportAlignment").disabled = $("scoreIssues").disabled = true;
    if (this.events && !this.played.length) {
      this.played = recordedStrikes(this.events);
    }
    if (!this.played.length) {
      $("scoreStatus").textContent = this.events ? "No played notes in this take." :
        "Record or open a take to align it with this score.";
      return;
    }
    if (pairs) return this.showMatches();
    $("scoreStatus").textContent = "Aligning notes…";
    this.worker.postMessage({ type: "align", id: this.alignId, notes: score.notes, played: this.played, first, last });
  }

  showMatches() {
    const { score, pairs, first, last } = this.reference;
    const matched = new Map(pairs);
    const used = new Set(matched.values());
    const rows = [];
    let next = 0;
    const extrasUntil = limit => {
      for (; next < limit; next++) if (!used.has(next)) rows.push([null, next]);
    };
    for (const [s, note] of score.notes.entries()) {
      if (note.bar < first || note.bar > last) continue;
      const p = matched.get(s);
      if (p != null) extrasUntil(p);
      rows.push([s, p ?? null]);
    }
    extrasUntil(this.played.length);
    this.rows = rows;
    this.issues = rows.filter(([s, p]) => s == null || p == null);
    const extra = this.played.length - used.size;
    const missed = rows.length - this.played.length;
    $("scoreStatus").textContent = pairs.length + " matched · " + missed + " unplayed · " + extra + " extra";
    if (pairs.length < .6 * this.played.length || pairs.length < .6 * (pairs.length + missed)) {
      $("scoreWarning").textContent = [!pairs.length ? "No shared notes." : "Low match coverage.",
        "Check the score and bar range under Review alignment.", ...score.warnings].join(" ");
      $("scoreWarning").hidden = false;
    }
    $("scoreDetails").hidden = $("exportAlignment").disabled = $("scoreIssues").disabled = false;
    setScoreMap(pairs.length ? this.reference : null);
    if (pairs.length) {
      const positions = Array(this.played.length).fill(null);
      for (const [s, p] of pairs) {
        const { q, bar } = score.notes[s];
        positions[p] = [q, bar];
      }
      this.setPositions(positions);
    }
    this.table();
  }

  setPositions(positions) {
    if (positions === this.positions) return;
    this.positions = positions;
    this.timingChanged();
  }

  review(open) {
    $("scoreReview").hidden = !open;
    $("reviewScore").setAttribute("aria-expanded", String(open));
    $("reviewScore").textContent = open ? "Close review" : "Review alignment";
    if (open) this.table();
  }

  table() {
    if ($("scoreReview").hidden || !this.reference?.pairs || !this.current.length) return;
    const { score } = this.reference;
    const rows = $("scoreIssues").checked ? this.issues : this.rows;
    const start = this.page * pageSize, end = Math.min(rows.length, start + pageSize);
    $("scorePage").textContent = rows.length ? (start + 1) + "–" + end + " of " + rows.length : "All notes matched";
    $("scorePrev").disabled = !start;
    $("scoreNext").disabled = end >= rows.length;
    $("scoreRows").replaceChildren();
    for (const [s, p] of rows.slice(start, end)) {
      const note = score.notes[s], actual = this.current[p];
      const tr = $("scoreRows").insertRow();
      if (!note || !actual) tr.className = "unmatched";
      const fields = [note && score.bars[note.bar].number, display(note?.beat),
        note && pitchName(note.pitch), display(note?.duration), actual && pitchName(actual.pitch),
        actual && (actual.onset / 1000).toFixed(3), actual?.velocity,
        actual?.deviation_ms == null ? null : display(actual.deviation_ms), status(s, p)];
      const headings = tr.closest("table").tHead.rows[0].cells;
      fields.forEach((field, i) => {
        const cell = tr.insertCell();
        cell.dataset.label = headings[i].textContent;
        cell.textContent = field ?? "—";
      });
    }
  }

  csv() {
    const { score } = this.reference;
    const lines = ["match,score_note,bar,beat,score_quarters,duration_quarters,score_pitch,strike,played_pitch,original_ms,displayed_ms,key_length_ms,velocity,expected_ms,base_deviation_ms,deviation_ms"];
    for (const [s, p] of this.rows) {
      const note = score.notes[s], actual = this.current[p];
      const number = note && score.bars[note.bar].number;
      // Measure labels come from the file and may be arbitrary strings.
      const bar = number && '"' + (/^[\s=+@-]/.test(number) ? "'" : "") + number.replaceAll('"', '""') + '"';
      lines.push([status(s, p), note && s + 1, bar, note?.beat, note?.q, note?.duration, note?.pitch,
        actual && p + 1, actual?.pitch, this.played[p]?.onset, actual?.onset, actual?.duration, actual?.velocity,
        actual?.expected_ms, actual?.base_deviation_ms, actual?.deviation_ms].join(","));
    }
    return lines.join("\n");
  }
}
