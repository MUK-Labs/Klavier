"""Reference scores, including multiple voices and common MIDI encodings."""

from io import BytesIO
from pathlib import Path
import struct
import unittest
import zipfile

from score import _midi, read_score


def midi(*tracks, ppq=96):
    header = struct.pack(">4sIHHH", b"MThd", 6, int(len(tracks) > 1), len(tracks), ppq)
    return header + b"".join(struct.pack(">4sI", b"MTrk", len(t)) + t for t in tracks)


def archive(root):
    data = BytesIO()
    with zipfile.ZipFile(data, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("META-INF/container.xml", """<container xmlns="urn:example">
           <rootfiles><rootfile full-path="scores/piano.xml"/></rootfiles></container>""")
        z.writestr("scores/piano.xml", root)
        z.writestr("unrelated.xml", "<unrelated/>")
    return data.getvalue()


class ScoreTests(unittest.TestCase):
    def test_compressed_musicxml_matches_plain_demo(self):
        data = (Path(__file__).resolve().parents[1] / "demo.musicxml").read_bytes()
        score = read_score(archive(data))
        self.assertEqual(score, read_score(data))
        self.assertEqual(score["format"], "MusicXML")
        self.assertEqual([n["pitch"] for n in score["notes"]], [60, 62, 64, 65, 67, 69, 67, 65, 64, 62, 60])
        self.assertEqual([b["q"] for b in score["bars"]], [0, 4, 8])
        self.assertEqual(score["notes"][-1]["duration"], 2)

    def test_pickup_voices_chord_tie_rests_and_divisions(self):
        score = read_score(b"""<?xml version="1.0"?>
          <!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "partwise.dtd">
          <score-partwise xmlns="urn:musicxml"><part id="P1">
          <measure number="0" implicit="yes">
            <attributes><divisions>4</divisions><time><beats>6</beats><beat-type>8</beat-type></time></attributes>
            <note><pitch><step>C</step><alter>1</alter><octave>4</octave></pitch>
              <duration>2</duration><tie type="start"/></note>
            <note><chord/><pitch><step>E</step><octave>4</octave></pitch><duration>2</duration></note>
          </measure>
          <measure number="1">
            <attributes><divisions>2</divisions></attributes>
            <note><pitch><step>C</step><alter>1</alter><octave>4</octave></pitch>
              <duration>3</duration><tie type="stop"/></note>
            <note><rest/><duration>3</duration></note>
            <backup><duration>6</duration></backup>
            <forward><duration>2</duration></forward>
            <note><grace/><pitch><step>G</step><octave>2</octave></pitch></note>
            <note><pitch><step>B</step><alter>-1</alter><octave>2</octave></pitch>
              <voice>2</voice><staff>2</staff><duration>4</duration></note>
            <barline><repeat direction="backward"/></barline>
          </measure>
          <measure number="2"><note><pitch><step>G</step><octave>3</octave></pitch>
            <duration>2</duration></note></measure></part></score-partwise>""")
        self.assertEqual([b["number"] for b in score["bars"]], ["0", "1", "2"])
        self.assertEqual([b["q"] for b in score["bars"]], [0, .5, 3.5])
        self.assertEqual([(n["pitch"], n["q"], n["duration"], n["beat"]) for n in score["notes"]],
                         [(61, 0, 2, 1), (64, 0, .5, 1), (46, 1.5, 2, 3), (55, 3.5, 1, 1)])
        self.assertEqual(len(score["warnings"]), 2)

    def test_timewise_multiple_parts_share_measure_start(self):
        score = read_score(b"""<score-timewise>
          <measure number="1"><part id="A"><note><rest/><duration>4</duration></note></part>
            <part id="B"><attributes><transpose><chromatic>-2</chromatic></transpose></attributes>
              <note><pitch><step>D</step><octave>4</octave></pitch><duration>2</duration></note></part></measure>
          <measure number="2"><part id="B">
            <note><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration></note></part></measure>
          </score-timewise>""")
        self.assertEqual([(n["q"], n["pitch"]) for n in score["notes"]], [(0, 60), (4, 62)])

    def test_ties_can_change_voices_in_either_xml_order(self):
        score = read_score(b"""<score-partwise><part><measure>
          <forward><duration>1</duration></forward>
          <note><pitch><step>G</step><octave>4</octave></pitch><duration>1</duration>
            <voice>1</voice><tie type="stop"/><tie type="start"/></note>
          <backup><duration>2</duration></backup>
          <note><pitch><step>G</step><octave>4</octave></pitch><duration>1</duration>
            <voice>2</voice><tie type="start"/></note>
          </measure><measure>
          <note><pitch><step>G</step><octave>4</octave></pitch><duration>2</duration>
            <voice>2</voice><tie type="stop"/></note>
          </measure></part></score-partwise>""")
        self.assertEqual([(n["q"], n["duration"], n["voice"]) for n in score["notes"]], [(0, 4, "2")])

    def test_midi_voices_running_status_fifo_and_tempo(self):
        track = bytes.fromhex("00 ff5103 0f4240 00 b0 40 7f 00 c0 01 00 90 3c 60 30 3c 48 "
                              "60 3c 00 30 80 3c 00 00 f0 02 01 f7 00 ff2f00")
        score = read_score(midi(track))
        self.assertEqual(score["format"], "MIDI")
        self.assertEqual([(n["q"], n["duration"]) for n in score["notes"]], [(0, 1.5), (.5, 1.5)])

    def test_midi_type_one_merges_tracks_and_applies_meter_changes(self):
        meter = bytes.fromhex("00 ff5804 03021808 8220 ff5804 06031808 00 ff2f00")
        treble = bytes.fromhex("00 90 48 60 8220 80 48 00 30 90 45 50 30 80 45 00 00 ff2f00")
        bass = bytes.fromhex("00 91 30 60 8220 81 30 00 00 ff2f00")
        score = read_score(midi(meter, treble, bass))
        self.assertEqual([(n["pitch"], n["bar"], n["beat"]) for n in score["notes"]],
                         [(48, 0, 1), (72, 0, 1), (69, 1, 2)])
        self.assertEqual(score["notes"][0]["duration"], 3)

    def test_performance_merges_tempo_map_running_status_channels_and_final_rest(self):
        tempo = bytes.fromhex("60 ff5103 0f4240 8140 ff2f00")
        notes = bytes.fromhex("00 92 3c 60 60 40 56 60 3c 00 00 40 00 00 ff2f00")
        pedal = bytes.fromhex("30 b2 40 7f 60 40 00 00 ff2f00")
        result = _midi(midi(tempo, notes, pedal), performance=True)
        self.assertEqual([e["t"] for e in result["events"]], [0, 250, 500, 1000, 1500, 1500])
        self.assertEqual(result["events"][2]["data"], [0x92, 0x40, 0x56])
        self.assertEqual(result["events"][3]["data"], [0xb2, 64, 0])
        self.assertEqual(result["settings"]["tailMs"], 1000)

    def test_performance_omits_system_exclusive_and_rejects_bad_tempo(self):
        track = bytes.fromhex("00 c1 05 00 f0 02 01 f7 00 ff2f00")
        result = _midi(midi(track), performance=True)
        self.assertEqual(result["events"], [{"t": 0, "data": [193, 5]}])
        with self.assertRaises(ValueError):
            _midi(midi(bytes.fromhex("00 ff5103 000000 00 ff2f00")), performance=True)

    def test_rejects_malformed_unsupported_or_empty_inputs(self):
        for data in [b"PKbad", b"MThd", b"<score-partwise/>", b"<wrong/>", b"<invalid",
                     b'<!DOCTYPE test [<!ENTITY x "x">]><score-timewise/>',
                     midi(b"", ppq=0x8000), midi(bytes.fromhex("00 90 60")),
                     midi(bytes.fromhex("00 ff2f00")), midi(bytes.fromhex("00 3c 40"))]:
            with self.subTest(data=data), self.assertRaises(ValueError):
                read_score(data)
