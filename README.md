# [Expressive Performance Lab](https://muk-labs.github.io/Klavier/)

A static, local-first web application for live MIDI visualization aimed at expressive-performance pedagogy and artistic research.

## v0.2 features

- Web MIDI input selection and live recording
- MIDI out for original and edited takes on an external instrument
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
- Four independent variation controls with editable axes, original comparison and reset
- Automatic local session persistence in IndexedDB when recording stops
- Reopen/delete previous sessions
- MIDI export of the selected performance, JSON export of raw data, controls and analysis, and CSV export of curves and rates
- Demo performance for testing without a keyboard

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

**Show original** temporarily bypasses the edits. **Reset all** restores the four axes and sliders. **Save now** keeps the controls with the original recording. Older sessions acquire the new measurements when reopened.

**Export MIDI** writes the displayed performance as a single-track MIDI file with half-millisecond resolution. It includes channel messages and closes any held notes at the end. Use **Export JSON** for the complete original event stream, the settings and the analysis, including `edited_events` when edits are active. **Export CSV** includes all four signed rates alongside the descriptor values.

## Play through MIDI out

1. Connect the piano or its MIDI interface to the computer. Choose **Connect MIDI** and allow access in the browser.
2. Under **MIDI out**, select the port connected to the instrument. Playback works with no MIDI input attached. The app remembers the selected output ID and waits for you to press **Play**.
3. Record a take, reopen a session or choose **Demo performance**. Move a variation slider away from 1× to enable **Variation**.
4. Choose **Original** or **Variation**, then **Play**. The source buttons and **Show original** stay in sync. The timeline, MIDI output and MIDI export use the same take.
5. Press **Stop** or **Esc** to end playback. Switching versions or outputs, changing an edit or loading another take stops playback. Press **Play** again to start from the beginning.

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
- `timeline.js` — timeline and Worm rendering
- `midi.mjs` — MIDI channel messages, held notes and Standard MIDI File encoding
- `playback.mjs` — timestamped Web MIDI output and transport cleanup
- `pyworker.mjs` — Pyodide Web Worker
- `analyzer.py` — non-destructive MIDI edits and Python feature extraction

## Tests

Run the analyzer, MIDI playback and export tests from the project root. Playback tests use a simulated clock and port.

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
