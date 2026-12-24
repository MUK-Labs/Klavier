# Expressive Performance Lab · PORTAL

The [project card](https://muk-labs.github.io/PORTAL/#tool-klavier) loads the [manifest](https://muk-labs.github.io/Klavier/portal/metadata.json), static piano performance comparison in `preview.svg` and self-contained interaction in `index.html`. **Open details** leads to the [full application](https://muk-labs.github.io/Klavier/) for MIDI recording, score alignment, playback, comparison and listening tests.

## Two takes and a synthetic variation

The illustration uses two simulated MIDI performances of the same ten evenly spaced written notes. A column corresponds to one note in the score. Inspect it with the pointer, a touch, or the arrow keys on the note names. Each row gives the selected note’s values for the two performances.

- MIDI velocity is the note-on value.
- Onset deviation is the difference in milliseconds from a steady pulse spanning the first and last attacks. Negative values indicate early notes.
- Key duration is the time in milliseconds between press and release.

**Vary take A** uses the [application’s variation model](../README.md#try-a-variation). Each factor scales the distance from a reference value. These references are MIDI velocity 64, zero onset deviation and the opening note’s duration of 230 ms. A factor of 1 preserves the original, 0 removes the differences and 2 doubles them. The original takes remain available for comparison.

## Integration and checks

Publishing the root of `main` to GitHub Pages includes this folder. Publish the project files before updating the central browser tests. The silent view works inside `sandbox="allow-scripts"` without hardware, audio, storage or secondary network requests. It sends tokenised `prl:ready` and `prl:resize` messages. All updates are driven by user input, with no autonomous animation.

Run `python tests/portal_preview.py` with Playwright and Chromium installed to check the opaque iframe, the data comparisons, keyboard and touch controls, resizing and reduced motion. Set `CHROME_BIN` to use an existing browser.
