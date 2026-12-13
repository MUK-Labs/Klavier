import { loadPyodide } from "https://cdn.jsdelivr.net/pyodide/v314.0.6/full/pyodide.mjs";

let pyodide;
let analyzeEvents;
let renderCell;
let importScore;
const assetQuery = new URL(import.meta.url).search;

async function loadSource(file) {
  const response = await fetch(file + assetQuery, { cache: "no-cache" });
  if (!response.ok) throw Error("Could not load " + file);
  const source = await response.text();
  if (!source.trim()) throw Error("Empty response for " + file);
  await pyodide.runPythonAsync(source);
}

async function initialize() {
  pyodide = await loadPyodide();
  await loadSource("./analyzer.py");
  analyzeEvents = pyodide.globals.get("analyze_events");
  self.postMessage({ type: "ready" });
}

const ready = initialize().catch((error) => {
  self.postMessage({ type: "error", error: `Python initialization failed: ${error.message}` });
  throw error;
});

self.onmessage = async (event) => {
  await ready;
  const { type, id, events, settings } = event.data;
  if (type === "score" || type === "align") {
    try {
      let result;
      if (type === "score") {
        if (!importScore) {
          await loadSource("./score.py");
          importScore = pyodide.globals.get("import_score");
        }
        result = JSON.parse(importScore(event.data.bytes));
      } else {
        const { alignScore } = await import("./alignment.mjs" + assetQuery);
        const { notes, played, first, last } = event.data;
        result = alignScore(notes, played, first, last);
      }
      self.postMessage({ type, id, result });
    } catch (error) {
      const message = error.message.split("ValueError: ").at(-1).trim();
      self.postMessage({ type, id, error: message.includes("Traceback") ?
        "Could not read the score. Check the file format and try again." : message });
    }
    return;
  }
  if (type === "compare") {
    const compare = pyodide.globals.get("compare_takes");
    try {
      const result = JSON.parse(compare(JSON.stringify(event.data.takes)));
      self.postMessage({ type, id, result });
    } catch (error) {
      const reason = error.message.split("ValueError: ").at(-1).trim();
      self.postMessage({ type, id, error: reason });
    } finally {
      compare.destroy();
    }
    return;
  }
  if (type === "grid") {
    try {
      if (events || event.data.close) {
        renderCell?.destroy();
        renderCell = null;
        if (event.data.close) return;
        const prepare = pyodide.globals.get("prepare_variations");
        try {
          renderCell = prepare(JSON.stringify(events), JSON.stringify(settings.selection),
            settings.tailMs, settings.chordThresholdMs, JSON.stringify(settings.positions ?? null));
        } finally {
          prepare.destroy();
        }
      }
      const json = renderCell(JSON.stringify(event.data.controls), event.data.includeMidi);
      self.postMessage({ type, id, result: JSON.parse(json) });
    } catch (error) {
      self.postMessage({ type, id, error: error.message });
    }
    return;
  }
  if (type !== "analyze") return;

  try {
    const json = analyzeEvents(
      JSON.stringify(events),
      settings.windowMs,
      settings.stepMs,
      settings.chordThresholdMs,
      JSON.stringify(settings.bypass ? { microtiming: { reference: settings.controls.microtiming?.reference } } : settings.controls),
      JSON.stringify(settings.selection ?? null),
      settings.tailMs ?? 0,
      JSON.stringify(settings.positions ?? null),
    );
    self.postMessage({ type: "analysis", id, result: JSON.parse(json) });
  } catch (error) {
    self.postMessage({ type: "error", id, error: error.message });
  }
};
