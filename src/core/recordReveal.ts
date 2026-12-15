/**
 * Generic "record, then reveal" workflow (pure, JSON-serialisable), parameterised by the student's answer type S
 * and the app's answer type A. Same phases and rules as the footprint interpretation (interpretation.ts):
 * evidence -> submitted -> revealed -> complete. The student records an answer and a justification first; the
 * app's answer enters the state only at `reveal`, and `visibleApp` is the only sanctioned way to read it. If the
 * answers differ (`agrees` false) the student must reconcile (explanation + final answer) before completing.
 *
 * Used for the site's location in the genome (locationAnswer.ts). The footprint call keeps its own reducer
 * (interpretation.ts) with the same semantics; both share the text rule and error type.
 */
import { InterpretationError, MIN_TEXT_CHARS } from "./interpretation";

export type RecordRevealPhase = "evidence" | "submitted" | "revealed" | "complete";

export interface RecordRevealState<S, A> {
  phase: RecordRevealPhase;
  answer?: S;
  justification?: string;
  app?: A;
  reconciliation?: string;
  final?: S;
  /** Deterministic action log (no wall-clock time). */
  log: { step: number; action: RecordRevealAction<S, A>["type"] }[];
}

export type RecordRevealAction<S, A> =
  | { type: "submit"; answer: S; justification: string }
  | { type: "reveal"; app: A }
  | { type: "reconcile"; text: string; final: S }
  | { type: "complete" }
  | { type: "editBeforeReveal" }
  /** Clears the answer. Refused after the reveal (the answer is locked) unless `force`. */
  | { type: "reset"; force?: boolean }
  /** The student came back to this site/read: logged, state unchanged. */
  | { type: "resume" };

export interface RecordRevealSpec<S, A> {
  agrees: (student: S, app: A) => boolean;
  /** Words used in error messages. */
  noun?: { answer: string; app: string };
}

const nonSpace = (s: string): number => s.replace(/\s/g, "").length;

function requireText(text: string, what: string): string {
  if (nonSpace(text) < MIN_TEXT_CHARS)
    throw new InterpretationError(`Please write a little more for your ${what} (at least ${MIN_TEXT_CHARS} letters, not counting spaces).`);
  return text.trim();
}

/** Structured clone for plain JSON data (answers are small records). */
const copy = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));

export function recordReveal<S, A>(spec: RecordRevealSpec<S, A>) {
  const noun = spec.noun ?? { answer: "answer", app: "app's answer" };
  type State = RecordRevealState<S, A>;
  type Action = RecordRevealAction<S, A>;

  const initial = (): State => ({ phase: "evidence", log: [] });

  const requirePhase = (s: State, phase: RecordRevealPhase, action: string, hint: string) => {
    if (s.phase !== phase) throw new InterpretationError(`You cannot ${action} right now: ${hint}`);
  };

  const needsReconciliation = (s: State): boolean =>
    s.phase === "revealed" && s.app !== undefined && s.answer !== undefined && !spec.agrees(s.answer, s.app) && s.reconciliation === undefined;

  const isComplete = (s: State): boolean => s.phase === "complete";

  /** The app's answer, or null until it has been revealed. */
  const visibleApp = (s: State): A | null => ((s.phase === "revealed" || s.phase === "complete") && s.app !== undefined ? s.app : null);

  const reducer = (s: State, a: Action): State => {
    if (a.type === "reset") {
      if ((s.phase === "revealed" || s.phase === "complete") && !a.force) throw new InterpretationError("Your answer is locked once the app's answer has been shown.");
      return initial();
    }
    const log = [...s.log, { step: s.log.length + 1, action: a.type }];
    switch (a.type) {
      case "resume":
        return { ...s, log };
      case "submit":
        requirePhase(s, "evidence", `submit your ${noun.answer}`, "you have already submitted it.");
        return { ...s, phase: "submitted", answer: copy(a.answer), justification: requireText(a.justification, "justification"), log };
      case "editBeforeReveal":
        requirePhase(s, "submitted", `edit your ${noun.answer}`, `it can only be edited before the ${noun.app} is shown.`);
        return { ...s, phase: "evidence", log };
      case "reveal":
        requirePhase(s, "submitted", `reveal the ${noun.app}`, `submit your own ${noun.answer} first.`);
        return { ...s, phase: "revealed", app: copy(a.app), log };
      case "reconcile": {
        requirePhase(s, "revealed", "reconcile", `the ${noun.app} has not been shown yet or you are already finished.`);
        if (!needsReconciliation(s)) throw new InterpretationError(`Your ${noun.answer} matches the ${noun.app} (or is already reconciled), so there is nothing to reconcile.`);
        return { ...s, reconciliation: requireText(a.text, "explanation"), final: copy(a.final), log };
      }
      case "complete":
        requirePhase(s, "revealed", "finish", `reveal the ${noun.app} first.`);
        if (needsReconciliation(s)) throw new InterpretationError(`Your ${noun.answer} differs from the ${noun.app}: explain the difference and choose a final answer first.`);
        return { ...s, phase: "complete", final: s.final ?? s.answer, log };
    }
  };

  return { initial, reducer, needsReconciliation, isComplete, visibleApp };
}
