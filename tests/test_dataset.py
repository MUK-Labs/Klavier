from io import BytesIO
from unittest import TestCase
from unittest.mock import patch
import zipfile

from dataset import pack_dataset, unpack_dataset


class DatasetTests(TestCase):
    def test_zip_interoperability(self):
        files = {"manifest.json": b"{}", "sessions/001.json": b"{}", "performances/001.mid": b"MThd",
                 "scores/001.json": b"{}", "scores/001.musicxml": b"<score/>"}
        data = pack_dataset(files)
        self.assertEqual(unpack_dataset(data), files)
        with zipfile.ZipFile(BytesIO(data)) as archive:
            self.assertIsNone(archive.testzip())
            self.assertEqual(archive.read("scores/001.musicxml"), files["scores/001.musicxml"])

    def test_rejects_malformed_or_ambiguous_archives(self):
        with self.assertRaises(ValueError):
            unpack_dataset(b"bad")
        for path in ["../manifest.json", "/manifest.json", "sessions/../001.json", "code.js", "manifest.json"]:
            output = BytesIO()
            with zipfile.ZipFile(output, "w") as archive:
                archive.writestr("manifest.json", "{}")
                if path == "manifest.json":
                    with self.assertWarns(UserWarning):
                        archive.writestr(path, "{}")
                else:
                    archive.writestr(path, "{}")
            with self.subTest(path=path), self.assertRaises(ValueError):
                unpack_dataset(output.getvalue())

    def test_limits_apply_before_reading_members(self):
        data = pack_dataset({"manifest.json": b" " * 2048})
        with patch("dataset.EXPANDED_LIMIT", 1024), self.assertRaises(ValueError):
            unpack_dataset(data)
        with patch("dataset.ARCHIVE_LIMIT", 64), self.assertRaises(ValueError):
            unpack_dataset(data)
