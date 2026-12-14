import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AbifError, parseAbif, sha256Hex } from "@/core/abif";

const FIXTURE = "tests/fixtures/abif/B_206_F_B07_061.ab1";
const buf = readFileSync(FIXTURE);
const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
const golden = JSON.parse(readFileSync("tests/fixtures/abif/B_206_F_B07_061.golden.json", "utf8")) as {
  sampleName: string;
  baseOrder: string;
  bases: string;
  quals: number[];
  peaks: number[];
  traceLength: number;
  channelHeads: Record<string, number[]>;
};

describe("parseAbif", () => {
  const t = parseAbif(ab, "B_206_F_B07_061.ab1");
  it("matches biopython base calls, qualities and peaks", () => {
    expect(t.bases).toBe(golden.bases);
    expect(t.bases).toHaveLength(371);
    expect(t.quals).toEqual(golden.quals);
    expect(t.peaks).toEqual(golden.peaks);
    expect(t.sampleName).toBe(golden.sampleName);
    expect(t.baseOrder).toBe(golden.baseOrder);
    expect(t.fileName).toBe("B_206_F_B07_061.ab1");
  });
  it("maps DATA9-12 to bases via FWO_", () => {
    for (const b of ["A", "C", "G", "T"] as const) {
      expect(t.channels[b]).toHaveLength(golden.traceLength);
      expect(Array.from(t.channels[b].slice(0, 50))).toEqual(golden.channelHeads[b]);
    }
  });
  it("rejects non-AB1 input", () => {
    expect(() => parseAbif(new TextEncoder().encode("hello world, not abif").buffer, "x.txt")).toThrow(AbifError);
  });
  it("rejects truncated files", () => {
    expect(() => parseAbif(ab.slice(0, 2000), "cut.ab1")).toThrow(AbifError);
  });
  it("rejects an empty buffer", () => {
    expect(() => parseAbif(new ArrayBuffer(0), "empty.ab1")).toThrow(AbifError);
  });
});

describe("sha256Hex", () => {
  it("matches sha256sum of the fixture", async () => {
    // sha256sum tests/fixtures/abif/B_206_F_B07_061.ab1
    expect(await sha256Hex(ab)).toBe("8ef3cae5d5a37d1744e31deee55e11c63f73ca79562ad1a594dcaa4fb8f4095f");
  });
});

/** Byte offset of the 28-byte directory entry for `name` + `number` in an ABIF buffer. */
function entryOffset(buffer: ArrayBuffer, name: string, number: number): number {
  const v = new DataView(buffer);
  const n = v.getUint32(18);
  const dir = v.getUint32(26);
  for (let i = 0; i < n; i++) {
    const o = dir + i * 28;
    const t = String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
    if (t === name && v.getUint32(o + 4) === number) return o;
  }
  throw new Error(`fixture has no ${name}${number}`);
}

/** Copy of the fixture with `edit` applied to a DataView over it. */
function patched(edit: (v: DataView, buffer: ArrayBuffer) => void): ArrayBuffer {
  const copy = ab.slice(0);
  edit(new DataView(copy), copy);
  return copy;
}

const expectAbifError = (buffer: ArrayBuffer, message?: RegExp) => {
  let err: unknown;
  try {
    parseAbif(buffer, "patched.ab1");
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(AbifError);
  if (message) expect((err as Error).message).toMatch(message);
};

// Directory entry field offsets: elementSize +10, numElements +12, dataSize +16, dataOffset +20.
const zeroLength = (v: DataView, b: ArrayBuffer, name: string, number: number) => {
  const o = entryOffset(b, name, number);
  v.setUint32(o + 12, 0);
  v.setUint32(o + 16, 0);
};

describe("parseAbif robustness", () => {
  it("rejects an entry whose dataOffset is past EOF", () => {
    expectAbifError(patched((v, b) => v.setUint32(entryOffset(b, "PBAS", 2) + 20, b.byteLength + 10)));
  });
  it("rejects an entry whose numElements * elementSize exceeds dataSize", () => {
    expectAbifError(
      patched((v, b) => {
        const o = entryOffset(b, "PLOC", 2);
        v.setUint32(o + 12, v.getUint32(o + 16)); // elementSize 2 -> needs 2x dataSize
      }),
    );
  });
  it("rejects a root directory claiming 0xFFFFFFFF entries", () => {
    expectAbifError(patched((v) => v.setUint32(18, 0xffffffff)));
  });
  it("rejects a file with zero base calls", () => {
    expectAbifError(
      patched((v, b) => {
        zeroLength(v, b, "PBAS", 2);
        zeroLength(v, b, "PCON", 2);
        zeroLength(v, b, "PLOC", 2);
      }),
      /no base calls/,
    );
  });
  it("rejects a file with zero trace points", () => {
    expectAbifError(
      patched((v, b) => {
        for (const n of [9, 10, 11, 12]) zeroLength(v, b, "DATA", n);
      }),
      /no trace data/,
    );
  });
  it("rejects unexpected characters in the base calls", () => {
    const pbas = (v: DataView, b: ArrayBuffer) => v.getUint32(entryOffset(b, "PBAS", 2) + 20);
    expectAbifError(patched((v, b) => v.setUint8(pbas(v, b) + 5, "!".charCodeAt(0))), /unexpected characters/);
    // 0xDF ("ß") uppercases to "SS": must be rejected on the raw string, not via a length mismatch.
    expectAbifError(patched((v, b) => v.setUint8(pbas(v, b) + 5, 0xdf)), /unexpected characters/);
  });
  it("accepts lowercase and IUPAC base calls", () => {
    const t2 = parseAbif(
      patched((v, b) => {
        const s = v.getUint32(entryOffset(b, "PBAS", 2) + 20);
        v.setUint8(s, "n".charCodeAt(0));
        v.setUint8(s + 1, "R".charCodeAt(0));
      }),
      "iupac.ab1",
    );
    expect(t2.bases.slice(0, 2)).toBe("NR");
    expect(t2.bases).toHaveLength(371);
  });
  it("rejects unexpected element sizes", () => {
    expectAbifError(patched((v, b) => v.setUint16(entryOffset(b, "PBAS", 2) + 10, 2)), /element size/);
    expectAbifError(patched((v, b) => v.setUint16(entryOffset(b, "PCON", 2) + 10, 2)), /element size/);
    expectAbifError(patched((v, b) => v.setUint16(entryOffset(b, "PLOC", 2) + 10, 1)), /element size/);
    expectAbifError(patched((v, b) => v.setUint16(entryOffset(b, "DATA", 11) + 10, 4)), /element size/);
  });
  it("falls back to the file name when SMPL1 is unreadable", () => {
    const t2 = parseAbif(
      patched((v, b) => {
        const o = entryOffset(b, "SMPL", 1);
        v.setUint32(o + 16, 64); // force out-of-line storage
        v.setUint32(o + 20, b.byteLength + 100);
      }),
      "nosample.ab1",
    );
    expect(t2.sampleName).toBe("nosample.ab1");
    expect(t2.bases).toBe(golden.bases);
  });
  it("throws only AbifError when truncated at any point", () => {
    let checked = 0;
    for (let len = 0; len < ab.byteLength; len += 500) {
      expectAbifError(ab.slice(0, len));
      checked++;
    }
    expect(checked).toBeGreaterThan(700);
  });
});
