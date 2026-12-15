// Guided questions (pure): the content schema, which questions a student sees for a site, and how many are answered.
//
// Content: src/content/questions.json, bundled with the code and checked against the instructor-approved markdown
// (docs/content/guided-questions-draft.md) by tests/unit/questions-content.test.ts, so the markdown stays the source
// of truth for what students read.
//
// No leak: a question that depends on an outcome (`showWhen` with finalCall / finalCategory) is visible only after
// the app's answer has been revealed AND the student's own final answer is known (their submitted answer when it
// agreed, or the answer they chose when reconciling). It follows the student's answer, never the app's. Questions
// with `afterFootprintReveal` / `afterLocationReveal` and no outcome filter appear at the reveal.
// Questions never gate the workflow; a required question counts as answered at MIN_TEXT_CHARS letters (no spaces).
import { z } from "zod";
import raw from "../content/questions.json" with { type: "json" };
import type { CallType } from "./classify";
import { MIN_TEXT_CHARS, needsReconciliation, type InterpretationState } from "./interpretation";
import { LOCATION_CATEGORIES, type LocationCategory } from "./location";
import { locationWorkflow, type LocationState } from "./locationAnswer";
import type { SiteWork } from "./persistence";
import type { Region } from "./schema";
import { CALL_TYPES } from "./presentation";

// ---- Schema -----------------------------------------------------------------------------------------------------

const CallTypeSchema = z.enum(CALL_TYPES as unknown as [CallType, ...CallType[]]);
const CategorySchema = z.enum(LOCATION_CATEGORIES as unknown as [LocationCategory, ...LocationCategory[]]);
export const PART_IDS = ["A", "B", "C", "D", "E", "F", "X"] as const;
const PartId = z.enum(PART_IDS);
export const PLACEMENTS = ["tool", "step3", "step4a", "step4b", "step5", "step6", "step7", "wrapup", "optional"] as const;
/** Question ids: the draft's id, plus ".<toolId>" for tool-card questions (e.g. "A-what.abif"). */
export const QUESTION_ID = /^[A-Z][A-Za-z0-9]*-[A-Za-z0-9-]+(\.[a-z0-9]+)?$/;

const ShowWhen = z.discriminatedUnion("when", [
  z.object({ when: z.literal("always") }).strict(),
  z.object({ when: z.literal("afterFootprintReveal"), finalCall: z.array(CallTypeSchema).min(1).optional() }).strict(),
  z
    .object({
      when: z.literal("afterLocationReveal"),
      finalCategory: z.array(CategorySchema).min(1).optional(),
      finalCall: z.array(CallTypeSchema).min(1).optional(),
    })
    .strict(),
]);

const QuestionSchema = z
  .object({
    id: z.string().regex(QUESTION_ID),
    part: PartId,
    placement: z.enum(PLACEMENTS),
    kind: z.enum(["required", "optional"]),
    showWhen: ShowWhen,
    toolId: z.string().min(1).optional(),
    text: z.string().min(1).max(2000),
  })
  .strict();

const ToolSchema = z
  .object({ id: z.string().regex(/^[a-z0-9]+$/), step: z.string().min(1), name: z.string().min(1), does: z.string().min(1) })
  .strict();

export const QuestionContentSchema = z
  .object({
    version: z.literal(1),
    source: z.string(),
    parts: z.array(z.object({ id: PartId, title: z.string().min(1) }).strict()),
    tools: z.array(ToolSchema),
    questions: z.array(QuestionSchema),
  })
  .strict()
  .superRefine((c, ctx) => {
    const bad = (message: string) => ctx.addIssue({ code: "custom", message });
    const seen = new Set<string>();
    for (const q of c.questions) {
      if (seen.has(q.id)) bad(`duplicate question id ${q.id}`);
      seen.add(q.id);
      if ((q.placement === "tool") !== (q.toolId !== undefined)) bad(`${q.id}: tool questions (and only they) name a tool`);
      if (q.toolId !== undefined && !c.tools.some((t) => t.id === q.toolId)) bad(`${q.id}: unknown tool ${q.toolId}`);
      if (!c.parts.some((p) => p.id === q.part)) bad(`${q.id}: unknown part ${q.part}`);
    }
    if (new Set(c.tools.map((t) => t.id)).size !== c.tools.length) bad("duplicate tool id");
  });

export type QuestionContent = z.infer<typeof QuestionContentSchema>;
export type Question = QuestionContent["questions"][number];
export type Tool = QuestionContent["tools"][number];
export type PartId = (typeof PART_IDS)[number];
export type Placement = (typeof PLACEMENTS)[number];
/** Question id → the student's text (per site). */
export type Answers = Readonly<Record<string, string>>;

export function parseQuestionContent(input: unknown): QuestionContent {
  return QuestionContentSchema.parse(input);
}

/** The bundled content (parsed once; a malformed file fails loudly at start-up and in the tests). */
export const CONTENT: QuestionContent = parseQuestionContent(raw);

// ---- State ------------------------------------------------------------------------------------------------------

export interface QuestionState {
  /** Any read of the site has had the app's footprint call revealed. */
  footprintRevealed: boolean;
  /** The student's own final footprint calls known so far (one per read, deduplicated, in read order). */
  finalCalls: readonly CallType[];
  locationRevealed: boolean;
  /** The student's own final location category, once known. */
  finalCategory: LocationCategory | null;
}

export const INITIAL_QUESTION_STATE: QuestionState = { footprintRevealed: false, finalCalls: [], locationRevealed: false, finalCategory: null };

const revealedPhase = (phase: string) => phase === "revealed" || phase === "complete";

/** The student's own final footprint call: the reconciled call, or the submitted call when it agreed; else null. */
export function footprintFinalCall(s: InterpretationState): CallType | null {
  if (!revealedPhase(s.phase)) return null;
  if (s.finalCall) return s.finalCall;
  return s.studentCall && !needsReconciliation(s) ? s.studentCall : null;
}

/** The student's own final location category (same rule as footprintFinalCall). */
export function locationFinalCategory(s: LocationState): LocationCategory | null {
  if (!revealedPhase(s.phase)) return null;
  if (s.final) return s.final.category;
  return s.answer && !locationWorkflow.needsReconciliation(s) ? s.answer.category : null;
}

/** What the questions depend on, from a site's saved work (all reads pooled). */
export function questionState(site: SiteWork | undefined): QuestionState {
  if (!site) return INITIAL_QUESTION_STATE;
  const calls: CallType[] = [];
  for (const r of site.reads) {
    const c = footprintFinalCall(r.interpretation);
    if (c && !calls.includes(c)) calls.push(c);
  }
  return {
    footprintRevealed: site.reads.some((r) => revealedPhase(r.interpretation.phase)),
    finalCalls: calls,
    locationRevealed: revealedPhase(site.location.phase),
    finalCategory: locationFinalCategory(site.location),
  };
}

// ---- Visibility and progress ------------------------------------------------------------------------------------

/** True when the question branches on an outcome (hidden until the student's final answer is known). */
export function isOutcomeSpecific(q: Question): boolean {
  return q.showWhen.when !== "always" && (q.showWhen.finalCall !== undefined || ("finalCategory" in q.showWhen && q.showWhen.finalCategory !== undefined));
}

function shows(q: Question, s: QuestionState): boolean {
  const w = q.showWhen;
  if (w.when === "always") return true;
  if (w.when === "afterFootprintReveal") return s.footprintRevealed && (!w.finalCall || s.finalCalls.some((c) => w.finalCall!.includes(c)));
  if (!s.locationRevealed) return false;
  if (w.finalCategory && !(s.finalCategory !== null && w.finalCategory.includes(s.finalCategory))) return false;
  if (w.finalCall && !s.finalCalls.some((c) => w.finalCall!.includes(c))) return false;
  return true;
}

/** The questions to show (and to list in the report) for this state, in content order. */
export function visibleQuestions(content: QuestionContent, state: QuestionState): Question[] {
  return content.questions.filter((q) => shows(q, state));
}

const nonSpace = (s: string): number => s.replace(/\s/g, "").length;

export function isAnswered(text: string | undefined): boolean {
  return text !== undefined && nonSpace(text) >= MIN_TEXT_CHARS;
}

export function progress(questions: readonly Question[], answers: Answers): { answered: number; total: number } {
  return { answered: questions.filter((q) => isAnswered(answers[q.id])).length, total: questions.length };
}

/** Visible required questions without an answer (for the report's "Not answered" list). */
export function unansweredRequired(content: QuestionContent, state: QuestionState, answers: Answers): Question[] {
  return visibleQuestions(content, state).filter((q) => q.kind === "required" && !isAnswered(answers[q.id]));
}

export function partTitle(content: QuestionContent, part: PartId): string {
  return content.parts.find((p) => p.id === part)?.title ?? part;
}

// ---- Gene lookup ------------------------------------------------------------------------------------------------

/** MSU7 locus ids only (e.g. LOC_Os05g26140): links are built from nothing else. */
export const MSU7_LOCUS = /^LOC_Os\d{2}g\d{5}$/;
const RGAP_ORF = "https://rice.uga.edu/cgi-bin/ORF_infopage.cgi?orf=";

/** Rice Genome Annotation Project gene pages for the valid MSU7 ids given (deduplicated, in order). */
export function geneLookupLinks(ids: readonly (string | null | undefined)[]): { id: string; url: string }[] {
  const out: { id: string; url: string }[] = [];
  for (const id of ids) if (id && MSU7_LOCUS.test(id) && !out.some((o) => o.id === id)) out.push({ id, url: `${RGAP_ORF}${id}` });
  return out;
}

/** Bases between the site and a gene (0 if they overlap). */
const gapTo = (site: { start: number; end: number }, g: { start: number; end: number }) =>
  site.end < g.start ? g.start - site.end : site.start > g.end ? site.start - g.end : 0;

/**
 * The genes to offer lookup links for once the location answer has been submitted (and the app's revealed): the
 * student's gene, their final gene, the app's gene(s) (and a nearer gene it noted), then the nearest gene in the
 * region shown. Nothing before the reveal. Ids are not validated here; geneLookupLinks does that.
 */
export function lookupGeneIds(loc: LocationState, region?: Pick<Region, "site" | "genes"> | null): string[] {
  const app = locationWorkflow.visibleApp(loc);
  if (!app) return [];
  let nearest: { id: string; d: number } | undefined;
  for (const g of region?.genes ?? []) {
    const d = gapTo(region!.site, g);
    if (!nearest || d < nearest.d || (d === nearest.d && g.id < nearest.id)) nearest = { id: g.id, d };
  }
  const ids = [loc.answer?.geneId, loc.final?.geneId, ...app.geneIds, app.nearer?.geneId, nearest?.id];
  return [...new Set(ids.filter((x): x is string => typeof x === "string" && x !== ""))];
}
