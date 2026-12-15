import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// The self-hosted Biowasm files (MUSCLE + Aioli's base module) must match the committed checksums, and nothing
// unlisted may sit next to them (scripts/fetch_biowasm.sh writes both).
const DIR = "public/wasm/biowasm";
const sums = readFileSync(join(DIR, "SHA256SUMS"), "utf8")
  .trim()
  .split("\n")
  .map((line) => {
    const m = /^([0-9a-f]{64}) {2}(\S+)$/.exec(line);
    if (!m) throw new Error(`Bad SHA256SUMS line: ${line}`);
    return { sha: m[1]!, path: m[2]! };
  });

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [relative(DIR, p)];
  });
}

describe("self-hosted Biowasm files", () => {
  it("lists the MUSCLE 5.1.0 and base 1.0.0 loaders, binaries and licence texts", () => {
    expect(sums.map((s) => s.path).sort()).toEqual([
      "base/1.0.0/base.js",
      "base/1.0.0/base.wasm",
      "licenses/AIOLI-LICENSE.txt",
      "licenses/BIOWASM-LICENSE.txt",
      "licenses/MUSCLE-LICENSE.txt",
      "muscle/5.1.0/muscle.js",
      "muscle/5.1.0/muscle.wasm",
    ]);
  });

  it.each(sums)("$path matches SHA256SUMS", ({ sha, path }) => {
    expect(createHash("sha256").update(readFileSync(join(DIR, path))).digest("hex")).toBe(sha);
  });

  it("has no unlisted files besides SHA256SUMS and LICENSES.md", () => {
    const listed = new Set([...sums.map((s) => s.path), "SHA256SUMS", "LICENSES.md"]);
    expect(walk(DIR).filter((p) => !listed.has(p))).toEqual([]);
  });

  it("loaders contain no hard-coded remote URLs", () => {
    for (const p of ["base/1.0.0/base.js", "muscle/5.1.0/muscle.js"])
      expect(readFileSync(join(DIR, p), "utf8")).not.toMatch(/https?:\/\//);
  });
});
