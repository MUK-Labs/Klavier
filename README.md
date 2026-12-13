# [Expressive Performance Lab](https://muk-labs.github.io/Klavier/)

A static, local-first web application for live MIDI visualization aimed at expressive-performance pedagogy and artistic research.

## v0.3 features

- Web MIDI recording triggered by Space or the first incoming MIDI message
- MIDI output with pause, resume and looping for a whole take or a selected passage
- Python feature extraction in the browser through **Pyodide** and a Web Worker
- Raw MIDI preservation
- Time-varying descriptors:
  - MIDI velocity
  - score-free onset **pace proxy**
  - score-free articulation ratio
  - note density
  - register
  - sustain pedal
  - chord onset spread (included in exported analysis)
- Full-width **Expressive timeline** with optional MIDI marks and a **Variability** view
- Optional **Performance Worm** (pace × velocity)
- Four variation controls with editable axes, individual resets and a draggable timeline selection
- Optional time curves for each gain, with points, freehand drawing and presets
- Print-ready **Compare** charts for two performances of the same notes
- **Variation grid** for hearing synthetic alternatives along one or two measurements
- **Blind test** for comparing a randomized subset of the grid by ear
- Automatic local session persistence in IndexedDB when recording stops
- Reopen/delete previous sessions
- MIDI export of the selected performance, JSON export of raw data, controls and analysis, and CSV export of curves and rates
- Demo performance for testing without a keyboard

## Record a take

1. Choose **Connect MIDI** and select the keyboard under **MIDI in**.
2. Choose **Start on** and click **Record** to arm. The current take stays available until recording starts. Click **Disarm** or press **Esc** to cancel.
3. With **Spacebar**, press Space to start. With **First MIDI message**, the first message from the selected input starts the take and is captured at time zero. This includes pedals, MIDI clock and active sensing if the device sends them.
4. Press Space or the recording **Stop** button to finish either way. The recording includes the rest between the last event and your stop gesture, so you can set the loop length as you play.

## Try a variation

Select **Demo performance** or record a take. The four curves summarize a moving window. **MIDI events** adds faint velocity stems, attack intervals, note-length bars and attack densities. Short ticks mark individual note starts. Hover over the chart to read a frame. **Performance Worm** opens the pace and velocity plot alongside the timeline or below it on smaller screens.

**Variability** shows the signed change per second of each smoothed curve. A rising curve gives positive values, a falling curve gives negative values, and a steady curve stays at zero. Each step compares the current frame to the previous one, 200 ms earlier. Missing measurements break the line.

In **Shape variation**, every slider applies `axis + gain × (value − axis)` to the underlying performance. At 0× values converge on the axis. At 1× they stay as recorded. At 2× the distance from the axis doubles. Values on the axis stay fixed.

| Control | Value being scaled | Default axis |
| --- | --- | --- |
| Velocity | Note-on velocity, rounded to the nearest MIDI integer from 1 to 127 | 64 |
| Pace | Interval between consecutive attack centers in milliseconds | 64 BPM, or 937.5 ms |
| Articulation | Time from key press to release | Length of the first note played |
| Density | Notes in an attack divided by seconds until the next attack | First attack’s rate |

Clear a length or density axis to restore its automatic value. Pace applies first. Density then changes attack spacing, so adjusting it can also change pace. Both preserve chord membership, within-chord timing and note counts. The curves are recalculated from the resulting notes. For example, equal note lengths can still produce different articulation ratios if the spacing changes.

**Show original** temporarily bypasses the edits. **Reset** in one box restores its 1× gain and default axis. **Reset all** restores all four boxes. Both keep any selection. **Save now** keeps the controls and selection with the original recording. Older sessions acquire the new measurements when reopened.

### Vary a factor over time

Turn on **Gain curve** in any measurement box. The curve replaces that slider and starts flat at its current value. The other measurements keep their own settings. The horizontal axis runs from the first to the last recorded strike in the take or selected passage. The vertical axis runs from 0× to 2×.

- **Linear**, **Exponential** and **Logarithmic** create ramps. From a flat line, they span 0× to 2×. Otherwise, they connect the existing endpoints. **Reverse** flips the curve in time. **Flat** returns to the slider value.
- In **Points**, click to add a point, drag to move it, or enter a precise time percentage and gain. Arrow keys move the selected point. Hold Shift for larger steps. Delete removes an interior point.
- In **Draw**, drag across any part of the curve to replace it. Switch back to **Points** to refine the stroke.
- **Done** closes the editor. Click **Edit curve** to reopen it. Turn **Gain curve** off to use the previous slider value and retain the drawing. **Reset** clears the drawing for that measurement.

Velocity and articulation sample the curve at each original note onset. Pace and density use the midpoint between consecutive attack centers. Timing changes never alter where the curves are sampled. The curves work during playback and are preserved by **Save now** and JSON export.

### Vary a section

After recording, drag across any lane of the timeline in either direction. **Select section** also gives you a starting range in the middle of the take. Drag either edge of the shaded region to adjust it. With a handle focused, use the arrow keys to move it by 10 ms or Shift and an arrow key for 100 ms. Escape cancels a drag.

The four controls now apply to the selected notes. The highlight follows those notes as the passage expands or contracts, including when you switch between **Original** and **Variation**. Later notes and pedal messages move together by the change in passage length. Their spacing stays the same.

Velocity and articulation apply to notes struck inside the selection, even if they end outside it. The automatic length and density axes use the first selected note and the first interval between fully selected attacks. Pace and density need at least two complete attacks. The smoothed curves can change near either edge because each measurement includes nearby notes.

Moving the handles reapplies the current settings to the new selection from the original recording. **Whole take** lets you hear the passage in context while keeping the edits local. **Clear selection** applies the controls to the entire take.

**Export MIDI** writes the full displayed take regardless of playback range, as a single-track MIDI file with half-millisecond resolution. It includes channel messages and closes any held notes at the end. Use **Export JSON** for the complete original event stream, the settings and the analysis, including `edited_events` when edits are active. **Export CSV** includes all four signed rates alongside the descriptor values.

## Compare synthetic variations

1. Load a take or choose **Demo performance**. Optionally select a passage and set the axes in **Shape variation**.
2. Open **Variation grid** beside **Timeline**. The first row compares velocity at 0×, 0.5×, 1×, 1.5× and 2×. The middle cell always plays the original recording.
3. Choose a horizontal measurement. Set **Vertical** to a different measurement for a two-dimensional grid, or leave it at **None** for a single row. The slider handles and **From** and **To** fields set the gain range independently for each measurement.
4. Choose 1–24 variations per measurement and click **Generate variations**. The default of four gives four alternatives plus the original. With two measurements this produces a 5 × 5 grid of 24 combinations and the original. The center column varies only the vertical measurement. The center row varies only the horizontal measurement.
5. Select a MIDI output and click a cell to hear it from the start. Clicking the same cell again pauses or resumes. **Loop**, **Space**, **Esc** and the **Selection** and **Whole take** buttons work here too. Use arrow keys to move focus between cells and Enter to audition one.
6. Return to **Timeline** to keep your previous edits. **Use on timeline** instead copies the selected gains to the editor for fine-tuning, saving or export.

Every cell starts from the original recording, uses your axis settings and applies constant gains only to the selected notes when a passage is marked. Unchosen measurements stay at 1×. **Use on timeline** turns off the time curves and retains their drawings. The original stays in the middle even if the requested range lies entirely above or below 1×. Gains use the same 0.01× increments as the editor.

The small plots follow the order of the notes or attacks. Velocity shows strike values, pace shows the intervals between complete attacks, articulation shows key durations and density shows notes per second at each attack. Longer series are averaged into 48 points. Each measurement shares one scale across the grid. For larger sets, the app prepares MIDI on demand and gives the clicked cell priority.

### Run a blind test

1. Generate a **Variation grid** and click **Blind test**. Set **Total samples** to the number of letters you want to compare. The default is four, or fewer for a smaller grid.
2. Choose **Always include**, **Always exclude** or **Random** for the original recording. Random gives the original a 50% chance of inclusion. When included, it occupies one of the sample slots, so the total stays constant.
3. Open **Eligible variations** to narrow the pool or leave every variation checked. The app draws distinct cells without replacement. Random requires enough eligible variations to fill all the slots in case the original is absent.
4. Choose **Start test**. Click the letters to hear the samples through MIDI out, in any order and as often as you like. Each letter keeps its assignment throughout the round. After Z, labels continue with AA, AB and so on. The clock, gains, plots and original indicator stay hidden.
5. **Reveal identities** shows the settings behind each letter and identifies the original if present. **New test** lets you change the setup and draw a fresh round. **Back to grid** ends the test and returns to your earlier selection.

Different cells can sound identical when a passage has little variation or too few attacks for a timing edit. The blind test compares grid settings and does not check for identical MIDI output.

## Compare two performances

Open **Compare** and choose performances A and B. The selectors list saved recordings, available saved variations and the current timeline. If you have no recordings yet, **Try an example** opens two demo interpretations without saving them.

The takes must contain the same pitches in the same order. Strikes within a chord can arrive in a different order. The chart aligns each matched note at the mean of its two relative positions from first to last strike. The original MIDI stays unchanged. A mismatch displays a message in place of a chart.

Choose **Velocity** for note-on values, **Pace** for the BPM proxy or attack intervals, **Articulation** for note lengths or the duration ratio, and **Density** for notes per second at each attack. Timing measurements use the actual intervals in each take before alignment. The last attack has no outgoing interval.

Hover, tap or use the arrow keys on the chart to inspect values. **Detail** offers moving averages of 5, 11 or 25 points. The means and mean absolute difference always use the individual matched values. **Print / Save PDF** opens the browser print dialog with a landscape A4 chart.

## Play through MIDI out

1. Connect the piano or its MIDI interface to the computer. Choose **Connect MIDI** and allow access in the browser.
2. Under **MIDI out**, select the port connected to the instrument. Playback works with no MIDI input attached. The app remembers the selected output ID and waits for you to press **Play**.
3. Record a take, reopen a session or choose **Demo performance**. Move a variation slider away from 1× to enable **Variation**.
4. Choose **Original** or **Variation**. The source buttons and **Show original** stay in sync. Selecting a passage defaults playback to **Selection**. Switching between **Selection** and **Whole take** during playback starts the new range from its beginning.
5. Press **Play** or Space to start, pause or resume. Toggle **Loop** to repeat the chosen range. Turning it off lets the current pass finish.
6. Adjust any **Shape variation** slider or axis as you listen. Playback continues while the app calculates the edit. The playhead keeps its place between the same two strikes, even when the passage changes length. You can also reset controls or switch between **Original** and **Variation** while playing.
7. Press **Stop** or **Esc** to end playback. Changing the selection boundaries, switching outputs or loading another take also stops playback.

Edits affect upcoming strikes. A shorter note length can release a held key immediately. Lengthening a note that has already ended leaves it silent until the next pass. Paused playback stays paused while you edit.

Selection playback restores the pedal state at the left edge and plays only notes struck in the range. At the right edge, held notes and pedals are released before the next pass. Pausing also releases them. Resuming restores pedal positions and replays keys that were held, so you may hear a fresh attack.

The app preserves the recorded channels, velocities, controllers, pedal messages and timing of the selected version. Configure the receiving instrument to listen on the recorded channels. System messages such as MIDI clock and active sensing are excluded. Recording and playback are mutually exclusive, and incoming MIDI is never forwarded live.

Keep the tab active during playback. The app schedules up to 20 ms ahead. If the browser falls too far behind, playback stops to avoid sending missed notes in a burst. On stop, the app releases held notes and pedals and sends All Notes Off on the channels it used. Stop before unplugging the instrument, since a disconnected port can no longer receive releases.

## Why the terminology is cautious

This prototype deliberately distinguishes measurements [(a working list of descriptors)](RESEARCH_NOTES.md) from musical interpretation:

- **Velocity** means MIDI key velocity, not acoustic loudness.
- **Pace** is a score-free proxy derived from inter-onset timing. In polyphonic music it is not equivalent to a definitive beat-tempo estimate.
- **Articulation** is a score-free note-duration / next-distinct-attack ratio. A score-aware version can later replace this with a more musically grounded articulation descriptor.

The goal is to expose interpretable expressive trajectories, not to assign a single score for “good phrasing.”

## Run locally

Web MIDI and module workers should be served over HTTP rather than by opening `index.html` as a file.

```bash
cd Klavier
python3 -m http.server 8000
```

Then open `http://localhost:8000` in a Web-MIDI-capable browser.

## Deploy to GitHub Pages

1. Create a GitHub repository and copy these files to its root.
2. Commit and push.
3. In **Settings → Pages**, choose **Deploy from a branch**.
4. Select your main branch and `/ (root)`.
5. Open the resulting HTTPS GitHub Pages URL.

The app has no backend and uploads no captured MIDI data.

## Browser notes

The app uses `navigator.requestMIDIAccess()`. Web MIDI requires a secure context and explicit user permission. GitHub Pages provides HTTPS. Browser support is not universal, so Chrome/Chromium is the safest target for the first prototype.

## Architecture

```text
MIDI device
   │
   ▼
Web MIDI API (JavaScript)
   │
   ├── raw MIDI events ─────► IndexedDB
   │
   ▼
Pyodide Web Worker
   │
   ▼
analyzer.py
   │
   ▼
feature frames + reconstructed notes
   │
   ▼
Canvas visualizations
```

## Research-oriented next steps

### v0.2
- multiscale smoothing / structural-resolution control
- phrase-change salience from convergent parameter change
- time annotations and teacher/student comments
- overlay/comparison of two recorded interpretations
- optional normalization per performer/device

### v0.3
- MIDI/MusicXML reference score import
- score-performance alignment
- score-relative timing deviations
- score-relative articulation
- phrase and structural annotations attached to score positions

## Files

- `index.html` — interface
- `styles.css` — visual design
- `app.js` — MIDI capture, controls, storage and exports
- `gain-curves.js` and `gain-curves.css` — time-dependent gain editor
- `compare.js` and `compare.css` — two-take charts and print layout
- `variations.mjs` — gain sampling, grid combinations, blind test draws and timeline control values
- `blind-test.js` — test setup, lettered listening buttons and identity reveal
- `variation-grid.js` and `variation-grid.css` — synthetic variations, previews and audition controls
- `timeline.js` — timeline and Worm rendering
- `selection.js` — timeline selection, handles and keyboard controls
- `passage.mjs` — selection anchors and their positions in each version of a take
- `midi.mjs` — MIDI channel messages, held notes and Standard MIDI File encoding
- `playback.mjs` — timestamped Web MIDI output and transport cleanup
- `pyworker.mjs` — Pyodide Web Worker
- `analyzer.py` — non-destructive MIDI edits and Python feature extraction

## Tests

Run the analyzer, selection, variation grid, MIDI playback and export tests from the project root. Playback tests use a simulated clock and port.

```bash
python3 -B -m unittest discover -s tests
node --test tests/*.test.mjs
```

## License

MIT

## Fullscreen and remembered MIDI input

- Use the **Fullscreen** button in the top-right corner, or press **F**, to enter/leave browser fullscreen. Browsers require fullscreen to be initiated by a user gesture, so a normal web page cannot force true fullscreen automatically on page load.
- The app stores the last selected MIDI input in `localStorage` (ID, name, and manufacturer). On the next connection it restores that device when it is available.
- If the browser has already retained MIDI permission for the GitHub Pages origin, the app attempts to reconnect automatically on page load without showing a new permission prompt. If the browser does not expose MIDI permission state, **Connect MIDI** remains the fallback.

## Performance Research Lab portal

Expressive Performance Lab is the fourth project in the [MUK Performance Research Lab portal](https://muk-research.github.io/PORTAL/#projects), after PianoRules, Tutor and Tesserakt 2.0.

Its [project-owned presentation](portal/README.md) contains the manifest, SVG thumbnail and a silent interactive [phrase-and-Worm sketch](https://muk-research.github.io/Klavier/portal/). Edit `portal/metadata.json` to update its description, credits or links centrally; no duplicate content is stored in PORTAL. The sketch is explicitly illustrative and never requests MIDI access. The full app, saved sessions, fullscreen and remembered MIDI settings are unchanged.

---

## 📝 [To-Do](https://trello.com/c/YmjlhEVm/75-sticken-performancelab)
