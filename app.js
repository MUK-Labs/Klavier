import { drawAll, lanes, resetScale, setPlayhead } from "./timeline.js";
import { isChannelMessage, midiFile } from "./midi.mjs";
import { MidiPlayer } from "./playback.mjs";
import { VirtualPiano } from "./piano.mjs";
import { setupSelection, showSelection } from "./selection.js";
import { anchorPassage, passageRange } from "./passage.mjs";
import { VariationGrid } from "./variation-grid.js";
import { Comparison } from "./compare.js";
import { GainCurves } from "./gain-curves.js";
import { ScorePanel } from "./score.js";
import { Datasets } from "./datasets.js";

const $ = (id) => document.getElementById(id);

const MIDI_PREF_KEY = "epl-midi-input-v1";
const OUTPUT_PREF_KEY = "epl-midi-output-v1";
const piano = globalThis.AudioContext && globalThis.OfflineAudioContext ? new VirtualPiano(() => {
  if (state.output === piano && player.playing) updateTransport();
}) : null;

const state = {
  midiAccess: null,
  input: null,
  output: null,
  sessionReady: false,
  armed: false,
  recording: false,
  startPerf: 0,
  tailMs: 0,
  events: [],
  selection: null,
  selectionOnly: false,
  pendingCell: false,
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

const envelopes = new GainCurves(controlsChanged);
const measures = [...lanes, { key: "microtiming", label: "Microtiming", maxGain: 5 }];
const settings = {
  get windowMs() { return Number($("windowRange").value); },
  stepMs: 200,
  chordThresholdMs: 70,
  get controls() {
    return Object.fromEntries((scores.reference ? measures : lanes).map(({ key }) => {
      const axis = $(key + "Axis");
      return [key, {
        ...(key === "microtiming" ? { reference: axis.value } :
          { axis: axis.validity.valid && axis.value ? axis.valueAsNumber : null }),
        gain: $(key + "Gain").valueAsNumber,
        ...(envelopes.curves[key] ? { curve: envelopes.curves[key] } : {}),
      }];
    }));
  },
  get bypass() { return $("bypass").checked; },
  get selection() { return state.selection; },
  get tailMs() { return state.tailMs; },
};

const axes = {
  velocity: { label: "Axis · MIDI", min: 1, max: 127, initial: 64 },
  pace: { label: "Axis · BPM", min: 20, max: 360, initial: 64 },
  articulation: { label: "Length axis · ms", min: 1, max: 60000, auto: "First note · ms" },
  density: { label: "Axis · notes/s", min: 0.01, max: 1000, auto: "First attack · notes/s" },
  microtiming: { initial: "span" },
};

function createControls() {
  for (const { key, label, maxGain = 2 } of measures) {
    const axis = axes[key];
    const card = document.createElement("article");
    card.className = key;
    const axisField = key === "microtiming" ?
      `<label class="axis-label"><span>Tempo</span>
        <select id="microtimingAxis" aria-label="Score tempo reference">
          <option value="span">Whole span</option>
          <option value="bars">By bar</option>
          <option value="fit">Best-fit tempo</option>
        </select>
      </label>` :
      `<label class="axis-label"><span>${axis.label}</span>
        <input id="${key}Axis" aria-label="${label} ${axis.label}" type="number"
          min="${axis.min}" max="${axis.max}" step="${key === "velocity" ? 1 : "any"}" />
      </label>`;
    card.innerHTML = `
      <div class="gain-label">
        <label for="${key}Gain">${label}</label>
        <output id="${key}Value" for="${key}Gain"></output>
        <button class="reset-lane" id="${key}Reset" aria-label="Reset ${label.toLowerCase()} to default"
          title="Reset ${label.toLowerCase()} gain and axis"><span aria-hidden="true">↺</span> Reset</button>
      </div>
      <div>
        <input id="${key}Gain" type="range" min="0" max="${maxGain}" step="0.01" value="1" />
        <div class="range-ticks" aria-hidden="true">${Array.from({ length: maxGain + 1 },
          (_, i) => `<span>${i}×</span>`).join("")}</div>
      </div>
      <button class="edit-curve" id="${key}EditCurve" aria-label="Edit ${label.toLowerCase()} curve" hidden>
        <svg viewBox="0 0 100 28" preserveAspectRatio="none" aria-hidden="true"><path class="gain-line"/></svg>
        Edit curve
      </button>
      ${axisField}
      <label class="check curve-toggle"><input type="checkbox" id="${key}Curve" aria-label="${label} gain curve"/> Gain curve</label>`;
    $("controls").appendChild(card);
    envelopes.add(key, label);
    $(key + "Reset").onclick = () => {
      restoreControl(key);
      controlsChanged();
    };
    const input = $(key + "Axis");
    if (key === "microtiming") {
      input.onchange = () => { resetScale(key); input.blur(); };
      continue;
    }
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

function restoreControl(key, saved = {}) {
  resetScale(key);
  envelopes.restore(key, saved.curve);
  $(key + "Gain").value = saved.gain ?? 1;
  $(key + "Axis").value = saved.reference ?? saved.axis ?? axes[key].initial ?? "";
}

function restoreControls(saved = {}) {
  for (const { key } of measures) restoreControl(key, saved.controls?.[key]);
  $("bypass").checked = saved.bypass || false;
  updateControls();
}

function chooseSource(original) {
  if ($("bypass").disabled) return;
  $("bypass").checked = original;
  updateControls();
  scheduleAnalysis();
}

function controlsChanged() {
  $("bypass").checked = false;
  updateControls();
  scheduleAnalysis();
}

function updateControls() {
  const controls = settings.controls;
  const timing = scores.positions && state.analysis?.edits?.timing;
  const available = !!timing?.adjustable;
  $("controls").classList.toggle("with-timing", !!timing);
  $("microtimingGain").closest("article").hidden = !timing;
  if (!timing && envelopes.key === "microtiming") envelopes.close();
  $("bypass").disabled = !Object.entries(controls).some(([key, c]) =>
    (key !== "microtiming" || available) &&
    (c.curve?.enabled ? c.curve.points.some(point => point[1] !== 1) : c.gain !== 1));
  $("curveSpan").textContent = "Time runs from the first to the last recorded strike " +
    (state.selection ? "in the selection." : "in the take.") + " Intervals use their midpoint.";
  const original = $("bypass").disabled || settings.bypass;
  $("originalSource").setAttribute("aria-pressed", String(original));
  $("variationSource").setAttribute("aria-pressed", String(!original));
  $("variationSource").disabled = $("bypass").disabled;
  for (const { key } of measures) {
    if (!controls[key]) continue;
    envelopes.update(key);
    const text = controls[key].curve?.enabled ? "Curve" : controls[key].gain.toFixed(2) + "×";
    $(key + "Reset").disabled = !controls[key].curve && controls[key].gain === 1 &&
      $(key + "Axis").value === String(axes[key].initial ?? "");
    $(key + "Value").value = text;
    $(key + "Gain").setAttribute("aria-valuetext", text);
    if (axes[key].auto) {
      const value = state.analysis?.edits?.axes[key];
      const input = $(key + "Axis");
      input.placeholder = value == null ? "Auto" : String(+value.toFixed(3));
      input.previousElementSibling.textContent = input.value ? axes[key].label : axes[key].auto;
    }
  }
  $("microtimingGain").disabled = !available || !!controls.microtiming?.curve?.enabled;
  $("microtimingCurve").disabled = !available && !controls.microtiming?.curve?.enabled;
  $("timingKey").hidden = !timing;
  if (timing) {
    const tempo = timing.fit ? "Best fit · " + timing.fit.bpm.toFixed(2) + " BPM across " +
      timing.local_matches + " matched strikes, including both ends." :
      timing.reference === "bars" ? "The first matched strike in each new bar helps set the tempo." :
      "The first and last matched strikes set the tempo.";
    $("timingReference").textContent = !timing.matched ? "Match at least two distinct score positions." :
      !available ? "Choose a longer passage with at least three matched strikes." :
      tempo + " Faint dots show deviations at 1×.";
    const count = state.analysis.edits.limited.microtiming;
    $("timingLimit").textContent = count ? count + " limited to keep strikes ordered and within the recording." : "";
  }
  const limited = Object.values(state.analysis?.edits?.limited || {}).reduce((a, b) => a + b, 0);
  $("limitNote").textContent = limited ? `${limited} adjustment${limited === 1 ? "" : "s"} limited.` : "";
}

function setSessionActions(enabled) {
  if (enabled && !state.recording) scores.update(state.events, state.analysis.notes);
  if (scheduleTimer) enabled = false;
  state.sessionReady = enabled;
  $("exportAlignment").disabled = !enabled || !scores.reference?.pairs || state.recording;
  showSelection(currentRange(), enabled && !state.recording, enabled ? state.analysis?.edits?.selected_notes : null);
  for (const id of ["saveButton", "exportJson", "exportCsv", "exportMidi"]) $(id).disabled = !enabled;
  updateTransport();
}

function currentRange() {
  return passageRange(state.selection, state.analysis);
}

function changeSelection(range, newPassage = false) {
  player.stop();
  resetScale("microtiming");
  // Drawing a fresh passage selects it for playback. Resizing keeps the chosen scope.
  if (newPassage || !state.selection || !range) state.selectionOnly = Boolean(range);
  state.selection = anchorPassage(range, state.analysis.notes, state.analysis.summary.duration_ms);
  if (scheduleTimer) showSelection(range, false);
  scheduleAnalysis();
}

const worker = new Worker("./pyworker.mjs" + new URL(import.meta.url).search, { type: "module" });
const scores = new ScorePanel(worker, download, () => {
  if (!scores.positions) restoreControl("microtiming");
  updateControls();
  scheduleAnalysis();
});
const datasets = new Datasets(worker, {
  available: () => !state.recording && !state.armed && !$("blindDialog").open,
  stop: stopPlayback, timeline: showTimeline, clear: clearSession, download,
  comparing: () => comparison.active,
  current: () => state.events.length ? {
    id: state.currentSessionId, title: $("sessionTitle").value.trim() || "Untitled performance",
    events: state.events, settings: { ...settings }, scoreReference: scores.reference,
  } : null,
  saved: getSessions,
  load: take => loadSession(take, true),
});
const comparison = new Comparison(worker, async () => {
  if (datasets.index >= 0) return datasets.comparisonTakes();
  return getSessions();
}, (multiple = false) => [
  { id: "example-a", name: "Example · Take A", events: demoEvents(), demo: true },
  { id: "example-b", name: "Example · Take B", events: demoEvents("B"), demo: true },
  ...(multiple ? [{ id: "example-c", name: "Example · Take C", events: demoEvents("C"), demo: true }] : []),
], download);
const grid = new VariationGrid(measures, worker, {
  pick(play) {
    stopPlayback();
    state.pendingCell = play && Boolean(state.output);
    // Keep the click's audio activation while waiting for the worker.
    if (state.pendingCell && piano && state.output === piano && !grid.analysis) {
      piano.unlock().catch(() => stopPlayback("Cannot start audio. Click the cell to retry."));
    }
    cellReady();
  },
  toggleActive() {
    if (!player.active && !state.pendingCell) return false;
    if (state.pendingCell) stopPlayback();
    else togglePlayback();
    return true;
  },
  ready: cellReady,
  stop: stopPlayback,
  apply(controls) {
    showTimeline();
    restoreControls({ controls });
    controlsChanged();
  },
});

function cellReady() {
  updateClock();
  if (state.pendingCell && grid.analysis) {
    state.pendingCell = false;
    if (state.output) startPlayback();
  } else updateTransport();
}

function showTimeline() {
  if (comparison.active) {
    comparison.close();
    drawAll(state.analysis);
    updateTransport();
    return;
  }
  if (!grid.active) return;
  stopPlayback();
  grid.close();
  drawAll(state.analysis);
  updateClock();
  updateTransport();
}

$("timelineTab").onclick = showTimeline;
$("compareTab").onclick = () => {
  if (comparison.active) return;
  if (grid.active) showTimeline();
  stopPlayback();
  // The original is available while score timing or a variation is recalculating.
  comparison.open(state.events.length ? {
    id: datasets.index >= 0 ? datasets.id + "-" + datasets.index : state.currentSessionId,
    name: $("sessionTitle").value + " · Timeline",
    events: state.events, tailMs: state.tailMs, edited: state.sessionReady ? state.analysis.edited_events : null,
  } : null, scores.reference);
};
$("gridTab").onclick = () => {
  if (comparison.active) showTimeline();
  if (grid.blind.active) return grid.backToGrid();
  if (grid.active) return;
  stopPlayback();
  grid.open(state.events, { ...settings, positions: state.analysis.edits.timing?.adjustable ? scores.positions : null },
    $("sessionTitle").value, state.analysis.edits.selected_notes);
};

worker.onmessage = (e) => {
  if (e.data.type === "dataset") return datasets.receive(e.data);
  if (e.data.type === "take" || e.data.type === "takeScore") return comparison.takes.receive(e.data);
  if (e.data.type === "score" || e.data.type === "align") return scores.receive(e.data);
  if (e.data.type === "compare") return comparison.receive(e.data);
  if (e.data.type === "grid") return grid.receive(e.data);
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
    // Only a still-active transport can accept the worker's new version.
    // Stop, changing takes and disconnecting must never start it again.
    if (player.active) player.revise(...playbackArgs());
    drawAll(state.analysis);
    if (player.active) setPlayhead(player.positionMs);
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
    if (!state.workerReady) datasets.fail("Python could not start. Check your connection and reload.");
    state.analysisBusy = false;
    $("pythonStatus").textContent = e.data.error;
    console.error(e.data.error);
  }
};
worker.onerror = (error) => {
  datasets.fail("Python worker error. Reload the page and try again.");
  $("pythonStatus").textContent = "Python worker error";
  console.error(error);
};

function updateRecordAvailability() {
  for (const id of ["importScore", "demoScore", "alignScore", "removeScore", "datasetsButton",
    "datasetTake", "datasetClose", "datasetShare"]) {
    $(id).disabled = state.recording || state.armed;
  }
  $("compareTab").disabled = state.recording || state.armed;
  const record = $("recordButton");
  record.disabled = !state.recording && !state.armed && (player.active || !(state.workerReady && state.input));
  record.textContent = state.recording ? "■ Stop" : state.armed ? "● Disarm" : "● Record";
  record.title = state.recording ? "Finish recording (Space)" : state.armed ? "Cancel arming (Esc)" : "Arm recording";
  record.classList.toggle("armed", state.armed);
  record.classList.toggle("recording", state.recording);
  $("recordTrigger").disabled = state.recording;
  if (state.armed || state.recording) {
    const status = state.recording ? "Recording · Space to finish" :
      $("recordTrigger").value === "midi" ? "Armed · waiting for MIDI" : "Armed · Space to start";
    if ($("midiStatus").textContent !== status) $("midiStatus").textContent = status;
  }
}

// Playback can audition a passage. File export always uses the entire take.
function currentEvents() {
  return state.analysis?.edited_events ?? state.events;
}

function playbackAnalysis() {
  return grid.active ? grid.analysis : state.analysis;
}

function playbackRange() {
  return state.selectionOnly ? passageRange(state.selection, playbackAnalysis()) : null;
}

function playbackArgs() {
  const analysis = playbackAnalysis();
  return [analysis.edited_events ?? state.events, playbackRange(), analysis.summary.duration_ms];
}

function updateTransport(message) {
  const analysis = playbackAnalysis();
  const playable = analysis && state.sessionReady && !state.recording && !state.armed &&
    (state.selectionOnly ? state.selection.endNote > state.selection.firstNote : (analysis.edited_events ?? state.events).some(isChannelMessage));
  $("gridTab").disabled = !state.sessionReady || !state.analysis?.edits?.selected_notes || state.recording || state.armed;
  $("gridTab").title = $("gridTab").disabled ? "Load a performance with notes to generate variations" : "Generate synthetic variations";
  $("wholeScope").setAttribute("aria-pressed", String(!state.selectionOnly));
  $("selectionScope").setAttribute("aria-pressed", String(state.selectionOnly));
  $("selectionScope").disabled = !state.selection;
  $("loopButton").setAttribute("aria-pressed", String(player.loop));
  $("playButton").disabled = !state.output || (!playable && !player.active);
  $("playButton").textContent = player.paused ? "▶ Resume" : player.playing ? "Ⅱ Pause" : "▶ Play";
  $("stopButton").disabled = !player.active && !state.pendingCell;
  $("outputStatus").classList.toggle("playing", player.playing);
  if (!message && player.playing && state.output === piano) message = piano?.progress;
  if (!message && player.playing) {
    message = grid.blind.active ? "Playing sample " + grid.blind.current.letter :
      analysis.edited_events ? "Playing variation" : "Playing original";
  }
  if (!message && state.output && !player.active) message = outputHint();
  if (message && $("outputStatus").textContent !== message) $("outputStatus").textContent = message;
  if (grid.active) grid.transport(player, state.output, state.pendingCell);
  updateRecordAvailability();
}

function stopPlayback(message) {
  state.pendingCell = false;
  if (!player.active && piano && state.output === piano) piano.clear();
  if (player.active) player.stop(message);
  else if (grid.active) updateTransport(message);
}

function drawPosition() {
  if (grid.active) grid.progress(player.positionMs, playbackRange());
  else setPlayhead(player.positionMs);
}

function togglePlayback() {
  if ($("playButton").disabled) return;
  if (player.playing) {
    player.pause();
    if (player.paused) {
      cancelAnimationFrame(state.animationFrame);
      drawPosition();
      updateClock();
      updateTransport("Paused · Space to resume");
    }
    return;
  }
  startPlayback();
}

function startPlayback() {
  if (player.paused) player.resume();
  else player.play(state.output, ...playbackArgs());
  if (player.playing) {
    updateTransport();
    tickClock();
  }
}

function changeScope(selectionOnly) {
  if (selectionOnly === state.selectionOnly) return;
  const restart = player.playing;
  player.stop();
  state.selectionOnly = selectionOnly;
  updateTransport();
  // The last analyzed take is still playable while an edit is calculating.
  if (restart && (!selectionOnly || state.selection.endNote > state.selection.firstNote)) startPlayback();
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
  const inputs = [...(state.midiAccess.inputs?.values() || [])].filter(p => p.state !== "disconnected");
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
  const outputs = [...(state.midiAccess?.outputs?.values() || [])].filter(p => p.state !== "disconnected");
  if (piano) outputs.unshift(piano);
  const previous = state.output;
  let id = previous?.id;
  // Restore explicit hardware preferences once available. Never move a running
  // performance to a newly attached instrument or pick an arbitrary MIDI port.
  if (!player.active && !state.pendingCell && (!previous || previous === piano)) {
    try { id = localStorage.getItem(OUTPUT_PREF_KEY) ?? id; } catch { /* storage unavailable */ }
  }
  select.replaceChildren(new Option(outputs.length ? "Choose an output" : "No MIDI outputs", ""));
  for (const port of outputs) select.add(new Option(port.name || `MIDI output ${port.id}`, port.id));
  select.disabled = !outputs.length;
  state.output = outputs.find(port => port.id === id) ?? (id === "" ? null : piano);
  select.value = state.output?.id || "";
  $("pianoLevel").hidden = !piano || state.output !== piano;
  if (previous && previous !== piano && state.output !== previous) {
    const message = "MIDI output disconnected.";
    if (player.active || state.pendingCell) stopPlayback(message);
    else updateTransport(message);
  } else if (!player.active) {
    updateTransport(outputHint());
  }
}

function outputHint() {
  if (!state.output) return $("midiOutput").disabled ? "Connect a MIDI output device." : "Select a destination for playback.";
  if (state.armed) return "Recording armed";
  if (state.recording) return "Stop recording to play this take.";
  if (!state.events.length) return "Load or record a performance.";
  if (!state.sessionReady || !playbackAnalysis()) return "Preparing playback…";
  if (state.selectionOnly && state.selection.firstNote === state.selection.endNote) return "No notes in this selection.";
  return currentEvents().some(isChannelMessage) ? "Ready for playback" : "No MIDI channel messages in this take.";
}

function chooseOutput(id) {
  stopPlayback();
  state.output = id === piano?.id ? piano : state.midiAccess?.outputs.get(id) || null;
  $("pianoLevel").hidden = !piano || state.output !== piano;
  try { localStorage.setItem(OUTPUT_PREF_KEY, id); } catch { /* selection still works */ }
  updateTransport(outputHint());
}

function detachInput() {
  if (state.recording) stopRecording();
  if (state.armed) setArmed(false);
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
  const now = performance.now();
  if (state.armed && $("recordTrigger").value === "midi") startRecording(now);
  if (!state.recording) return;
  state.events.push({ t: now - state.startPerf, data: [...event.data] });
  scheduleAnalysis();
}

function setArmed(armed) {
  state.armed = armed;
  if (!armed) $("midiStatus").textContent = state.input ? "Connected" : "No input connected";
  updateTransport();
}

function startRecording(now = performance.now()) {
  if (!state.armed || !state.input) return;
  clearSession(true);
  state.recording = true;
  state.startPerf = now;
  state.currentSessionId = crypto.randomUUID();
  state.sessionCreatedAt = new Date().toISOString();
  updateTransport();
  $("sessionTitle").value = `Performance ${new Date().toLocaleString()}`;
  tickClock();
  state.autosaveTimer = setInterval(scheduleAnalysis, 500);
}

function stopRecording() {
  // The stop gesture defines the loop boundary, including the final rest.
  if (state.events.length) state.tailMs = Math.max(0, performance.now() - state.startPerf - state.events.at(-1).t);
  state.recording = false;
  clearInterval(state.autosaveTimer);
  $("midiStatus").textContent = state.input ? "Connected" : "No input connected";
  cancelAnimationFrame(state.animationFrame);
  updateClock();
  state.autoSavePending = state.events.length > 0;
  updateTransport();
  requestAnalysis();
}

function toggleRecording() {
  if (state.recording) stopRecording();
  else setArmed(!state.armed);
}

function tickClock() {
  updateClock();
  if (player.playing) drawPosition();
  if (state.recording || player.playing) state.animationFrame = requestAnimationFrame(tickClock);
}

function updateClock() {
  if (grid.blind.active) {
    if ($("clock").textContent) $("clock").textContent = "";
    return;
  }
  const ms = player.active ? player.positionMs :
    state.recording ? performance.now() - state.startPerf : (playbackAnalysis()?.summary?.duration_ms || 0);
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
    settings: { ...settings, positions: scores.positions },
  });
}

function clearSession(keepControls = false, demo = false) {
  if (grid.active) showTimeline();
  player.stop();
  if (state.armed) setArmed(false);
  if (state.recording) stopRecording();
  // Switching takes can invalidate a pending final analysis. Save the raw
  // take and settings now and let loadSession rebuild it when reopened.
  if (state.autoSavePending) saveSession(true, null);
  datasets.leave();
  if ($("midiStatus").textContent === "Session saved locally") {
    $("midiStatus").textContent = state.input ? "Connected" : "No input connected";
  }
  scores.reset(keepControls, demo);
  clearTimeout(scheduleTimer);
  scheduleTimer = null;
  ++state.requestId;
  state.analysisBusy = false;
  state.analysisQueued = false;
  state.events = [];
  state.tailMs = 0;
  state.selection = null;
  state.selectionOnly = false;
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

function demoEvents(variant = "A") {
  const events = [];
  let t = 0;
  const phrase = [60, 62, 64, 65, 67, 69, 67, 65, 64, 62, 60];
  const alternate = variant === "B";
  // A missed A and an extra B♭ demonstrate independent alignment in Compare.
  if (variant === "C") phrase[5] = 70;
  phrase.forEach((pitch, i) => {
    const arch = 1 - Math.abs((i - (phrase.length - 1) / 2) / ((phrase.length - 1) / 2));
    const velocity = variant === "C" ? Math.round(62 + 28 * arch) :
      alternate ? [56, 68, 78, 71, 84, 89, 98, 91, 73, 57, 44][i] : Math.round(50 + 55 * arch);
    const io = variant === "C" ? [510, 485, 490, 510, 525, 515, 460, 480, 520, 610, 690][i] :
      alternate ? [610, 570, 620, 560, 450, 490, 530, 585, 680, 860, 710][i] :
      520 + 180 * Math.pow(Math.abs(i - 5) / 5, 1.8);
    const duration = io * (alternate ? 0.92 - 0.22 * Math.sin(i) : 0.78 + 0.28 * arch);
    events.push({ t, data: [0x90, pitch, velocity] });
    events.push({ t: t + duration, data: [0x80, pitch, 0] });
    if (i === 2) events.push({ t: t + 40, data: [0xB0, 64, alternate ? 84 : 127] });
    if (i === 5 && variant === "C") events.push({ t: t - 60, data: [0xB0, 64, 0] },
      { t: t + 55, data: [0xB0, 64, 107] });
    if (i === 8) events.push({ t: t + 50, data: [0xB0, 64, 0] });
    t += io;
  });
  return events.sort((a, b) => a.t - b.t);
}

function makeDemo() {
  clearSession(true, true);
  state.events = demoEvents();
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
    scoreReference: scores.reference,
    analysis,
    settings: { ...settings },
    formatVersion: 3,
  };
  state.currentSessionId = session.id;
  $("saveButton").textContent = "Save now";
  state.sessionCreatedAt = session.createdAt;
  let db;
  try {
    db = await openDb();
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(session);
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  } catch {
    if (state.currentSessionId === session.id && datasets.index >= 0) {
      $("saveButton").textContent = "Save local copy";
    }
    $("midiStatus").textContent = "Local save failed. Export a file to keep your take.";
    return;
  } finally { db?.close(); }
  await refreshSessions();
  if (!silent && state.currentSessionId === session.id) $("midiStatus").textContent = "Session saved locally";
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
    item.querySelector("small").textContent = `${new Date(s.createdAt).toLocaleString()} · ${dur.toFixed(1)} s · ${s.events.length} MIDI events` +
      (s.scoreReference ? " · Score" : "");
    item.querySelector("div").onclick = () => loadSession(s);
    item.querySelector("button").onclick = async (e) => { e.stopPropagation(); await deleteSession(s.id); };
    list.appendChild(item);
  });
}

function loadSession(session, imported = false) {
  const staged = !imported && !state.events.length && scores.reference;
  clearSession();
  if (session.scoreReference || staged) scores.attach(session.scoreReference || staged);
  state.events = session.events || [];
  state.tailMs = session.settings?.tailMs ?? 0;
  state.selection = session.settings?.selection ?? null;
  if (state.selection && state.selection.firstNote == null) {
    const notes = state.events.filter(({ data }) => (data[0] & 0xf0) === 0x90 && data[2] > 0)
      .map(event => ({ onset: event.t }));
    state.selection = anchorPassage(state.selection, notes, state.events.at(-1)?.t ?? 0);
  }
  state.selectionOnly = Boolean(state.selection);
  state.analysis = session.analysis || null;
  state.currentSessionId = imported ? null : session.id;
  state.sessionCreatedAt = imported ? null : session.createdAt;
  $("sessionTitle").value = session.title || "Untitled performance";
  $("windowRange").value = session.settings?.windowMs ?? 1800;
  updateWindowLabel();
  restoreControls(session.settings);
  drawAll(state.analysis);
  updateClock();
  // Rebuild older sessions from their raw events to include rates and event marks.
  if (state.analysis?.analysis?.version === "0.4.0") setSessionActions(state.events.length > 0);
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
    scoreReference: scores.reference,
    analysis: state.analysis,
    settings: { ...settings },
  };
  download("expressive-performance-session.json", JSON.stringify(payload,
    (key, value) => value instanceof Uint8Array ? undefined : value, 2), "application/json");
}

function exportCsv() {
  const frames = state.analysis?.frames || [];
  const keys = ["t", "velocity", "pace", "articulation", "density", "register", "pedal", "chord_spread"];
  keys.push(...lanes.map(lane => lane.key + "_rate"));
  keys.push("soft_pedal", "sostenuto");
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
$("midiInput").onchange = (e) => { attachInput(e.target.value); e.target.blur(); };
$("midiOutput").onchange = (e) => { chooseOutput(e.target.value); e.target.blur(); };
$("pianoVolume").oninput = e => {
  piano?.setVolume(Number(e.target.value) / 100);
  e.target.title = "Virtual piano volume · " + e.target.value + "%";
};
$("wholeScope").onclick = () => changeScope(false);
$("selectionScope").onclick = () => changeScope(true);
$("loopButton").onclick = () => { player.loop = !player.loop; updateTransport(); };
$("playButton").onclick = togglePlayback;
$("stopButton").onclick = () => stopPlayback();
window.addEventListener("pagehide", () => {
  stopPlayback();
  if (state.armed) setArmed(false);
});
$("recordButton").onclick = toggleRecording;
$("recordTrigger").onchange = () => { updateRecordAvailability(); $("recordTrigger").blur(); };
$("demoButton").onclick = makeDemo;
$("clearButton").onclick = () => clearSession();
$("saveButton").onclick = () => saveSession(false);
$("exportMidi").onclick = () => download("expressive-performance.mid",
  midiFile(currentEvents(), state.analysis.summary.duration_ms), "audio/midi");
$("exportJson").onclick = exportJson;
$("exportCsv").onclick = exportCsv;
$("windowRange").oninput = () => { updateWindowLabel(); scheduleAnalysis(); };
$("fullscreenButton").onclick = toggleFullscreen;
document.addEventListener("fullscreenchange", updateFullscreenButton);
// A mouse click on a view option should leave Space available for the
// transport. Keep focus when tabbing through checkboxes with the keyboard.
document.addEventListener("click", event => {
  if (event.detail && event.target.matches('input[type="checkbox"]')) event.target.blur();
});
document.addEventListener("keydown", (event) => {
  if ($("blindDialog").open || $("datasets").open) return;
  if (comparison.active && event.key.toLowerCase() !== "f") return;
  if (event.key === "Escape") {
    stopPlayback();
    if (state.armed) setArmed(false);
  }
  if ((event.code === "Space" || event.key === " ") && !event.altKey && !event.ctrlKey && !event.metaKey) {
    const target = document.activeElement;
    if (target?.isContentEditable || target?.matches('textarea, select, input:not([type="range"], [type="checkbox"])')) return;
    if (target?.matches('input[type="checkbox"]') && !state.armed && !state.recording && !player.active) return;
    event.preventDefault();
    if (event.repeat) return;
    if (state.pendingCell) stopPlayback();
    else if (state.recording) stopRecording();
    else if (state.armed) {
      if ($("recordTrigger").value === "space") startRecording();
    } else togglePlayback();
    return;
  }
  if (event.key.toLowerCase() === "f" && !["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement?.tagName)) {
    event.preventDefault();
    toggleFullscreen();
  }
});
setupSelection(changeSelection);
createControls();
updateWindowLabel();
refreshSessions().catch(() => { $("sessionList").textContent = "Saved sessions unavailable in this browser."; });
refreshMidiOutputs();
datasets.fromLink();
restoreMidiIfPermitted();

if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
