import { loadPyodide } from "https://cdn.jsdelivr.net/pyodide/v314.0.6/full/pyodide.mjs";

let pyodide;
let analyzeEvents;
let renderCell;
let importScore;
let scoreReady, datasetReady;
const assetQuery = new URL(import.meta.url).search;

async function loadSource(file) {
  const response = await fetch(file + assetQuery, { cache: "no-cache" });
  if (!response.ok) throw Error("Could not load " + file);
  const source = await response.text();
  if (!source.trim()) throw Error("Empty response for " + file);
  await pyodide.runPythonAsync(source);
}

function loadScore() {
  return scoreReady ??= loadSource("./score.py").then(() => {
    importScore = pyodide.globals.get("import_score");
  });
}

// Keep compression, parsing and validation off the UI thread. Only validated
// takes are returned to the application, never cached analysis or storage IDs.
async function datasetJob({ operation, bytes, dataset, files }) {
  const { encodeDataset, decodeDataset, validateTake, importSession } = await import("./dataset.mjs" + assetQuery);
  if (operation === "takes") {
    await loadScore();
    const parse = pyodide.globals.get("import_performance");
    try {
      const takes = files.map(file => {
        if (/\.json$/i.test(file.name)) return importSession(file.bytes);
        const take = { title: file.name, ...JSON.parse(parse(file.bytes)) };
        validateTake(take);
        return take;
      });
      return { title: takes.length === 1 ? takes[0].title : "Performances", version: "1", description: "", takes };
    } finally { parse.destroy(); }
  }
  await (datasetReady ??= loadSource("./dataset.py"));
  const write = operation === "export";
  const convert = pyodide.globals.get(write ? "write_dataset" : "read_dataset");
  let result;
  try {
    result = convert(write ? encodeDataset(dataset) : bytes);
    const value = result.toJs({ dict_converter: entries => new Map(entries) });
    return write ? value : decodeDataset(value);
  } finally {
    result?.destroy();
    convert.destroy();
  }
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
  if (type === "dataset") {
    try {
      const result = await datasetJob(event.data);
      self.postMessage({ type, id, result });
    } catch (error) {
      const reason = error.message.split("ValueError: ").at(-1).trim();
      const message = reason.includes("Traceback") ? "Could not read the file. Check its format and try again." : reason;
      self.postMessage({ type, id, error: message });
    }
    return;
  }
  if (type === "score" || type === "takeScore" || type === "align" || type === "take") {
    try {
      let result;
      if (type === "score" || type === "takeScore") {
        await loadScore();
        result = JSON.parse(importScore(event.data.bytes));
      } else {
        const { alignScore, recordedStrikes } = await import("./alignment.mjs" + assetQuery);
        const { notes, played, first, last } = event.data;
        const pairs = event.data.pairs ?? alignScore(notes, played ?? recordedStrikes(events), first, last);
        if (type === "align") result = pairs;
        else {
          const analyzeTake = pyodide.globals.get("analyze_score_take");
          try {
            const matches = pairs.map(([s, p]) => [s, p, notes[s].q]);
            result = JSON.parse(analyzeTake(JSON.stringify(events), JSON.stringify(matches)));
          } finally {
            analyzeTake.destroy();
          }
        }
      }
      self.postMessage({ type, id, result });
    } catch (error) {
      const message = error.message.split("ValueError: ").at(-1).trim();
      const fallback = type === "take" ? "Could not measure this recording." :
        "Could not read the score. Check the file format and try again.";
      self.postMessage({ type, id, error: message.includes("Traceback") ? fallback : message });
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
