"""Expressive Performance Lab — browser-side MIDI feature extraction.

This module is executed by Pyodide in a Web Worker. It intentionally uses only
Python's standard library so the app stays lightweight on GitHub Pages.
"""

from __future__ import annotations

import json
import math
import statistics
from bisect import bisect_left, bisect_right
from collections import defaultdict, deque
from operator import itemgetter


# Tolerate floating-point noise when translating an entire chord in time.
TIME_EPSILON_MS = 1e-6
PEDALS = {64: "pedal", 67: "soft_pedal", 66: "sostenuto"}


def _median(values):
    values = list(values)
    return statistics.median(values) if values else None


def _mean(values):
    values = list(values)
    return sum(values) / len(values) if values else None


def _clamp(value, lo, hi):
    return max(lo, min(hi, value))


def _reconstruct(events, tail_ms=0):
    """Pair notes in strike order, keeping indices for editing a MIDI copy."""
    active = defaultdict(deque)
    notes = []
    pedals = {name: [] for name in PEDALS.values()}
    depths = {cc: {} for cc in PEDALS}

    def controller(cc, channel, t, value):
        # A split keyboard can send pedal data on more than one channel.
        depths[cc][channel] = value
        pedals[PEDALS[cc]].append({"t": t, "value": max(depths[cc].values())})

    for index, event in enumerate(events):
        t = float(event.get("t", 0.0))
        data = event.get("data") or []
        if len(data) < 2:
            continue
        status = int(data[0])
        d1 = int(data[1]) if len(data) > 1 else 0
        d2 = int(data[2]) if len(data) > 2 else 0
        kind = status & 0xF0
        channel = status & 0x0F

        # Note on (velocity > 0)
        if kind == 0x90 and d2 > 0:
            key = (channel, d1)
            note = {"onset": t, "pitch": d1, "velocity": d2, "channel": channel, "_on": index}
            active[key].append(note)
            notes.append(note)

        # Note off, including note-on with velocity 0
        elif kind == 0x80 or (kind == 0x90 and d2 == 0):
            key = (channel, d1)
            if active[key]:
                note = active[key].popleft()
                note.update(offset=t, duration=t - note["onset"], _off=index)

        elif kind == 0xB0 and len(data) >= 3:
            if d1 in PEDALS:
                controller(d1, channel, t, d2)
            elif d1 == 121:  # Reset All Controllers on this channel only.
                for cc in PEDALS:
                    if channel in depths[cc]:
                        controller(cc, channel, t, 0)

    # Close currently held notes at the final timestamp so live analysis can use them.
    end_t = float(events[-1]["t"]) + tail_ms if events else 0
    for stack in active.values():
        for note in stack:
            note.update(offset=end_t, duration=end_t - note["onset"], open=True)
    return notes, pedals


def _pedal_at(changes, t):
    """Keep the last depth until the next message. An absent stream is unknown."""
    if not changes:
        return None
    i = bisect_right(changes, t, key=itemgetter("t"))
    return changes[i - 1]["value"] if i else 0


def _attack_groups(notes, threshold_ms=70.0):
    """Group near-simultaneous note-ons into attacks/chords."""
    groups = []
    for note in notes:
        if not groups or note["onset"] - groups[-1][0]["onset"] > threshold_ms + TIME_EPSILON_MS:
            groups.append([])
        groups[-1].append(note)
    return groups


def _attacks(groups):
    result = []
    for g in groups:
        times = [n["onset"] for n in g]
        result.append({
            "t": _mean(times),
            "spread_ms": max(times) - min(times),
            "size": len(g),
            "velocity": _mean(n["velocity"] for n in g),
            "pitch": _mean(n["pitch"] for n in g),
        })
    for attack, following in zip(result, result[1:]):
        attack["ioi_ms"] = following["t"] - attack["t"]
        attack["density"] = 1000 * attack["size"] / attack["ioi_ms"]
    return result


def _complete_groups(notes, groups, start, end):
    """Only intervals between two fully included chords can change."""
    first_event = notes[start]["_on"] if start < len(notes) else float("inf")
    stop_event = notes[end]["_on"] if end < len(notes) else float("inf")
    first = bisect_left(groups, first_event, key=lambda group: group[0]["_on"])
    stop = bisect_left(groups, stop_event, key=lambda group: group[-1]["_on"])
    return slice(first, stop)


def compare_takes(takes_json, threshold=70):
    """Measure each performance on its own clock and align only the display positions."""
    takes = json.loads(takes_json) if isinstance(takes_json, str) else takes_json
    pair, curves = [], []
    for take in takes:
        events = sorted(take["events"], key=itemgetter("t"))
        notes, pedals = _reconstruct(events, take.get("tailMs", 0))
        pair.append(notes)
        curves.append(pedals)
    a, b = pair
    if not a or not b:
        raise ValueError("Both performances need MIDI notes.")
    if len(a) != len(b):
        raise ValueError(f"Different note counts. A has {len(a)} and B has {len(b)}. "
                         "Choose performances of the same notes.")

    def boundaries(notes):
        ends = set()
        index = 0
        for rank, group in enumerate(_attack_groups(notes, threshold)):
            for note in group:
                note["_attack"] = rank
            index += len(group)
            ends.add(index)
        return ends

    # A rolled chord may be split in one take. Use only boundaries present
    # in both, then pair identical pitches within each corresponding attack.
    edges = [0] + sorted(boundaries(a) & boundaries(b))
    groups = [[], []]
    for start, end in zip(edges, edges[1:]):
        for i, notes in enumerate(pair):
            groups[i].append(sorted(notes[start:end], key=itemgetter("pitch")))
        left, right = groups[0][-1], groups[1][-1]
        if [n["pitch"] for n in left] != [n["pitch"] for n in right]:
            raise ValueError(f"The pitches differ at attack {len(groups[0])}, starting at note {start + 1}. "
                             "Choose performances with the same notes in the same order.")
        # Staggered chord boundaries can merge several attacks into one block.
        # Only allow a pitch reordering within a chord of at least one take.
        ranks = sorted((x["_attack"], y["_attack"]) for x, y in zip(left, right))
        if any(y[1] < x[1] for x, y in zip(ranks, ranks[1:])):
            raise ValueError(f"The notes occur in different orders near note {start + 1}. "
                             "Choose performances of the same passage.")

    def relative(t, notes):
        span = notes[-1]["onset"] - notes[0]["onset"]
        return (t - notes[0]["onset"]) / span if span > 0 else 0.5

    attacks = [_attacks(g) for g in groups]
    strikes, intervals = [], []
    for i, (left, right) in enumerate(zip(*groups)):
        has_next = i + 1 < len(groups[0])
        for notes in zip(left, right):
            point = {
                "x": _mean(relative(n["onset"], take) for n, take in zip(notes, pair)),
                "pitches": [notes[0]["pitch"]],
                "velocity": [n["velocity"] for n in notes],
            }
            for key in PEDALS.values():
                if all(streams[key] for streams in curves):
                    point[key] = [_pedal_at(streams[key], n["onset"]) for streams, n in zip(curves, notes)]
            if not any(n.get("open") for n in notes):
                point["length"] = [n["duration"] for n in notes]
                if has_next:
                    gaps = [track[i + 1]["t"] - n["onset"] for track, n in zip(attacks, notes)]
                    if min(gaps) > 0:
                        point["ratio"] = [n["duration"] / gap for n, gap in zip(notes, gaps)]
            strikes.append(point)
        if has_next:
            times = [track[i]["ioi_ms"] for track in attacks]
            intervals.append({
                "x": _mean(relative(track[i]["t"], take) for track, take in zip(attacks, pair)),
                "pitches": [n["pitch"] for n in left],
                "interval": times,
                "pace": [60000 / duration for duration in times],
                "density": [track[i]["density"] for track in attacks],
            })
    return json.dumps({"notes": sorted(strikes, key=itemgetter("x")), "intervals": intervals},
                      separators=(",", ":"))


def _gain_at(curve, position):
    """Interpolate the time envelope between adjacent control points."""
    points = curve["points"]
    i = bisect_right(points, position, key=itemgetter(0))
    if not i:
        return points[0][1]
    if i == len(points):
        return points[-1][1]
    x0, y0 = points[i - 1]
    x1, y1 = points[i]
    t = (position - x0) / (x1 - x0)
    if curve["shape"] == "exponential":
        t = math.expm1(t * math.log(9)) / 8
    elif curve["shape"] == "logarithmic":
        t = math.log1p(8 * t) / math.log(9)
    elif curve["shape"] == "reverseExp":
        t = 1 - math.expm1((1 - t) * math.log(9)) / 8
    elif curve["shape"] == "reverseLog":
        t = 1 - math.log1p(8 * (1 - t)) / math.log(9)
    return y0 + (y1 - y0) * t


def _fit_tempo(quarters, onsets):
    """Least squares with an intercept. One observation per matched strike."""
    if len(quarters) < 2:
        return None
    q_mean, t_mean = _mean(quarters), _mean(onsets)
    xx = math.fsum((q - q_mean) ** 2 for q in quarters)
    if not xx:
        return None
    slope = math.fsum((q - q_mean) * (t - t_mean)
                      for q, t in zip(quarters, onsets)) / xx
    if slope <= 0:
        return None
    intercept = t_mean - slope * q_mean
    return {"ms_per_quarter": slope, "intercept_ms": intercept, "bpm": 60000 / slope}


def _reference_times(times, positions, indices, mode):
    """Interpolate elapsed time against written quarters, never against note rank."""
    if len(indices) < 2:
        return {}, None
    if mode == "fit":
        fit = _fit_tempo([positions[i][0] for i in indices], [times[i] for i in indices])
        if not fit:
            return {}, None
        return {i: fit["intercept_ms"] + fit["ms_per_quarter"] * positions[i][0]
                for i in indices}, fit
    first, last = indices[0], indices[-1]
    if positions[last][0] <= positions[first][0] or times[last] <= times[first]:
        return {}, None
    anchors = [first]
    if mode == "bars":
        for i in indices[1:-1]:
            q, bar = positions[i]
            if bar != positions[anchors[-1]][1] and positions[anchors[-1]][0] < q < positions[last][0]:
                anchors.append(i)
    anchors.append(last)
    reference = {}
    segment = 0
    for i in indices:
        q = positions[i][0]
        while q > positions[anchors[segment + 1]][0]:
            segment += 1
        left, right = anchors[segment:segment + 2]
        a, b = positions[left][0], positions[right][0]
        reference[i] = times[right] if q == b else times[left] + (times[right] - times[left]) * (q - a) / (b - a)
    return reference, None


def analyze_score_take(events_json, matches_json):
    """Measure one original take at its independently matched score notes."""
    events = sorted(json.loads(events_json), key=itemgetter("t"))
    notes, pedals = _reconstruct(events)
    matches = json.loads(matches_json)  # score index, strike index, written quarter
    positions = {p: (q,) for _, p, q in matches}
    expected, fit = _reference_times([note["onset"] for note in notes], positions,
                                     list(positions), "fit")
    # A line through two strikes has no independent timing information.
    points = []
    for s, p, _ in matches:
        note = notes[p]
        ref = expected.get(p)
        points.append({"score": s, "strike": p, "onset": note["onset"],
                       "velocity": note["velocity"],
                       **{key: _pedal_at(changes, note["onset"]) for key, changes in pedals.items()},
                       "duration": None if note.get("open") else note["duration"],
                       "expected_ms": ref,
                       "deviation_ms": note["onset"] - ref if fit and len(matches) > 2 else None})
    return json.dumps({"points": points, "fit": fit, "strikes": len(notes), "pedals": pedals},
                      separators=(",", ":"))


def _score_timing(times, positions, start, end, control, progress, info):
    """Use a fixed score clock for every gain, including the unmodified lane."""
    matched = [i for i, point in enumerate(positions) if point is not None]
    mode = control.get("reference")
    if mode not in ("fit", "bars"):
        mode = "span"
    expected, fit = _reference_times(times, positions, matched, mode)
    inside = [i for i in matched if start <= i < end]
    local = expected
    if inside != matched:
        local, fit = _reference_times(times, positions, inside, mode)
        expected.update(local)
    info["timing"] = {"reference": mode, "matched": len(expected), "fit": fit,
                      "adjustable": len(local) > 2, "local_matches": len(local)}
    info["limited"]["microtiming"] = 0
    timing = {i: (ref, times[i] - ref) for i, ref in expected.items()}
    curve = control.get("curve") or {}
    if len(local) <= 2 or (not curve.get("enabled") and control.get("gain", 1) == 1):
        return times, timing

    targets = {}
    # A fitted line leaves genuine residuals at the two ends of the passage.
    for i in (inside if mode == "fit" else inside[1:-1]):
        ref, delta = timing[i]
        gain = _gain_at(curve, progress(i)) if curve.get("enabled") else control.get("gain", 1)
        if gain != 1 and abs(delta) > TIME_EPSILON_MS:
            targets[i] = ref + _clamp(gain, 0, 5) * delta

    # Reserve room before the next fixed strike, including extras and notes
    # outside the passage. A collision may shorten a shift but never reverse it.
    upper = {}
    for i in reversed(targets):
        limit = max(times[i], targets[i])
        if i + 1 < len(times):
            following = upper.get(i + 1, times[i + 1])
            limit = min(limit, following - _strike_gap(i, times, positions))
        upper[i] = limit
    result = times.copy()
    for i, target in targets.items():
        lower = result[i - 1] + _strike_gap(i - 1, times, positions) if i else 0
        result[i] = _clamp(target, lower, max(lower, upper[i]))
        if abs(result[i] - target) > TIME_EPSILON_MS:
            info["limited"]["microtiming"] += 1
    return result, timing


def _strike_gap(i, times, positions):
    """Allow a written chord to close completely, keep other attacks ordered."""
    a, b = positions[i:i + 2]
    if a is not None and b is not None and a[0] == b[0]:
        return 0
    return min(1, times[i + 1] - times[i])


def _annotate_timing(notes, timing):
    for i, (reference, baseline) in timing.items():
        notes[i].update(expected_ms=reference, base_deviation_ms=baseline,
                        deviation_ms=notes[i]["onset"] - reference)


def _edit(events, notes, groups, attacks, controls, threshold, selection, positions=None):
    """Scale deviations on a fresh copy. The recording remains the source of every edit."""
    start, end = 0, len(notes)
    if selection:
        if "firstNote" in selection:
            start, end = selection["firstNote"], selection["endNote"]
        else:  # Older selections used points on the original timeline.
            start = bisect_left(notes, selection["startMs"], key=itemgetter("onset"))
            end = bisect_left(notes, selection["endMs"], key=itemgetter("onset"))
        complete = _complete_groups(notes, groups, start, end)
        groups, attacks = groups[complete], attacks[complete]

    selected = notes[start:end]
    defaults = {
        "velocity": 64,
        "pace": 64,
        "articulation": selected[0]["duration"] if selected and not selected[0].get("open") else None,
        "density": attacks[0]["density"] if len(attacks) > 1 else None,
    }
    axes = {k: controls.get(k, {}).get("axis") or default for k, default in defaults.items()}
    gains = {k: controls.get(k, {}).get("gain", 1) for k in defaults}
    curves = {k: control["curve"] for k, control in controls.items() if (control.get("curve") or {}).get("enabled")}
    active = {k: any(y != 1 for _, y in curves[k]["points"]) if k in curves else gains[k] != 1 for k in defaults}
    limits = {k: 0 for k in defaults}
    info = {"axes": axes, "limited": limits, "selected_notes": len(selected)}
    has_score = bool(positions) and len(positions) == len(notes)
    if not has_score and (not selected or not any(active.values())):
        return None, info, {}

    # Evaluate against the original clock so retiming never feeds back into the curve.
    origin = selected[0]["onset"] if selected else 0
    span = selected[-1]["onset"] - origin if selected else 0

    def progress(time):
        return (time - origin) / span if span > 0 else 0

    def scale(key, value, time):
        axis = axes[key]
        if not active[key] or axis is None:
            return value
        gain = _gain_at(curves[key], progress(time)) if key in curves else gains[key]
        if gain == 1:
            return value
        if key == "pace":
            axis = 60000 / axis
        return axis + gain * (value - axis)

    def limit(key, value, lower, upper):
        bounded = _clamp(value, lower, upper)
        if bounded != value:
            limits[key] += 1
        return bounded

    if not (active["pace"] or active["density"]):
        # No chord shifts to interpolate when varying individual strikes only.
        groups, attacks = [], []
    intervals = []
    for i, attack in enumerate(attacks[:-1]):
        ioi = attack["ioi_ms"]
        gap = groups[i + 1][0]["onset"] - groups[i][0]["onset"]
        # Keep distinct attacks separate, even when expanding fast deviations.
        minimum = min(ioi, max(80, ioi - gap + threshold + 1))
        midpoint = attack["t"] + ioi / 2
        interval = limit("pace", scale("pace", ioi, midpoint), minimum, float("inf"))
        if active["density"]:
            count_ms = 1000 * attack["size"]
            rate = scale("density", count_ms / interval, midpoint)
            # A zero/negative rate would imply an infinite or reversed interval.
            rate = limit("density", rate, count_ms / max(10000, interval), count_ms / minimum)
            interval = count_ms / rate
        intervals.append(interval)

    # Interpolate controllers between chords. All subsequent material moves
    # by the final accumulated shift, preserving the spacing after the edit.
    times, shifts = [], []
    shift = 0
    for i, group in enumerate(groups):
        for note in group:
            times.append(note["onset"])
            shifts.append(shift)
        if i < len(intervals):
            shift += intervals[i] - attacks[i]["ioi_ms"]

    def retime(t):
        i = bisect_right(times, t)
        if i == 0:
            if times and times[0] > 0 and shifts[0]:
                return t * (times[0] + shifts[0]) / times[0]
            return t
        if i == len(times):
            return t + shifts[-1]
        fraction = (t - times[i - 1]) / (times[i] - times[i - 1])
        return t + shifts[i - 1] + fraction * (shifts[i] - shifts[i - 1])

    timing = {}
    micro_onsets = None
    if has_score:
        base = [retime(n["onset"]) for n in notes]
        adjusted, timing = _score_timing(base, positions, start, end, controls.get("microtiming", {}),
                                         lambda i: progress(notes[i]["onset"]), info)
        if adjusted != base:
            micro_onsets = adjusted
            # Interpolate pedal/controller motion using the same final strike map.
            times = [n["onset"] for n in notes]
            shifts = [new - old for new, old in zip(adjusted, times)]
        elif not selected or not any(active.values()):
            return None, info, timing

    edited = [{**event, "t": retime(event["t"])} for event in events]
    last_off = {}
    for index, note in enumerate(notes):
        key = (note["channel"], note["pitch"])
        inside = start <= index < end
        on = edited[note["_on"]]
        if micro_onsets is not None:
            on["t"] = micro_onsets[index]
        if inside:
            velocity = limit("velocity", scale("velocity", note["velocity"], note["onset"]), 1, 127)
            on["data"] = [*on["data"][:2], int(velocity + 0.5)]
        if note.get("open"):
            continue
        duration = scale("articulation", note["duration"], note["onset"]) if inside else note["duration"]
        # Keep releases FIFO for overlapping strikes of the same key.
        earliest = max(on["t"] + min(1, note["duration"]), last_off.get(key, 0))
        off = edited[note["_off"]]
        if on["t"] == note["onset"] and duration == note["duration"]:
            release = note["offset"]
        else:
            release = on["t"] + duration
        off["t"] = last_off[key] = limit("articulation", release, earliest, float("inf"))
    return sorted(edited, key=lambda event: event["t"]), info, timing


def prepare_variations(events_json, selection_json, tail_ms, threshold, positions_json="null"):
    """Reuse the original strikes for a grid without computing full timeline frames per cell."""
    events = sorted(json.loads(events_json), key=itemgetter("t"))
    selection = json.loads(selection_json)
    positions = json.loads(positions_json)
    notes, _ = _reconstruct(events, tail_ms)
    groups = _attack_groups(notes, threshold)
    attacks = _attacks(groups)
    start, end = (selection["firstNote"], selection["endNote"]) if selection else (0, len(notes))

    def samples(values):
        # Bound thumbnail size for long recordings, retaining the order of the attacks.
        n = len(values)
        if n <= 48:
            return values
        return [_mean(values[i * n // 48:(i + 1) * n // 48]) for i in range(48)]

    def render(controls_json, include_midi):
        controls = json.loads(controls_json)
        edited, info, timing = _edit(events, notes, groups, attacks, controls, threshold, selection,
                                    positions if "microtiming" in controls else None)
        current = notes if edited is None else _reconstruct(edited, tail_ms)[0]
        section = current[start:end]
        series = {}
        if "microtiming" in controls:
            series["microtiming"] = samples([current[i]["onset"] - ref for i, (ref, _) in timing.items()
                                             if start <= i < end])
        if "velocity" in controls:
            series["velocity"] = samples([n["velocity"] for n in section])
        if "articulation" in controls:
            series["articulation"] = samples([n["duration"] for n in section])
        if "pace" in controls or "density" in controls:
            rendered_groups = _attack_groups(current, threshold)
            intervals = _attacks(rendered_groups[_complete_groups(current, rendered_groups, start, end)])[:-1]
            if "pace" in controls:
                series["pace"] = samples([a["ioi_ms"] for a in intervals])
            if "density" in controls:
                series["density"] = samples([a["density"] for a in intervals])
        result = {"series": series, "limited": sum(info["limited"].values())}
        if include_midi:
            result["edited_events"] = edited
            result["notes"] = [{"onset": n["onset"]} for n in current] if selection else []
            result["summary"] = {"duration_ms": (edited or events)[-1]["t"] + tail_ms if events else 0}
        return json.dumps(result, separators=(",", ":"))

    return render


def _articulation_values(groups, attacks):
    """Score-free articulation proxy: duration / time to next distinct attack.

    1.0 approximates connection to the next attack, <1 indicates a gap,
    >1 indicates overlap. This is intentionally labelled a proxy in the UI.
    """
    values = []
    for group, following in zip(groups, attacks[1:]):
        for note in group:
            io_ms = following["t"] - note["onset"]
            if io_ms <= 20:
                continue
            ratio = note["duration"] / io_ms
            note["articulation"] = _clamp(ratio, 0.0, 2.0)
            values.append({"t": note["onset"], "ratio": note["articulation"]})
    return values


def _local(values, t, half_window, key="t"):
    time = itemgetter(key)
    lo = bisect_left(values, t - half_window, key=time)
    hi = bisect_right(values, t + half_window, key=time)
    return values[lo:hi]


def analyze_events(events_json, window_ms=1800, step_ms=200, chord_threshold_ms=70,
                   controls_json=None, selection_json=None, tail_ms=0, positions_json=None):
    """Return JSON with reconstructed notes and time-varying expressive features."""
    events = json.loads(events_json) if isinstance(events_json, str) else events_json
    events = sorted(events, key=lambda e: e["t"])
    controls = json.loads(controls_json) if isinstance(controls_json, str) else controls_json
    selection = json.loads(selection_json) if isinstance(selection_json, str) else selection_json
    positions = json.loads(positions_json) if isinstance(positions_json, str) else positions_json
    notes, pedals = _reconstruct(events, tail_ms)
    groups = _attack_groups(notes, chord_threshold_ms)
    attacks = _attacks(groups)
    edited, edits, timing = _edit(events, notes, groups, attacks, controls or {}, chord_threshold_ms, selection, positions)
    if edited is not None:
        events = edited
        notes, pedals = _reconstruct(events, tail_ms)
        groups = _attack_groups(notes, chord_threshold_ms)
        attacks = _attacks(groups)
    _annotate_timing(notes, timing)
    for note in notes:
        note.pop("_on")
        note.pop("_off", None)
    articulation = _articulation_values(groups, attacks)

    end_t = float(events[-1]["t"]) + tail_ms if events else 0.0

    half = max(100.0, float(window_ms) / 2.0)
    step = max(50.0, float(step_ms))
    frames = []

    t = 0.0
    while t <= end_t + step:
        local_ons = _local(notes, t, half, "onset")
        local_attacks = _local(attacks, t, half)
        local_art = _local(articulation, t, half)

        velocity = _mean(n["velocity"] for n in local_ons)
        pitch = _mean(n["pitch"] for n in local_ons)
        density = len(local_ons) / (2.0 * half / 1000.0)
        chord_spread = _mean(a["spread_ms"] for a in local_attacks if a["size"] > 1)

        # Score-free pace proxy based on the median interval between distinct attacks.
        local_times = [a["t"] for a in local_attacks]
        intervals = [b - a for a, b in zip(local_times, local_times[1:]) if b - a >= 80 - TIME_EPSILON_MS]
        median_ioi = _median(intervals)
        pace = 60000.0 / median_ioi if median_ioi else None
        if pace is not None:
            pace = _clamp(pace, 20.0, 360.0)

        art = _median(a["ratio"] for a in local_art)

        frames.append({
            "t": round(t, 3),
            "velocity": None if velocity is None else round(velocity, 3),
            "pace": None if pace is None else round(pace, 3),
            "articulation": None if art is None else round(art, 4),
            "density": round(density, 4),
            "register": None if pitch is None else round(pitch, 3),
            **{key: _pedal_at(changes, t) for key, changes in pedals.items()},
            "chord_spread": None if chord_spread is None else round(chord_spread, 3),
        })
        # Signed first differences per second. Missing measurements break
        # the curve, so a pause never creates an artificial jump from zero.
        for key in ("velocity", "pace", "articulation", "density"):
            value = frames[-1][key]
            previous = frames[-2][key] if len(frames) > 1 else None
            frames[-1][key + "_rate"] = (
                round((value - previous) * 1000 / step, 6)
                if value is not None and previous is not None else None
            )
        t += step

    summary = {
        "duration_ms": end_t,
        "note_count": len(notes),
        "completed_note_count": sum(1 for n in notes if not n.get("open")),
        "mean_velocity": _mean(n["velocity"] for n in notes),
        "median_chord_spread_ms": _median(a["spread_ms"] for a in attacks if a["size"] > 1),
    }

    return json.dumps({
        "frames": frames,
        "notes": notes,
        "attacks": attacks,
        **pedals,
        "summary": summary,
        "edits": edits,
        "edited_events": edited,
        "analysis": {
            "window_ms": window_ms,
            "step_ms": step_ms,
            "chord_threshold_ms": chord_threshold_ms,
            "version": "0.4.0",
        },
    }, separators=(",", ":"))
