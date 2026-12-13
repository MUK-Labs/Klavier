"""Score-clock timing, non-destructive playback and synthetic previews."""
import copy
import json
import unittest

from analyzer import analyze_events, prepare_variations


def recording(times, length=85):
    events = []
    for i, t in enumerate(times):
        events.extend([{"t": t, "data": [144, 48 + i, 61 + i]},
                       {"t": t + length, "data": [128, 48 + i, 0]}])
    return sorted(events, key=lambda e: e["t"])


def score(quarters):
    return [None if q is None else [q, int(q // 4)] for q in quarters]


def render(times, quarters, gain, selection=None, reference="span", others=None, curve=None):
    control = {"gain": gain, "reference": reference, "curve": curve}
    return json.loads(analyze_events(recording(times), controls_json={**(others or {}), "microtiming": control},
                                     selection_json=selection, positions_json=score(quarters)))


def onsets(result):
    return [n["onset"] for n in result["notes"]]


class MicrotimingTests(unittest.TestCase):
    def test_subdivisions_and_rests_use_written_quarters_with_leading_silence(self):
        times = [120, 630, 865, 1112, 2120]
        quarters = [7, 8, 8.5, 9, 11]
        result = render(times, quarters, 0)
        self.assertEqual(onsets(result), [120, 620, 870, 1120, 2120])
        self.assertEqual([n["base_deviation_ms"] for n in result["notes"]], [0, 10, -5, -8, 0])
        self.assertEqual([n["deviation_ms"] for n in result["notes"]], [0] * 5)
        self.assertEqual(onsets(render(times, quarters, 5)), [120, 670, 845, 1080, 2120])
        original = render(times, quarters, 1)
        self.assertIsNone(original["edited_events"])
        self.assertEqual(onsets(original), times)
        self.assertEqual([n["deviation_ms"] for n in original["notes"]], [0, 10, -5, -8, 0])

    def test_four_notes_per_beat_at_120_bpm(self):
        quarters = [i / 4 for i in range(15)]
        expected = [i * 125 for i in range(15)]
        deviations = [0, 4, -7, 2, 6, 8, -9, 10, -7, 1, 3, 5, -2, 9, 0]
        times = [a + b for a, b in zip(expected, deviations)]
        for gain in [0, .5, 1, 2, 5]:
            result = render(times, quarters, gain)
            self.assertEqual(onsets(result), [a + gain * b for a, b in zip(expected, deviations)])
            self.assertEqual(result["summary"]["duration_ms"], 1750 + 85)
            self.assertEqual(result["edits"]["limited"]["microtiming"], 0)

    def test_bar_anchors_keep_the_local_tempo_even_at_extreme_gains(self):
        times = [0, 520, 1990, 2000, 2910, 5200]
        q = [0, 1, 3, 4, 5, 8]
        flat = render(times, q, 0, reference="bars")
        self.assertEqual(onsets(flat), [0, 500, 1500, 2000, 2800, 5200])
        wide = render(times, q, 5, reference="bars")
        self.assertEqual(onsets(wide), [0, 600, 1999, 2000, 3350, 5200])
        self.assertEqual(wide["edits"]["limited"]["microtiming"], 1)

    def test_chord_unmatched_strike_and_missing_score_position(self):
        times = [100, 580, 600, 615, 800, 1630, 2100]
        q = [0, 1, 1, 1, None, 3, 4]
        result = render(times, q, 0)
        self.assertEqual(onsets(result), [100, 600, 600, 600, 800, 1600, 2100])
        self.assertNotIn("deviation_ms", result["notes"][4])
        self.assertEqual([n["pitch"] for n in result["notes"]], list(range(48, 55)))
        self.assertEqual(onsets(render(times, q, 5)), [100, 500, 600, 675, 800, 1750, 2100])

    def test_selection_has_its_own_tempo_and_protects_other_notes(self):
        times = [40, 510, 990, 1340, 1710, 2600]
        result = render(times, [0, 1, 2, 3, 4, 5], 0, {"firstNote": 1, "endNote": 5})
        self.assertEqual(onsets(result), [40, 510, 910, 1310, 1710, 2600])
        self.assertEqual(result["notes"][2]["expected_ms"], 910)
        self.assertEqual([n["duration"] for n in result["notes"]], [85] * 6)

    def test_clipping_preserves_anchors_and_strike_order_at_an_extra_note(self):
        times = [0, 250, 500, 600, 790, 1000]
        result = render(times, [0, 1, None, 2, 3, 4], 5)
        self.assertEqual(onsets(result), [0, 250, 500, 949, 950, 1000])
        self.assertEqual(result["edits"]["limited"]["microtiming"], 1)
        opposite = render([0, 450, 460, 900], [0, 1, 2, 3], 5)
        first, second = onsets(opposite)[1:3]
        self.assertTrue(450 <= first < second <= 460)
        self.assertEqual(opposite["edits"]["limited"]["microtiming"], 2)

    def test_score_free_single_chord_empty_and_short_selections_are_inert(self):
        events = recording([0, 20, 40])
        for positions in [None, [], score([None, 1, None]), score([0, 0, 0])]:
            result = json.loads(analyze_events(events, controls_json={"microtiming": {"gain": 0}},
                                               positions_json=positions))
            self.assertIsNone(result["edited_events"])
            self.assertFalse(any("deviation_ms" in n for n in result["notes"]))
        for selection in [{"firstNote": 1, "endNote": 1}, {"firstNote": 1, "endNote": 3}]:
            result = render([0, 510, 1000], [0, 1, 2], 0, selection)
            self.assertIsNone(result["edited_events"])
            self.assertFalse(result["edits"]["timing"]["adjustable"])

    def test_pedal_follows_strikes_while_durations_and_raw_events_are_preserved(self):
        events = recording([100, 610, 1100], 350)
        events.append({"t": 355, "data": [176, 64, 127]})
        original = copy.deepcopy(events)
        result = json.loads(analyze_events(events, controls_json={"microtiming": {"gain": 0}},
                                           positions_json=score([0, 1, 2])))
        self.assertEqual(events, original)
        self.assertEqual(result["pedal"], [{"t": 350, "value": 127}])
        self.assertEqual([n["duration"] for n in result["notes"]], [350] * 3)
        self.assertEqual([n["velocity"] for n in result["notes"]], [61, 62, 63])

    def test_grid_matches_timeline_with_pace_first_and_mixed_subdivisions(self):
        times = [0, 480, 740, 1000]
        positions = score([0, 1, 1.5, 2])
        renderer = prepare_variations(json.dumps(recording(times)), "null", 0, 70, json.dumps(positions))
        for gain in [1, 0, 5, 1]:
            controls = {"microtiming": {"gain": gain}, "pace": {"gain": .8, "axis": 120}}
            grid = json.loads(renderer(json.dumps(controls), True))
            timeline = json.loads(analyze_events(recording(times), controls_json=controls, positions_json=positions))
            self.assertEqual(grid["edited_events"], timeline["edited_events"])
            self.assertEqual(grid["series"]["microtiming"], [n["deviation_ms"] for n in timeline["notes"]])
            self.assertEqual(onsets(timeline)[-1], 1100)
            if gain == 0:
                self.assertEqual(onsets(timeline), [0, 550, 825, 1100])

    def test_microtiming_gain_curve_uses_original_time(self):
        result = render([0, 220, 520, 1000], [0, .25, .5, 1], 1,
                        curve={"enabled": True, "shape": "linear", "points": [[0, 0], [1, 5]]})
        self.assertEqual(onsets(result), [0, 217, 552, 1000])
