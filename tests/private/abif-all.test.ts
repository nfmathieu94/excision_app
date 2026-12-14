import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseAbif } from "@/core/abif";

// Private bulk sanity check: runs only where the git-ignored input/ symlink exists (cluster), skips elsewhere (CI).
const ROOT = "input/sanger_traces";
const walk = (d: string): string[] =>
  readdirSync(d).flatMap((f) => {
    const p = join(d, f);
    // statSync follows symlinks (input/ is one). The "Copy of ..." folder is a byte-identical duplicate.
    if (statSync(p).isDirectory()) return f.startsWith("Copy of") ? [] : walk(p);
    return p.endsWith(".ab1") ? [p] : [];
  });

describe.skipIf(!existsSync(ROOT))("all real traces parse", () => {
  it("parses 288 traces", () => {
    const files = walk(ROOT);
    expect(files).toHaveLength(288);
    const failures: string[] = [];
    for (const f of files) {
      const b = readFileSync(f);
      try {
        const t = parseAbif(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), f);
        if (t.bases.length === 0) failures.push(`${f}: no bases`);
      } catch (e) {
        failures.push(`${f}: ${(e as Error).message}`);
      }
    }
    expect(failures).toEqual([]);
  }, 120_000); // cold NFS reads of 288 files exceeded the 5 s default on first run
});
