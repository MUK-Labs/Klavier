import { drawAll, lanes, setPlayhead } from "./timeline.js";
import { isChannelMessage, midiFile } from "./midi.mjs";
import { MidiPlayer } from "./playback.mjs";

const $ = (id) => document.getElementById(id);

const MIDI_PREF_KEY = "epl-midi-input-v1";
const OUTPUT_PREF_KEY = "epl-midi-output-v1";

const state = {
  midiAccess: null,
  input: null,
  output: null,
  sessionReady: false,
  recording: false,
  startPerf: 0,
  events: [],
  analysis: null,
  workerReady: false,
  analysisBusy: false,
  analysisQueued: false,
  requestId: 0,
  animationFrame: null,
  autosaveTimer: null,
  currentSessionId: null,
  sessionCreatedAt: null,
  autoSavePending: false,
};

const player = new MidiPlayer(message => {
  cancelAnimationFrame(state.animationFrame);
  setPlayhead(null);
  updateClock();
  updateTransport(message);
});

const settings = {
  get windowMs() { return Number($("windowRange").value); },
  stepMs: 200,
  chordThresholdMs: 70,
  get controls() {
    return Object.fromEntries(lanes.map(({ key }) => {
      const axis = $(key + "Axis");
      return [key, {
        axis: axis.validity.valid && axis.value ? axis.valueAsNumber : null,
        gain: $(key + "Gain").valueAsNumber,
      }];
    }));
  },
  get bypass() { return $("bypass").checked; },
};

const axes = {
  velocity: { label: "Axis · MIDI", min: 1, max: 127, initial: 64 },
  pace: { label: "Axis · BPM", min: 20, max: 360, initial: 64 },
  articulation: { label: "Length axis · ms", min: 1, max: 60000, auto: "First note · ms" },
  density: { label: "Axis · notes/s", min: 0.01, max: 1000, auto: "First attack · notes/s" },
};

function createControls() {
  for (const { key, label } of lanes) {
    const axis = axes[key];
    const card = document.createElement("article");
    card.className = key;
    card.innerHTML = `
      <div class="gain-label">
        <label for="${key}Gain">${label}</label>
        <output id="${key}Value" for="${key}Gain"></output>
      </div>
      <input id="${key}Gain" type="range" min="0" max="2" step="0.01" value="1" />
      <div class="range-ticks" aria-hidden="true"><span>0×</span><span>1×</span><span>2×</span></div>
      <label class="axis-label"><span>${axis.label}</span>
        <input id="${key}Axis" aria-label="${label} ${axis.label}" type="number"
          min="${axis.min}" max="${axis.max}" step="${key === "velocity" ? 1 : "any"}" />
      </label>`;
    $("controls").appendChild(card);
    const input = $(key + "Axis");
    if (axis.auto) input.title = "Clear to use the " + axis.auto.split(" · ")[0].toLowerCase();
    input.onchange = () => {
      if (!input.validity.valid || !input.value) input.value = axis.initial ?? "";
      controlsChanged();
    };
  }
  $("controls").oninput = controlsChanged;
  $("resetControls").onclick = () => { restoreControls(); controlsChanged(); };
  $("bypass").onchange = () => chooseSource($("bypass").checked);
  $("originalSource").onclick = () => { if (!settings.bypass) chooseSource(true); };
  $("variationSource").onclick = () => { if (settings.bypass) chooseSource(false); };
  restoreControls();
}

function restoreControls(saved = {}) {
  for (const { key } of lanes) {
    $(key + "Gain").value = saved.controls?.[key]?.gain ?? 1;
    $(key + "Axis").value = saved.controls?.[key]?.axis ?? axes[key].initial ?? "";
  }
  $("bypass").checked = saved.bypass || false;
  updateControls();
}

function chooseSource(original) {
  if ($("bypass").disabled) return;
  player.stop("Source changed. Press Play to start again.");
  $("bypass").checked = original;
  updateControls();
  scheduleAnalysis();
}

function controlsChanged() {
  player.stop("Variation changed. Press Play to start again.");
  $("bypass").checked = false;
  updateControls();
  scheduleAnalysis();
}

function updateControls() {
  const controls = settings.controls;
  $("bypass").disabled = !Object.values(controls).some(c => c.gain !== 1);
  const original = $("bypass").disabled || settings.bypass;
  $("originalSource").setAttribute("aria-pressed", String(original));
  $("variationSource").setAttribute("aria-pressed", String(!original));
  $("variationSource").disabled = $("bypass").disabled;
  for (const { key } of lanes) {
    const text = controls[key].gain.toFixed(2) + "×";
    $(key + "Value").value = text;
    $(key + "Gain").setAttribute("aria-valuetext", text);
    if (axes[key].auto) {
      const value = state.analysis?.edits?.axes[key];
      const input = $(key + "Axis");
      input.placeholder = value == null ? "Auto" : String(+value.toFixed(3));
      input.previousElementSibling.textContent = input.value ? axes[key].label : axes[key].auto;
    }
  }
  const limited = Object.values(state.analysis?.edits?.limited || {}).reduce((a, b) => a + b, 0);
  $("limitNote").textContent = limited ? `${limited} adjustment${limited === 1 ? "" : "s"} limited to preserve valid MIDI and distinct attacks.` : "";
}

function setSessionActions(enabled) {
  state.sessionReady = enabled;
  for (const id of ["saveButton", "exportJson", "exportCsv", "exportMidi"]) $(id).disabled = !enabled;
  updateTransport();
}

const worker = new Worker("./pyworker.mjs", { type: "module" });
worker.onmessage = (e) => {
  if (e.data.id != null && e.data.id !== state.requestId) return;
  if (e.data.type === "ready") {
    state.workerReady = true;
    $("pythonDot").classList.add("ready");
    $("pythonStatus").textContent = "Python ready";
    updateRecordAvailability();
    if (state.events.length) requestAnalysis();
  } else if (e.data.type === "analysis") {
    state.analysisBusy = false;
    state.analysis = e.data.result;
    drawAll(state.analysis);
    updateControls();
    updateClock();
    setSessionActions(!state.analysisQueued && !scheduleTimer);
    if (state.analysisQueued) {
      state.analysisQueued = false;
      requestAnalysis();
    } else if (state.autoSavePending && !scheduleTimer) {
      state.autoSavePending = false;
      saveSession(true);
    }
  } else if (e.data.type === "error") {
    state.analysisBusy = false;
    $("pythonStatus").textContent = e.data.error;
    console.error(e.data.error);
  }
};
worker.onerror = (error) => {
  $("pythonStatus").textContent = "Python worker error";
  console.error(error);
};

function updateRecordAvailability() {
  $("recordButton").disabled = !state.recording && (player.playing || !(state.workerReady && state.input));
}

// MIDI export and the external instrument always use the same analyzed take.
function currentEvents() {
  return state.analysis?.edited_events ?? state.events;
}

function updateTransport(message) {
  const playable = state.sessionReady && !state.recording && currentEvents().some(isChannelMessage);
  $("playButton").disabled = !state.output || !playable || player.playing;
  $("stopButton").disabled = !player.playing;
  $("outputStatus").classList.toggle("playing", player.playing);
  if (!message && state.output && !player.playing) message = outputHint();
  if (message && $("outputStatus").textContent !== message) $("outputStatus").textContent = message;
  updateRecordAvailability();
}

function playPerformance() {
  if ($("playButton").disabled) return;
  const take = state.analysis?.edited_events ? "variation" : "original";
  player.play(state.output, currentEvents());
  if (player.playing) {
    updateTransport(`Playing ${take}`);
    tickClock();
  }
}

function getSavedMidiPreference() {
  try {
    return JSON.parse(localStorage.getItem(MIDI_PREF_KEY) || "null");
  } catch {
    return null;
  }
}

function saveMidiPreference(input) {
  if (!input) return;
  try {
    localStorage.setItem(MIDI_PREF_KEY, JSON.stringify({
      id: input.id,
      name: input.name || "",
      manufacturer: input.manufacturer || "",
    }));
  } catch { /* MIDI I/O still works without local storage. */ }
}

async function connectMidi({ quiet = false } = {}) {
  if (!navigator.requestMIDIAccess) {
    $("midiStatus").textContent = "Web MIDI is unavailable in this browser.";
    return;
  }
  try {
    state.midiAccess ??= await navigator.requestMIDIAccess({ sysex: false });
    state.midiAccess.onstatechange = ({ port } = {}) => {
      if (port?.type !== "output") refreshMidiInputs();
      if (port?.type !== "input") refreshMidiOutputs();
    };
    refreshMidiInputs();
    refreshMidiOutputs();
  } catch (error) {
    if (!quiet) $("midiStatus").textContent = `MIDI access failed: ${error.message}`;
  }
}

async function restoreMidiIfPermitted() {
  // Browsers may remember site-level MIDI permission. If it is already granted,
  // reconnect without showing a new permission prompt. Unsupported permission
  // queries simply fall back to the Connect MIDI button.
  if (!navigator.requestMIDIAccess || !navigator.permissions?.query) return;
  try {
    const permission = await navigator.permissions.query({ name: "midi", sysex: false });
    if (permission.state === "granted") await connectMidi({ quiet: true });
  } catch {
    // Firefox/Safari/older Chromium may not expose MIDI through Permissions API.
  }
}

function refreshMidiInputs() {
  const select = $("midiInput");
  const inputs = [...(state.midiAccess.inputs?.values() || [])];
  select.innerHTML = "";
  if (!inputs.length) {
    select.innerHTML = '<option value="">No MIDI inputs</option>';
    select.disabled = true;
    detachInput();
    $("midiStatus").textContent = "No input connected";
    return;
  }
  select.disabled = false;
  inputs.forEach((input) => {
    const option = document.createElement("option");
    option.value = input.id;
    option.textContent = input.name || `MIDI input ${input.id}`;
    select.appendChild(option);
  });
  const stillPresent = state.input && inputs.some(i => i.id === state.input.id);
  const saved = getSavedMidiPreference();
  const restored = saved && (
    inputs.find(i => i.id === saved.id) ||
    inputs.find(i => i.name === saved.name && (!saved.manufacturer || i.manufacturer === saved.manufacturer)) ||
    inputs.find(i => i.name === saved.name)
  );
  select.value = stillPresent ? state.input.id : (restored?.id || inputs[0].id);
  if (state.input !== state.midiAccess.inputs.get(select.value)) attachInput(select.value);
}

function refreshMidiOutputs() {
  const select = $("midiOutput");
  const outputs = [...(state.midiAccess.outputs?.values() || [])].filter(p => p.state !== "disconnected");
  const previous = state.output;
  let id = previous?.id;
  // Only restore an explicitly selected port. Never route a piano take to
  // another device just because it happened to be first on the system.
  try { id ??= localStorage.getItem(OUTPUT_PREF_KEY); } catch { /* storage unavailable */ }
  select.replaceChildren(new Option(outputs.length ? "Choose an output" : "No MIDI outputs", ""));
  for (const port of outputs) select.add(new Option(port.name || `MIDI output ${port.id}`, port.id));
  select.disabled = !outputs.length;
  state.output = outputs.find(port => port.id === id) || null;
  select.value = state.output?.id || "";
  if (previous && state.output !== previous) {
    const message = "MIDI output disconnected.";
    if (player.playing) player.stop(message);
    else updateTransport(message);
  } else if (!player.playing) {
    updateTransport(outputHint());
  }
}

function outputHint() {
  if (!state.output) return $("midiOutput").disabled ? "Connect a MIDI output device." : "Select a destination for playback.";
  if (state.recording) return "Stop recording to play this take.";
  if (!state.events.length) return "Load or record a performance.";
  if (!state.sessionReady) return "Preparing playback…";
  return currentEvents().some(isChannelMessage) ? "Ready for playback" : "No MIDI channel messages in this take.";
}

function chooseOutput(id) {
  player.stop();
  state.output = state.midiAccess.outputs.get(id) || null;
  try { localStorage.setItem(OUTPUT_PREF_KEY, id); } catch { /* selection still works */ }
  updateTransport(outputHint());
}

function detachInput() {
  if (state.input) state.input.onmidimessage = null;
  state.input = null;
  updateRecordAvailability();
}

function attachInput(id) {
  detachInput();
  state.input = state.midiAccess?.inputs.get(id) || null;
  if (state.input) {
    state.input.onmidimessage = onMidiMessage;
    saveMidiPreference(state.input);
    $("midiStatus").textContent = "Connected";
  }
  updateRecordAvailability();
}

function onMidiMessage(event) {
  if (!state.recording) return;
  const t = performance.now() - state.startPerf;
  state.events.push({ t, data: [...event.data] });
  scheduleAnalysis();
}

function startRecording() {
  clearSession(true);
  state.recording = true;
  updateTransport();
  state.currentSessionId = crypto.randomUUID();
  state.sessionCreatedAt = new Date().toISOString();
  state.startPerf = performance.now();
  $("recordButton").textContent = "■ Stop";
  $("recordButton").classList.add("recording");
  $("sessionTitle").value = `Performance ${new Date().toLocaleString()}`;
  tickClock();
  state.autosaveTimer = setInterval(scheduleAnalysis, 500);
}

function stopRecording() {
  state.recording = false;
  clearInterval(state.autosaveTimer);
  $("recordButton").textContent = "● Record";
  $("recordButton").classList.remove("recording");
  cancelAnimationFrame(state.animationFrame);
  updateClock();
  state.autoSavePending = state.events.length > 0;
  updateTransport();
  requestAnalysis();
}

function toggleRecording() {
  if (state.recording) stopRecording(); else startRecording();
}

function tickClock() {
  updateClock();
  if (player.playing) setPlayhead(player.positionMs);
  if (state.recording || player.playing) state.animationFrame = requestAnimationFrame(tickClock);
}

function updateClock() {
  const ms = player.playing ? player.positionMs :
    state.recording ? performance.now() - state.startPerf : (state.analysis?.summary?.duration_ms || 0);
  const total = Math.round(ms / 100) / 10;
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  $("clock").textContent = `${String(mins).padStart(2, "0")}:${secs.toFixed(1).padStart(4, "0")}`;
}

let scheduleTimer;
function scheduleAnalysis() {
  if (!state.events.length || scheduleTimer) return;
  setSessionActions(false);
  scheduleTimer = setTimeout(requestAnalysis, 70);
}

function requestAnalysis() {
  clearTimeout(scheduleTimer);
  scheduleTimer = null;
  if (!state.workerReady || !state.events.length) return;
  setSessionActions(false);
  if (state.analysisBusy) {
    state.analysisQueued = true;
    return;
  }
  state.analysisBusy = true;
  worker.postMessage({
    type: "analyze",
    id: ++state.requestId,
    events: state.events,
    settings: { ...settings },
  });
}

function clearSession(keepControls = false) {
  player.stop();
  if (state.recording) stopRecording();
  // Switching takes can invalidate a pending final analysis. Save the raw
  // take and settings now and let loadSession rebuild it when reopened.
  if (state.autoSavePending) saveSession(true, null);
  clearTimeout(scheduleTimer);
  scheduleTimer = null;
  ++state.requestId;
  state.analysisBusy = false;
  state.analysisQueued = false;
  state.events = [];
  state.analysis = null;
  state.currentSessionId = null;
  state.sessionCreatedAt = null;
  state.autoSavePending = false;
  $("clock").textContent = "00:00.0";
  $("sessionTitle").value = "Untitled performance";
  setSessionActions(false);
  if (keepControls) updateControls();
  else restoreControls();
  drawAll(null);
}

function makeDemo() {
  clearSession(true);
  const events = [];
  let t = 0;
  const phrase = [60, 62, 64, 65, 67, 69, 67, 65, 64, 62, 60];
  phrase.forEach((pitch, i) => {
    const arch = 1 - Math.abs((i - (phrase.length - 1) / 2) / ((phrase.length - 1) / 2));
    const velocity = Math.round(50 + 55 * arch);
    const io = 520 + 180 * Math.pow(Math.abs(i - 5) / 5, 1.8);
    const duration = io * (0.78 + 0.28 * arch);
    events.push({ t, data: [0x90, pitch, velocity] });
    events.push({ t: t + duration, data: [0x80, pitch, 0] });
    if (i === 2) events.push({ t: t + 40, data: [0xB0, 64, 127] });
    if (i === 8) events.push({ t: t + 50, data: [0xB0, 64, 0] });
    t += io;
  });
  state.events = events.sort((a, b) => a.t - b.t);
  $("sessionTitle").value = "Demo phrase";
  requestAnalysis();
}

const DB_NAME = "expressive-performance-lab";
const STORE = "sessions";
function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveSession(silent = false, analysis = state.analysis) {
  if (!state.events.length) return;
  const session = {
    id: state.currentSessionId || crypto.randomUUID(),
    title: $("sessionTitle").value.trim() || "Untitled performance",
    createdAt: state.sessionCreatedAt || new Date().toISOString(),
    midiDevice: state.input?.name || "unknown / demo",
    events: state.events.slice(),
    analysis,
    settings: { ...settings },
    formatVersion: 2,
  };
  state.currentSessionId = session.id;
  state.sessionCreatedAt = session.createdAt;
  const db = await openDb();
  const tx = db.transaction(STORE, "readwrite");
  tx.objectStore(STORE).put(session);
  await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
  db.close();
  await refreshSessions();
  if (!silent) $("midiStatus").textContent = "Session saved locally";
}

async function getSessions() {
  const db = await openDb();
  const tx = db.transaction(STORE, "readonly");
  const req = tx.objectStore(STORE).getAll();
  const sessions = await new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
  db.close();
  return sessions.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

async function refreshSessions() {
  const list = $("sessionList");
  const sessions = await getSessions();
  list.innerHTML = "";
  if (!sessions.length) {
    list.innerHTML = '<span class="muted">No saved sessions yet.</span>';
    return;
  }
  sessions.forEach((s) => {
    const item = document.createElement("div");
    item.className = "session-item";
    const dur = (s.analysis?.summary?.duration_ms ?? s.events.at(-1)?.t ?? 0) / 1000;
    item.innerHTML = `<div><strong></strong><small></small></div><button class="delete" title="Delete session">×</button>`;
    item.querySelector("strong").textContent = s.title;
    item.querySelector("small").textContent = `${new Date(s.createdAt).toLocaleString()} · ${dur.toFixed(1)} s · ${s.events.length} MIDI events`;
    item.querySelector("div").onclick = () => loadSession(s);
    item.querySelector("button").onclick = async (e) => { e.stopPropagation(); await deleteSession(s.id); };
    list.appendChild(item);
  });
}

function loadSession(session) {
  clearSession();
  state.events = session.events || [];
  state.analysis = session.analysis || null;
  state.currentSessionId = session.id;
  state.sessionCreatedAt = session.createdAt;
  $("sessionTitle").value = session.title || "Untitled performance";
  if (session.settings?.windowMs) $("windowRange").value = session.settings.windowMs;
  updateWindowLabel();
  restoreControls(session.settings);
  drawAll(state.analysis);
  updateClock();
  // Rebuild older sessions from their raw events to include rates and event marks.
  if (state.analysis?.analysis?.version === "0.2.0") setSessionActions(state.events.length > 0);
  else requestAnalysis();
}

async function deleteSession(id) {
  const db = await openDb();
  const tx = db.transaction(STORE, "readwrite");
  tx.objectStore(STORE).delete(id);
  await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
  db.close();
  refreshSessions();
}

function download(name, text, type) {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportJson() {
  const payload = {
    title: $("sessionTitle").value,
    exportedAt: new Date().toISOString(),
    events: state.events,
    analysis: state.analysis,
    settings: { ...settings },
  };
  download("expressive-performance-session.json", JSON.stringify(payload, null, 2), "application/json");
}

function exportCsv() {
  const frames = state.analysis?.frames || [];
  const keys = ["t", "velocity", "pace", "articulation", "density", "register", "pedal", "chord_spread"];
  keys.push(...lanes.map(lane => lane.key + "_rate"));
  const rows = [keys.join(","), ...frames.map(f => keys.map(k => f[k] ?? "").join(","))];
  download("expressive-performance-features.csv", rows.join("\n"), "text/csv");
}

function updateWindowLabel() {
  $("windowLabel").value = `${(settings.windowMs / 1000).toFixed(1)} s`;
  $("windowLabel").textContent = `${(settings.windowMs / 1000).toFixed(1)} s`;
}

async function toggleFullscreen() {
  try {
    if (!document.fullscreenElement) {
      await document.documentElement.requestFullscreen();
    } else {
      await document.exitFullscreen();
    }
  } catch (error) {
    console.warn("Fullscreen unavailable:", error);
  }
}

function updateFullscreenButton() {
  const active = Boolean(document.fullscreenElement);
  $("fullscreenButton").textContent = active ? "⛶ Exit fullscreen" : "⛶ Fullscreen";
  document.body.classList.toggle("is-fullscreen", active);
  requestAnimationFrame(() => drawAll());
}

$("connectMidi").onclick = () => connectMidi();
$("midiInput").onchange = (e) => attachInput(e.target.value);
$("midiOutput").onchange = (e) => chooseOutput(e.target.value);
$("playButton").onclick = playPerformance;
$("stopButton").onclick = () => player.stop();
window.addEventListener("pagehide", () => player.stop());
$("recordButton").onclick = toggleRecording;
$("demoButton").onclick = makeDemo;
$("clearButton").onclick = () => clearSession();
$("saveButton").onclick = () => saveSession(false);
$("exportMidi").onclick = () => download("expressive-performance.mid", midiFile(currentEvents()), "audio/midi");
$("exportJson").onclick = exportJson;
$("exportCsv").onclick = exportCsv;
$("windowRange").oninput = () => { updateWindowLabel(); scheduleAnalysis(); };
$("fullscreenButton").onclick = toggleFullscreen;
document.addEventListener("fullscreenchange", updateFullscreenButton);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") player.stop();
  if (event.key.toLowerCase() === "f" && !["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement?.tagName)) {
    event.preventDefault();
    toggleFullscreen();
  }
});
createControls();
updateWindowLabel();
refreshSessions();
restoreMidiIfPermitted();

if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
