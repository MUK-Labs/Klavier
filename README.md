# [Expressive Performance Lab](https://muk-labs.github.io/Klavier/)

A static, local-first web application for live MIDI visualization aimed at expressive-performance pedagogy and artistic research.

## v0.7 features

- Portable, versioned `.klavier` datasets with local import, export and direct URL loading
- Import one or more MIDI performances or exported session JSON files
- Web MIDI recording triggered by Space or the first incoming MIDI message
- Sampled virtual piano through the browser or external MIDI output, with pause, resume and looping
- Python feature extraction in the browser through **Pyodide** and a Web Worker
- Raw MIDI preservation
- Time-varying descriptors:
  - MIDI velocity
  - score-free onset **pace proxy**
  - score-free articulation ratio
  - note density
  - register
  - sustain, soft and sostenuto pedal depth
- Horizontal timeline zoom, a draggable overview and score-aligned pedal comparisons
  - chord onset spread (included in exported analysis)
- Full-width **Expressive timeline** with optional MIDI marks and a **Variability** view
- Optional MusicXML or MIDI score alignment with bar markers, pitch display and per-note CSV
- Optional **Performance Worm** (pace × velocity)
- Four score-free variation controls, individual resets and a draggable timeline selection
- **Timing Δ** lane and **Microtiming** gain from 0× to 5× with an aligned score
- Optional time curves for each gain, with points, freehand drawing and presets
- Print-ready **Compare** charts for two performances or multiple takes aligned to one score
- **Variation grid** for hearing synthetic alternatives along one or two measurements
- **Blind test** for comparing a randomized subset of the grid by ear
- Automatic local session persistence in IndexedDB when recording stops
- Reopen/delete previous sessions
- MIDI export of the selected performance, JSON export of raw data, controls and analysis, and CSV export of curves and rates
- Demo performance for testing without a keyboard

## Share a dataset

**Received a .klavier file?** [Open the dataset dialog](https://muk-labs.github.io/Klavier/#open), then drag the file into the page or choose **Open dataset**. Leave the file intact. The browser reads it locally. You can share this same link with any colleague and transfer the file separately.

1. Choose **Datasets → Import MIDI / JSON** to start with recordings, or use the timeline and previously saved sessions. You can also drop files onto the app. **Import score** reads a reference for alignment. Use the dataset menu for performed MIDI.
2. Switch between takes in the dataset bar. Attach a score and check the alignment on the timeline. To reuse a reference, the export form can attach the timeline score and bar range to other checked takes without scores. Each gets its own alignment when opened.
3. Use **Datasets → Export**. Set a title, version and optional description. Review the checked takes, titles and score metadata. The current dataset or timeline is selected by default. Other saved sessions are opt-in. **Export dataset** downloads a single unencrypted ZIP with a `.klavier` extension.
4. Transfer the file through an approved channel. Your colleague can drop it into the app or choose **Datasets → Open dataset**. The first take opens on the timeline. **Compare** uses the dataset's recordings while a dataset take is selected. If notes differ between performances, use **Multiple takes** with a common reference score.

Opening a file replaces the timeline after validation. The app keeps changes to dataset takes in this tab while you switch between them. **Save local copy** saves one take to IndexedDB under a fresh ID. **Export dataset** creates a new file. Closing or replacing a dataset or reloading the page discards unsaved edits. Keep the original file.

### Open by URL

Paste a direct HTTPS file URL into **Datasets → Open from URL**. After opening it, choose a take, optionally switch to **Compare**, then use **Share link → Copy link**. The link opens the hosted file, including its original settings. To share edits, export a new version and host it first.

The dataset server must allow the application's origin through CORS. Requests omit cookies, credentials and referrers. A sign-in page or preview link will not work. For a restricted university drive, sign in through the provider, download the file, and open it locally. A signed download URL can grant access to anyone who receives it. Only use such links when that is appropriate. The app never uploads your takes.

See the [file format and hosting guide](DATASETS.md) for URL examples, privacy details and size limits.

## Record a take

1. Choose **Connect MIDI** and select the keyboard under **MIDI in**.
2. Choose **Start on** and click **Record** to arm. The current take stays available until recording starts. Click **Disarm** or press **Esc** to cancel.
3. With **Spacebar**, press Space to start. With **First MIDI message**, the first message from the selected input starts the take and is captured at time zero. This includes pedals, MIDI clock and active sensing if the device sends them.
4. Press Space or the recording **Stop** button to finish either way. The recording includes the rest between the last event and your stop gesture, so you can set the loop length as you play.

## Align a take with a score

The timeline works without a score. To try the alignment without a piano, choose **Demo performance** and then **Use demo score**.

1. Choose **Import score** beside **Expressive timeline**. Use MusicXML (`.musicxml`, `.xml`, `.mxl`) or a MIDI score (`.mid`, `.midi`). Files are read in this browser.
2. Record a take or open a saved performance. You can also import the score after recording. Matching runs once the take is complete. A new recording keeps the attached score and matches the new strikes. Reopening a session with its own score restores that reference.
3. Hover over the timeline or play the take to follow the bar, beat and pitch. The green marks show matched strikes and key lengths. Amber crosses show extra strikes. Hollow circles estimate unplayed notes between matches. The timeline stays in performance seconds.
4. Open **Review alignment** to inspect the pairs. For an excerpt or a repeated passage, set **From bar** and **To bar** to the written range you played, then press **Align**. **Unmatched only** isolates discrepancies. A wrong pitch can produce both an extra strike and an unplayed note.
5. **Export alignment CSV** gives one row per pair or unmatched note, with score positions in quarters, original and displayed onsets in milliseconds and the displayed note lengths and velocities. Note and strike numbers start at 1. **Save now** keeps the reference with the session. JSON includes the parsed score, bar range and completed pairs as zero-based score and strike indices.
6. **Remove score** clears the microtiming edit and leaves the take, selection and other edits intact. Save again to update a previously saved session.

### Reading the results

Attaching a score preserves the recorded timing. Matches follow the same strikes through timing and velocity edits.

- MusicXML supports partwise and timewise layouts, including multiple voices and staves, chords, rests, pickups and ties. Export repeats in performed order. The reader traverses the written bars once and omits grace notes. Use a piano-only score since all parts are combined.
- Use a quantized standard MIDI score of type 0 or 1 with ticks per quarter note. All tracks contribute notes. Tick positions and time signatures determine bar and beat, with 4/4 as the default. The tempo track does not change score positions. A performance exported as MIDI retains its expressive timing and may give misleading bar positions.
- Beats count from 1 in units of the time signature denominator. In 6/8 each eighth note advances one beat. Lengths use quarter notes regardless of meter.
- Matching uses exact pitches in order and allows chord notes to arrive in any order within 180 ms. Repeated material, ornaments and wide rolls can give ambiguous results. Check the pairs before drawing conclusions. A low coverage warning is a prompt for review.
- File and decompressed XML sizes are limited to 16 MB each. For large pieces narrow the bar range to keep the alignment below 48 million attack-by-strike cells.

### Timing deviations and microtiming

The blue **Timing Δ** lane shows one point per matched strike. A note 12 ms early appears at −12 ms and a note 12 ms late at +12 ms. Hover or play to see the signed value. At rest the readout shows the root mean square (RMS) across all measured strikes. This lane stays in milliseconds in both views and is independent of smoothing.

Under **Shape variation**, choose how **Microtiming** determines the expected onset of each note.

- **Whole span** (default) holds the first and last matched strikes in place and interpolates between them using written quarter-note positions. Rests and unequal subdivisions keep their written proportions. Broad tempo changes contribute to the deviations in this mode.
- **By bar** also anchors the first matched strike in each new bar between those endpoints. This keeps changes of tempo across bars while you vary the timing within them.
- **Best-fit tempo** estimates a steady quarter-note pulse and a starting offset using all matched strikes. The fitted BPM appears below the timeline. Both the first and last strike can be early or late, so a delayed final note remains visible. Each tone of a chord counts separately.

The formula is `expected onset + gain × (played onset − expected onset)`. At **0×** the notes follow the written rhythm, including simultaneous chord tones. At **1×** you hear the take as played. At **5×** a note 12 ms early plays 60 ms early. Faint dots show each strike’s deviation at 1×. **Review alignment** shows the displayed deviation. The alignment CSV and JSON also include the expected onset and the deviation before scaling.

With a selection, the app recalculates the chosen reference for that passage. The rest of the take keeps its timing. Editing needs at least three matched strikes spanning two distinct score positions. Unmatched strikes stay in place. If notes would cross or move before time zero, the app limits the shifts and reports how many it limited. Note lengths are preserved subject to release order, and pedal messages follow the retimed notes.

If you also change pace or density, those edits set the timing before microtiming is applied. You can use microtiming as either axis of a **Variation grid** and audition those cells in a **Blind test**.

## Try a variation

Select **Demo performance** or record a take. The four curves summarize a moving window. **MIDI events** adds faint velocity stems, attack intervals, note-length bars and attack densities. Short ticks mark individual note starts. Hover over the chart to read a frame. **Performance Worm** opens the pace and velocity plot alongside the timeline or below it on smaller screens.

**Variability** shows the signed change per second of each smoothed curve. A rising curve gives positive values, a falling curve gives negative values, and a steady curve stays at zero. Each step compares the current frame to the previous one, 200 ms earlier. Missing measurements break the line.

**Zoom** with **+** and **−** above the timeline, or hold Ctrl or Command while scrolling over a detail. Drag the highlighted window in the overview to pan. Its arrow keys move the view, and Home and End jump to either end. Horizontal scrolling and Shift-scroll also pan. Drag across the timeline to select a passage and choose **Fit selection** to inspect it. **Full view** restores the whole recording. Zooming preserves the playback range and your edits. **Follow** moves the view when playback reaches its edge. Panning during playback turns Follow off.

**Pedals** shows a separate lane for each recorded controller. Sustain uses CC64, soft pedal uses CC67 and sostenuto uses CC66. The steps follow individual MIDI messages, including brief changes between notes, in both timeline views. Hover or play to read depth from 0 to 127. At rest each percentage shows the fraction of visible time at or above 64, marked by a dashed line. This threshold is a display convention. It does not calibrate the physical damper position.

Before the first message of a recorded pedal, its depth defaults to zero. A missing controller stays unmeasured. If several channels carry the same controller, the display uses the highest current depth across them. Timing edits move pedal events along with the notes. **Export CSV** samples depths at the analysis frame times. **Export JSON** includes the event stream with individual timestamps.

In **Shape variation**, every slider applies `axis + gain × (value − axis)` to the underlying performance. At 0× values converge on the axis. At 1× they stay as recorded. At 2× the distance from the axis doubles. Values on the axis stay fixed.

| Control | Value being scaled | Default axis |
| --- | --- | --- |
| Velocity | Note-on velocity, rounded to the nearest MIDI integer from 1 to 127 | 64 |
| Pace | Interval between consecutive attack centers in milliseconds | 64 BPM, or 937.5 ms |
| Articulation | Time from key press to release | Length of the first note played |
| Density | Notes in an attack divided by seconds until the next attack | First attack’s rate |
| Microtiming (aligned score) | Matched note onset in milliseconds | Expected onset from the score and the take’s tempo |

Clear a length or density axis to restore its automatic value. Pace applies first. Density then changes attack spacing, so adjusting it can also change pace. Both preserve chord membership, within-chord timing and note counts. The curves are recalculated from the resulting notes. For example, equal note lengths can still produce different articulation ratios if the spacing changes.

**Show original** temporarily bypasses the edits. **Reset** in one box restores its 1× gain and default axis. **Reset all** restores every box. Both keep any selection. **Save now** keeps the controls and selection with the original recording. Older sessions acquire the new measurements when reopened.

### Vary a factor over time

Turn on **Gain curve** in any measurement box. The curve replaces that slider and starts flat at its current value. The other measurements keep their own settings. The horizontal axis runs from the first to the last recorded strike in the take or selected passage. The vertical axis runs from 0× to 5× for microtiming and from 0× to 2× for the other measurements.

- **Linear**, **Exponential** and **Logarithmic** create ramps. From a flat line, they span the slider’s full range. Otherwise, they connect the existing endpoints. **Reverse** flips the curve in time. **Flat** returns to the slider value.
- In **Points**, click to add a point, drag to move it, or enter a precise time percentage and gain. Arrow keys move the selected point. Hold Shift for larger steps. Delete removes an interior point.
- In **Draw**, drag across any part of the curve to replace it. Switch back to **Points** to refine the stroke.
- **Done** closes the editor. Click **Edit curve** to reopen it. Turn **Gain curve** off to use the previous slider value and retain the drawing. **Reset** clears the drawing for that measurement.

Velocity, articulation and microtiming sample the curve at each original note onset. Pace and density use the midpoint between consecutive attack centers. Timing changes never alter where the curves are sampled. The curves work during playback and are preserved by **Save now** and JSON export.

### Vary a section

After recording, drag across any lane of the timeline in either direction. **Select section** also gives you a starting range in the middle of the take. Drag either edge of the shaded region to adjust it. With a handle focused, use the arrow keys to move it by 10 ms or Shift and an arrow key for 100 ms. Escape cancels a drag.

The controls now apply to the selected notes. The highlight follows those notes as the passage expands or contracts, including when you switch between **Original** and **Variation**. Later notes and pedal messages move together by the change in passage length. Their spacing stays the same.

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

Open **Compare → Two takes** and choose performances A and B. The selectors list saved recordings, available saved variations and the current timeline. If you have no recordings yet, **Try an example** opens two demo interpretations without saving them.

The takes must contain the same pitches in the same order. Strikes within a chord can arrive in a different order. The chart aligns each matched note at the mean of its two relative positions from first to last strike. The original MIDI stays unchanged. A mismatch displays a message in place of a chart.

Choose **Velocity** for note-on values, **Pace** for the BPM proxy or attack intervals, **Articulation** for note lengths or the duration ratio, and **Density** for notes per second at each attack. Timing measurements use the actual intervals in each take before alignment. The last attack has no outgoing interval.

Hover, tap or use the arrow keys on the chart to inspect values. **Detail** offers moving averages of 5, 11 or 25 points. The means and mean absolute difference always use the individual matched values. **Print / Save PDF** opens the browser print dialog with a landscape A4 chart.

Choose **Pedals** and select a controller to compare its depth at each paired strike. This requires the controller in both recordings. For takes with different note counts or pitches, use the shared-score comparison below.

## Compare multiple takes against one score

Open **Compare → Multiple takes → Try 3 demo takes** for an example. At note 6, one take plays a different pitch. Its line breaks there and the mean uses the other two takes.

1. Choose a **Shared score** from the timeline or a saved session, or use **Import score** here. Set **From bar** and **To bar** to the passage you want to study.
2. Select two or more original recordings and click **Analyze takes**. You can include a take recorded without a score. The current timeline is listed once, even if it is already saved. The comparison leaves sessions and their score assignments unchanged.
3. Check **Matched**, **Unplayed** and **Extra** for each recording. Comparison uses the take’s saved alignment when the chosen score and bar range match. A different score or range triggers a fresh alignment. Strikes outside the matched passage count as extras. For repeated material, check that the intended occurrence is matched.
4. Choose **Timing Δ**, **Velocity** or **Key length**. Timing uses a separate best-fit tempo for each original recording, independent of timeline edits. A steady performance at another tempo can therefore have the same timing profile. Key length measures the time from press to release in milliseconds.
5. Hover, tap or step through the score with the arrows. The table shows each take’s value for the same written note. The bold line shows the mean of available values. **IQR** summarizes the spread of the middle half of the takes at that note. A dash indicates missing data. At least two values are needed for IQR.

Choose **Sustain**, **Soft pedal** or **Sostenuto** when recorded. Each take has its own row on the same score axis. The table and dots use the MIDI depth at the actual matched strike in each performance. The line between score positions places each controller change proportionally between adjacent matched onsets, using the mean strike time for a chord. Unmatched score positions break the trace. The timeline shows exact performance times.

**Export CSV** includes timing, velocity, key length, match status and three pedal depths for every written note in every selected take. Missing measurements remain blank. Note and strike numbers start at 1. **Print / Save PDF** prints the current chart and the per-take table.

## Play through MIDI out

1. To listen on speakers or headphones, leave **MIDI out** on **Virtual piano**. Use the speaker slider to adjust volume. On first play, the browser loads about 11 MB of piano samples. No MIDI connection or device permission is required.
2. To use an external instrument instead, connect its MIDI interface, choose **Connect MIDI**, allow browser access and select the instrument under **MIDI out**. The app remembers your selection. Changing the output stops playback.
3. Open a dataset, record a take, reopen a session or choose **Demo performance**. Move a variation slider away from 1× to enable **Variation**.
4. Choose **Original** or **Variation**. The source buttons and **Show original** stay in sync. Selecting a passage defaults playback to **Selection**. Switching between **Selection** and **Whole take** during playback starts the new range from its beginning.
5. Press **Play** or Space to start, pause or resume. Toggle **Loop** to repeat the chosen range. Turning it off lets the current pass finish.
6. Adjust any **Shape variation** slider or axis as you listen. Playback continues while the app calculates the edit. The playhead keeps its place between the same two strikes, even when the passage changes length. You can also reset controls or switch between **Original** and **Variation** while playing.
7. Press **Stop** or **Esc** to end playback. Changing the selection boundaries, switching outputs or loading another take also stops playback.

Edits affect upcoming strikes. A shorter note length can release a held key immediately. Lengthening a note that has already ended leaves it silent until the next pass. Paused playback stays paused while you edit.

Selection playback restores the pedal state at the left edge and plays only notes struck in the range. At the right edge, held notes and pedals are released before the next pass. Pausing also releases them. Resuming restores pedal positions and replays keys that were held, so you may hear a fresh attack.

The virtual piano uses five recorded dynamics, responding to note velocities, key releases, sustain, sostenuto and soft pedal on each channel. Its samples fade after roughly four to eight seconds, depending on register. The pedal response is an approximation. The volume slider changes only what you hear. All recordings request the same five sample files, and playback stays in the browser.

External MIDI playback preserves the recorded channels, velocities, controllers, pedal messages and timing of the selected version. Configure the receiving instrument to listen on the recorded channels. System messages such as MIDI clock and active sensing are excluded. Recording and playback are mutually exclusive, and incoming MIDI is never forwarded live.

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

For each release, bump `release` in `index.html`. This versions the CSS, module imports, Python worker and local data files together. Add any new browser modules to the import map list there. If a stylesheet or startup module fails to load, the app retries once with fresh URLs. You can also open [the app with fresh files](https://muk-labs.github.io/Klavier/?retry=1) without clearing saved takes.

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

### Score-aware analysis
- score-relative articulation
- phrase and structural annotations attached to score positions

## Files

- `index.html` — interface
- `styles.css` — visual design
- `app.js` — MIDI capture, controls, storage and exports
- `datasets.js` and `datasets.css` — dataset controls, local files and sharing
- `dataset.mjs` and `dataset.py` — portable format, URL loading, validation and ZIP processing
- `score.py` — MusicXML, compressed MusicXML and standard MIDI score readers
- `alignment.mjs` — note matching and projection onto the displayed take
- `score.js` and `score.css` — reference score controls, review table and alignment export
- `demo.musicxml` — written version of the demo phrase
- `gain-curves.js` and `gain-curves.css` — time-dependent gain editor
- `compare.js` and `compare.css` — two-take charts and print layout
- `takes.js` and `take-data.mjs` — shared-score comparison, per-note statistics and CSV export
- `variations.mjs` — gain sampling, grid combinations, blind test draws and timeline control values
- `blind-test.js` — test setup, lettered listening buttons and identity reveal
- `variation-grid.js` and `variation-grid.css` — synthetic variations, previews and audition controls
- `timeline.js` — timeline and Worm rendering
- `pedals.mjs` and `zoom.mjs` — pedal readouts, score projection and horizontal navigation
- `selection.js` — timeline selection, handles and keyboard controls
- `passage.mjs` — selection anchors and their positions in each version of a take
- `midi.mjs` — MIDI channel messages, held notes and Standard MIDI File encoding
- `playback.mjs` — timestamped output scheduling and transport cleanup
- `piano.mjs` and [piano/](piano/) — Web Audio playback and the sampled piano
- `pyworker.mjs` — Pyodide Web Worker
- `analyzer.py` — non-destructive MIDI edits and Python feature extraction

## Tests

Run the score import, alignment, analyzer, selection, variation grid, MIDI playback and export tests from the project root. Playback tests use a simulated clock and port.

```bash
python3 -B -m unittest discover -s tests
node --test tests/*.test.mjs
```

For the optional dataset browser test, install Playwright and Chromium, then run `node tests/dataset_browser.cjs`. Set `CHROME_BIN` to an existing Chromium executable if needed. This test runs two loopback servers, uses synthetic recordings, and loads the same Python runtime as the app.

## License

The software is MIT licensed. The [piano recordings](piano/README.md) are adapted from Alexander Holm’s Salamander Grand Piano V3 under [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/).

## Fullscreen and remembered MIDI input

- Use the **Fullscreen** button in the top-right corner, or press **F**, to enter/leave browser fullscreen. Browsers require fullscreen to be initiated by a user gesture, so a normal web page cannot force true fullscreen automatically on page load.
- The app stores the last selected MIDI input in `localStorage` (ID, name, and manufacturer). On the next connection it restores that device when it is available.
- If the browser has already retained MIDI permission for the GitHub Pages origin, the app attempts to reconnect automatically on page load without showing a new permission prompt. If the browser does not expose MIDI permission state, **Connect MIDI** remains the fallback.

## Performance Research Lab portal

Expressive Performance Lab is the fourth project in the [MUK Performance Research Lab portal](https://muk-research.github.io/PORTAL/#projects), after PianoRules, Tutor and Tesserakt 2.0.

Its [project-owned presentation](portal/README.md) contains the manifest, SVG thumbnail and a silent interactive [phrase-and-Worm sketch](https://muk-research.github.io/Klavier/portal/). Edit `portal/metadata.json` to update its description, credits or links centrally; no duplicate content is stored in PORTAL. The sketch is explicitly illustrative and never requests MIDI access. The full app, saved sessions, fullscreen and remembered MIDI settings are unchanged.

---

## 📝 [To-Do](https://trello.com/c/YmjlhEVm/75-sticken-performancelab)
