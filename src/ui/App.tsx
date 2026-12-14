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
  interpretationReducer,
  type InterpretationAction,
  type InterpretationState,
} from "@/core/interpretation";
import { DEFAULT_SETTINGS, type AnalysisSettings } from "@/core/settings";
import { mottTrim } from "@/core/trim";
import type { Demo } from "@/core/schema";
import { analyze } from "@/workers/client";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Chromatogram } from "./Chromatogram";
import { AlignmentView, ALIGNMENT_FLANK } from "./AlignmentView";
import { AdvancedSettings } from "./AdvancedSettings";
import { InterpretationPanel } from "./InterpretationPanel";
import { LocusPicker, type Selection } from "./LocusPicker";
import { RevealPanel } from "./RevealPanel";
import { StepCard } from "./StepCard";
import { Term } from "./Term";
import { TraceLoader, type LoadedTrace } from "./TraceLoader";
import { loadAppData, loadDemoFile, loadLocus, type AppData } from "./data";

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

  // Step 2-4: the read and the troubleshooting tools.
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

  // Steps 5-6: interpretation.
  const [interp, setInterp] = useState<InterpretationState>(initialInterpretation);
  const [interpError, setInterpError] = useState<string | null>(null);
  const resetInterpretation = () => {
    setInterp(initialInterpretation());
    setInterpError(null);
  };
  const act = (a: InterpretationAction) => {
    try {
      setInterp(interpretationReducer(interp, a));
      setInterpError(null);
    } catch (e) {
      if (!(e instanceof InterpretationError)) throw e;
      setInterpError(e.message);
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
  const latest = useRef<AnalysisRequest | null>(null);
  useEffect(() => {
    latest.current = request;
    if (!request) return;
    const t = setTimeout(() => {
      analyze(request).then(
        (result) => {
          if (latest.current !== request) return;
          setAnalysis({ request, result });
          // A submitted call waiting for its analysis is revealed as soon as the analysis arrives.
          setInterp((s) => (s.phase === "submitted" ? interpretationReducer(s, { type: "reveal", automatic: result }) : s));
        },
        (e) => latest.current === request && setAnalysis({ request, error: errorText(e) }),
      );
    }, ANALYSIS_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [request]);
  const fresh = analysis !== null && analysis.request === request;
  // Keep showing the previous result for the same read and site while a re-run is pending (no flicker).
  const result =
    analysis?.result && file && analysis.request.trace === file.trace && analysis.request.entry === entry ? analysis.result : null;
  const analysisError = fresh ? (analysis.error ?? null) : null;
  const highlight = useMemo(() => junctionHighlight(result), [result]);

  const demo = data?.demos.find((d) => d.id === file?.info.demoId);

  const changeSelection = (s: Selection) => {
    setSelection(s);
    if (s.entryId !== selection.entryId) {
      resetInterpretation();
      setForceOrientation(undefined);
    }
  };

  const openBuffer = async (buf: ArrayBuffer, fileName: string, demoId?: string) => {
    const id = ++fileRequest.current;
    try {
      const trace = parseAbif(buf, fileName);
      const sha256 = await sha256Hex(buf);
      if (id !== fileRequest.current) return;
      setFile({ trace, info: { fileName, sha256, bases: trace.bases.length, sampleName: trace.sampleName, ...(demoId ? { demoId } : {}) } });
      setTrim(mottTrim(trace.quals, settings.trimCutoff));
      setForceOrientation(undefined);
      setShowSecondary(false);
      setToolLog([]);
      setFileError(null);
      resetInterpretation();
    } catch (e) {
      if (id !== fileRequest.current) return;
      if (!(e instanceof AbifError)) console.error(e);
      setFile(null);
      setFileError(
        e instanceof AbifError
          ? `${e.message} Make sure you picked the .ab1 file that came from the sequencing facility.`
          : `Could not read ${fileName}.`,
      );
    }
  };

  const openFile = async (f: File) => {
    setBusy(true);
    try {
      await openBuffer(await f.arrayBuffer(), f.name);
    } finally {
      setBusy(false);
    }
  };

  const openDemo = async (d: Demo) => {
    const e = data?.entries.find((x) => x.entryId === d.entryId);
    if (e) changeSelection({ population: e.population, line: e.line, entryId: e.entryId });
    setBusy(true);
    try {
      await openBuffer(await loadDemoFile(d.file), d.file, d.id);
    } catch (err) {
      setFileError(errorText(err));
    } finally {
      setBusy(false);
    }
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
                <li>
                  {highlight
                    ? "The yellow band marks the read bases at the mPing site. Look closely there."
                    : "Once a site is picked, a yellow band marks the read bases at the mPing site."}
                </li>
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
        </StepCard>

        <StepCard n={5} title="Your interpretation" state={interp.phase === "evidence" ? (ready ? "active" : "todo") : "done"} lede="Decide what happened at this site before you see the app's answer.">
          <InterpretationPanel
            key={`${file?.info.sha256 ?? ""}|${entry?.entryId ?? ""}|${interp.phase === "evidence" ? interp.log.length : "locked"}`}
            state={interp}
            ready={ready}
            error={interp.phase === "evidence" ? interpError : null}
            onSubmit={(call: CallType, justification: string) => {
              try {
                let s = interpretationReducer(interp, { type: "submit", call, justification });
                if (fresh && analysis.result) s = interpretationReducer(s, { type: "reveal", automatic: analysis.result });
                setInterp(s);
                setInterpError(null);
              } catch (e) {
                if (!(e instanceof InterpretationError)) throw e;
                setInterpError(e.message);
              }
            }}
          />
          {interp.phase !== "evidence" && (
            <Button variant="ghost" size="sm" onClick={resetInterpretation}>
              Start over
            </Button>
          )}
        </StepCard>

        <StepCard n={6} title="Compare with the automatic analysis" state={revealed ? "active" : "todo"} lede="The app's own call, the evidence it used, and where you agree or differ.">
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
          <AdvancedSettings settings={settings} onChange={changeSettings} error={null} />
        </StepCard>
      </main>
    </div>
  );
}
