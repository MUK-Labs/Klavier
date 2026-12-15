"""Local reference score import for the Pyodide worker. All positions are in quarters."""

from bisect import bisect_right
from collections import defaultdict, deque
from io import BytesIO
import json
import math
import struct
import xml.etree.ElementTree as ET
import zipfile


MAX_BYTES = 16 * 1024 * 1024
MAX_BARS = 20000
MAX_NOTES = 100000
SEMITONES = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}


def _xml(data):
    # MusicXML commonly has a public DOCTYPE. Never expand user-defined entities.
    if b"<!ENTITY" in data.replace(b"\0", b"").upper():
        raise ValueError("XML entity declarations are unsupported.")
    root = ET.fromstring(data)
    for elem in root.iter():
        elem.tag = elem.tag.rsplit("}", 1)[-1]
    return root


def _unpack(data):
    with zipfile.ZipFile(BytesIO(data)) as archive:
        def read(name):
            with archive.open(name) as stream:
                contents = stream.read(MAX_BYTES + 1)
            if len(contents) > MAX_BYTES:
                raise ValueError("Uncompressed score exceeds 16 MB.")
            return contents

        entry = _xml(read("META-INF/container.xml")).find("./rootfiles/rootfile")
        if entry is None or not entry.get("full-path"):
            raise ValueError("No MusicXML root file in this archive.")
        return read(entry.get("full-path"))


def _measures(root):
    # Iterate vertically across parts so a pickup or a sparse voice has one shared length.
    if root.tag == "score-partwise":
        parts = [part.findall("measure") for part in root.findall("part")]
        for i in range(max(map(len, parts), default=0)):
            group = [(p, measures[i]) for p, measures in enumerate(parts) if i < len(measures)]
            yield group[0][1].get("number"), group
    elif root.tag == "score-timewise":
        for measure in root.findall("measure"):
            yield measure.get("number"), [(p.get("id"), p) for p in measure.findall("part")]
    else:
        raise ValueError("Expected a MusicXML score-partwise or score-timewise document.")


def _positive(value):
    number = float(value)
    if not math.isfinite(number) or not 0 < number <= 1e9:
        raise ValueError("Invalid MusicXML timing value.")
    return number


def _musicxml(root):
    bars, notes = [], []
    divisions = defaultdict(lambda: 1)
    transposition = defaultdict(int)
    tied = {}
    warnings = []
    if root.find(".//repeat") is not None or root.find(".//ending") is not None:
        warnings.append("Repeats and endings are read once in written order. Use an unfolded score for repeated passages.")
    if root.find(".//grace") is not None:
        warnings.append("Grace notes are omitted. Played ornaments can appear as extra notes.")
    start, unit, length = 0, 1, 4
    for number, group in _measures(root):
        extent = 0
        segments = []
        for part, measure in group:
            cursor = 0
            previous = None
            for el in measure:
                if el.tag == "attributes":
                    if (value := el.findtext("divisions")) is not None:
                        divisions[part] = _positive(value)
                    if (time := el.find("time")) is not None and time.find("beats") is not None:
                        unit = 4 / _positive(time.findtext("beat-type"))
                        length = unit * sum(_positive(n) for n in time.findtext("beats").split("+"))
                    if (tr := el.find("transpose")) is not None:
                        transposition[part] = int(tr.findtext("chromatic", "0")) + 12 * int(tr.findtext("octave-change", "0"))
                if el.tag not in ("note", "backup", "forward") or el.find("grace") is not None:
                    continue
                duration = _positive(el.findtext("duration")) / divisions[part]
                if el.tag == "backup":
                    cursor -= duration
                    if cursor < -1e-6:
                        raise ValueError("A MusicXML voice starts before its measure.")
                    cursor = max(0, cursor)
                    continue
                if el.find("chord") is None:
                    previous = cursor
                    cursor += duration
                elif previous is None:
                    raise ValueError("A MusicXML chord has no starting note.")
                extent = max(extent, previous + duration)
                pitch = el.find("pitch")
                if pitch is None:
                    continue
                step = pitch.findtext("step")
                alter = float(pitch.findtext("alter", "0"))
                if not alter.is_integer():
                    raise ValueError("Microtonal MusicXML pitches cannot be matched to MIDI keys.")
                key = (12 * (int(pitch.findtext("octave")) + 1) + SEMITONES[step]
                       + int(alter) + transposition[part])
                if not 0 <= key <= 127:
                    raise ValueError("A score pitch falls outside the MIDI range.")
                q = start + previous
                voice = el.findtext("voice", "1")
                ties = {t.get("type") for t in el.findall("tie") + el.findall("notations/tied")}
                segments.append((q, part, key, voice, duration, el.findtext("staff", "1"), ties))
        # A backup can put the start of a tie after its continuation in the XML.
        # Follow notation time and prefer the same voice for simultaneous unisons.
        for q, part, key, voice, duration, staff, ties in sorted(segments, key=lambda x: x[0]):
            boundary = (part, key, round(q, 8))
            candidates = tied.get(boundary) if "stop" in ties else None
            held = None
            if candidates:
                held = candidates.pop(voice, None)
                if held is None and len(candidates) == 1:
                    held = candidates.popitem()[1]
                if not candidates:
                    del tied[boundary]
            if held is None:
                held = dict(pitch=key, q=q, duration=duration, bar=len(bars), voice=voice, staff=staff)
                notes.append(held)
            else:
                held["duration"] = q + duration - held["q"]
            if "start" in ties:
                tied.setdefault((part, key, round(q + duration, 8)), {})[voice] = held
        bars.append(dict(number=number or str(len(bars) + 1), q=start, unit=unit))
        start += extent or length
    return "MusicXML", bars, notes, warnings


def _midi(data, performance=False):
    """Keep written positions on the tick grid or reconstruct a performance clock."""
    _, size, kind, count, ppq = struct.unpack_from(">4sIHHH", data)
    if size < 6 or kind not in (0, 1) or not count or (kind == 0 and count != 1):
        raise ValueError("Choose a standard MIDI file of type 0 or 1.")
    if not ppq or ppq & 0x8000:
        raise ValueError("A MIDI score needs ticks per quarter note (PPQ) timing.")
    meters = {0: (4, 1)}
    messages = []
    tempos = {0: 500000}
    final_tick = 0
    notes = []
    pos = 8 + size
    end = len(data)

    def take(n=1):
        nonlocal pos
        pos += n
        if pos > end:
            raise ValueError("Truncated MIDI track.")
        return data[pos - n:pos]

    def variable():
        result = 0
        for _ in range(4):
            byte = take()[0]
            result = (result << 7) | (byte & 127)
            if byte < 128:
                return result
        raise ValueError("Invalid MIDI event length.")

    for track in range(count):
        end = len(data)
        if take(4) != b"MTrk":
            raise ValueError("Missing MIDI track header.")
        length = int.from_bytes(take(4), "big")
        if pos + length > end:
            raise ValueError("Truncated MIDI track.")
        end = pos + length
        held = defaultdict(deque)
        tick, running = 0, None
        while pos < end:
            tick += variable()
            q = tick / ppq
            status = take()[0]
            if status < 128:
                if running is None:
                    raise ValueError("Missing MIDI running status.")
                pos -= 1
                status = running
            running = status if status < 0xf0 else None
            if status == 0xff:
                meta = take()[0]
                value = take(variable())
                if performance and meta == 0x51:
                    if len(value) != 3 or not int.from_bytes(value, "big"):
                        raise ValueError("Invalid MIDI tempo.")
                    tempos[tick] = int.from_bytes(value, "big")
                if not performance and meta == 0x58 and len(value) >= 2:
                    if not value[0] or value[1] > 8:
                        raise ValueError("Invalid MIDI time signature.")
                    meters[q] = (value[0], 4 / (2 ** value[1]))
                if meta == 0x2f:
                    pos = end
                continue
            if status in (0xf0, 0xf7):
                take(variable())
                continue
            if status >= 0xf0:
                raise ValueError("Unsupported MIDI event.")
            cmd, channel = status >> 4, status & 15
            values = take(1 if cmd in (12, 13) else 2)
            if max(values) >= 128:
                raise ValueError("Invalid MIDI data.")
            if performance:
                messages.append((tick, [status, *values]))
                if len(messages) > 500000:
                    raise ValueError("Choose a performance with at most 500,000 events.")
                continue
            if cmd not in (8, 9):
                continue
            key, velocity = values
            active = held[channel, key]
            if cmd == 9 and velocity:
                note = dict(q=q, pitch=key, duration=None, track=track + 1, channel=channel + 1)
                notes.append(note)
                active.append(note)
                if len(notes) > MAX_NOTES:
                    raise ValueError("Choose a shorter MIDI score.")
            elif active:
                note = active.popleft()
                note["duration"] = q - note["q"]
        final_tick = max(final_tick, tick)

    if performance:
        if not messages:
            raise ValueError("No MIDI channel messages in this performance.")
        changes = sorted(tempos)
        # Accumulate in integer tick × microsecond units to avoid drift.
        elapsed = [0]
        for a, b in zip(changes, changes[1:]):
            elapsed.append(elapsed[-1] + (b - a) * tempos[a])

        def milliseconds(tick):
            i = bisect_right(changes, tick) - 1
            start = changes[i]
            return (elapsed[i] + (tick - start) * tempos[start]) / (ppq * 1000)

        messages.sort(key=lambda m: m[0])
        events = [dict(t=milliseconds(tick), data=data) for tick, data in messages]
        return dict(events=events, settings=dict(windowMs=1800, tailMs=milliseconds(final_tick) - events[-1]["t"]))

    bars, changes = [], sorted(meters)
    last = max((n["q"] for n in notes), default=0)
    q = 0
    while q <= last:
        i = bisect_right(changes, q) - 1
        beats, unit = meters[changes[i]]
        bars.append(dict(number=str(len(bars) + 1), q=q, unit=unit))
        if len(bars) > MAX_BARS:
            raise ValueError("Choose a shorter MIDI score.")
        q += beats * unit
        if i + 1 < len(changes):
            q = min(q, changes[i + 1])
    starts = [b["q"] for b in bars]
    for note in notes:
        note["bar"] = bisect_right(starts, note["q"]) - 1
    warnings = ["Some MIDI notes lack a release time."] if any(n["duration"] is None for n in notes) else []
    return "MIDI", bars, notes, warnings


def read_score(data):
    if len(data) > MAX_BYTES:
        raise ValueError("Choose a score smaller than 16 MB.")
    try:
        if data.startswith(b"MThd"):
            kind, bars, notes, warnings = _midi(data)
        else:
            if data.startswith(b"PK"):
                data = _unpack(data)
            kind, bars, notes, warnings = _musicxml(_xml(data))
    except (ET.ParseError, struct.error, zipfile.BadZipFile, TypeError, LookupError,
            RuntimeError, OverflowError) as error:
        raise ValueError("Cannot read this score. Check the MusicXML or MIDI file.") from error
    if not notes:
        raise ValueError("No pitched notes found in this score.")
    if len(notes) > MAX_NOTES or len(bars) > MAX_BARS:
        raise ValueError("Choose a shorter score.")
    for note in notes:
        bar = bars[note["bar"]]
        note["beat"] = round(1 + (note["q"] - bar["q"]) / bar["unit"], 6)
        note["q"] = round(note["q"], 8)
        if note["duration"] is not None:
            note["duration"] = round(note["duration"], 8)
    notes.sort(key=lambda n: (n["q"], n["pitch"]))
    return dict(format=kind, bars=bars, notes=notes, warnings=warnings)


def import_score(buffer):
    return json.dumps(read_score(bytes(buffer.to_py())), separators=(",", ":"), allow_nan=False)


def import_performance(buffer):
    data = bytes(buffer.to_py())
    if not data.startswith(b"MThd") or len(data) < 14:
        raise ValueError("Choose a standard MIDI file of type 0 or 1.")
    return json.dumps(_midi(data, performance=True), separators=(",", ":"), allow_nan=False)
