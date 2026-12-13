import { loadPyodide } from "https://cdn.jsdelivr.net/pyodide/v314.0.6/full/pyodide.mjs";

let pyodide;
let analyzeEvents;
let renderCell;

async function initialize() {
  pyodide = await loadPyodide();
  const source = await (await fetch("./analyzer.py", { cache: "no-cache" })).text();
  await pyodide.runPythonAsync(source);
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
            settings.tailMs, settings.chordThresholdMs);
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
      JSON.stringify(settings.bypass ? {} : settings.controls),
      JSON.stringify(settings.selection ?? null),
      settings.tailMs ?? 0,
    );
    self.postMessage({ type: "analysis", id, result: JSON.parse(json) });
  } catch (error) {
    self.postMessage({ type: "error", id, error: error.message });
  }
};
