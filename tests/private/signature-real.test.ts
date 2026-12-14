import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyEvents, netIndel, parseSignature } from "@/core/signature";
import { AlleleBuildError, buildExpectedAlleles, donorForEntry } from "@/core/alleles";
import { IndexSchema, LocusSchema, MpingSchema, type Locus } from "@/core/schema";

// Private check against the real pipeline answer key (git-ignored; produced by `pixi run prep-data`).
// Path resolution, first existing wins:
//   1. $MPING_ANSWER_KEY
//   2. private/answer_key.json under the current directory (main checkout, or a worktree where prep-data ran)
//   3. <dir containing the real input/ directory>/private/answer_key.json — in a worktree the input symlink
//      points at the main checkout's input/, so this finds the main checkout's private/.
// Skips (CI) when none exists.
function answerKeyPath(): string | undefined {
  const c = [process.env.MPING_ANSWER_KEY, "private/answer_key.json"];
  if (existsSync("input")) c.push(join(dirname(realpathSync("input")), "private", "answer_key.json"));
  return c.find((p): p is string => !!p && existsSync(p));
}
const KEY = answerKeyPath();

type Answer = { footprint_signature: string; footprint_net_indel_bp: string };

describe.skipIf(!KEY)("real answer-key footprint signatures", () => {
  // Read lazily: describe bodies run during collection even when skipped (e.g. in CI without the key).
  const entries = KEY ? Object.entries((JSON.parse(readFileSync(KEY, "utf8")) as { entries: Record<string, Answer> }).entries) : [];

  it("every non-empty signature parses, and net indel matches footprint_net_indel_bp", () => {
    const failures: string[] = [], mismatches: string[] = [];
    const kinds: Record<string, number> = {};
    for (const [id, a] of entries) {
      let p;
      try { p = parseSignature(a.footprint_signature); } catch (e) { failures.push(`${id}: ${(e as Error).message}`); continue; }
      kinds[p.kind] = (kinds[p.kind] ?? 0) + 1;
      if (a.footprint_signature.trim() && p.kind === "empty") failures.push(`${id}: non-empty parsed as empty`);
      const net = p.kind === "events" ? netIndel(p.events) : p.kind === "legacy" ? p.netIndel : p.kind === "perfect" ? 0 : null;
      if (a.footprint_net_indel_bp !== "" && net !== Number(a.footprint_net_indel_bp))
        mismatches.push(`${id}: ${a.footprint_signature} net ${net} vs ${a.footprint_net_indel_bp}`);
    }
    expect(failures).toEqual([]);
    expect(mismatches).toEqual([]);
    expect(kinds.events! + kinds.perfect! + (kinds.legacy ?? 0)).toBeGreaterThan(0);
  });

  // Pipeline event signatures applied (app conventions, events.ts) to the entry's donor empty allele
  // (buildExpectedAlleles with the entry's population + donorForEntry). Pinned failures, 11 of 1557 (2026-12-13):
  // - 2 unsupported locus (Chr3:3872634-3872642, 9-bp target): no allele built;
  // - 8 internally conflicting signatures (overlapping deletions, or a substitution inside an earlier deletion),
  //   e.g. 27152461_D_17-27152475_D_13, 10903883_D_17-10903884_D_17-10903900_X_C;
  // - 1 position outside the allele window (9385088_D_39).
  // These suggest the pipeline sometimes uses other position conventions (plan assumption 6); data left as is.
  it("applies to the donor empty allele for all but 11 pinned signatures (2 unsupported, 8 conflicting, 1 outside)", () => {
    const DATA = "public/data";
    const readJson = (p: string): unknown => JSON.parse(readFileSync(p, "utf8"));
    const index = IndexSchema.parse(readJson(join(DATA, "index.json")));
    const mping = MpingSchema.parse(readJson(join(DATA, "mping.json"))).sequence;
    const loci = new Map<string, Locus>();
    const answers = new Map(entries);
    const fails = { unsupported: [] as string[], conflict: [] as string[], outside: [] as string[], other: [] as string[] };
    let n = 0;
    for (const e of index.entries) {
      const p = parseSignature(answers.get(e.entryId)!.footprint_signature);
      if (p.kind !== "events") continue;
      n++;
      if (!loci.has(e.locusFile)) loci.set(e.locusFile, LocusSchema.parse(readJson(join(DATA, "loci", e.locusFile))));
      const tag = `${e.entryId}: ${answers.get(e.entryId)!.footprint_signature}`;
      let empty;
      try {
        empty = buildExpectedAlleles(loci.get(e.locusFile)!, e.population, donorForEntry(e.donorParents, e.parentHeg4), mping).empty;
      } catch (err) {
        (err instanceof AlleleBuildError ? fails.unsupported : fails.other).push(`${tag} (${(err as Error).message})`);
        continue;
      }
      try { applyEvents(empty, p.events); } catch (err) {
        (err instanceof RangeError ? fails.outside : /conflict/i.test((err as Error).message) ? fails.conflict : fails.other)
          .push(`${tag} (${(err as Error).message})`);
      }
    }
    expect(n).toBe(1557);
    expect(fails.other).toEqual([]);
    expect([fails.unsupported.length, fails.conflict.length, fails.outside.length]).toEqual([2, 8, 1]);
  });
});
