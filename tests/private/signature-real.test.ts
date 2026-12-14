import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { netIndel, parseSignature } from "@/core/signature";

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
  const entries = Object.entries((JSON.parse(readFileSync(KEY!, "utf8")) as { entries: Record<string, Answer> }).entries);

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
});
