# Portable Klavier datasets

A `.klavier` file is a self-contained ZIP archive. The app opens it in memory. An ordinary ZIP reader can inspect the contents. The dataset contains the musical material and settings. The app still needs its usual Python runtime to analyse them.

## Hosting and sharing

A direct link has the following form. The example uses a placeholder host.

```text
https://muk-labs.github.io/Klavier/#dataset=https%3A%2F%2Fdata.example.org%2Fstudy-v1.klavier&take=2&view=compare
```

- `dataset` is the complete, URL-encoded HTTPS download URL. Use **Share link** to encode it, especially when it contains a signature, `+`, `&` or `%`. HTTP is accepted for local testing when both hosts are loopback addresses.
- `take` is the one-based position in the manifest, defaulting to 1. `view=compare` opens Compare. A link identifies the original file and starting view. It excludes unsaved changes and subsequent comparison choices.
- The app reads the fragment on startup and when it changes, then removes it from the address bar. The fragment is visible to the browser and anyone with the complete link. The file host receives the download URL, including any query string. Use a distinct URL for each published version if links must remain reproducible.
- The host should return file bytes to a GET request, preferably with `Content-Type: application/zip`. For cross-origin requests, allow the actual lab origin, for example `Access-Control-Allow-Origin: https://muk-labs.github.io`. CORS controls browser access, not who may download a file. The loader omits credentials and referrers and requests no browser caching. Downloads time out after 60 seconds.
- No sign-in flow, upload, short-link service or cloud account is required by Klavier. When the host requires a login or blocks cross-origin downloads, use the provider's normal download flow and open the file in Klavier.

## Research data

Only include material you can share with the recipients. The archive is unencrypted. Titles, descriptions, filenames and original score bytes can identify people. MIDI import starts with the filename as the take title. Rename it in **Session** before export if necessary. Keep participant keys and private research data outside the application repository. Anyone holding a downloadable link can retain a copy after the link expires.

Opening a dataset never starts playback or adds a take to the saved sessions list. Choosing **Save local copy** creates a browser-local session. The source stays read-only. For preservation, retain the original recordings alongside the exported dataset in your approved storage.

## Format version 1

Use stored or deflated ZIP members with the paths below, UTF-8 JSON, and no directory entries or additional files. This example represents two takes with a shared score.

```json
{
  "format": "klavier",
  "formatVersion": 1,
  "title": "Synthetic phrase",
  "version": "1.0",
  "description": "Two performances of the same phrase",
  "takes": [
    { "session": "sessions/001.json", "midi": "performances/001.mid" },
    { "session": "sessions/002.json", "midi": "performances/002.mid" }
  ],
  "scores": [
    { "score": "scores/001.json", "source": "scores/001.musicxml" }
  ]
}
```

Save this as `manifest.json` in the archive root. The integer `formatVersion` describes the schema. The string `version` is the creator's dataset version. Array order controls the take selector. Paths use numeric names and each file is listed once. Use `"scores": []` when no reference scores are available.

### Session JSON

The following is a minimal take without a reference.

```json
{
  "title": "Take A",
  "events": [
    { "t": 0, "data": [144, 60, 82] },
    { "t": 402.125, "data": [128, 60, 0] }
  ],
  "settings": { "windowMs": 1800, "tailMs": 100 }
}
```

- The session JSON is authoritative for analysis. Events have nondecreasing millisecond timestamps from the beginning of the take and one MIDI message per byte array. `tailMs` preserves silence after the last event. Settings can include gain controls, curves, bypass, smoothing and a selection anchored to strikes. Analysis is recomputed. Database IDs, original session timestamps, device details and cached analysis are omitted.
- Optional `scoreReference` contains `score` (zero-based index in the manifest's scores), `first` and `last` (inclusive zero-based bar indices) and optional `pairs` of zero-based score note and performed strike indices. Missing pairs trigger alignment when opened. Parsed score JSON has the same structure as the score in a session export, including `name`, `format`, `bars`, `notes` and `warnings`. When available the original score is included separately as `.musicxml`, `.mxl` or `.mid`. Older sessions may have only parsed notation.
- Each `.mid` is an interchange copy of the original performance. The browser exporter writes standard type 0 MIDI at half-millisecond resolution, excluding system messages. It does not apply the variation to this copy. Importing external MIDI performances accepts type 0 or 1 with ticks per quarter note, merges tracks using the tempo map, and retains channel messages and the final rest. MIDI metadata and SysEx are excluded. Exporting an imported file can therefore change its binary encoding.

### Limits

Up to 256 takes, 32 MiB for an archive or batch of input files, 64 MiB total uncompressed archive contents, 500,000 events and two hours per original take, and 16 MiB per score source. The existing score reader and alignment limits also apply. The loader rejects unexpected paths, duplicate entries, unsupported schema versions and invalid MIDI, settings or score references before switching the timeline.
