import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import raw from "@/content/questions.json" with { type: "json" };
import { CONTENT, parseQuestionContent } from "@/core/questions";
import { parseDraftQuestions, parseDraftTools } from "../helpers/questionsDraft";

// The approved markdown is the source of truth for what students read; the JSON must say exactly the same.
const draft = readFileSync("docs/content/guided-questions-draft.md", "utf8");
const draftQs = parseDraftQuestions(draft);
const baseId = (id: string) => id.split(".")[0]!;

describe("questions.json matches the approved draft", () => {
  it("the draft parser finds every question (sanity)", () => {
    expect(draftQs.length).toBe(36);
    expect(new Set(draftQs.map((q) => q.id)).size).toBe(draftQs.length);
    // Instructor notes and the Optional label are not student-facing.
    const peers = draftQs.find((q) => q.id === "X-peers")!;
    expect(peers.text).not.toMatch(/Optional|class discussion|\*/);
  });

  it("every draft question exists in the JSON with identical text", () => {
    for (const d of draftQs) {
      const inJson = CONTENT.questions.filter((q) => baseId(q.id) === d.id);
      expect(inJson.length, d.id).toBeGreaterThan(0);
      for (const q of inJson) expect(q.text, q.id).toBe(d.text);
    }
  });

  it("every JSON question exists in the draft", () => {
    const ids = new Set(draftQs.map((q) => q.id));
    for (const q of CONTENT.questions) expect(ids.has(baseId(q.id)), q.id).toBe(true);
  });

  it("tool cards match the draft's table (one card per tool, three required questions each)", () => {
    const tools = parseDraftTools(draft);
    expect(CONTENT.tools.map(({ step, name, does }) => ({ step, name, does }))).toEqual(tools);
    for (const t of CONTENT.tools) {
      const qs = CONTENT.questions.filter((q) => q.toolId === t.id);
      expect(qs.map((q) => q.id)).toEqual([`A-what.${t.id}`, `A-why.${t.id}`, `A-alt.${t.id}`]);
      expect(qs.every((q) => q.kind === "required" && q.placement === "tool")).toBe(true);
    }
  });

  it("only the X- questions are optional", () => {
    for (const q of CONTENT.questions) expect(q.kind === "optional", q.id).toBe(q.id.startsWith("X-"));
  });
});

describe("question content schema", () => {
  it("accepts the bundled file", () => {
    expect(() => parseQuestionContent(raw)).not.toThrow();
  });

  const clone = () => JSON.parse(JSON.stringify(raw)) as { questions: Record<string, unknown>[]; tools: unknown[] };

  it("rejects duplicate ids", () => {
    const c = clone();
    c.questions.push({ ...c.questions[0]! });
    expect(() => parseQuestionContent(c)).toThrow(/duplicate/);
  });

  it("rejects a tool question without a known tool, and unknown fields", () => {
    const c = clone();
    c.questions[0]!.toolId = "nope";
    expect(() => parseQuestionContent(c)).toThrow();
    const d = clone();
    d.questions[0]!.extra = 1;
    expect(() => parseQuestionContent(d)).toThrow();
  });

  it("rejects unknown outcomes in a condition", () => {
    const c = clone();
    c.questions[0]!.showWhen = { when: "afterFootprintReveal", finalCall: ["teleported"] };
    expect(() => parseQuestionContent(c)).toThrow();
  });
});
