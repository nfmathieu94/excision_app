import { useEffect, useRef, useState } from "react";
import type { CallResult, CallType } from "@/core/classify";
import { MIN_TEXT_CHARS, needsReconciliation, visibleAutomaticCall, type InterpretationState } from "@/core/interpretation";
import { CALL_INFO, describeMetrics, groupReasons } from "@/core/presentation";
import { signatureIsApproximate } from "@/core/events";
import type { AnalysisSettings } from "@/core/settings";
import type { Demo } from "@/core/schema";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { CallChoice } from "./CallChoice";
import { Term } from "./Term";

const letters = (s: string) => s.replace(/\s/g, "").length;

function Reasons({ reasons }: { reasons: string[] }) {
  const g = groupReasons(reasons);
  return (
    <ul className="list-disc space-y-1.5 pl-5 text-sm marker:text-amber-600">
      {g.general.map((r, i) => (
        <li key={i}>{r}</li>
      ))}
      {g.eventSummary && (
        <li>
          {g.eventSummary}
          <ul className="mt-1 list-[circle] space-y-1 pl-5 text-muted-foreground">
            {g.events.map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ul>
        </li>
      )}
    </ul>
  );
}

function Signature({ result, tentative }: { result: CallResult; tentative: boolean }) {
  if (!result.signature) return null;
  return (
    <div className="space-y-1">
      <p className="eyebrow">
        <Term k="footprint">Footprint</Term> signature{tentative ? " (tentative: the call is inconclusive)" : ""}
      </p>
      <p>
        <code data-testid="signature" className="rounded bg-muted px-1.5 py-0.5 font-mono text-sm break-all">
          {result.signature}
        </code>
      </p>
      <p className="text-xs text-muted-foreground">
        How to read it: <code>position_D_n</code> = n bases deleted starting at that genome position;{" "}
        <code>position_I_bases</code> = bases inserted after it; <code>position_X_base</code> = base changed to this one;
        changes are joined with “-”; <code>Perfect</code> = no change.
        {signatureIsApproximate(result.events) ? " Some positions are approximate (the change falls on bases without their own genome position)." : ""}
      </p>
    </div>
  );
}

export function RevealPanel(props: {
  state: InterpretationState;
  result: CallResult | null;
  stale: boolean;
  demo: Demo | undefined;
  settings: AnalysisSettings;
  error: string | null;
  onReconcile: (text: string, finalCall: CallType) => void;
  onComplete: () => void;
}) {
  const { state, result } = props;
  const auto = visibleAutomaticCall(state);
  const [text, setText] = useState("");
  const [finalCall, setFinalCall] = useState<CallType | undefined>(undefined);

  // Focus follows the workflow: after reconciling → the finish button; after finishing → the completion message.
  const finishRef = useRef<HTMLButtonElement>(null);
  const doneRef = useRef<HTMLParagraphElement>(null);
  const reconciled = state.reconciliation !== undefined;
  useEffect(() => {
    if (reconciled && state.phase === "revealed") finishRef.current?.focus();
  }, [reconciled, state.phase]);
  useEffect(() => {
    if (state.phase === "complete") doneRef.current?.focus();
  }, [state.phase]);

  if (!auto) return null;

  const agree = auto.call === state.studentCall;
  const reconcile = needsReconciliation(state);
  const liveDiffers = result && !props.stale && result.call !== auto.call;
  const showTentative = auto.call === "inconclusive" && auto.tentativeCall !== "inconclusive";

  return (
    <div className="space-y-6">
      <div className="reveal-call grid gap-4 sm:grid-cols-2">
        <div className="rounded-xl border p-4">
          <p className="eyebrow">You said</p>
          <p className="font-display text-2xl font-semibold">{state.studentCall ? CALL_INFO[state.studentCall].label : "—"}</p>
        </div>
        <div className="call-reveal rounded-xl border-2 border-primary/60 p-4" data-testid="automatic-call" data-call={auto.call}>
          <p className="eyebrow">The automatic analysis says</p>
          <p className="font-display text-2xl font-semibold">{CALL_INFO[auto.call].label}</p>
          <p className="mt-1 text-xs text-muted-foreground">{CALL_INFO[auto.call].definition}</p>
        </div>
      </div>

      <p className="text-sm">
        {agree ? (
          <Badge className="mr-2">Same call</Badge>
        ) : (
          <Badge variant="destructive" className="mr-2">
            Different calls
          </Badge>
        )}
        {agree
          ? "You and the app reached the same answer. Check that your reasons match the evidence the app used below."
          : "That's fine: the app can be wrong and so can we. Compare the evidence below, then explain which call you trust."}
      </p>

      {liveDiffers && (
        <Alert>
          <AlertDescription>
            After your later changes (trim, strand or settings) the analysis now says{" "}
            <strong>{CALL_INFO[result.call].label}</strong>. The call above is the one recorded when you submitted.
          </AlertDescription>
        </Alert>
      )}

      {auto.call === "inconclusive" && (
        <div className="space-y-2">
          <h3 className="font-display text-lg font-semibold">Why the app did not make a call</h3>
          {showTentative && (
            <p className="text-sm">
              The evidence suggests <strong>{CALL_INFO[auto.tentativeCall].label.toLowerCase()}</strong>, but the app is
              not confident enough to call it because:
            </p>
          )}
          <Reasons reasons={auto.reasons} />
        </div>
      )}

      {result && (
        <section className={liveDiffers ? "space-y-5 rounded-xl border border-dashed p-4" : "space-y-5"} aria-label={liveDiffers ? "Current analysis (after your changes)" : "Evidence the app used"}>
          {liveDiffers && (
            <>
              <h3 className="font-display text-lg font-semibold">Current analysis (after your changes)</h3>
              {result.call === "inconclusive" && result.reasons.length > 0 && <Reasons reasons={result.reasons} />}
            </>
          )}
          {result.notes.length > 0 && (
            <div className="space-y-2">
              <h3 className="font-display text-lg font-semibold">Things to double-check</h3>
              <ul className="list-disc space-y-1 pl-5 text-sm">
                {result.notes.map((n, i) => (
                  <li key={i}>{n}</li>
                ))}
              </ul>
            </div>
          )}
          <Signature result={result} tentative={(liveDiffers ? result.call : auto.call) === "inconclusive"} />
          <div className="space-y-2">
            <h3 className="font-display text-lg font-semibold">Key numbers</h3>
            <dl className="grid gap-2 sm:grid-cols-2" data-testid="metrics">
              {describeMetrics(result.metrics, props.settings).map((m) => (
                <div key={m.label} className="rounded-lg border px-3 py-2">
                  <dt className="text-xs text-muted-foreground">{m.label}</dt>
                  <dd className="flex items-center gap-2 font-mono text-sm">
                    {m.value}
                    {m.ok !== null && (
                      <span className={m.ok ? "text-emerald-700 dark:text-emerald-400" : "text-red-700 dark:text-red-400"}>
                        {m.ok ? "✓ ok" : "✗ below the limit"}
                      </span>
                    )}
                  </dd>
                  <dd className="text-[0.7rem] leading-snug text-muted-foreground">{m.help}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>
      )}

      {props.demo && (
        <aside className="lesson rounded-xl p-4 text-sm">
          <p className="eyebrow">About this example: {props.demo.title}</p>
          <p className="mt-1">{props.demo.description}</p>
          <p className="mt-1">{props.demo.lesson}</p>
        </aside>
      )}

      {reconcile && (
        <form
          className="space-y-3 rounded-xl border border-amber-500/50 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (finalCall && letters(text) >= MIN_TEXT_CHARS) props.onReconcile(text, finalCall);
          }}
        >
          <h3 className="font-display text-lg font-semibold">Reconcile the two calls</h3>
          <div className="space-y-1.5">
            <Label htmlFor="reconciliation">Which evidence supports each call?</Label>
            <Textarea
              id="reconciliation"
              rows={3}
              value={text}
              onChange={(e) => setText(e.target.value)}
              aria-describedby="reconciliation-count"
              placeholder="e.g. The app flagged low quality at the junction; looking at the chromatogram I agree the peaks there are messy."
            />
            <p id="reconciliation-count" className="text-xs text-muted-foreground" aria-live="polite">
              {letters(text)} / {MIN_TEXT_CHARS} letters
            </p>
          </div>
          <fieldset>
            <legend className="mb-2 text-sm font-medium">Your final call</legend>
            <CallChoice value={finalCall} onChange={setFinalCall} ariaLabel="Your final call" />
          </fieldset>
          {props.error && (
            <Alert variant="destructive">
              <AlertDescription>{props.error}</AlertDescription>
            </Alert>
          )}
          <Button type="submit" disabled={!finalCall || letters(text) < MIN_TEXT_CHARS}>
            Save my reconciliation
          </Button>
        </form>
      )}

      {state.phase === "revealed" && !reconcile && (
        <Button ref={finishRef} size="lg" onClick={props.onComplete}>
          Finish this site
        </Button>
      )}
      {state.phase === "complete" && (
        <p ref={doneRef} tabIndex={-1} className="done rounded-xl p-4 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring" data-testid="complete">
          <strong>Done.</strong> Your final call: <strong>{state.finalCall ? CALL_INFO[state.finalCall].label : "—"}</strong>.
          {state.reconciliation ? " Your reconciliation is saved with it." : ""} Pick another site or example to keep going.
        </p>
      )}
    </div>
  );
}
