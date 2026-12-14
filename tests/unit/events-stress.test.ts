import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { extractEvents, toSignature, type FootprintEvent } from "@/core/events";
import { applyEvents, parseSignature } from "@/core/signature";
import { localAlign } from "@/core/align";
import { makeRng, randomInt as ri } from "../helpers/random-seq";

// Repeat-rich random DNA: homopolymer and dinucleotide runs mixed with single bases.
function repeatyDna(n: number, r: () => number): string {
  const b = () => "ACGT"[ri(0, 3, r)]!;
  let s = "";
  while (s.length < n) {
    const k = r();
    s += k < 0.4 ? b().repeat(ri(2, 6, r)) : k < 0.7 ? (b() + b()).repeat(ri(2, 6, r)) : b();
  }
  return s.slice(0, n);
}

const overlaps = (e: FootprintEvent, w: { start: number; end: number }) =>
  e.type === "I" ? e.alleleStart >= w.start && e.alleleStart <= w.end : e.alleleStart < w.end && e.alleleStart + e.length > w.start;

describe("extractEvents invariants on repeat-rich random cases", () => {
  it("1,500 seeded cases x (narrow, full) windows", () => {
    const bad: string[] = [];
    for (let seed = 1; seed <= 1500; seed++) {
      const r = makeRng(seed);
      const seq = repeatyDna(160, r);
      const A = { seq, gpos: Array.from({ length: seq.length }, (_, i) => 1 + i) };
      // 1-3 edits at distinct positions around 68..92 (narrow window 75..85), applied right to left.
      const ats = new Set<number>();
      for (let q = ri(1, 3, r); q > 0; q--) ats.add(ri(68, 92, r));
      let ed = seq;
      for (const at of [...ats].sort((x, y) => y - x)) {
        const kind = ri(0, 2, r);
        if (kind === 0) ed = ed.slice(0, at) + ed.slice(at + ri(1, 4, r));
        else if (kind === 1) ed = ed.slice(0, at) + (r() < 0.5 ? seq[at]!.repeat(ri(1, 3, r)) : seq.slice(at, at + ri(1, 4, r))) + ed.slice(at);
        else ed = ed.slice(0, at) + "ACGT".replace(ed[at]!, "")[ri(0, 2, r)] + ed.slice(at + 1);
      }
      const read = ed.slice(20, ed.length - 20);
      const aln = localAlign(read, seq);
      for (const win of [{ start: 75, end: 85 }, { start: 0, end: seq.length }]) {
        const tag = `seed ${seed} win ${win.start}-${win.end}`;
        const ev = extractEvents(aln, read, A, win);
        // every event overlaps the window (a coupled D/I member may sit outside if its partner overlaps)
        ev.forEach((e, q) => {
          const partnerIn = e.coupled && [ev[q - 1], ev[q + 1]].some((p) => p?.coupled && overlaps(p, win));
          if (!overlaps(e, win) && !partnerIn) bad.push(`${tag}: outside window ${JSON.stringify(e)}`);
        });
        // events are in order and never overlap or cross; no two insertions at one point
        for (let q = 1; q < ev.length; q++) {
          const p = ev[q - 1]!, c = ev[q]!;
          const pEnd = p.alleleStart + (p.type === "I" ? 0 : p.length);
          if (c.alleleStart < pEnd || (p.type === "I" && c.type === "I" && c.alleleStart === p.alleleStart))
            bad.push(`${tag}: overlap/cross ${JSON.stringify([p, c].map((e) => [e.type, e.alleleStart, e.length]))}`);
        }
        // read indices of I/X events point at the claimed read bases
        for (const e of ev) if (e.type !== "D" && read.slice(e.readStart, e.readEnd) !== e.seq) bad.push(`${tag}: read idx ${JSON.stringify(e)}`);
        let got: string;
        try { got = applyEvents(A, ev); } catch (e) { bad.push(`${tag}: throw ${(e as Error).message}`); continue; }
        if (win.end === seq.length) {
          // exact round trip under the full window, directly and via the signature string
          const full = seq.slice(0, aln.targetStart) + read.slice(aln.queryStart, aln.queryEnd) + seq.slice(aln.targetEnd);
          if (got !== full) bad.push(`${tag}: full-window mismatch`);
          const p = parseSignature(toSignature(ev));
          if ((p.kind === "events" ? applyEvents(A, p.events) : seq) !== full) bad.push(`${tag}: via-signature mismatch`);
        }
      }
    }
    expect(bad.slice(0, 20)).toEqual([]);
  });
});

describe("real locus (public data)", () => {
  // Answer key has 27685182_D_3 at the Chr2:27685185-27685187 site; our extraction reproduces it from a read
  // deleting those bases, and from a read deleting the TSD itself (equivalent after left-normalization).
  const d = JSON.parse(readFileSync("public/data/loci/Chr2_27685185-27685187.json", "utf8")) as { sequence: string; windowStart: number };
  const seq = d.sequence;
  const A = { seq, gpos: Array.from({ length: seq.length }, (_, i) => d.windowStart + i) };
  const t = 27685185 - d.windowStart;
  const win = { start: t - 20, end: t + 23 };
  it.each([["deletion at 27685182", 27685182 - d.windowStart], ["deletion of the TSD", t]])("%s -> 27685182_D_3", (_, del) => {
    const read = seq.slice(t - 150, del) + seq.slice(del + 3, t + 150);
    expect(toSignature(extractEvents(localAlign(read, seq), read, A, win))).toBe("27685182_D_3");
  });
});
