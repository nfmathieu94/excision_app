import { useState } from "react";
import type { CallType } from "@/core/classify";
import { MIN_TEXT_CHARS, type InterpretationState } from "@/core/interpretation";
import { CALL_INFO } from "@/core/presentation";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { CallChoice } from "./CallChoice";

const letters = (s: string) => s.replace(/\s/g, "").length;

/** Step 5: the student's own call and justification, before anything automatic is shown. */
export function InterpretationPanel(props: {
  state: InterpretationState;
  ready: boolean;
  error: string | null;
  /** The latest analysis failed (shown while a submitted call waits for it). */
  analysisError: string | null;
  onSubmit: (call: CallType, justification: string) => void;
  onRetry: () => void;
  onStartOver: () => void;
}) {
  const { state } = props;
  const [call, setCall] = useState<CallType | undefined>(undefined);
  const [text, setText] = useState("");
  const locked = state.phase !== "evidence";

  if (locked && state.studentCall)
    return (
      <div className="space-y-2 text-sm" data-testid="student-call">
        <p>
          <span className="eyebrow mr-2">Your call</span>
          <strong>{CALL_INFO[state.studentCall].label}</strong>
        </p>
        <blockquote className="border-l-2 border-primary/40 pl-3 text-muted-foreground italic">{state.justification}</blockquote>
        {state.phase === "submitted" && !props.analysisError && (
          <p className="text-muted-foreground">Waiting for the automatic analysis to finish…</p>
        )}
        {state.phase === "submitted" && props.analysisError && (
          <Alert variant="destructive" data-testid="analysis-failed">
            <AlertTitle>The automatic analysis could not finish</AlertTitle>
            <AlertDescription>
              <p>{props.analysisError}</p>
              <p>Your call is saved. Try again, or start over (for example after resetting the advanced settings in step 4).</p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={props.onRetry}>
                  Try again
                </Button>
                <Button size="sm" variant="ghost" onClick={props.onStartOver}>
                  Start over
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        )}
      </div>
    );

  const n = letters(text);
  const enough = n >= MIN_TEXT_CHARS;
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (call && enough) props.onSubmit(call, text);
      }}
    >
      <fieldset className="space-y-2">
        <legend className="mb-2 text-sm font-medium">What happened at this site?</legend>
        <CallChoice value={call} onChange={setCall} ariaLabel="Your call" />
      </fieldset>
      <div className="space-y-1.5">
        <Label htmlFor="justification">Explain your reasoning</Label>
        <Textarea
          id="justification"
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={3}
          aria-describedby="justification-count"
          placeholder="Which evidence did you use? e.g. what the alignment shows at the TSD, and whether the peaks there are clean."
        />
        <p id="justification-count" className={`text-xs ${enough ? "text-muted-foreground" : "text-amber-700 dark:text-amber-400"}`} aria-live="polite">
          {n} / {MIN_TEXT_CHARS} letters{enough ? " ✓" : ` — write at least ${MIN_TEXT_CHARS} (spaces don't count)`}
        </p>
      </div>
      {props.error && (
        <Alert variant="destructive">
          <AlertDescription>{props.error}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="lg" disabled={!call || !enough || !props.ready}>
          Submit my interpretation
        </Button>
        {!props.ready && <span className="text-xs text-muted-foreground">Pick a site and open a read first.</span>}
        {props.ready && <span className="text-xs text-muted-foreground">The app's own analysis is shown only after you submit.</span>}
      </div>
    </form>
  );
}
