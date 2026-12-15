import assert from "node:assert/strict";
import test from "node:test";
import {
  encodeDataset, decodeDataset, importSession, datasetURL, datasetLink, datasetRequest, fetchDataset, maxBytes,
} from "../dataset.mjs";

const json = value => new TextEncoder().encode(JSON.stringify(value));
const parse = bytes => JSON.parse(new TextDecoder().decode(bytes));

function study() {
  const score = {
    name: "Sonata.musicxml", format: "MusicXML", warnings: [], source: new TextEncoder().encode("<score/>"),
    bars: [{ q: 0, number: "1", unit: 1 }],
    notes: [60, 67].map(pitch => ({ q: 0, bar: 0, beat: 1, duration: 1, pitch })),
  };
  const take = {
    title: "Take A", scoreReference: { score, first: 0, last: 0, pairs: [[0, 1], [1, 0]] },
    settings: { windowMs: 1200, tailMs: 93.25, controls: {
      velocity: { axis: 64, gain: 1.33, curve: { shape: "linear", enabled: true, points: [[0, 1], [1, 1.5]] } },
      microtiming: { gain: 3, reference: "fit" },
    }, selection: { firstNote: 0, endNote: 2, startFraction: 0, endFraction: .25 } },
    events: [{ t: 0, data: [248] }, { t: .123456, data: [144, 67, 87] }, { t: 2.45, data: [144, 60, 68] },
      { t: 100, data: [176, 64, 127] }, { t: 400, data: [128, 60, 0] }, { t: 410, data: [144, 67, 0] }],
  };
  return { title: "Étude", version: "2.0", description: "Test", takes: [take, { ...structuredClone(take), title: "Take B" }] };
}

test("round trip keeps precise events, chords in either order, curves, passage, alignment and shared score bytes", () => {
  const original = study(), input = structuredClone(original);
  Object.assign(input.takes[0], { id: "local", createdAt: "private", midiDevice: "device", analysis: { untrusted: true } });
  const files = encodeDataset(input);
  assert.equal(parse(files.get("manifest.json")).scores.length, 1);
  assert.equal(Buffer.from(files.get("performances/001.mid")).toString("ascii", 0, 4), "MThd");
  const result = decodeDataset(files);
  assert.deepEqual(result, original);
  assert.equal(result.takes[0].scoreReference.score, result.takes[1].scoreReference.score);
});

test("supports takes without scores, legacy parsed scores and distinct sources for identical notation", () => {
  const data = study();
  delete data.takes[0].scoreReference.score.source;
  data.takes.push({ ...structuredClone(data.takes[1]), scoreReference: null });
  assert.deepEqual(decodeDataset(encodeDataset(data)), data);
  data.takes[0].scoreReference.score.source = new TextEncoder().encode("<other/>");
  assert.deepEqual(decodeDataset(encodeDataset(data)), data);
});

test("session import discards cached results, local keys and untrusted embedded files", () => {
  const take = study().takes[0];
  const result = importSession(json({ ...take, id: "existing", analysis: { fake: 1 }, createdAt: "private" }));
  delete take.scoreReference.score.source;
  assert.deepEqual(result, take);
});

test("rejects invalid manifest versions, references, missing files and extra payloads", () => {
  for (const change of [
    (files, m) => { m.formatVersion = 2; },
    (files, m) => { m.takes[0].session = "../other.json"; },
    (files, m) => { m.takes[0] = m.takes[1]; },
    files => files.delete("performances/001.mid"),
    files => files.set("scores/002.json", json({})),
    files => files.set("scores/001.json", json({ notes: [] })),
    files => files.set("sessions/001.json", Uint8Array.of(255)),
  ]) {
    const files = encodeDataset(study()), manifest = parse(files.get("manifest.json"));
    change(files, manifest);
    files.set("manifest.json", json(manifest));
    assert.throws(() => decodeDataset(files), /Invalid|Unsupported/);
  }
});

test("rejects unsafe durations, messages, variation controls, passages and mismatched strike indices", () => {
  for (const change of [
    t => { t.events[2].t = 0; }, t => { t.events.at(-1).t = 1e17; },
    t => { t.events[1].data = [144, 60]; }, t => { t.events[1].data = [144, 60, 255]; },
    t => { t.events[1].data = [240, 1, 247]; }, t => { t.settings.tailMs = -10; },
    t => { t.settings.controls.pace = { axis: .001, gain: 0 }; },
    t => { t.settings.controls.velocity.curve.points = []; },
    t => { t.settings.selection.endNote = 99; }, t => { t.scoreReference.score = -1; },
    t => { t.scoreReference.pairs = [[0, 0]]; }, t => { t.scoreReference.pairs = [[0, 8]]; },
  ]) {
    const files = encodeDataset(study()), key = "sessions/001.json", session = parse(files.get(key));
    change(session);
    files.set(key, json(session));
    assert.throws(() => decodeDataset(files), /Invalid dataset/);
  }
});

const page = new URL("https://lab.example/Klavier/?retry=1#old");
test("fragments preserve signed URLs, take and view without copying unrelated page parameters", () => {
  const url = "https://data.example/file.klavier?token=p+A%20b%2F&second=1";
  const link = new URL(datasetLink(page, url, 2, true));
  assert.equal(link.search, "");
  assert.equal(link.pathname, "/Klavier/");
  assert.deepEqual(datasetRequest(link), { url, take: 2, compare: true });
  assert.equal(datasetRequest(page), null);
  link.hash = "#dataset=https://data.example/file.klavier";
  assert.deepEqual(datasetRequest(link), { url: "https://data.example/file.klavier", take: 1, compare: false });
  link.hash += "&take=0";
  assert.throws(() => datasetRequest(link));
});

test("only direct HTTPS links or local development links are allowed", () => {
  const local = "http://localhost:8000/file.klavier";
  for (const url of [local, "http://data.example", "file:///tmp/file", "data:text/html,test",
    "javascript:void(0)", "https://user:pass@data.example", "https://data.example/#login", "/nested"]) {
    assert.throws(() => datasetURL(url, page));
  }
  assert.equal(datasetURL(local, new URL("http://127.0.0.1/")), local);
});

test("remote requests are credential-free and bounded even with no content length", async t => {
  const url = "https://data.example/test.klavier", signal = new AbortController().signal;
  let response = new Response(Uint8Array.of(10, 20));
  t.mock.method(globalThis, "fetch", async (input, init) => {
    assert.equal(input, url);
    assert.equal(init.credentials, "omit");
    assert.equal(init.referrerPolicy, "no-referrer");
    assert.equal(init.cache, "no-store");
    return response;
  });
  assert.deepEqual(await fetchDataset(url, signal), Uint8Array.of(10, 20));
  response = new Response("", { status: 403 });
  await assert.rejects(fetchDataset(url, signal), /403/);
  response = new Response("", { headers: { "content-length": String(maxBytes + 1) } });
  await assert.rejects(fetchDataset(url, signal), /32 MiB/);
  const chunk = new Uint8Array(1024 * 1024);
  response = new Response(new ReadableStream({ pull(controller) { controller.enqueue(chunk); } }));
  await assert.rejects(fetchDataset(url, signal), /32 MiB/);
});
