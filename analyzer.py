"""Expressive Performance Lab — browser-side MIDI feature extraction.

This module is executed by Pyodide in a Web Worker. It intentionally uses only
Python's standard library so the app stays lightweight on GitHub Pages.
"""

from __future__ import annotations

import json
import statistics
from bisect import bisect_left, bisect_right
from collections import defaultdict, deque


def _median(values):
    values = list(values)
    return statistics.median(values) if values else None


def _mean(values):
    values = list(values)
    return sum(values) / len(values) if values else None


def _clamp(value, lo, hi):
    return max(lo, min(hi, value))


def _reconstruct(events):
    """Pair notes in strike order, keeping indices for editing a MIDI copy."""
    active = defaultdict(deque)
    notes = []
    pedals = []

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

        # Sustain pedal CC64
        elif kind == 0xB0 and d1 == 64:
            pedals.append({"t": t, "value": d2})

    # Close currently held notes at the final timestamp so live analysis can use them.
    end_t = float(events[-1]["t"]) if events else 0
    for stack in active.values():
        for note in stack:
            note.update(offset=end_t, duration=end_t - note["onset"], open=True)
    return notes, pedals


def _attack_groups(notes, threshold_ms=70.0):
    """Group near-simultaneous note-ons into attacks/chords."""
    groups = []
    for note in notes:
        if not groups or note["onset"] - groups[-1][0]["onset"] > threshold_ms:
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


def _edit(events, notes, groups, controls, threshold):
    """Scale deviations on a fresh copy. The recording remains the source of every edit."""
    attacks = _attacks(groups)
    defaults = {
        "velocity": 64,
        "pace": 64,
        "articulation": notes[0]["duration"] if notes and not notes[0].get("open") else None,
        "density": attacks[0]["density"] if len(attacks) > 1 else None,
    }
    axes = {k: controls.get(k, {}).get("axis") or default for k, default in defaults.items()}
    gains = {k: controls.get(k, {}).get("gain", 1) for k in defaults}
    limits = {k: 0 for k in defaults}
    info = {"axes": axes, "limited": limits}
    if not notes or all(gain == 1 for gain in gains.values()):
        return None, info

    def scale(key, value):
        axis = axes[key]
        if gains[key] == 1 or axis is None:
            return value
        if key == "pace":
            axis = 60000 / axis
        return axis + gains[key] * (value - axis)

    def limit(key, value, lower, upper):
        bounded = _clamp(value, lower, upper)
        if bounded != value:
            limits[key] += 1
        return bounded

    # Each chord moves as a unit. Interpolate controllers only in the gaps
    # between chords so the original attack spreads and pedal alignment survive.
    times, shifts = [], []
    shift = 0
    for i, (group, attack) in enumerate(zip(groups, attacks)):
        for note in group:
            times.append(note["onset"])
            shifts.append(shift)
        if "ioi_ms" not in attack:
            break
        ioi = attack["ioi_ms"]
        gap = groups[i + 1][0]["onset"] - group[0]["onset"]
        # Keep distinct attacks separate, even when expanding fast deviations.
        minimum = min(ioi, max(80, ioi - gap + threshold + 1))
        interval = limit("pace", scale("pace", ioi), minimum, float("inf"))
        if gains["density"] != 1:
            count_ms = 1000 * attack["size"]
            rate = scale("density", count_ms / interval)
            # A zero/negative rate would imply an infinite or reversed interval.
            rate = limit("density", rate, count_ms / max(10000, interval), count_ms / minimum)
            interval = count_ms / rate
        shift += interval - ioi

    def retime(t):
        i = bisect_right(times, t)
        if i == 0:
            return t
        if i == len(times):
            return t + shifts[-1]
        fraction = (t - times[i-1]) / (times[i] - times[i-1])
        return t + shifts[i-1] + fraction * (shifts[i] - shifts[i-1])

    edited = [{**event, "t": retime(event["t"])} for event in events]
    last_off = {}
    for note in notes:
        on = edited[note["_on"]]
        velocity = limit("velocity", scale("velocity", note["velocity"]), 1, 127)
        on["data"] = [*on["data"][:2], int(velocity + 0.5)]
        if note.get("open"):
            continue
        duration = scale("articulation", note["duration"])
        key = (note["channel"], note["pitch"])
        # Keep releases FIFO for overlapping strikes of the same key.
        earliest = max(on["t"] + min(1, note["duration"]), last_off.get(key, 0))
        off = edited[note["_off"]]
        if on["t"] == note["onset"] and duration == note["duration"]:
            end = note["offset"]
        else:
            end = on["t"] + duration
        off["t"] = last_off[key] = limit("articulation", end, earliest, float("inf"))
    return sorted(edited, key=lambda event: event["t"]), info


def _articulation_values(notes, attack_times, threshold):
    """Score-free articulation proxy: duration / time to next distinct attack.

    1.0 approximates connection to the next attack, <1 indicates a gap,
    >1 indicates overlap. This is intentionally labelled a proxy in the UI.
    """
    values = []
    if len(attack_times) < 2:
        return values
    for note in notes:
        i = bisect_right(attack_times, note["onset"] + threshold)
        if i >= len(attack_times):
            continue
        next_t = attack_times[i]
        io_ms = next_t - note["onset"]
        if io_ms <= 20:
            continue
        ratio = note["duration"] / io_ms
        note["articulation"] = _clamp(ratio, 0.0, 2.0)
        values.append({"t": note["onset"], "ratio": note["articulation"]})
    return values


def _local(values, t, half_window, key="t"):
    time = lambda item: item[key]
    lo = bisect_left(values, t - half_window, key=time)
    hi = bisect_right(values, t + half_window, key=time)
    return values[lo:hi]


def analyze_events(events_json, window_ms=1800, step_ms=200, chord_threshold_ms=70, controls_json=None):
    """Return JSON with reconstructed notes and time-varying expressive features."""
    events = json.loads(events_json) if isinstance(events_json, str) else events_json
    events = sorted(events, key=lambda e: e["t"])
    controls = json.loads(controls_json) if isinstance(controls_json, str) else controls_json
    notes, pedals = _reconstruct(events)
    groups = _attack_groups(notes, chord_threshold_ms)
    edited, edits = _edit(events, notes, groups, controls or {}, chord_threshold_ms)
    if edited is not None:
        events = edited
        notes, pedals = _reconstruct(events)
        groups = _attack_groups(notes, chord_threshold_ms)
    for note in notes:
        note.pop("_on")
        note.pop("_off", None)
    attacks = _attacks(groups)
    attack_times = [a["t"] for a in attacks]
    articulation = _articulation_values(notes, attack_times, chord_threshold_ms)
    pedal_times = [p["t"] for p in pedals]

    if events:
        end_t = max(float(e.get("t", 0.0)) for e in events)
    else:
        end_t = 0.0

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
        intervals = [b - a for a, b in zip(local_times, local_times[1:]) if b - a >= 80]
        median_ioi = _median(intervals)
        pace = 60000.0 / median_ioi if median_ioi else None
        if pace is not None:
            pace = _clamp(pace, 20.0, 360.0)

        art = _median(a["ratio"] for a in local_art)
        pedal_index = bisect_right(pedal_times, t)
        pedal = pedals[pedal_index - 1]["value"] if pedal_index else 0

        frames.append({
            "t": round(t, 3),
            "velocity": None if velocity is None else round(velocity, 3),
            "pace": None if pace is None else round(pace, 3),
            "articulation": None if art is None else round(art, 4),
            "density": round(density, 4),
            "register": None if pitch is None else round(pitch, 3),
            "pedal": pedal,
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
        "pedal": pedals,
        "summary": summary,
        "edits": edits,
        "edited_events": edited,
        "analysis": {
            "window_ms": window_ms,
            "step_ms": step_ms,
            "chord_threshold_ms": chord_threshold_ms,
            "version": "0.2.0",
        },
    }, separators=(",", ":"))
