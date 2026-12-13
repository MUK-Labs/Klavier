# Research notes: expressive descriptors

This document describes the recorded measurements, the derived curves and the effect of editing a take.

## Design principle

The interface keeps several expressive dimensions visible rather than collapsing them into one performance-quality score. A musical phrase can be shaped through timing, dynamics, articulation, register, texture, pedalling, or combinations of them; the pedagogical value lies partly in seeing whether those dimensions converge or diverge.

## Descriptors

### MIDI velocity

For each analysis frame, the app computes the mean key velocity of note-on events inside a moving window.

Interpretation: a proxy for performed key-strike intensity. It is **not acoustic loudness** and should not be compared naively across unrelated instruments or MIDI devices.

### Onset pace

Near-simultaneous note-ons are grouped as a single attack using a configurable threshold (70 ms by default). Within each moving window the median interval between successive attacks is calculated:

```text
pace = 60,000 / median inter-attack interval in ms
```

The result is deliberately called a **BPM-like pace proxy**, not tempo. Without a score or a beat tracker, note-on spacing and musical beat tempo are not the same thing.

### Articulation proxy

For each note, the app estimates the ratio below. During recording, held notes use the latest event time as a provisional release.

```text
articulation = performed note duration / time to next distinct attack
```

Values below 1 suggest a gap before the following attack; values above 1 suggest overlap. Values are clipped to 0–2 for visualization.

This becomes much more musically grounded in a score-aware version, where performed duration can be related to the notated duration and local performed tempo.

### Note density

Number of note-on events per second inside the moving window. This can expose local activity/repose but is influenced by polyphony and ornamentation.

### Register

Mean MIDI pitch of note-on events in the moving window. It is currently exported for research use but not one of the four main timeline lanes.

### Sustain pedal

The most recent value of CC64 at each analysis frame.

### Chord onset spread

For attack groups containing more than one note, the temporal spread between earliest and latest onset is measured in milliseconds. This is exported and can later become its own visualization.

## Variability and edits

The four `*_rate` fields measure signed first differences of the displayed descriptors divided by elapsed seconds. If either measurement is missing, its rate is missing too. These rates depend on the smoothing window and frame spacing. In particular, notes entering or leaving the density window can produce abrupt changes even at a uniform pace.

The controls operate on a fresh copy of the captured events. Each attack is timed at the mean of its note-on times. For an attack of size `N` followed by an interval `I` in milliseconds, the edit sequence is

```text
reference_ms = 60000 / axis_bpm
paced_ms     = reference_ms + pace_gain × (I − reference_ms)
rate         = 1000 × N / paced_ms
edited_rate  = axis_density + density_gain × (rate − axis_density)
edited_ms    = 1000 × N / edited_rate
```

The selection stores the order of the first included strike and the first excluded strike after it. Each handle keeps its relative position between neighboring strikes. This lets the same passage expand or contract with the edited performance. Velocity and length edits follow each selected note through its release. The default length axis uses the duration of the first selected note once its release is known.

Pace and density edits affect intervals between fully selected attacks. The default density axis uses the first such attack and its original interval. Every note in a chord receives the same time shift. Controller times interpolate between those shifts. Material after the last edited attack moves by the accumulated time shift. Without a selection the same rules apply to the full take. After the edits the analyzer measures the full set of descriptors again.

The editor limits short intervals to keep attacks distinct and avoids shrinking intervals below 80 ms when they were at least that long. Density cannot extend an interval beyond 10 seconds or its incoming length, whichever is greater. Note releases preserve order for repeated strikes on the same channel and key. The analysis reports the number of limits applied per control under `edits.limited`.

When enabled, a gain curve replaces the scalar gain in the same equations. Position is elapsed original time divided by the span between the first and last selected strikes. A single simultaneous attack uses position zero. Key properties use onset time and intervals use their original midpoint. Within each segment of the curve the interpolation parameter is linear, exponential `(9^t − 1) / 8`, or logarithmic `log(1 + 8t) / log(9)`. Drawing creates piecewise linear segments.

### Score-relative timing

Each matched strike has a written onset `q` in quarter notes and a performed onset `t` in milliseconds after pace and density edits. For two anchors `(q₀, t₀)` and `(q₁, t₁)` the timing lane uses

```text
expected_ms       = t₀ + (q − q₀) × (t₁ − t₀) / (q₁ − q₀)
base_deviation_ms = t − expected_ms
requested_onset   = expected_ms + microtiming_gain × base_deviation_ms
deviation_ms      = displayed_onset − expected_ms
```

Whole span anchors the first and last matched strikes. By bar adds the first matched strike in each new bar strictly between those written positions. Selecting a passage refits the reference inside it. The rest of the lane uses the full take’s reference. Changing the reference changes what counts as a deviation. A gradual accelerando can appear as a large deviation under Whole span even if the player follows a steady pulse within each bar.

Each chord tone contributes its own observation at the same written position. The lane’s RMS is the square root of the mean of squared displayed deviations across matched strikes, including anchors. This gives denser chords more weight. Extra and unplayed notes contribute no observations. The gain operates on individual strikes and can change the chord groups used by the score-free descriptors. The app preserves strike order, allows written chord tones to coincide and reports constrained shifts in `edits.limited.microtiming`.

## Comparing two takes

Compare uses matched notes across the entire performance. It excludes leading silence and the release tail when computing relative position. For take `k`, position is `r_k = (onset − first onset) / (last onset − first onset)`. If all onsets coincide, position is 0.5. Both values in a pair are displayed at `(r_A + r_B) / 2`.

Attack boundaries must occur at the same note index in both takes. This allows a rolled chord to occupy a single comparison interval even if one performance spreads the notes beyond the grouping threshold. Matching uses pitch within these groups and preserves strike order between distinct attacks. This method assumes the same musical material. It cannot resolve insertions, missing notes or substitutions.

Velocity and key length are paired per note. The optional articulation ratio divides key length by the original time to the next attack center. Open keys are excluded from length and ratio statistics. Pace and attack density are computed separately in each performance before alignment, using the interval between consecutive matched attack centers. These point measurements use the same values that guide shape variation. The timeline's moving-window descriptors serve a different purpose.

Moving averages use a centered window of paired samples, shortened at either end. Statistics use the unsmoothed pairs with equal weight. The mean absolute difference is the mean of `abs(A − B)` in the displayed unit.

## Performance Worm

The optional Worm uses the following axes.

```text
x = local onset pace

y = local MIDI velocity
```

This is a contemporary browser implementation inspired by the Performance Worm tradition in expressive-performance research. The important idea is that an interpretation becomes a trajectory through an expressive parameter space rather than four disconnected numerical readouts.

## Proposed v0.2: Phrase-change salience

Rather than “detecting phrases,” the next stage should estimate **evidence for expressive/structural change**. A first transparent model could combine normalized rates of change:

```text
S(t) = wV·|dV/dt|
     + wP·|dP/dt|
     + wA·|dA/dt|
     + wD·|dD/dt|
     + wR·|dR/dt|
```

where V = velocity, P = pace, A = articulation, D = density, R = register.

Several improvements should be tested rather than assumed:

- signed vs absolute derivatives
- robust normalization per session or performer
- multiscale smoothing
- explicit pause evidence
- pedal release/re-attack as boundary evidence
- convergence measures: do several dimensions change together?
- score-informed cadence / metrical / harmonic evidence once MusicXML is available

The interface should call peaks **candidate boundaries** or **change salience**, not phrases, unless validated against annotations or a score-based model.

## Proposed validation path

1. Record repeated interpretations of the same phrase.
2. Ask performer and teacher to annotate perceived phrase boundaries and expressive intentions.
3. Compare descriptor trajectories across repetitions.
4. Evaluate whether multivariate salience peaks coincide with annotations.
5. Examine disagreements qualitatively rather than optimizing only one accuracy score.
6. Add score alignment and compare score-free vs score-aware descriptors.

This would turn the tool from a visualization utility into an empirical artistic-research platform.
