#!/usr/bin/env node
// Bad-image fixtures for the picture-shrink path (BL-354g/354h): files a decoder
// must refuse (the picture is then kept as a plain file, not shrunk).
// Every byte is written here by hand from the JPEG (ITU T.81) and PNG specs;
// the only randomness is a fixed-seed PRNG, so the output never changes.
//   node gen.mjs          write the files + manifest.json next to this script
//   node gen.mjs --check  exit 1 if anything on disk differs from what we'd write
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const SEED = 0x354_68;
function prng(seed) {
  let s = seed >>> 0;
  return () => {
    // mulberry32
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const u16 = (n) => [(n >> 8) & 0xff, n & 0xff];
const seg = (marker, body) => [0xff, marker, ...u16(body.length + 2), ...body];

// ---- JPEG: grayscale, 8×8 blocks, every block flat (DC diff 0, then EOB) ----
const SOI = [0xff, 0xd8];
const EOI = [0xff, 0xd9];
const dqt = () => seg(0xdb, [0x00, ...new Array(64).fill(1)]);
const sof0 = (w, h) => seg(0xc0, [8, ...u16(h), ...u16(w), 1, 1, 0x11, 0]);
// one code of length 1 → symbol 0 (DC: category 0, AC: EOB)
const dhtTable = (cls, counts, symbols) => [(cls << 4) | 0, ...counts, ...symbols];
const goodCounts = () => [1, ...new Array(15).fill(0)];
const dht = (counts = goodCounts()) => seg(0xc4, [...dhtTable(0, counts, [0]), ...dhtTable(1, goodCounts(), [0])]);
const dri = (n) => seg(0xdd, u16(n));
const sos = () => seg(0xda, [1, 1, 0x00, 0, 63, 0]);
// one block = bits "0" (DC cat 0) + "0" (EOB), padded with 1s → 0x3F
const BLOCK = 0x3f;

function jpeg({ w = 8, h = 8, quant = true, counts, restart } = {}) {
  const blocks = Math.ceil(w / 8) * Math.ceil(h / 8);
  const out = [...SOI];
  if (quant) out.push(...dqt());
  out.push(...sof0(w, h), ...dht(counts));
  if (restart) out.push(...dri(1));
  out.push(...sos());
  const n = Math.min(blocks, 4); // huge declared sizes still carry only a few blocks
  for (let i = 0; i < n; i++) {
    if (restart && i > 0) out.push(0xff, 0xd0 + restart[i - 1]);
    out.push(BLOCK);
  }
  out.push(...EOI);
  return Uint8Array.from(out);
}

// ---- PNG ----
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
export function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
const u32 = (n) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
function chunk(type, data) {
  const td = [...Buffer.from(type, "latin1"), ...data];
  return [...u32(data.length), ...td, ...u32(crc32(td))];
}
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
function png(w, h, idat) {
  const ihdr = [...u32(w), ...u32(h), 8, 0, 0, 0, 0]; // 8-bit gray
  return Uint8Array.from([...PNG_SIG, ...chunk("IHDR", ihdr), ...chunk("IDAT", idat), ...chunk("IEND", [])]);
}
function grayRows(w, h, rnd) {
  const raw = [];
  for (let y = 0; y < h; y++) {
    raw.push(0);
    for (let x = 0; x < w; x++) raw.push(Math.floor(rnd() * 256));
  }
  return [...deflateSync(Buffer.from(raw), { level: 9 })];
}

export function build() {
  const rnd = prng(SEED);
  const reject = { decode: "reject", fallback: "save-as-file" };
  const files = [];
  const add = (name, bytes, bad, checks, expect = reject) => files.push({ name, bytes, bad, checks, expect });

  const good = jpeg({ w: 8, h: 8 });
  add("control-8x8.jpg", good, null, { format: "jpeg", width: 8, height: 8, eoi: true }, { decode: "ok", fallback: null });
  const goodPngIdat = grayRows(8, 8, rnd);
  add("control-8x8.png", png(8, 8, goodPngIdat), null, { format: "png", width: 8, height: 8, crcOk: true, idatInflates: true }, { decode: "ok", fallback: null });

  add("jpeg-sof-65535x65535.jpg", jpeg({ w: 65535, h: 65535 }), "SOF0 declares 65535×65535 (≈4.3 G pixels) but the scan holds only 4 blocks; a decoder must refuse by size before allocating", { format: "jpeg", width: 65535, height: 65535 });
  add("png-ihdr-65535x65535.png", png(65535, 65535, grayRows(8, 1, rnd)), "IHDR declares 65535×65535 with a valid CRC; IDAT holds one 8-pixel row; refuse by size before allocating", { format: "png", width: 65535, height: 65535, crcOk: true });
  add("jpeg-sof-0x0.jpg", jpeg({ w: 0, h: 0 }), "SOF0 declares 0×0 (width 0 is never valid; height 0 without DNL)", { format: "jpeg", width: 0, height: 0 });
  const cut = Math.floor(good.length / 2) + Math.floor(rnd() * 8);
  add("jpeg-truncated.jpg", good.slice(0, cut), `the control JPEG cut to ${cut} of ${good.length} bytes: ends inside the headers, no SOS scan and no EOI`, { format: "jpeg", length: cut, fullLength: good.length, eoi: false });
  const overfull = [3, ...new Array(15).fill(0)]; // three 1-bit codes: impossible
  add("jpeg-bad-huffman.jpg", jpeg({ counts: overfull }), "DC Huffman table claims three codes of length 1 (only two fit) and lists 1 symbol for 3 codes — the table cannot be built", { format: "jpeg", dhtCounts1: 3, dhtCodes: 3 });
  add("jpeg-no-quant-table.jpg", jpeg({ quant: false }), "no DQT segment, yet SOF0's component uses quantization table 0", { format: "jpeg", dqt: false, sofQuantTable: 0 });
  add("jpeg-restart-out-of-order.jpg", jpeg({ w: 32, h: 8, restart: [0, 2, 1] }), "DRI = 1 MCU, 4 MCUs; the restart markers come RST0, RST2, RST1 instead of RST0, RST1, RST2 (libjpeg resyncs with a warning; our strict decoder must refuse)", { format: "jpeg", restartInterval: 1, restartMarkers: [0, 2, 1] });
  const badIdat = [0x78, 0xda];
  for (let i = 0; i < 30; i++) badIdat.push(Math.floor(rnd() * 256));
  badIdat[2] = 0xff; // BTYPE = 11: reserved deflate block type, always an error
  add("png-idat-corrupt.png", png(8, 8, badIdat), "IDAT is a zlib header followed by seeded random bytes (first block type is the reserved 11); the chunk CRC is correct, so only inflating finds it", { format: "png", width: 8, height: 8, crcOk: true, idatInflates: false });

  const manifest = {
    about: "Bad-image fixtures for picture shrinking (BL-354g/354h). Each bad file must be refused by the decoder and the picture kept as a plain file (expect.fallback = save-as-file). Generated by gen.mjs with a fixed seed; do not edit by hand.",
    seed: SEED,
    files: files.map(({ name, bytes, bad, checks, expect }) => ({ name, bytes: bytes.length, bad, expect, checks })),
  };
  return { files, manifest };
}

const here = dirname(fileURLToPath(import.meta.url));
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { files, manifest } = build();
  const outputs = [...files.map((f) => [f.name, Buffer.from(f.bytes)]), ["manifest.json", Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`)]];
  if (process.argv.includes("--check")) {
    const stale = outputs.filter(([name, buf]) => {
      try {
        return !readFileSync(join(here, name)).equals(buf);
      } catch {
        return true;
      }
    });
    if (stale.length) {
      console.error(`out of date: ${stale.map(([n]) => n).join(", ")} — run node gen.mjs`);
      process.exit(1);
    }
  } else {
    for (const [name, buf] of outputs) writeFileSync(join(here, name), buf);
    console.log(`wrote ${outputs.length} files`);
  }
}
