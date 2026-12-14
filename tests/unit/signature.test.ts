import { describe, expect, it } from "vitest";
import { applyEvents, netIndel, parseSignature, SignatureParseError } from "@/core/signature";
import { extractEvents, toSignature, type AlleleLike } from "@/core/events";
import { localAlign } from "@/core/align";
import { makeRng, randomDna, randomInt } from "../helpers/random-seq";

const allele = { seq: "ACGTTGCAAGCTTAAGGATCCATGCATGCAAGG", gpos: Array.from({ length: 33 }, (_, i) => 1001 + i) };

describe("parseSignature", () => {
  it("parses a single deletion", () => {
    expect(parseSignature("27685182_D_3")).toEqual({
      kind: "events", events: [{ type: "D", genomicPos: 27685182, length: 3, seq: "" }],
    });
  });
  it("parses several events of each type", () => {
    expect(parseSignature("100_D_2-105_I_GT-110_X_A")).toEqual({
      kind: "events",
      events: [
        { type: "D", genomicPos: 100, length: 2, seq: "" },
        { type: "I", genomicPos: 105, length: 2, seq: "GT" },
        { type: "X", genomicPos: 110, length: 1, seq: "A" },
      ],
    });
  });
  it("parses legacy net-indel notation", () => {
    expect(parseSignature("+10:GTGACACAGT")).toEqual({ kind: "legacy", netIndel: 10, seq: "GTGACACAGT" });
    expect(parseSignature("-26:")).toEqual({ kind: "legacy", netIndel: -26, seq: "" });
    expect(parseSignature("-21:TTTG")).toEqual({ kind: "legacy", netIndel: -21, seq: "TTTG" });
    expect(parseSignature("+0:CGCAAA")).toEqual({ kind: "legacy", netIndel: 0, seq: "CGCAAA" });
  });
  it("parses Perfect and empty", () => {
    expect(parseSignature("Perfect")).toEqual({ kind: "perfect" });
    expect(parseSignature("")).toEqual({ kind: "empty" });
    expect(parseSignature("  ")).toEqual({ kind: "empty" });
  });
  it("rejects malformed signatures", () => {
    for (const s of ["100_D_", "100_D_0", "100_I_", "100_X_AC", "abc", "100_Q_3", "100_D_2-", "+N:AC", "perfect", "10:AC"])
      expect(() => parseSignature(s), s).toThrow(SignatureParseError);
  });
});

describe("netIndel", () => {
  it("is inserted minus deleted bases; substitutions count zero", () => {
    expect(netIndel([
      { type: "D", genomicPos: 1, length: 5, seq: "" },
      { type: "I", genomicPos: 9, length: 2, seq: "GT" },
      { type: "X", genomicPos: 12, length: 1, seq: "A" },
    ])).toBe(-3);
    expect(netIndel([])).toBe(0);
  });
});

describe("applyEvents", () => {
  const s = allele.seq;
  it("D removes the bases at gpos [pos, pos+n)", () => {
    expect(applyEvents(allele, [{ type: "D", genomicPos: 1013, length: 3, seq: "" }])).toBe(s.slice(0, 12) + s.slice(15));
  });
  it("I inserts after the base at pos", () => {
    expect(applyEvents(allele, [{ type: "I", genomicPos: 1016, length: 2, seq: "CC" }])).toBe(s.slice(0, 16) + "CC" + s.slice(16));
  });
  it("X replaces the base at pos", () => {
    expect(applyEvents(allele, [{ type: "X", genomicPos: 1016, length: 1, seq: "C" }])).toBe(s.slice(0, 15) + "C" + s.slice(16));
  });
  it("applies several events at once regardless of their order", () => {
    const ev = [
      { type: "X" as const, genomicPos: 1030, length: 1, seq: "T" },
      { type: "D" as const, genomicPos: 1005, length: 2, seq: "" },
      { type: "I" as const, genomicPos: 1016, length: 1, seq: "A" },
      { type: "X" as const, genomicPos: 1016, length: 1, seq: "C" },
    ];
    expect(applyEvents(allele, ev)).toBe(s.slice(0, 4) + s.slice(6, 15) + "C" + "A" + s.slice(16, 29) + "T" + s.slice(30));
  });
  it("honours gposOffset (null-gpos bases, insertion before index 0)", () => {
    const a = { seq: "ACGTTTGCA", gpos: [1, 2, 3, null, null, 4, 5, 6, 7] };
    expect(applyEvents(a, [{ type: "D", genomicPos: 3, length: 2, seq: "", gposOffset: 1 }])).toBe("ACGTGCA");
    expect(applyEvents(a, [{ type: "I", genomicPos: 1, length: 1, seq: "G", gposOffset: -1 }])).toBe("GACGTTTGCA");
  });
  it("rejects overlapping deletions (a few real pipeline signatures have them; no unambiguous reading)", () => {
    expect(() => applyEvents(allele, [
      { type: "D", genomicPos: 1003, length: 3, seq: "" },
      { type: "D", genomicPos: 1004, length: 3, seq: "" },
    ])).toThrow(/conflict/i);
  });
  it("accepts adjacent deletions", () => {
    expect(applyEvents(allele, [
      { type: "D", genomicPos: 1003, length: 2, seq: "" },
      { type: "D", genomicPos: 1005, length: 2, seq: "" },
    ])).toBe(s.slice(0, 2) + s.slice(6));
  });
  it("throws on positions not in the allele, deletions running off the end, and conflicting events", () => {
    expect(() => applyEvents(allele, [{ type: "X", genomicPos: 999, length: 1, seq: "A" }])).toThrow(RangeError);
    expect(() => applyEvents(allele, [{ type: "D", genomicPos: 1032, length: 5, seq: "" }])).toThrow(RangeError);
    expect(() => applyEvents(allele, [
      { type: "D", genomicPos: 1005, length: 2, seq: "" }, { type: "X", genomicPos: 1006, length: 1, seq: "A" },
    ])).toThrow(/conflict/i);
  });
});

/** Independent edit applier by allele index (non-overlapping edits). */
type Edit = { type: "D" | "I" | "X"; at: number; n: number; seq: string };
function edit(seq: string, edits: Edit[]): string {
  let out = seq;
  for (const e of [...edits].sort((a, b) => b.at - a.at)) {
    if (e.type === "D") out = out.slice(0, e.at) + out.slice(e.at + e.n);
    else if (e.type === "I") out = out.slice(0, e.at) + e.seq + out.slice(e.at); // before index e.at
    else out = out.slice(0, e.at) + e.seq + out.slice(e.at + 1);
  }
  return out;
}

function randomEdits(seq: string, from: number, to: number, rng: () => number): Edit[] {
  const edits: Edit[] = [];
  let cur = from;
  const k = randomInt(1, 3, rng);
  for (let t = 0; t < k && cur <= to; t++) {
    const at = cur + randomInt(0, 4, rng);
    const kind = (["D", "I", "X"] as const)[randomInt(0, 2, rng)]!;
    if (kind === "D") { const n = randomInt(1, 8, rng); edits.push({ type: "D", at, n, seq: "" }); cur = at + n + 1; }
    else if (kind === "I") { edits.push({ type: "I", at, n: 0, seq: randomDna(randomInt(1, 6, rng), rng) }); cur = at + 1; }
    else { const b = "ACGT".replace(seq[at]!, ""); edits.push({ type: "X", at, n: 1, seq: b[randomInt(0, 2, rng)]! }); cur = at + 2; }
  }
  return edits;
}

describe("round trip: extractEvents -> applyEvents reproduces the read", () => {
  it("100 seeded random edit sets near a TSD", () => {
    const failures: string[] = [];
    for (let seed = 1; seed <= 100; seed++) {
      const rng = makeRng(seed);
      const seq = randomDna(220, rng);
      const a: AlleleLike = { seq, gpos: Array.from({ length: seq.length }, (_, i) => 5_000_001 + i) };
      const tsd = { start: 110, end: 113 };
      const win = { start: tsd.start - 25, end: tsd.end + 25 };
      const edits = randomEdits(seq, tsd.start - 10, tsd.end + 8, rng);
      const edited = edit(seq, edits);
      const read = edited.slice(25, edited.length - 25);
      const events = extractEvents(localAlign(read, seq), read, a, win);
      const got = applyEvents(a, events);
      const sig = toSignature(events);
      const parsed = parseSignature(sig);
      const viaSig = parsed.kind === "events" ? applyEvents(a, parsed.events) : parsed.kind === "perfect" ? seq : "?";
      if (got !== edited || viaSig !== edited || netIndel(events) !== edited.length - seq.length)
        failures.push(`seed ${seed}: ${JSON.stringify(edits)} -> ${sig}`);
    }
    expect(failures).toEqual([]);
  });

  it("exact on an allele with null-gpos (variant-inserted) bases at the junction", () => {
    const rng = makeRng(42);
    const left = randomDna(60, rng), ins = "GATTACA", right = randomDna(60, rng);
    const seq = left + ins + right;
    const gpos = [...Array.from({ length: 60 }, (_, i) => 101 + i), ...Array<null>(ins.length).fill(null),
      ...Array.from({ length: 60 }, (_, i) => 161 + i)];
    const a = { seq, gpos };
    const cases: Edit[][] = [
      [{ type: "D", at: 61, n: 3, seq: "" }],
      [{ type: "X", at: 63, n: 1, seq: "ACGT".replace(seq[63]!, "")[0]! }],
      [{ type: "I", at: 64, n: 0, seq: "CCGG" }],
      [{ type: "D", at: 58, n: 12, seq: "" }],
    ];
    for (const c of cases) {
      const edited = edit(seq, c);
      const events = extractEvents(localAlign(edited, seq), edited, a, { start: 50, end: 80 });
      expect(applyEvents(a, events), JSON.stringify(c)).toBe(edited);
    }
  });
});
