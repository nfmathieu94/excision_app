import { useEffect, useMemo, useRef, useState } from "react";
import { APP_NAME } from "@/core/meta";
import { AbifError, parseAbif, sha256Hex, type Trace } from "@/core/abif";
import type { BaseRange } from "@/core/chromatogram";
import type { CallResult, CallType, Orientation } from "@/core/classify";
import type { AnalysisRequest } from "@/core/analysis";
import { alignmentRows, junctionTraceRange, junctionWindow } from "@/core/alignmentLayout";
import {
  initialInterpretation,
  InterpretationError,
  locationUnlocked,
  interpretationReducer,
  type InterpretationAction,
  type InterpretationState,
} from "@/core/interpretation";
import { appLocation, locationWorkflow, type LocationAction, type LocationAnswer, type LocationState } from "@/core/locationAnswer";
import { DEFAULT_SETTINGS, type AnalysisSettings } from "@/core/settings";
import { mottTrim } from "@/core/trim";
import type { Demo, Region } from "@/core/schema";
import { analyze } from "@/workers/client";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Chromatogram } from "./Chromatogram";
import { AlignmentView, ALIGNMENT_FLANK } from "./AlignmentView";
import { AdvancedSettings } from "./AdvancedSettings";
import { InterpretationPanel } from "./InterpretationPanel";
import { LocationStep } from "./LocationStep";
import { LocusPicker, type Selection } from "./LocusPicker";
import { RevealPanel } from "./RevealPanel";
import { StepCard } from "./StepCard";
import { Term } from "./Term";
import { TraceLoader, type LoadedTrace } from "./TraceLoader";
import { loadAppData, loadDemoFile, loadLocus, loadRegion, type AppData } from "./data";

/** Wait this long after the last trim/settings change before re-running the analysis. */
const ANALYSIS_DEBOUNCE_MS = 200;
/** Bases either side of the TSD highlighted on the chromatogram. */
const HIGHLIGHT_PAD = 3;

interface LoadedFile {
  trace: Trace;
  info: LoadedTrace;
}
interface ToolLogEntry {
  n: number;
  tool: string;
  detail: string;
}
interface AnalysisState {
  request: AnalysisRequest;
  attempt: number;
  result?: CallResult;
  error?: string;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Read bases at the junction of the best alignment, as a forward-trace base range (for the chromatogram). */
function junctionHighlight(r: CallResult | null): BaseRange | undefined {
  const best = r?.best;
  if (!r || !best || !r.alleles) return undefined;
  const allele = best.kind === "empty" ? r.alleles.empty : r.alleles.inserted[best.insertedIndex ?? 0];
  if (!allele) return undefined;
  const read = r.reads[best.orientation];
  const cols = alignmentRows(best.alignment, read, allele, junctionWindow(allele, best.alignment, ALIGNMENT_FLANK)).columns;
  return junctionTraceRange(cols, read.originalIndex, HIGHLIGHT_PAD) ?? undefined;
}

export function App() {
  const [data, setData] = useState<AppData | null>(null);
  const [dataError, setDataError] = useState<string | null>(null);
  useEffect(() => {
    loadAppData().then(setData, (e) => setDataError(errorText(e)));
  }, []);

  // Step 1: selection and its locus.
  const [selection, setSelection] = useState<Selection>({});
  const entry = useMemo(
    () => (selection.entryId ? (data?.entries.find((e) => e.entryId === selection.entryId) ?? null) : null),
    [data, selection.entryId],
  );
  const [locusState, setLocusState] = useState<{ file: string; locus?: AnalysisRequest["locus"]; error?: string } | null>(null);
  useEffect(() => {
    if (!entry) return;
    let alive = true;
    loadLocus(entry.locusFile).then(
      (locus) => alive && setLocusState({ file: entry.locusFile, locus }),
      (e) => alive && setLocusState({ file: entry.locusFile, error: errorText(e) }),
    );
    return () => {
      alive = false;
    };
  }, [entry]);
  const locus = entry && locusState?.file === entry.locusFile ? (locusState.locus ?? null) : null;
  const locusError = entry && locusState?.file === entry.locusFile ? (locusState.error ?? null) : null;

  // Step 7: where the site is in the genome (gene models around it), recorded then revealed. One state per site
  // (entryId): switching sites shows that site's own state, and coming back restores it (a revealed answer stays
  // locked); the return is logged as "resume".
  // The genome step stays locked (nothing fetched or computed) until the footprint interpretation is complete.
  const [interp, setInterpState] = useState<InterpretationState>(initialInterpretation);
  const unlocked = locationUnlocked(interp);
  const [regionAttempt, setRegionAttempt] = useState(0);
  const [regionState, setRegionState] = useState<{ file: string; attempt: number; region?: Region; error?: string } | null>(null);
  useEffect(() => {
    if (!entry || !unlocked) return;
    let alive = true;
    loadRegion(entry.locusFile).then(
      (region) => alive && setRegionState({ file: entry.locusFile, attempt: regionAttempt, region }),
      (e) => alive && setRegionState({ file: entry.locusFile, attempt: regionAttempt, error: errorText(e) }),
    );
    return () => {
      alive = false;
    };
  }, [entry, unlocked, regionAttempt]);
  const regionCurrent = unlocked && entry && regionState?.file === entry.locusFile && regionState.attempt === regionAttempt ? regionState : null;
  const region = regionCurrent?.region ?? null;
  const regionError = regionCurrent?.error ?? null;
  type LocEntry = { state: LocationState; error: string | null };
  const [locByEntry, setLocByEntry] = useState<ReadonlyMap<string, LocEntry>>(() => new Map());
  const locCurrent: LocEntry = (entry && locByEntry.get(entry.entryId)) || { state: locationWorkflow.initial(), error: null };
  /** Entering a site whose location answer was already submitted: log the return visit. */
  const visitLocation = (entryId: string | undefined) => {
    if (!entryId) return;
    setLocByEntry((m) => {
      const cur = m.get(entryId);
      if (!cur || cur.state.phase === "evidence") return m;
      return new Map(m).set(entryId, { state: locationWorkflow.reducer(cur.state, { type: "resume" }), error: null });
    });
  };
  // Location actions come only from event handlers (no async callbacks), so the render's state is current.
  const actLocation = (...actions: LocationAction[]) => {
    if (!entry) return;
    const id = entry.entryId;
    try {
      const state = actions.reduce(locationWorkflow.reducer, locCurrent.state);
      setLocByEntry((m) => new Map(m).set(id, { state, error: null }));
    } catch (e) {
      if (!(e instanceof InterpretationError)) throw e;
      const error = e.message;
      setLocByEntry((m) => new Map(m).set(id, { ...locCurrent, error }));
    }
  };
  const submitLocation = (answer: LocationAnswer, justification: string) => {
    if (!region) return;
    // The app's location is computed only now, after the student has committed.
    actLocation({ type: "submit", answer, justification }, { type: "reveal", app: appLocation(region) });
  };
  const loc = locCurrent.state;
  const locationStatus =
    loc.phase === "revealed"
      ? loc.reconciliation
        ? "Your location reconciliation was saved. Use Finish the location step when you are ready."
        : "Your location answer was saved. The app's location is shown below it."
      : loc.phase === "complete"
        ? "Location step finished. Your final location is saved."
        : "";

  // Steps 2-4: the read and the troubleshooting tools.
  const [file, setFile] = useState<LoadedFile | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRequest = useRef(0);
  const [trim, setTrim] = useState<BaseRange>({ start: 0, end: 0 });
  const [settings, setSettings] = useState<AnalysisSettings>(DEFAULT_SETTINGS);
  const [forceOrientation, setForceOrientation] = useState<Orientation | undefined>(undefined);
  const [showSecondary, setShowSecondary] = useState(false);
  const [toolLog, setToolLog] = useState<ToolLogEntry[]>([]);
  const logTool = (tool: string, detail: string) =>
    setToolLog((log) => {
      // Consecutive trim nudges collapse into one entry.
      const last = log[log.length - 1];
      if (last && last.tool === tool && tool === "trim") return [...log.slice(0, -1), { ...last, detail }];
      return [...log, { n: log.length + 1, tool, detail }];
    });

  // Steps 5-6: interpretation. Every transition goes through `act`, which reads the latest state from a ref (no
  // stale closures: the async analysis callback and event handlers may interleave).
  const interpRef = useRef(interp);
  const [interpError, setInterpError] = useState<string | null>(null);
  const setInterp = (next: InterpretationState) => {
    interpRef.current = next;
    setInterpState(next);
  };
  const resetInterpretation = () => {
    setInterp(initialInterpretation());
    setInterpError(null);
  };
  // One interpretation per site + read (entryId|sha256). Switching saves the current one and restores the next
  // (a revealed call stays locked; the return is logged as "resume"); a new pair starts afresh.
  const savedInterps = useRef(new Map<string, InterpretationState>());
  const interpKey = useRef<string | null>(null);
  const switchInterpretation = (entryId: string | undefined, sha256: string | undefined) => {
    const next = `${entryId ?? ""}|${sha256 ?? ""}`;
    if (next === interpKey.current) return;
    if (interpKey.current !== null) savedInterps.current.set(interpKey.current, interpRef.current);
    interpKey.current = next;
    const saved = savedInterps.current.get(next);
    setInterp(saved && saved.phase !== "evidence" ? interpretationReducer(saved, { type: "resume" }) : initialInterpretation());
    setInterpError(null);
  };
  /** Apply one or more actions atomically; returns false (and shows the message) on an InterpretationError. */
  const act = (...actions: InterpretationAction[]): boolean => {
    try {
      setInterp(actions.reduce(interpretationReducer, interpRef.current));
      setInterpError(null);
      return true;
    } catch (e) {
      if (!(e instanceof InterpretationError)) throw e;
      setInterpError(e.message);
      return false;
    }
  };

  // Analysis in the worker, debounced; only the latest request may update state.
  const request = useMemo<AnalysisRequest | null>(
    () =>
      file && entry && locus && data
        ? { trace: file.trace, entry, locus, mping: data.mping, settings, trim, ...(forceOrientation ? { forceOrientation } : {}) }
        : null,
    [file, entry, locus, data, settings, trim, forceOrientation],
  );
  const [analysis, setAnalysis] = useState<AnalysisState | null>(null);
  /** Bumped by "Try again" to re-run an unchanged request. */
  const [attempt, setAttempt] = useState(0);
  const latest = useRef<{ request: AnalysisRequest | null; attempt: number }>({ request: null, attempt: 0 });
  useEffect(() => {
    const mine = { request, attempt };
    latest.current = mine;
    if (!request) return;
    const t = setTimeout(() => {
      analyze(request).then(
        (result) => {
          if (latest.current !== mine) return;
          setAnalysis({ request, attempt, result });
          // A submitted call waiting for its analysis is revealed as soon as the analysis arrives.
          const s = interpRef.current;
          if (s.phase === "submitted") setInterp(interpretationReducer(s, { type: "reveal", automatic: result }));
        },
        (e) => latest.current === mine && setAnalysis({ request, attempt, error: errorText(e) }),
      );
    }, ANALYSIS_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [request, attempt]);
  const fresh = analysis !== null && analysis.request === request && analysis.attempt === attempt;
  // Keep showing the previous result for the same read and site while a re-run is pending (no flicker).
  const result =
    analysis?.result && file && analysis.request.trace === file.trace && analysis.request.entry === entry ? analysis.result : null;
  const analysisError = fresh ? (analysis.error ?? null) : null;
  const highlight = useMemo(() => junctionHighlight(result), [result]);

  const demo = data?.demos.find((d) => d.id === file?.info.demoId);

  const changeSelection = (s: Selection) => {
    setSelection(s);
    if (s.entryId !== selection.entryId) {
      visitLocation(s.entryId);
      switchInterpretation(s.entryId, file?.info.sha256);
      setForceOrientation(undefined);
    }
  };

  /** Load a trace; only the newest request (file or example) may update state. `select` is applied together with
   *  the trace so the analysis never runs on a new site with the old read (or the reverse). */
  const loadTrace = async (getBuffer: () => Promise<ArrayBuffer>, fileName: string, opts: { demoId?: string; select?: Selection } = {}) => {
    const id = ++fileRequest.current;
    setBusy(true);
    try {
      const buf = await getBuffer();
      const trace = parseAbif(buf, fileName);
      const sha256 = await sha256Hex(buf);
      if (id !== fileRequest.current) return;
      if (opts.select) {
        setSelection(opts.select);
        if (opts.select.entryId !== selection.entryId) visitLocation(opts.select.entryId);
      }
      setFile({ trace, info: { fileName, sha256, bases: trace.bases.length, sampleName: trace.sampleName, ...(opts.demoId ? { demoId: opts.demoId } : {}) } });
      setTrim(mottTrim(trace.quals, settings.trimCutoff));
      setForceOrientation(undefined);
      setShowSecondary(false);
      setToolLog([]);
      setFileError(null);
      switchInterpretation(opts.select?.entryId ?? selection.entryId, sha256);
    } catch (e) {
      if (id !== fileRequest.current) return;
      if (!(e instanceof AbifError)) console.error(e);
      setFile(null);
      setFileError(
        e instanceof AbifError
          ? `${e.message} Make sure you picked the .ab1 file that came from the sequencing facility.`
          : `Could not open ${fileName}: ${errorText(e)}`,
      );
    } finally {
      if (id === fileRequest.current) setBusy(false);
    }
  };

  const openFile = (f: File) => loadTrace(() => f.arrayBuffer(), f.name);

  const openDemo = (d: Demo) => {
    const e = data?.entries.find((x) => x.entryId === d.entryId);
    if (!e) {
      setFileError("This example's site is missing from the site list, so it cannot be opened. Please tell your instructor.");
      return;
    }
    void loadTrace(() => loadDemoFile(d.file), d.file, {
      demoId: d.id,
      select: { population: e.population, line: e.line, entryId: e.entryId },
    });
  };

  const changeTrim = (t: BaseRange) => {
    setTrim(t);
    logTool("trim", `kept bases ${t.start + 1}–${t.end}`);
  };

  const changeSettings = (s: AnalysisSettings, what: string) => {
    if (s.trimCutoff !== settings.trimCutoff && file) setTrim(mottTrim(file.trace.quals, s.trimCutoff));
    setSettings(s);
    logTool("settings", what);
  };

  const currentOrientation: Orientation | undefined = forceOrientation ?? result?.best?.orientation;
  const flipOrientation = () => {
    const next: Orientation = currentOrientation === "reverse" ? "forward" : "reverse";
    setForceOrientation(next);
    logTool("orientation", `forced ${next}`);
  };

  const ready = Boolean(file && entry && locus);
  const revealed = interp.phase === "revealed" || interp.phase === "complete";

  // Screen-reader announcements for the interpretation workflow.
  const statusMessage =
    interp.phase === "submitted"
      ? analysisError
        ? "Your interpretation was saved, but the automatic analysis could not finish. Try again or start over."
        : "Your interpretation was saved. Waiting for the automatic analysis."
      : interp.phase === "revealed"
        ? interp.reconciliation
          ? "Your reconciliation was saved. Use Finish this site when you are ready."
          : "Your interpretation was saved. The automatic analysis is shown below."
        : interp.phase === "complete"
          ? "Finished. Your final call is saved."
          : "";

  // On reveal, move focus (and the view) to the step-6 heading.
  const step6Heading = useRef<HTMLHeadingElement>(null);
  const prevPhase = useRef(interp.phase);
  const lastAction = interp.log.at(-1)?.action;
  useEffect(() => {
    const prev = prevPhase.current;
    prevPhase.current = interp.phase;
    // Not when a revealed call is restored on returning to a site/read (last action "resume").
    if (interp.phase !== "revealed" || prev === "revealed" || lastAction !== "reveal") return;
    const h = step6Heading.current;
    if (!h) return;
    h.focus({ preventScroll: true });
    const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    h.scrollIntoView({ block: "start", behavior: smooth ? "smooth" : "auto" });
  }, [interp.phase, lastAction]);

  return (
    <div className="app-shell min-h-dvh">
      <header className="mx-auto max-w-5xl px-4 pt-8 pb-4 sm:px-6 sm:pt-12">
        <p className="eyebrow">Rice genetics lab · Sanger read explorer</p>
        <h1 className="font-display mt-1 text-4xl font-semibold tracking-tight sm:text-5xl">{APP_NAME}</h1>
        <p className="mt-3 max-w-2xl text-base text-muted-foreground">
          mPing is a small jumping gene in rice. When it jumps out of a site it can leave a{" "}
          <Term k="footprint">footprint</Term>. Use your sequencing read to work out what happened at one site — then
          compare your answer with the app's.
        </p>
      </header>

      <main className="mx-auto max-w-5xl space-y-5 px-4 pb-16 sm:px-6">
        <p data-testid="interpretation-status" role="status" aria-live="polite" className="sr-only">
          {statusMessage}
        </p>
        <p data-testid="location-status" role="status" aria-live="polite" className="sr-only">
          {locationStatus}
        </p>
        {dataError && (
          <Alert variant="destructive">
            <AlertTitle>The site data could not be loaded</AlertTitle>
            <AlertDescription>{dataError} Try reloading the page.</AlertDescription>
          </Alert>
        )}

        <StepCard n={1} title="Pick your RIL and site" state={entry ? "done" : "active"} lede="Choose the population, the recombinant inbred line (RIL) you sequenced, and the mPing site.">
          {data ? (
            <LocusPicker entries={data.entries} selection={selection} onChange={changeSelection} entry={entry} locus={locus} locusError={locusError} />
          ) : (
            !dataError && <p className="text-sm text-muted-foreground">Loading sites…</p>
          )}
        </StepCard>

        <StepCard n={2} title="Open your sequencing file" state={file ? "done" : "active"} lede="The .ab1 file from the sequencing facility for this RIL and site.">
          <TraceLoader demos={data?.demos ?? []} loaded={file?.info ?? null} error={fileError} busy={busy} onFile={openFile} onDemo={openDemo} />
        </StepCard>

        <StepCard
          n={3}
          title="Inspect the chromatogram"
          state={file ? "active" : "todo"}
          lede={
            <>
              The <Term k="chromatogram">chromatogram</Term> is the raw signal behind every base.
            </>
          }
        >
          {file ? (
            <>
              <ul className="hints grid gap-2 text-sm sm:grid-cols-3">
                <li>Clean reads have single, sharp, evenly spaced peaks.</li>
                <li>
                  The ends are usually messy; the shaded parts are <Term k="trim">trimmed</Term> off and not used.
                </li>
                <li>A yellow band marks the read bases at the mPing site when the read reaches it. Look closely there.</li>
              </ul>
              <Chromatogram trace={file.trace} trim={trim} onTrimChange={changeTrim} highlight={highlight} />
              <p className="text-xs text-muted-foreground">
                Grey bars under the peaks are <Term k="quality">quality scores</Term>. Changing the trim re-runs the
                analysis.
              </p>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">Open a file or an example in step 2 to see its chromatogram.</p>
          )}
        </StepCard>

        <StepCard
          n={4}
          title="Compare with the expected sequences"
          state={result ? "active" : "todo"}
          lede={
            <>
              An <Term k="alignment">alignment</Term> lines up your read with the two possible{" "}
              <Term k="allele">alleles</Term> around the site.
            </>
          }
        >
          {!ready && (
            <p className="text-sm text-muted-foreground">
              {file ? "Pick the RIL and site in step 1 to compare this read." : "Pick a site and open a read first."}
            </p>
          )}
          {ready && !result && !analysisError && <p className="text-sm text-muted-foreground">Lining up your read…</p>}
          {analysisError && (
            <Alert variant="destructive">
              <AlertTitle>The analysis could not run</AlertTitle>
              <AlertDescription>{analysisError}</AlertDescription>
            </Alert>
          )}
          {result && entry && (
            <>
              <div className="tools flex flex-wrap items-center gap-2 rounded-xl bg-muted/60 p-2" role="group" aria-label="Troubleshooting tools">
                <span className="eyebrow px-1">Troubleshoot</span>
                <Button variant="outline" size="sm" onClick={flipOrientation}>
                  Flip orientation
                </Button>
                {forceOrientation && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setForceOrientation(undefined);
                      logTool("orientation", "let the app choose");
                    }}
                  >
                    Let the app choose the strand
                  </Button>
                )}
                <Button
                  variant={showSecondary ? "default" : "outline"}
                  size="sm"
                  aria-pressed={showSecondary}
                  onClick={() => {
                    setShowSecondary((v) => !v);
                    logTool("second peaks", showSecondary ? "hidden" : "shown");
                  }}
                >
                  {showSecondary ? "Hide second peaks" : "Show second peaks"}
                </Button>
                <span className="text-xs text-muted-foreground">
                  Strand: {forceOrientation ? `${forceOrientation} (you chose)` : `${result.best?.orientation ?? "—"} (app chose)`}. To
                  change the trim, use step 3.
                </span>
              </div>
              <AlignmentView result={result} chrom={locus?.chrom ?? ""} showSecondary={showSecondary} maxSecondaryRatio={settings.maxSecondaryRatio} />
              {!fresh && <p className="text-xs text-muted-foreground" aria-live="polite">Updating…</p>}
              {toolLog.length > 0 && (
                <details className="text-xs text-muted-foreground">
                  <summary className="cursor-pointer">Your troubleshooting log ({toolLog.length})</summary>
                  <ol className="mt-1 list-decimal pl-5" data-testid="tool-log">
                    {toolLog.map((t) => (
                      <li key={t.n}>
                        {t.tool}: {t.detail}
                      </li>
                    ))}
                  </ol>
                </details>
              )}
            </>
          )}
          {ready && <AdvancedSettings settings={settings} onChange={changeSettings} error={null} />}
        </StepCard>

        <StepCard n={5} title="Your interpretation" state={interp.phase === "evidence" ? (ready ? "active" : "todo") : "done"} lede="Decide what happened at this site before you see the app's answer.">
          <InterpretationPanel
            key={`${file?.info.sha256 ?? ""}|${entry?.entryId ?? ""}|${interp.phase === "evidence" ? interp.log.length : "locked"}`}
            state={interp}
            ready={ready}
            error={interp.phase === "evidence" ? interpError : null}
            analysisError={analysisError}
            onSubmit={(call: CallType, justification: string) => {
              const submit: InterpretationAction = { type: "submit", call, justification };
              if (fresh && analysis.result) act(submit, { type: "reveal", automatic: analysis.result });
              else act(submit);
            }}
            onRetry={() => setAttempt((n) => n + 1)}
            onStartOver={resetInterpretation}
          />
          {/* Before the reveal only: once the automatic call is shown, the student's call is locked. A new site or
              read still resets it automatically. */}
          {interp.phase === "submitted" && (
            <Button variant="ghost" size="sm" onClick={resetInterpretation}>
              Start over
            </Button>
          )}
        </StepCard>

        <StepCard n={6} headingRef={step6Heading} title="Compare with the automatic analysis" state={revealed ? "active" : "todo"} lede="The app's own call, the evidence it used, and where you agree or differ.">
          {revealed ? (
            <RevealPanel
              key={`${file?.info.sha256 ?? ""}|${entry?.entryId ?? ""}`}
              state={interp}
              result={result}
              stale={!fresh}
              demo={demo}
              settings={settings}
              error={interpError}
              onReconcile={(text, finalCall) => act({ type: "reconcile", text, finalCall })}
              onComplete={() => act({ type: "complete" })}
            />
          ) : (
            <p className="text-sm text-muted-foreground">Locked until you submit your interpretation in step 5.</p>
          )}
        </StepCard>
        <StepCard
          n={7}
          title="Where is the site in the genome?"
          state={!unlocked || !entry ? "todo" : loc.phase === "complete" ? "done" : "active"}
          lede="The rice gene models around your site. Work out where the site lies relative to the genes before you see the app's answer."
        >
          {unlocked ? (
          <LocationStep
            entryId={entry?.entryId ?? ""}
            onRetryRegion={() => setRegionAttempt((n) => n + 1)}
            hasSite={entry !== null}
            region={region}
            regionError={regionError}
            state={loc}
            error={locCurrent.error}
            onSubmit={submitLocation}
            onReconcile={(text, final) => actLocation({ type: "reconcile", text, final })}
            onComplete={() => actLocation({ type: "complete" })}
          />
          ) : (
            <p data-testid="location-locked" className="text-sm text-muted-foreground">
              Finish your footprint interpretation first; then place the site in its genomic context.
            </p>
          )}
        </StepCard>
      </main>
    </div>
  );
}
