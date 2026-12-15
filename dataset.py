"""Bounded in-memory ZIP transport for .klavier files. Never extract paths to disk."""

from io import BytesIO
import re
import zipfile

ARCHIVE_LIMIT = 32 * 1024 * 1024
EXPANDED_LIMIT = 64 * 1024 * 1024
MEMBER = re.compile(r"manifest\.json|sessions/[0-9]+\.json|performances/[0-9]+\.mid|scores/[0-9]+\.(?:json|musicxml|mxl|mid)")


def _check_members(members):
    seen = set()
    total = 0
    for name, size in members:
        if not MEMBER.fullmatch(name) or name in seen:
            raise ValueError("Unexpected or duplicate dataset file.")
        seen.add(name)
        total += size
        if total > EXPANDED_LIMIT or len(seen) > 1025:
            raise ValueError("Dataset exceeds 64 MiB unpacked or has too many files.")
    if "manifest.json" not in seen:
        raise ValueError("The .klavier manifest is missing.")


def pack_dataset(files):
    _check_members((name, len(data)) for name, data in files.items())
    output = BytesIO()
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, data in files.items():
            archive.writestr(name, bytes(data))
    if output.tell() > ARCHIVE_LIMIT:
        raise ValueError("Dataset exceeds 32 MiB. Export fewer takes.")
    return output.getvalue()


def unpack_dataset(data):
    if len(data) > ARCHIVE_LIMIT:
        raise ValueError("Dataset exceeds 32 MiB.")
    try:
        with zipfile.ZipFile(BytesIO(data)) as archive:
            entries = archive.infolist()
            _check_members((entry.orig_filename, entry.file_size) for entry in entries)
            if any(e.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
                   or e.flag_bits & 1 for e in entries):
                raise ValueError("Use an unencrypted ZIP with stored or deflated files.")
            return {e.filename: archive.read(e) for e in entries}
    except (zipfile.BadZipFile, EOFError) as error:
        raise ValueError("Invalid or damaged .klavier archive. Choose the dataset file itself.") from error


def write_dataset(files):
    return pack_dataset(files.to_py())


def read_dataset(data):
    return unpack_dataset(bytes(data.to_py()))
