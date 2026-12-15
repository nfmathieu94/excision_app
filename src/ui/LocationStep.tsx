import { useEffect, useId, useRef, useState } from "react";
import { MIN_TEXT_CHARS } from "@/core/interpretation";
import {
  bandLabel,
  composeCategory,
  describeLocationAnswer,
  DISTANCE_BANDS,
  explainLocation,
  LOCATION_KINDS,
  locationDifferences,
  locationWorkflow,
  type DistanceBand,
  type LocationAnswer,
  type LocationKind,
  type LocationState,
} from "@/core/locationAnswer";
import type { Region } from "@/core/schema";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { GenomeBrowser } from "./GenomeBrowser";

const letters = (s: string) => s.replace(/\s/g, "").length;
const NO_GENE = "none";

interface Draft {
  kind?: LocationKind;
  band?: DistanceBand;
  gene?: string;
}

function draftAnswer(d: Draft): LocationAnswer | null {
  if (!d.kind || !d.gene) return null;
  const category = composeCategory(d.kind, d.band);
  return category ? { category, geneId: d.gene === NO_GENE ? null : d.gene } : null;
}

/** Category radio (+ distance band) and nearest-gene picker. */
function LocationFields(props: { draft: Draft; onChange: (d: Draft) => void; geneIds: string[]; groupLabel: string; geneLabel: string }) {
  const base = useId();
  const { draft } = props;
  const flanking = draft.kind === "upstream" || draft.kind === "downstream";
  return (
    <div className="space-y-4">
      <fieldset className="space-y-2">
        <legend className="mb-2 text-sm font-medium">{props.groupLabel}</legend>
        <RadioGroup
          aria-label={props.groupLabel}
          value={draft.kind ?? ""}
          onValueChange={(v) => props.onChange({ ...draft, kind: v as LocationKind })}
          className="grid gap-2 sm:grid-cols-2"
        >
          {LOCATION_KINDS.map((k) => {
            const id = `${base}-${k.kind}`;
            return (
              <div
                key={k.kind}
                className="flex items-start gap-3 rounded-xl border p-3 transition-colors has-data-checked:border-primary has-data-checked:bg-primary/5"
              >
                <RadioGroupItem id={id} value={k.kind} aria-describedby={`${id}-hint`} className="mt-0.5" />
                <div className="min-w-0">
                  <Label htmlFor={id} className="cursor-pointer font-semibold">
                    {k.label}
                  </Label>
                  <p id={`${id}-hint`} className="mt-0.5 text-xs text-muted-foreground">
                    {k.hint}
                  </p>
                </div>
              </div>
            );
          })}
        </RadioGroup>
      </fieldset>
      {flanking && (
        <fieldset className="space-y-2 rounded-xl bg-muted/60 p-3">
          <legend className="sr-only">How far {draft.kind}?</legend>
          <p className="text-sm font-medium" aria-hidden>
            How far {draft.kind} of the gene?
          </p>
          <RadioGroup
            aria-label={`Distance ${draft.kind} of the gene`}
            value={draft.band ? String(draft.band) : ""}
            onValueChange={(v) => props.onChange({ ...draft, band: Number(v) as DistanceBand })}
            className="flex flex-wrap gap-2"
          >
            {DISTANCE_BANDS.map((b) => {
              const id = `${base}-band-${b}`;
              return (
                <div key={b} className="flex items-center gap-2 rounded-lg border bg-background/70 px-2.5 py-1.5 has-data-checked:border-primary has-data-checked:bg-primary/5">
                  <RadioGroupItem id={id} value={String(b)} />
                  <Label htmlFor={id} className="cursor-pointer font-mono text-xs">
                    {bandLabel(b)}
                  </Label>
                </div>
              );
            })}
          </RadioGroup>
          <p className="text-xs text-muted-foreground">Measured from the gene's nearer end to the site.</p>
        </fieldset>
      )}
      <div className="max-w-sm space-y-1.5">
        <Label htmlFor={`${base}-gene`}>{props.geneLabel}</Label>
        <Select value={draft.gene ?? ""} onValueChange={(gene) => props.onChange({ ...draft, gene })}>
          <SelectTrigger id={`${base}-gene`} className="h-10 w-full bg-background/70 font-mono">
            <SelectValue placeholder="Choose a gene" />
          </SelectTrigger>
          <SelectContent position="popper" className="max-h-72">
            {props.geneIds.map((g) => (
              <SelectItem key={g} value={g} className="font-mono">
                {g}
              </SelectItem>
            ))}
            <SelectItem value={NO_GENE}>No gene (more than 5 kb from every gene)</SelectItem>
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">The gene the site is in, or the gene it is closest to.</p>
      </div>
    </div>
  );
}

/** Step 7, the last (answers are locked once revealed; a new site starts afresh): the genome view and the student's location answer, then the app's location and reconciliation. */
export function LocationStep(props: {
  /** The site; drafts and focus belong to one site. */
  entryId: string;
  region: Region | null;
  regionError: string | null;
  hasSite: boolean;
  state: LocationState;
  error: string | null;
  onSubmit: (answer: LocationAnswer, justification: string) => void;
  onReconcile: (text: string, final: LocationAnswer) => void;
  onComplete: () => void;
  onRetryRegion: () => void;
}) {
  const { region, state } = props;
  if (!props.hasSite) return <p className="text-sm text-muted-foreground">Pick a site in step 1 to see it in the genome.</p>;
  if (props.regionError)
    return (
      <Alert variant="destructive" data-testid="region-error">
        <AlertTitle>The genome view for this site could not be loaded</AlertTitle>
        <AlertDescription>
          <p>
            {props.regionError} You can still work on the footprint in the next steps. If this keeps happening, please
            tell your instructor.
          </p>
          <Button size="sm" variant="outline" className="mt-2" onClick={props.onRetryRegion}>
            Try again
          </Button>
        </AlertDescription>
      </Alert>
    );
  if (!region) return <p className="text-sm text-muted-foreground">Loading the genome view…</p>;
  return (
    <>
      <ul className="hints grid gap-2 text-sm sm:grid-cols-3">
        <li>The amber line is the mPing site. Use “Zoom to site” and hover the gene parts around it (or press [ and ] in the view).</li>
        <li>Check each gene's arrow before deciding between upstream and downstream.</li>
        <li>The ruler and the feature table give coordinates if you want to measure a distance.</li>
      </ul>
      <a
        href={`#${ANSWER_ID}`}
        className="sr-only rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground focus:not-sr-only focus:inline-block"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById(ANSWER_ID)?.focus();
        }}
      >
        Skip to your answer
      </a>
      <GenomeBrowser key={region.locusId} region={region} />
      <div id={ANSWER_ID} tabIndex={-1} className="scroll-mt-4 outline-none">
        {state.phase === "evidence" ? (
          <AnswerForm key={`${props.entryId}|${state.log.length}`} region={region} error={props.error} onSubmit={props.onSubmit} />
        ) : (
          <Recorded key={props.entryId} state={state} region={region} error={props.error} onReconcile={props.onReconcile} onComplete={props.onComplete} />
        )}
      </div>
    </>
  );
}

const ANSWER_ID = "location-answer";
const geneIdsOf = (region: Region) => region.genes.map((g) => g.id);

function AnswerForm(props: { region: Region; error: string | null; onSubmit: (a: LocationAnswer, justification: string) => void }) {
  const [draft, setDraft] = useState<Draft>({});
  const [text, setText] = useState("");
  const answer = draftAnswer(draft);
  const n = letters(text);
  const enough = n >= MIN_TEXT_CHARS;
  const justId = useId();
  return (
    <form
      className="space-y-4 rounded-xl border p-4"
      data-testid="location-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (answer && enough) props.onSubmit(answer, text);
      }}
    >
      <h3 className="font-display text-lg font-semibold">Your answer</h3>
      <LocationFields draft={draft} onChange={setDraft} geneIds={geneIdsOf(props.region)} groupLabel="Where is the site?" geneLabel="Nearest gene" />
      <div className="space-y-1.5">
        <Label htmlFor={justId}>How did you decide?</Label>
        <Textarea
          id={justId}
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={3}
          aria-describedby={`${justId}-count`}
          placeholder="e.g. which gene part the amber line crosses, or how far it is from the nearest gene and which way that gene points."
        />
        <p id={`${justId}-count`} className={`text-xs ${enough ? "text-muted-foreground" : "text-amber-700 dark:text-amber-400"}`} aria-live="polite">
          {n} / {MIN_TEXT_CHARS} letters{enough ? " ✓" : ` — write at least ${MIN_TEXT_CHARS} (spaces don't count)`}
        </p>
      </div>
      {props.error && (
        <Alert variant="destructive">
          <AlertDescription>{props.error}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="lg" disabled={!answer || !enough}>
          Submit my location answer
        </Button>
        <span className="text-xs text-muted-foreground">The app's own answer is shown only after you submit.</span>
      </div>
    </form>
  );
}

function Recorded(props: {
  state: LocationState;
  region: Region;
  error: string | null;
  onReconcile: (text: string, final: LocationAnswer) => void;
  onComplete: () => void;
}) {
  const { state, region } = props;
  const app = locationWorkflow.visibleApp(state);
  const reconcile = locationWorkflow.needsReconciliation(state);
  const [text, setText] = useState("");
  const [draft, setDraft] = useState<Draft>({});
  const final = draftAnswer(draft);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const finishRef = useRef<HTMLButtonElement>(null);
  const doneRef = useRef<HTMLParagraphElement>(null);
  const recId = useId();

  // Focus follows the workflow. Submit and reveal happen together, so this panel mounts already revealed: move
  // focus (and the view) to the reveal heading once; then reconciled → finish button; complete → done message.
  useEffect(() => {
    const h = headingRef.current;
    // Not when a revealed answer is restored on returning to the site (last action "resume").
    if (!h || state.phase !== "revealed" || state.log.at(-1)?.action !== "reveal") return;
    h.focus({ preventScroll: true });
    const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    h.scrollIntoView({ block: "start", behavior: smooth ? "smooth" : "auto" });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on mount
  }, []);
  useEffect(() => {
    if (state.phase === "complete") doneRef.current?.focus();
  }, [state.phase]);
  const reconciled = state.reconciliation !== undefined;
  useEffect(() => {
    if (reconciled && state.phase === "revealed") finishRef.current?.focus();
  }, [reconciled, state.phase]);

  const student = state.answer!;
  const diff = app ? locationDifferences(student, app) : null;
  const agree = diff ? !diff.category && !diff.gene : false;

  return (
    <div className="space-y-5">
      <div className="space-y-2 text-sm" data-testid="student-location">
        <p>
          <span className="eyebrow mr-2">Your answer</span>
          <strong>{describeLocationAnswer(student)}</strong>
        </p>
        <blockquote className="border-l-2 border-primary/40 pl-3 text-muted-foreground italic">{state.justification}</blockquote>
      </div>

      {app && (
        <div className="space-y-4" data-testid="location-reveal">
          <h3 ref={headingRef} tabIndex={-1} className="font-display scroll-mt-4 text-lg font-semibold outline-none">
            What the gene models say
          </h3>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="rounded-xl border p-4">
              <p className="eyebrow">You said</p>
              <p className="font-display text-lg font-semibold">{describeLocationAnswer(student)}</p>
            </div>
            <div className="loc-reveal rounded-xl border-2 border-primary/60 p-4" data-testid="app-location" data-category={app.category} data-gene={app.geneId ?? ""}>
              <p className="eyebrow">The gene models say</p>
              <p className="font-display text-lg font-semibold">{describeLocationAnswer(app)}</p>
            </div>
          </div>
          <p className="text-sm" data-testid="location-explanation">
            {explainLocation(app, region)}
          </p>
          <p className="text-sm">
            {agree ? <Badge className="mr-2">Same answer</Badge> : <Badge variant="destructive" className="mr-2">Different answers</Badge>}
            {agree
              ? "You read the genome view the same way as the app."
              : `Your ${diff!.category && diff!.gene ? "location and gene both differ" : diff!.category ? "location differs" : "gene differs"}. Look at the genome view again and explain the difference.`}
          </p>

          {reconcile && (
            <form
              className="space-y-3 rounded-xl border border-amber-500/50 p-4"
              onSubmit={(e) => {
                e.preventDefault();
                if (final && letters(text) >= MIN_TEXT_CHARS) props.onReconcile(text, final);
              }}
            >
              <h4 className="font-display text-base font-semibold">Reconcile the two answers</h4>
              <div className="space-y-1.5">
                <Label htmlFor={recId}>Why do the answers differ?</Label>
                <Textarea
                  id={recId}
                  rows={3}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  aria-describedby={`${recId}-count`}
                  placeholder="e.g. I measured from the wrong end of the gene: it points left, so its start is on the right."
                />
                <p id={`${recId}-count`} className="text-xs text-muted-foreground" aria-live="polite">
                  {letters(text)} / {MIN_TEXT_CHARS} letters
                </p>
              </div>
              <LocationFields draft={draft} onChange={setDraft} geneIds={geneIdsOf(region)} groupLabel="Your final answer" geneLabel="Final nearest gene" />
              {props.error && (
                <Alert variant="destructive">
                  <AlertDescription>{props.error}</AlertDescription>
                </Alert>
              )}
              <Button type="submit" disabled={!final || letters(text) < MIN_TEXT_CHARS}>
                Save my location reconciliation
              </Button>
            </form>
          )}

          {state.phase === "revealed" && !reconcile && (
            <Button ref={finishRef} size="lg" onClick={props.onComplete}>
              Finish the location step
            </Button>
          )}
          {state.phase === "complete" && (
            <p ref={doneRef} tabIndex={-1} className="done rounded-xl p-4 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring" data-testid="location-complete">
              <strong>Done.</strong> Your final location: <strong>{state.final ? describeLocationAnswer(state.final) : "—"}</strong>.
              {state.reconciliation ? " Your reconciliation is saved with it." : ""} Next, open the sequencing read for this site.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

