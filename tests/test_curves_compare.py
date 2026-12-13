"""Regression tests for time envelopes and aligned two-take analysis."""
import json
import unittest

from analyzer import _gain_at, analyze_events, compare_takes


def note(t, pitch=60, value=80, length=100):
    return [{"t": t, "data": [144, pitch, value]}, {"t": t + length, "data": [128, pitch, 0]}]


def gain_curve(shape="linear", points=None, enabled=True):
    return {"enabled": enabled, "shape": shape, "points": points or [[0, 0], [1, 2]]}


def render(events, controls, selection=None):
    return json.loads(analyze_events(events, controls_json=controls, selection_json=selection))


def compare(a, b):
    return json.loads(compare_takes([{"events": a}, {"events": b}]))


class CurveTests(unittest.TestCase):
    def setUp(self):
        self.events = note(100) + note(350) + note(600) + note(1100)

    def test_gain_uses_time_not_note_number_and_scales_about_axis(self):
        result = render(self.events, {"velocity": {"gain": 1.8, "axis": 64, "curve": gain_curve()}})
        self.assertEqual([n["velocity"] for n in result["notes"]], [64, 72, 80, 96])
        self.assertEqual([n["velocity"] for n in render(self.events, {})["notes"]], [80] * 4)

    def test_disabled_curve_uses_slider_and_flat_one_bypasses_non_neutral_slider(self):
        result = render(self.events, {"velocity": {"gain": .5, "curve": gain_curve(enabled=False)}})
        self.assertEqual([n["velocity"] for n in result["notes"]], [72] * 4)
        control = {"gain": .5, "curve": gain_curve(points=[[0, 1], [1, 1]])}
        self.assertIsNone(render(self.events, {"velocity": control})["edited_events"])

    def test_custom_segment_presets_and_time_reversal(self):
        self.assertAlmostEqual(_gain_at(gain_curve("exponential"), .5), .5)
        self.assertAlmostEqual(_gain_at(gain_curve("logarithmic"), .25), 1)
        for forward, reverse in [("exponential", "reverseExp"), ("logarithmic", "reverseLog")]:
            curve = gain_curve(forward, [[0, .6], [.35, 2], [1, 0]])
            flipped = gain_curve(reverse, [[0, 0], [.65, 2], [1, .6]])
            for t in (0, .1, .35, .9, 1):
                self.assertAlmostEqual(_gain_at(curve, t), _gain_at(flipped, 1 - t))

    def test_selected_note_lengths_and_velocities_follow_original_clock(self):
        result = render(self.events, {
            "velocity": {"curve": gain_curve()},
            "articulation": {"curve": gain_curve(), "axis": 80},
            "pace": {"gain": 0, "axis": 120},
        }, {"firstNote": 1, "endNote": 4})
        self.assertEqual([n["onset"] for n in result["notes"]], [100, 350, 850, 1350])
        self.assertEqual([n["velocity"] for n in result["notes"]], [80, 64, 75, 96])
        for n, duration in zip(result["notes"], [100, 80, 80 + 40 / 3, 120]):
            self.assertAlmostEqual(n["duration"], duration)

    def test_timing_curves_use_unedited_midpoints_and_preserve_chords(self):
        events = note(0) + note(0, 64) + note(400, 67) + note(800, 72)
        pace = render(events, {"pace": {"axis": 120, "curve": gain_curve()}})
        self.assertEqual([n["onset"] for n in pace["notes"]], [0, 0, 450, 800])
        dense = render(events, {"density": {"axis": 2, "curve": gain_curve()}})
        self.assertEqual([a["size"] for a in dense["attacks"]], [2, 1, 1])
        self.assertAlmostEqual(dense["attacks"][1]["t"], 2000 / 3.5)
        self.assertAlmostEqual(dense["attacks"][2]["t"], 2000 / 3.5 + 1000 / 2.75)


class CompareTests(unittest.TestCase):
    def setUp(self):
        self.a = note(100, 60, 41, 140) + note(300, 65, 85, 200) + note(1100, 67, 55, 190)
        self.b = note(500, 60, 64, 290) + note(1700, 65, 85, 50) + note(2500, 67, 40, 3400)

    def test_mean_of_relative_onsets_ignores_initial_silence_releases_and_pedals(self):
        result = compare(self.a, self.b + [{"t": 9000, "data": [176, 64, 0]}])
        self.assertEqual([n["x"] for n in result["notes"]], [0, .4, 1])
        self.assertEqual([n["velocity"] for n in result["notes"]], [[41, 64], [85, 85], [55, 40]])
        self.assertEqual([n["length"] for n in result["notes"]], [[140, 290], [200, 50], [190, 3400]])
        self.assertAlmostEqual(result["notes"][0]["ratio"][0], .7)
        self.assertNotIn("ratio", result["notes"][-1])

    def test_pace_and_density_are_measured_before_warping(self):
        result = compare(self.a, self.b)
        self.assertEqual(result["intervals"][0]["interval"], [200, 1200])
        self.assertEqual(result["intervals"][0]["pace"], [300, 50])
        self.assertEqual(result["intervals"][0]["density"], [5, 1000 / 1200])
        self.assertEqual(result["intervals"][1]["x"], .4)
        reverse = compare(self.b, self.a)
        self.assertEqual(reverse["intervals"][0]["pace"], [50, 300])
        self.assertEqual(reverse["notes"][1]["x"], .4)

    def test_chord_pitch_pairing_survives_reversed_strikes(self):
        a = note(0, 60, 61) + note(20, 64, 89) + note(500, 72)
        b = note(0, 64, 44) + note(10, 60, 76) + note(600, 72)
        result = compare(a, b)
        self.assertEqual([n["velocity"] for n in result["notes"]], [[61, 76], [89, 44], [80, 80]])
        self.assertAlmostEqual(result["intervals"][0]["density"][0], 2000 / 490)
        self.assertAlmostEqual(result["intervals"][0]["density"][1], 2000 / 595)

    def test_mismatches_do_not_shift_the_rest_of_the_take(self):
        for other in [[], self.b[:-2], note(0, 65) + note(500, 60) + note(900, 67)]:
            with self.assertRaises(ValueError):
                compare(self.a, other)

    def test_staggered_chord_boundaries_cannot_hide_reversed_distinct_attacks(self):
        a = note(0, 60) + note(10, 64) + note(400, 67)
        b = note(0, 67) + note(400, 60) + note(410, 64)
        with self.assertRaisesRegex(ValueError, "different orders"):
            compare(a, b)

    def test_incomplete_and_single_strikes(self):
        result = compare(note(10)[:1], note(100))
        self.assertEqual(result["notes"][0]["x"], .5)
        self.assertNotIn("length", result["notes"][0])
        self.assertEqual(result["intervals"], [])
