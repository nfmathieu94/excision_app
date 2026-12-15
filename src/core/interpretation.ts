/**
 * Interpretation workflow (pure, serialisable): the student records their own call and justification BEFORE the
 * automatic call is revealed. Phases: evidence -> submitted -> revealed -> complete.
 *
 * "Agree" means the same call type. If the app is inconclusive and the student made a definite call (or vice
 * versa) that is a DISAGREEMENT: the student must reconcile, i.e. explain why they trust the evidence over the
 * app's caution (or why the app's caution is right). Both inconclusive counts as agreement.
 *
 * The automatic call is kept out of the state until `reveal`, and `visibleAutomaticCall` is the only sanctioned
 * way for the UI to read it.
 */
import type { CallType } from "./classify";

export const MIN_TEXT_CHARS = 20;

export type InterpretationPhase = "evidence" | "submitted" | "revealed" | "complete";

/** The subset of CallResult the workflow needs (a full CallResult is assignable). */
export interface AutomaticCall {
  call: CallType;
  tentativeCall: CallType;
  reasons: string[];
  /** Footprint signature and caveats as shown at the reveal (kept for the report; optional for older states). */
  signature?: string;
  notes?: string[];
}

export interface InterpretationLogEntry {
  /** 1-based, incrementing; deterministic (no wall-clock time). */
  step: number;
  action: InterpretationAction["type"];
}

export interface InterpretationState {
  phase: InterpretationPhase;
  studentCall?: CallType;
  justification?: string;
  automaticCall?: AutomaticCall;
  reconciliation?: string;
  finalCall?: CallType;
  log: InterpretationLogEntry[];
}

export type InterpretationAction =
  | { type: "submit"; call: CallType; justification: string }
  | { type: "reveal"; automatic: AutomaticCall }
  | { type: "reconcile"; text: string; finalCall: CallType }
  | { type: "complete" }
  | { type: "editBeforeReveal" }
  /** Clears the answer. Refused after the reveal (the answer is locked) unless `force`. */
  | { type: "reset"; force?: boolean }
  /** The student came back to this site/read: logged, state unchanged. */
  | { type: "resume" };

export class InterpretationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InterpretationError";
  }
}

export function initialInterpretation(): InterpretationState {
  return { phase: "evidence", log: [] };
}

const nonSpace = (s: string): number => s.replace(/\s/g, "").length;

function requireText(text: string, what: string): string {
  if (nonSpace(text) < MIN_TEXT_CHARS)
    throw new InterpretationError(`Please write a little more for your ${what} (at least ${MIN_TEXT_CHARS} letters, not counting spaces).`);
  return text.trim();
}

function requirePhase(s: InterpretationState, phase: InterpretationPhase, action: string, hint: string): void {
  if (s.phase !== phase) throw new InterpretationError(`You cannot ${action} right now: ${hint}`);
}

export function needsReconciliation(s: InterpretationState): boolean {
  return s.phase === "revealed" && s.automaticCall !== undefined && s.studentCall !== undefined
    && s.automaticCall.call !== s.studentCall && s.reconciliation === undefined;
}

export function isComplete(s: InterpretationState): boolean {
  return s.phase === "complete";
}

/** The genome-context step (the last one) opens only once the footprint interpretation for this site and read is complete. */
export function locationUnlocked(s: InterpretationState): boolean {
  return s.phase === "complete";
}

/** The automatic call, or null until it has been revealed. */
export function visibleAutomaticCall(s: InterpretationState): AutomaticCall | null {
  return (s.phase === "revealed" || s.phase === "complete") && s.automaticCall ? s.automaticCall : null;
}

/** Copy only the fields the workflow keeps (a full CallResult may be passed). */
function snapshotAutomatic(a: AutomaticCall): AutomaticCall {
  return {
    call: a.call,
    tentativeCall: a.tentativeCall,
    reasons: [...a.reasons],
    ...(a.signature !== undefined ? { signature: a.signature } : {}),
    ...(a.notes !== undefined ? { notes: [...a.notes] } : {}),
  };
}

export function interpretationReducer(s: InterpretationState, a: InterpretationAction): InterpretationState {
  if (a.type === "reset") {
    if ((s.phase === "revealed" || s.phase === "complete") && !a.force) throw new InterpretationError("Your answer is locked once the app's answer has been shown.");
    return initialInterpretation();
  }
  const log = [...s.log, { step: s.log.length + 1, action: a.type }];
  switch (a.type) {
    case "resume":
      return { ...s, log };
    case "submit": {
      requirePhase(s, "evidence", "submit your call", "you have already submitted it.");
      const justification = requireText(a.justification, "justification");
      return { ...s, phase: "submitted", studentCall: a.call, justification, log };
    }
    case "editBeforeReveal":
      requirePhase(s, "submitted", "edit your call", "it can only be edited before the automatic call is shown.");
      return { ...s, phase: "evidence", log };
    case "reveal":
      requirePhase(s, "submitted", "reveal the automatic call", "submit your own call first.");
      return { ...s, phase: "revealed", automaticCall: snapshotAutomatic(a.automatic), log };
    case "reconcile": {
      requirePhase(s, "revealed", "reconcile", "the automatic call has not been shown yet or you are already finished.");
      if (!needsReconciliation(s)) throw new InterpretationError("Your call matches the automatic call (or is already reconciled), so there is nothing to reconcile.");
      return { ...s, reconciliation: requireText(a.text, "explanation"), finalCall: a.finalCall, log };
    }
    case "complete": {
      requirePhase(s, "revealed", "finish", "reveal the automatic call first.");
      if (needsReconciliation(s)) throw new InterpretationError("Your call differs from the automatic call: explain which evidence supports each and choose a final call first.");
      return { ...s, phase: "complete", finalCall: s.finalCall ?? s.studentCall, log };
    }
  }
}
