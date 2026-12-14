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
