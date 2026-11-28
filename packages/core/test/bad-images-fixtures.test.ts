// Checks the bad-image fixtures themselves (test/fixtures/bad-images): each file is
// broken exactly the way manifest.json says. No image decoder is used here — the
// picture-shrink decoder (BL-354g/354h) will walk the same manifest later.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";

const dir = join(import.meta.dirname, "fixtures", "bad-images");
type Checks = Record<string, unknown> & { format: "jpeg" | "png" };
type Entry = { name: string; bytes: number; bad: string | null; expect: { decode: "ok" | "reject"; fallback: string | null }; checks: Checks };
const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as { seed: number; files: Entry[] };

type Seg = { marker: number; body: Uint8Array; at: number };
/** JPEG marker segments up to SOS (plus restart markers found after it). */
function jpegSegments(b: Uint8Array): { segs: Seg[]; rst: number[]; eoi: boolean } {
  const segs: Seg[] = [];
  let i = 2;
  while (i + 4 <= b.length && b[i] === 0xff) {
    const marker = b[i + 1];
    const len = (b[i + 2] << 8) | b[i + 3];
    if (i + 2 + len > b.length) break;
    segs.push({ marker, body: b.subarray(i + 4, i + 2 + len), at: i });
    i += 2 + len;
    if (marker === 0xda) break;
  }
  const rst: number[] = [];
  for (let j = i; j + 1 < b.length; j++) if (b[j] === 0xff && b[j + 1] >= 0xd0 && b[j + 1] <= 0xd7) rst.push(b[j + 1] - 0xd0);
  const eoi = b.length >= 2 && b[b.length - 2] === 0xff && b[b.length - 1] === 0xd9;
  return { segs, rst, eoi };
}
type Chunk = { type: string; data: Uint8Array; crcOk: boolean };
function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const x of bytes) {
    c ^= x;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunks(b: Uint8Array): Chunk[] {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out: Chunk[] = [];
  for (let i = 8; i + 12 <= b.length; ) {
    const len = dv.getUint32(i);
    const td = b.subarray(i + 4, i + 8 + len);
    out.push({ type: String.fromCharCode(...td.subarray(0, 4)), data: td.subarray(4), crcOk: crc32(td) === dv.getUint32(i + 8 + len) });
    i += 12 + len;
  }
  return out;
}

describe("bad-image fixtures", () => {
  it("are what gen.mjs writes (fixed seed) and stay tiny", () => {
    expect(() => execFileSync(process.execPath, [join(dir, "gen.mjs"), "--check"], { stdio: "pipe" })).not.toThrow();
    for (const f of manifest.files) {
      const bytes = readFileSync(join(dir, f.name));
      expect(bytes.length, f.name).toBe(f.bytes);
      expect(bytes.length, f.name).toBeLessThan(4096);
    }
  });

  it("cover every agreed case, each bad one expecting reject → save as file", () => {
    const names = manifest.files.map((f) => f.name);
    for (const n of ["jpeg-sof-65535x65535.jpg", "png-ihdr-65535x65535.png", "jpeg-sof-0x0.jpg", "jpeg-truncated.jpg", "jpeg-bad-huffman.jpg", "jpeg-no-quant-table.jpg", "jpeg-restart-out-of-order.jpg", "png-idat-corrupt.png"]) expect(names).toContain(n);
    for (const f of manifest.files) {
      if (f.bad) expect(f.expect, f.name).toEqual({ decode: "reject", fallback: "save-as-file" });
      else expect(f.expect.decode, f.name).toBe("ok");
    }
  });

  for (const f of manifest.files) {
    it(`${f.name} is broken as the manifest says`, () => {
      const b = new Uint8Array(readFileSync(join(dir, f.name)));
      const c = f.checks;
      if (c.format === "jpeg") {
        expect([b[0], b[1]]).toEqual([0xff, 0xd8]);
        const { segs, rst, eoi } = jpegSegments(b);
        const sof = segs.find((s) => s.marker === 0xc0);
        if ("width" in c) {
          expect(sof).toBeDefined();
          expect((sof!.body[3] << 8) | sof!.body[4]).toBe(c.width);
          expect((sof!.body[1] << 8) | sof!.body[2]).toBe(c.height);
        }
        if ("eoi" in c) expect(eoi).toBe(c.eoi);
        if ("length" in c) {
          expect(b.length).toBe(c.length);
          expect(b.length).toBeLessThan(c.fullLength as number);
          expect(segs.some((s) => s.marker === 0xda)).toBe(false);
        }
        if ("dhtCounts1" in c) {
          const dht = segs.find((s) => s.marker === 0xc4)!.body;
          const counts = Array.from(dht.subarray(1, 17));
          expect(counts[0]).toBe(c.dhtCounts1);
          expect(counts.reduce((a, n) => a + n, 0)).toBe(c.dhtCodes);
          // Kraft: more codes of length 1 than 2^1 can never form a prefix code
          expect(counts[0]).toBeGreaterThan(2);
        }
        if ("dqt" in c) {
          expect(segs.some((s) => s.marker === 0xdb)).toBe(c.dqt);
          expect(sof!.body[8]).toBe(c.sofQuantTable);
        }
        if ("restartInterval" in c) {
          const dri = segs.find((s) => s.marker === 0xdd)!.body;
          expect((dri[0] << 8) | dri[1]).toBe(c.restartInterval);
          expect(rst).toEqual(c.restartMarkers);
          expect(rst).not.toEqual([...rst].sort());
        }
      } else {
        expect(Array.from(b.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        const chunks = pngChunks(b);
        expect(chunks.map((k) => k.type)).toEqual(["IHDR", "IDAT", "IEND"]);
        if (c.crcOk) for (const k of chunks) expect(k.crcOk, k.type).toBe(true);
        const ihdr = new DataView(chunks[0].data.buffer, chunks[0].data.byteOffset, 13);
        expect(ihdr.getUint32(0)).toBe(c.width);
        expect(ihdr.getUint32(4)).toBe(c.height);
        if ("idatInflates" in c) {
          const run = () => inflateSync(chunks[1].data);
          if (c.idatInflates) expect(run().length).toBe((ihdr.getUint32(0) + 1) * ihdr.getUint32(4));
          else expect(run).toThrow();
        }
      }
    });
  }
});
