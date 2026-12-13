"""Run from the project root with python3 -B -m unittest discover -s tests."""
from copy import deepcopy
import json
import unittest

from analyzer import analyze_events


def note(t, pitch, velocity, duration, channel=0):
    return [{"t": t, "data": [0x90 | channel, pitch, velocity]},
            {"t": t + duration, "data": [0x80 | channel, pitch, 45]}]


def analyze(events, **controls):
    return json.loads(analyze_events(json.dumps(events), controls_json=json.dumps(controls)))


class VariationTests(unittest.TestCase):
    def setUp(self):
        self.events = (note(20, 60, 32, 500) + note(957.5, 65, 64, 250)
                       + note(1657.5, 67, 82, 600) + note(2757.5, 60, 120, 375))

    def test_identity_and_non_destructive_edits(self):
        original = deepcopy(self.events)
        neutral = analyze(self.events, pace={"gain": 1, "axis": 112})
        self.assertIsNone(neutral["edited_events"])
        self.assertEqual(neutral["notes"], analyze(self.events)["notes"])
        analyze_events(self.events, controls_json={"velocity": {"gain": 2}, "pace": {"gain": 0}})
        self.assertEqual(original, self.events)

    def test_velocity_pivot_rounding_and_limits(self):
        result = analyze(self.events, velocity={"gain": 2})
        self.assertEqual([n["velocity"] for n in result["notes"]], [1, 64, 100, 127])
        self.assertEqual(result["edits"]["limited"]["velocity"], 2)
        result = analyze(self.events, velocity={"gain": 0.5, "axis": 81})
        self.assertEqual([n["velocity"] for n in result["notes"]], [57, 73, 82, 101])
        self.assertEqual(result["edited_events"][1]["data"], [0x80, 60, 45])

    def test_pace_is_linear_in_intervals(self):
        result = analyze(self.events, pace={"gain": 2})
        self.assertEqual([a["ioi_ms"] for a in result["attacks"][:-1]], [937.5, 462.5, 1262.5])
        self.assertEqual([n["duration"] for n in result["notes"]], [500, 250, 600, 375])
        flat = analyze(self.events, pace={"gain": 0, "axis": 120})
        self.assertEqual([n["onset"] for n in flat["notes"]], [20, 520, 1020, 1520])

    def test_length_axis_is_first_strike_not_first_release(self):
        events = note(0, 60, 90, 600) + note(0, 64, 64, 100) + note(400, 67, 64, 700)
        result = analyze(events, articulation={"gain": 2})
        self.assertEqual([n["duration"] for n in result["notes"]], [600, 1, 800])
        flat = analyze(events, articulation={"axis": 220, "gain": 0})
        self.assertEqual([n["duration"] for n in flat["notes"]], [220] * 3)

    def test_density_changes_spacing_without_splitting_chords(self):
        events = (note(0, 60, 80, 400) + note(40, 64, 75, 390)
                  + note(520, 67, 88, 350) + note(1020, 71, 72, 200))
        flat = analyze(events, density={"gain": 0})
        self.assertEqual(flat["edits"]["axes"]["density"], 4)
        self.assertEqual([n["onset"] for n in flat["notes"]], [0, 40, 520, 770])
        self.assertEqual([a["size"] for a in flat["attacks"]], [2, 1, 1])
        half = analyze(events, density={"gain": 0.5})
        self.assertAlmostEqual(half["attacks"][1]["density"], 3)
        both = analyze(events, pace={"gain": 0, "axis": 60}, density={"gain": 0.5})
        self.assertAlmostEqual(both["attacks"][0]["density"], 3)
        self.assertAlmostEqual(both["attacks"][1]["density"], 2.5)

    def test_timing_limits_and_cc_interpolation(self):
        events = note(0, 60, 88, 100) + note(100, 64, 88, 120) + note(900, 67, 88, 120)
        events.append({"t": 50, "data": [0xB0, 64, 127]})
        fast = analyze(events, pace={"gain": 2})
        self.assertEqual(len(fast["attacks"]), 3)
        self.assertEqual(fast["pedal"], [{"t": 40, "value": 127}])
        slow = analyze(events, density={"gain": 2})
        self.assertEqual(slow["attacks"][1]["ioi_ms"], 10000)
        self.assertEqual(slow["edits"]["limited"]["density"], 1)

    def test_chord_at_grouping_boundary_survives_fractional_retiming(self):
        events = note(0, 60, 60, 310)
        for i in range(1, 21):
            events += note(i * 500, 60, 70, 200) + note(i * 500 + 70, 64, 80, 175)
        result = analyze(events, pace={"gain": 0.4, "axis": 87})
        self.assertEqual([a["size"] for a in result["attacks"]], [1] + [2] * 20)
        for attack in result["attacks"][1:]:
            self.assertAlmostEqual(attack["spread_ms"], 70)

    def test_variability_is_signed_per_second_and_never_bridges_gaps(self):
        events = self.events + note(7000, 67, 90, 100)
        frames = analyze(events)["frames"]
        self.assertTrue(any(f["velocity_rate"] for f in frames))
        for key in ("velocity", "pace", "articulation", "density"):
            self.assertIsNone(frames[0][key + "_rate"])
            for left, right in zip(frames, frames[1:]):
                rate = right[key + "_rate"]
                if left[key] is None or right[key] is None:
                    self.assertIsNone(rate)
                else:
                    self.assertAlmostEqual(rate, (right[key] - left[key]) / 0.2)

    def test_held_keys_and_note_off_via_zero_velocity(self):
        events = [{"t": 10, "data": [0x92, 63, 55]}, {"t": 20, "data": [0x91, 63, 72]},
                  {"t": 150, "data": [0x91, 63, 0]}]
        result = analyze(events, velocity={"gain": 0}, articulation={"gain": 0}, density={"gain": 0})
        self.assertIsNone(result["edits"]["axes"]["density"])
        self.assertIsNone(result["edits"]["axes"]["articulation"])
        self.assertTrue(result["notes"][0]["open"])
        self.assertEqual(result["notes"][1]["duration"], 130)
        self.assertEqual(result["edited_events"][-1]["data"], [0x91, 63, 0])
        self.assertEqual(analyze([])["notes"], [])


if __name__ == "__main__":
    unittest.main()
