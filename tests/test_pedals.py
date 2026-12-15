import json
import unittest

from analyzer import analyze_events, analyze_score_take, compare_takes


def cc(t, number, value, channel=0):
    return {"t": t, "data": [176 + channel, number, value]}


def phrase(start, gap):
    return [event for i in range(3) for event in (
        {"t": start + gap * i, "data": [144, 60 + i, 80]},
        {"t": start + gap * i + 25, "data": [128, 60 + i, 0]},
    )]


class PedalTests(unittest.TestCase):
    def test_exact_pedal_tracks_survive_smoothing_and_keep_missing_distinct(self):
        events = phrase(0, 400) + [cc(85, 64, 21), cc(90, 64, 114), cc(99, 64, 0), cc(120, 67, 45)]
        result = json.loads(analyze_events(events, window_ms=5000))
        self.assertEqual([p["value"] for p in result["pedal"]], [21, 114, 0])
        self.assertEqual(result["soft_pedal"], [{"t": 120, "value": 45}])
        self.assertEqual(result["sostenuto"], [])
        self.assertIsNone(result["frames"][1]["sostenuto"])
        self.assertEqual(result["frames"][1]["pedal"], 0)
        self.assertEqual(result["frames"][1]["soft_pedal"], 45)

    def test_split_channels_and_controller_reset(self):
        events = [cc(0, 66, 75), cc(100, 66, 112, 1), cc(200, 66, 0),
                  cc(300, 66, 80), cc(350, 121, 0, 1), cc(400, 121, 0)]
        result = json.loads(analyze_events(events))
        self.assertEqual([p["value"] for p in result["sostenuto"]], [75, 112, 112, 112, 80, 0])
        self.assertEqual(result["pedal"], [])

    def test_pair_and_score_take_use_each_actual_strike_on_its_own_clock(self):
        a = phrase(0, 500) + [cc(490, 64, 107), cc(500, 64, 92), cc(504, 64, 0), cc(100, 67, 102)]
        b = phrase(200, 820) + [cc(1019, 64, 43), cc(1021, 64, 0)]
        pair = json.loads(compare_takes([{"events": a}, {"events": b}]))
        self.assertEqual([p["pedal"] for p in pair["notes"]], [[0, 0], [92, 43], [0, 0]])
        self.assertNotIn("soft_pedal", pair["notes"][1])
        matches = [[2, 0, 0], [4, 1, 1], [6, 2, 2]]
        for events, expected in [(a, 92), (b, 43)]:
            data = json.loads(analyze_score_take(json.dumps(events), json.dumps(matches)))
            point = data["points"][1]
            self.assertEqual(point["score"], 4)
            self.assertEqual(point["pedal"], expected)
            self.assertEqual(point["soft_pedal"], 102 if events is a else None)
            self.assertIsNone(point["sostenuto"])

    def test_all_pedals_follow_the_same_timing_edit(self):
        events = phrase(0, 400) + [cc(200, n, 91) for n in (64, 66, 67)]
        result = json.loads(analyze_events(events, controls_json={"pace": {"axis": 100, "gain": 0}}))
        for key in ("pedal", "soft_pedal", "sostenuto"):
            self.assertEqual(result[key], [{"t": 300, "value": 91}])
