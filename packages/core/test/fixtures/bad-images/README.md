# bad-images

Tiny broken JPEG / PNG files for picture shrinking (BL-354g/354h). Each bad file
must be **refused** by the decoder, and the picture then kept as a plain file
(`expect: { decode: "reject", fallback: "save-as-file" }` in `manifest.json`).
`control-8x8.*` are the same files unbroken (`decode: "ok"`).

- `node gen.mjs` rewrites everything (fixed seed, byte-for-byte stable);
  `node gen.mjs --check` fails when the files on disk are stale.
- `test/bad-images-fixtures.test.ts` checks only the files themselves (declared
  size, cut length, tables, markers, CRCs) — no decoder is involved.

Hooking up a decoder: read `manifest.json`, and for each entry load
`join(dir, entry.name)`; when `entry.expect.decode === "reject"` the decoder must
throw / return its refusal (without allocating the declared 65535×65535), and the
shrink step must hand back the original bytes to be saved as a file; when it is
`"ok"`, decoding must give `checks.width × checks.height`.
