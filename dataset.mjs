import { midiFile } from "./midi.mjs";

export const maxBytes = 32 * 1024 * 1024;
const maxDuration = 2 * 60 * 60 * 1000;
const axisLimits = { velocity: [1, 127], pace: [20, 360], articulation: [1, 60000], density: [.01, 1000] };
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const json = value => encoder.encode(JSON.stringify(value));
const between = (x, min, max) => Number.isFinite(x) && x >= min && x <= max;
const integer = (x, min, max) => Number.isInteger(x) && between(x, min, max);
const string = (x, max = 500) => typeof x === "string" && x.length <= max;
const list = (x, max) => Array.isArray(x) && x.length > 0 && x.length <= max;
const object = x => x && typeof x === "object" && !Array.isArray(x);

function check(ok, field) {
  if (!ok) throw Error("Invalid dataset " + field + ".");
}

function parse(bytes) {
  try { return JSON.parse(decoder.decode(bytes)); }
  catch { throw Error("Invalid JSON. Choose an exported session or a valid .klavier archive."); }
}

function validateScore(score) {
  check(object(score) && string(score.name) && ["MusicXML", "MIDI"].includes(score.format) &&
    Array.isArray(score.warnings) && score.warnings.every(w => string(w)) &&
    list(score.bars, 20000) && list(score.notes, 100000), "score");
  let time = 0;
  for (const bar of score.bars) {
    check(string(bar?.number) && between(bar.q, time, 1e9) && between(bar.unit, 1e-9, 1e9), "bar");
    time = bar.q;
  }
  time = 0;
  for (const note of score.notes) {
    check(integer(note?.pitch, 0, 127) && integer(note.bar, 0, score.bars.length - 1) &&
      between(note.q, time, 1e9) && Number.isFinite(note.beat) &&
      (note.duration === null || between(note.duration, 0, 1e9)), "score note");
    time = note.q;
  }
}

function validateSettings(settings, strikes, end) {
  check(object(settings) && between(settings.tailMs ?? 0, 0, maxDuration - end) &&
    between(settings.windowMs ?? 1800, 600, 5000) && typeof (settings.bypass ?? false) === "boolean" &&
    object(settings.controls ?? {}), "settings or take length (maximum 2 hours)");
  const s = settings.selection;
  if (s != null) {
    check(integer(s.firstNote, 0, strikes) && integer(s.endNote, s.firstNote, strikes) &&
      between(s.startFraction, 0, 1) && between(s.endFraction, 0, 1), "passage");
  }
  for (const [key, c] of Object.entries(settings.controls ?? {})) {
    const timing = key === "microtiming";
    const max = timing ? 5 : 2;
    check((timing || Object.hasOwn(axisLimits, key)) &&
      object(c) && between(c.gain, 0, max) && (timing ? ["span", "fit", "bars"].includes(c.reference) :
        c.reference == null && (c.axis == null || between(c.axis, ...axisLimits[key]))), "variation control");
    if (c.curve == null) continue;
    const { shape, points, enabled } = c.curve;
    check(typeof enabled === "boolean" && ["linear", "exponential", "logarithmic", "reverseExp", "reverseLog"].includes(shape) &&
      list(points, 101) && points[0]?.[0] === 0 && points.at(-1)?.[0] === 1 &&
      points.every((p, i) => Array.isArray(p) && p.length === 2 && between(p[0], 0, 1) &&
        (!i || p[0] > points[i - 1][0]) && between(p[1], 0, max)), "gain curve");
  }
}

export function validateTake(take) {
  check(string(take?.title) && list(take.events, 500000), "take or event count");
  let time = 0;
  const pitches = [];
  for (const event of take.events) {
    const bytes = event?.data;
    check(between(event?.t, time, maxDuration) && list(bytes, 3) && integer(bytes[0], 128, 255) &&
      bytes.slice(1).every(b => integer(b, 0, 127)), "MIDI event");
    const kind = bytes[0] >> 4;
    const length = kind < 15 ? (kind === 12 || kind === 13 ? 2 : 3) :
      ({ 241: 2, 242: 3, 243: 2 })[bytes[0]] ?? 1;
    check(bytes.length === length && ![240, 247].includes(bytes[0]), "MIDI message");
    if (kind === 9 && bytes[2]) pitches.push(bytes[1]);
    time = event.t;
  }
  validateSettings(take.settings, pitches.length, time);
  if (take.scoreReference == null) return;
  const { score, first, last, pairs } = take.scoreReference;
  check(integer(first, 0, score.bars.length - 1) && integer(last, first, score.bars.length - 1), "bar range");
  if (pairs == null) return;
  check(Array.isArray(pairs), "alignment");
  const used = new Set();
  let prev = -1, prevGroup = -1, highest = -1;
  for (const pair of pairs) {
    check(Array.isArray(pair) && pair.length === 2, "alignment pair");
    const [s, p] = pair;
    check(integer(s, prev + 1, score.notes.length - 1) && integer(p, 0, pitches.length - 1), "alignment index");
    const note = score.notes[s];
    if (note.q !== score.notes[prev]?.q) prevGroup = highest;
    check(!used.has(p) && p > prevGroup && note.pitch === pitches[p] && between(note.bar, first, last), "alignment match");
    used.add(p);
    highest = Math.max(highest, p);
    prev = s;
  }
}

function metadata({ title, version, description = "" }) {
  check(string(title) && title.trim() && string(version, 80) && version.trim() &&
    string(description, 4000), "title, version or description");
  return { title, version, description };
}

// Only take data crosses this boundary. Browser IDs, device names, timestamps
// and cached analysis are local. File paths never depend on user-supplied names.
export function encodeDataset(dataset) {
  const manifest = { format: "klavier", formatVersion: 1, ...metadata(dataset), takes: [], scores: [] };
  check(list(dataset.takes, 256), "take count (choose 1–256)");
  const files = new Map(), scores = new Map();
  const number = i => String(i + 1).padStart(3, "0");
  for (const [i, take] of dataset.takes.entries()) {
    const { title, events, settings, scoreReference: ref } = take;
    const session = { title, events, settings };
    if (ref) {
      const { source, ...parsed } = ref.score;
      const key = JSON.stringify(parsed);
      // Identical notation can come from different editions or source metadata.
      const candidates = scores.get(key) ?? [];
      let index = candidates.find(i => {
        const other = files.get(manifest.scores[i].source);
        return source === other || (source && other && source.length === other.length &&
          source.every((b, j) => b === other[j]));
      });
      if (index == null) {
        validateScore(parsed);
        index = manifest.scores.length;
        candidates.push(index);
        scores.set(key, candidates);
        const score = "scores/" + number(index) + ".json";
        files.set(score, encoder.encode(key));
        manifest.scores.push({ score });
      }
      const entry = manifest.scores[index];
      if (source && !entry.source) {
        const ext = parsed.format === "MIDI" ? "mid" : source[0] === 80 && source[1] === 75 ? "mxl" : "musicxml";
        entry.source = "scores/" + number(index) + "." + ext;
        files.set(entry.source, source);
      }
      session.scoreReference = { score: index, first: ref.first, last: ref.last, pairs: ref.pairs };
    }
    validateTake(take);
    const entry = { session: "sessions/" + number(i) + ".json", midi: "performances/" + number(i) + ".mid" };
    files.set(entry.session, json(session));
    files.set(entry.midi, midiFile(events, events.at(-1).t + (settings.tailMs ?? 0)));
    manifest.takes.push(entry);
  }
  files.set("manifest.json", json(manifest));
  return files;
}

function readSession(saved, scores) {
  const ref = saved?.scoreReference;
  const take = { title: saved?.title, events: saved?.events, settings: saved?.settings, scoreReference: null };
  if (ref != null) {
    let score = ref.score;
    if (scores) {
      check(integer(score, 0, scores.length - 1), "score index");
      score = scores[score];
    } else {
      validateScore(score);
      delete score.source;
    }
    take.scoreReference = { score, first: ref.first, last: ref.last, pairs: ref.pairs };
  }
  validateTake(take);
  return take;
}

export function importSession(bytes) {
  return readSession(parse(bytes));
}

export function decodeDataset(files) {
  function read(path, pattern) {
    check(typeof path === "string" && pattern.test(path) && files.has(path), "file reference");
    const bytes = files.get(path);
    files.delete(path);
    return bytes;
  }
  const manifest = parse(read("manifest.json", /^manifest\.json$/));
  check(manifest?.format === "klavier", "manifest");
  if (manifest.formatVersion !== 1) throw Error("Unsupported .klavier format version.");
  check(list(manifest.takes, 256) && Array.isArray(manifest.scores) && manifest.scores.length <= 256, "manifest");
  const scores = manifest.scores.map(entry => {
    const score = parse(read(entry?.score, /^scores\/\d+\.json$/));
    validateScore(score);
    delete score.source;
    if (entry.source) {
      score.source = read(entry.source, /^scores\/\d+\.(musicxml|mxl|mid)$/);
      check(score.source.length <= 16 * 1024 * 1024, "score source size");
    }
    return score;
  });
  const takes = manifest.takes.map(entry => {
    const saved = parse(read(entry?.session, /^sessions\/\d+\.json$/));
    const midi = read(entry.midi, /^performances\/\d+\.mid$/);
    check(midi.length >= 22 && decoder.decode(midi.subarray(0, 4)) === "MThd", "MIDI file");
    return readSession(saved, scores);
  });
  check(!files.size, "unreferenced files");
  return { ...metadata(manifest), takes };
}

export function datasetURL(value, page) {
  let url;
  try { url = new URL(value); } catch { throw Error("Enter a full HTTPS URL to a .klavier file."); }
  const local = host => ["localhost", "127.0.0.1", "[::1]"].includes(host);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local(url.hostname) && local(page.hostname))) {
    throw Error("Use an HTTPS dataset link.");
  }
  if (url.username || url.password || url.hash) throw Error("Use a direct file URL without credentials or a fragment.");
  return url.href;
}

export function datasetLink(page, url, take = 1, compare = false) {
  const link = new URL(page);
  link.search = "";
  const params = new URLSearchParams({ dataset: url, take });
  if (compare) params.set("view", "compare");
  link.hash = params.toString();
  return link.href;
}

export function datasetRequest(page) {
  const params = new URLSearchParams(page.hash.slice(1));
  if (!params.has("dataset")) return null;
  const take = Number(params.get("take") ?? 1);
  if (!integer(take, 1, 256)) throw Error("Choose a take number between 1 and 256.");
  return { url: datasetURL(params.get("dataset"), page), take, compare: params.get("view") === "compare" };
}

export async function fetchDataset(url, signal) {
  const tooLarge = "Dataset exceeds 32 MiB.";
  const timeout = AbortSignal.timeout(60000);
  const request = AbortSignal.any([signal, timeout]);
  try {
    const response = await fetch(url, {
      mode: "cors", credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer", signal: request,
    });
    if (!response.ok) throw Error("Dataset request failed (HTTP " + response.status + "). Check access or open a local copy.");
    if (response.headers.get("content-type")?.includes("text/html")) {
      throw Error("This link returned a web page. Use a direct download URL or open the file locally.");
    }
    const reader = response.body?.getReader();
    if (!reader) throw Error("The dataset response was empty.");
    const chunks = [];
    let size = 0;
    try {
      if (Number(response.headers.get("content-length")) > maxBytes) throw Error(tooLarge);
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) throw Error(tooLarge);
        chunks.push(value);
      }
    } finally { reader.cancel().catch(() => {}); }
    return new Uint8Array(await new Blob(chunks).arrayBuffer());
  } catch (error) {
    if (timeout.aborted) throw Error("Download timed out. Try opening a local copy.");
    if (error instanceof TypeError) throw Error("Could not fetch this dataset. Check the URL, connection and server CORS settings, or open a local copy.");
    throw error;
  }
}
