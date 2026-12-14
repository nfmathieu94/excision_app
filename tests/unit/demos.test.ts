import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseAbif } from "@/core/abif";
import { classifyEntry } from "@/core/classify";
import { DemosSchema, IndexSchema, LocusSchema, MpingSchema } from "@/core/schema";

// Runs the full pipeline (ABIF parse -> alleles -> alignment -> call) on the committed public demo traces.
const DATA = "public/data";
const DEMO = "public/demo";
const readJson = (p: string): unknown => JSON.parse(readFileSync(p, "utf8"));
const index = IndexSchema.parse(readJson(join(DATA, "index.json")));
const mping = MpingSchema.parse(readJson(join(DATA, "mping.json"))).sequence;
const demos = DemosSchema.parse(readJson(join(DEMO, "demos.json"))).demos;

describe("public demo traces", () => {
  it("has the seven approved demos", () => expect(demos).toHaveLength(7));

  for (const d of demos) {
    it(`${d.id} (${d.title}) -> ${d.expectedCall}`, () => {
      const entry = index.entries.find((e) => e.entryId === d.entryId);
      expect(entry, d.entryId).toBeDefined();
      const locus = LocusSchema.parse(readJson(join(DATA, "loci", entry!.locusFile)));
      const buf = readFileSync(join(DEMO, d.file));
      const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
      const trace = parseAbif(ab, d.file);
      const r = classifyEntry({ trace, locus, entry: entry!, mping });
      expect(r.call).toBe(d.expectedCall);
      expect(r.signature).toBe(d.expectedSignature);
    });
  }
});
