"""Run from the project root with python3 -B -m unittest discover -s tests."""
from copy import deepcopy
import json
import unittest

from analyzer import analyze_events, prepare_variations


def note(t, pitch, velocity, duration, channel=0):
    return [{"t": t, "data": [0x90 | channel, pitch, velocity]},
            {"t": t + duration, "data": [0x80 | channel, pitch, 45]}]


def analyze(events, selection=None, **controls):
    return json.loads(analyze_events(json.dumps(events), controls_json=json.dumps(controls),
                                     selection_json=json.dumps(selection)))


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


class SectionTests(unittest.TestCase):
    def setUp(self):
        self.events = (note(0, 60, 31, 710) + note(500, 62, 42, 250)
                       + note(900, 64, 53, 300) + note(1500, 65, 77, 220)
                       + note(2000, 67, 87, 510))
        self.section = {"firstNote": 1, "endNote": 4}

    def test_strikes_include_start_exclude_end_and_use_local_defaults(self):
        result = analyze(self.events, self.section, velocity={"gain": 0}, articulation={"gain": 0})
        self.assertEqual(result["edits"]["selected_notes"], 3)
        self.assertEqual(result["edits"]["axes"]["articulation"], 250)
        self.assertEqual(result["edits"]["axes"]["density"], 2.5)
        self.assertEqual([n["velocity"] for n in result["notes"]], [31, 64, 64, 64, 87])
        self.assertEqual([n["duration"] for n in result["notes"]], [710, 250, 250, 250, 510])

    def test_pace_and_density_redistribute_attacks_and_interpolate_pedal_times(self):
        events = self.events + [{"t": t, "data": [0xb0, 64, 127]} for t in (200, 700, 2100)]
        for controls in ({"pace": {"gain": 0, "axis": 120}}, {"density": {"gain": 0, "axis": 2}}):
            with self.subTest(controls=controls):
                result = analyze(events, self.section, **controls)
                self.assertEqual([n["onset"] for n in result["notes"]], [0, 500, 1000, 1500, 2000])
                self.assertEqual([n["duration"] for n in result["notes"]], [710, 250, 300, 220, 510])
                self.assertEqual([p["t"] for p in result["pedal"]], [200, 750, 2100])
                self.assertEqual(result["summary"]["duration_ms"], 2510)

    def test_expansion_moves_following_material_without_changing_its_spacing(self):
        events = self.events + [{"t": 2100, "data": [0xb0, 64, 0]}]
        result = analyze(events, self.section, pace={"gain": 0, "axis": 20})
        self.assertEqual([n["onset"] for n in result["notes"]], [0, 500, 3500, 6500, 7000])
        self.assertEqual(result["notes"][-2]["duration"], 220)
        self.assertEqual(result["notes"][-1]["duration"], 510)
        self.assertEqual(result["summary"]["duration_ms"], 7510)
        self.assertEqual(result["pedal"], [{"t": 7100, "value": 0}])
        self.assertEqual(result["edits"]["selected_notes"], 3)
        self.assertEqual(len(result["attacks"]), 5)

    def test_compression_preserves_chords_and_applies_to_the_selected_releases(self):
        events = (note(480, 60, 42, 150) + note(510, 64, 56, 150)
                  + note(900, 62, 72, 200) + note(1300, 65, 59, 820)
                  + note(1980, 69, 73, 300) + note(2020, 72, 48, 320))
        result = analyze(events, {"firstNote": 1, "endNote": 5}, pace={"gain": 0, "axis": 200},
                         articulation={"axis": 100, "gain": 0})
        self.assertEqual([n["onset"] for n in result["notes"]], [480, 510, 900, 1200, 1880, 1920])
        self.assertEqual([n["offset"] for n in result["notes"]], [630, 610, 1000, 1300, 1980, 2240])
        self.assertEqual([a["size"] for a in result["attacks"]], [2, 1, 1, 2])

    def test_empty_section_and_note_crossing_both_edges(self):
        result = analyze(self.events, {"startMs": 100, "endMs": 400}, velocity={"gain": 2})
        self.assertIsNone(result["edited_events"])
        self.assertEqual(result["edits"]["selected_notes"], 0)
        self.assertEqual(result["notes"], analyze(self.events)["notes"])

    def test_editing_the_final_release_updates_the_timeline_extent(self):
        result = analyze(self.events, {"startMs": 1900, "endMs": 2510},
                         articulation={"gain": 0, "axis": 150})
        self.assertEqual(result["notes"][-1]["offset"], 2150)
        self.assertEqual(result["summary"]["duration_ms"], 2150)
        self.assertEqual(result["notes"][:-1], analyze(self.events)["notes"][:-1])

    def test_record_stop_sets_loop_length_and_closes_held_notes(self):
        events = [{"t": 0, "data": [144, 60, 75]}]
        result = json.loads(analyze_events(events, tail_ms=825))
        self.assertEqual(result["notes"][0]["duration"], 825)
        self.assertEqual(result["summary"]["duration_ms"], 825)


class SyntheticVariationTests(unittest.TestCase):
    def setUp(self):
        self.events = sorted(
            note(0, 60, 42, 100) + note(300, 64, 77, 220) + note(320, 67, 55, 190)
            + note(700, 71, 99, 290) + note(1420, 64, 74, 120) + note(1900, 60, 33, 180)
            + [{"t": 380, "data": [176, 64, 127]}, {"t": 1660, "data": [176, 64, 0]}],
            key=lambda event: event["t"])
        self.selection = {"firstNote": 1, "endNote": 5}
        self.render = prepare_variations(json.dumps(self.events), json.dumps(self.selection), 85, 70)

    def test_grid_and_timeline_have_identical_midi_and_selection_anchors(self):
        for controls in [
                {"velocity": {"gain": 1.75, "axis": 76}, "articulation": {"gain": 0}},
                {"density": {"gain": 0.8}, "pace": {"gain": 0.3, "axis": 120}},
                {"velocity": {"gain": 0}, "pace": {"gain": 2}},
                {"density": {"gain": 2}, "articulation": {"gain": 2}}]:
            with self.subTest(controls=controls):
                result = json.loads(self.render(json.dumps(controls), True))
                timeline = json.loads(analyze_events(self.events, controls_json=controls,
                                                     selection_json=self.selection, tail_ms=85))
                self.assertEqual(result["edited_events"], timeline["edited_events"])
                self.assertEqual(result["summary"]["duration_ms"], timeline["summary"]["duration_ms"])
                self.assertEqual([n["onset"] for n in result["notes"]], [n["onset"] for n in timeline["notes"]])
                self.assertEqual(set(result["series"]), set(controls))

    def test_original_after_edits_and_miniature_values(self):
        self.render('{"velocity":{"gain":0},"density":{"gain":0}}', True)
        original = json.loads(self.render('{"velocity":{"gain":1},"pace":{"gain":1}}', True))
        self.assertIsNone(original["edited_events"])
        self.assertEqual(original["series"]["velocity"], [77, 55, 99, 74])
        self.assertEqual(original["series"]["pace"], [390, 720])
        self.assertEqual(original["summary"]["duration_ms"], 2165)
        preview = json.loads(self.render('{"articulation":{"gain":0},"density":{"gain":1}}', False))
        self.assertNotIn("edited_events", preview)
        self.assertEqual(preview["series"]["articulation"], [220] * 4)
        self.assertEqual(preview["series"]["density"], [2000 / 390, 1000 / 720])

    def test_long_previews_are_bounded_and_partial_chords_have_no_timing_interval(self):
        events = [event for i in range(500) for event in note(i * 500, 60, 64, 350)]
        render = prepare_variations(json.dumps(events), "null", 0, 70)
        result = json.loads(render('{"pace":{"gain":1},"velocity":{"gain":1}}', False))
        self.assertEqual(result["series"], {"pace": [500] * 48, "velocity": [64] * 48})
        render = prepare_variations(json.dumps(self.events), '{"firstNote":2,"endNote":4}', 0, 70)
        self.assertEqual(json.loads(render('{"pace":{"gain":0}}', False))["series"]["pace"], [])


if __name__ == "__main__":
    unittest.main()
