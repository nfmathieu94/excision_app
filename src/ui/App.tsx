import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { appLocation, explainLocation, locationWorkflow, type LocationAction, type LocationAnswer, type LocationState } from "@/core/locationAnswer";
import {
  browserStorage,
  clearWork,
  emptySite,
  emptyWork,
  evidenceOf,
  frozenEvidence,
  interpretationKey,
  isFurther,
  loadWork,
  mergeWork,
  restoredInterpretations,
  saveWorkMerged,
  STORAGE_KEY,
  storageWarning,
  withFrozenEvidence,
  snapshotBasis,
  type ReadEvidence,
  answerTexts,
  setSiteAnswer,
  setSiteLocation,
  siteFootprintComplete,
  upsertRead,
  type ReadWork,
  type SavedWork,
  type SiteWork,
  type ToolLogEntry,
} from "@/core/persistence";
import { msaRowSource, frozenRequest } from "@/core/msaEvidence";
import { buildMsaInput, type MsaInput, type MsaReadSource } from "@/core/msaInput";
import { alignmentExcerpt, buildReport, MAX_REPORT_FILE_BYTES, parseReport, siteInfo, type ReportMsa, type ReportV1 } from "@/core/report";
import { CALL_INFO } from "@/core/presentation";
import { CONTENT, lookupGeneIds, questionState, visibleQuestions, type Placement } from "@/core/questions";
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
import { loadAppData, loadDemoFile, loadLocus, loadManifest, loadRegion, type AppData, type Manifest } from "./data";
import { chromatogramSnapshot } from "./chromatogramSnapshot";
import { ThemePicker } from "./ThemePicker";
import { getThemeState } from "./themeStore";
import { TOKENS } from "@/core/theme";
import { ReportView } from "./ReportView";
import { MsaView } from "./MsaView";
import { GeneLinks, QuestionBlock, ToolCard, OptionalBadge } from "./Questions";

/** Wait this long after the last trim/settings change before re-running the analysis. */
const ANALYSIS_DEBOUNCE_MS = 200;
/** Bases either side of the TSD highlighted on the chromatogram. */
const HIGHLIGHT_PAD = 3;

interface LoadedFile {
  trace: Trace;
  info: LoadedTrace;
}
interface AnalysisState {
  request: AnalysisRequest;
  attempt: number;
  result?: CallResult;
  error?: string;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The student's browser storage (null when blocked); every access goes through persistence.ts (try/catch). */
const storage = browserStorage();

type View = { kind: "workflow" } | { kind: "report"; entryId: string; generatedAt: string } | { kind: "saved"; report: ReportV1 };

const isEmptyWork = (w: SavedWork) => Object.keys(w.sites).length === 0 && !w.student.name && !w.student.section && w.lastEntryId === null;

/** The evidence a footprint call is made on, from the analysis request and its result (frozen at the reveal). */
function evidenceFrom(req: AnalysisRequest, r: CallResult): ReadEvidence {
  return {
    trim: req.trim ?? r.trim,
    settings: req.settings ?? DEFAULT_SETTINGS,
    alignmentExcerpt: alignmentExcerpt(r, req.locus.chrom),
    orientation: req.forceOrientation ?? r.best?.orientation ?? null,
    orientationChosenBy: req.forceOrientation ? "student" : "app",
  };
}

/** A read's status in plain words, for the list of reads saved for a site. */
function readStatus(r: ReadWork): string {
  const s = r.interpretation;
  if (s.phase === "complete") return `finished · final call ${s.finalCall ? CALL_INFO[s.finalCall].label : "—"}`;
  if (s.phase === "revealed") return "app's call shown, not finished";
  if (s.phase === "submitted") return "your call recorded";
  return "not interpreted yet";
}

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
  // Saved work from this browser (answers, read metadata; never trace contents).
  const [initial] = useState(() => loadWork(storage));
  const [work, setWork] = useState<SavedWork>(initial.work);
  const [noticeDismissed, setNoticeDismissed] = useState(false);
  /** The last save's problem (null = saved): "blocked" = newer-version data in storage, "failed" = write error. */
  const [saveProblem, setSaveProblem] = useState<"failed" | "blocked" | null>(null);
  const lastSaveProblem = useRef<"failed" | "blocked" | null>(null);
  /** Evidence frozen at each read's reveal (key entryId|sha256); the report shows it, not later changes. */
  const [frozen, setFrozen] = useState<ReadonlyMap<string, ReadEvidence>>(() => frozenEvidence(initial.work));
  /** The junction highlight at each read's reveal (memory only: needs the analysis), so the report picture matches the frozen trim. */
  const frozenHighlights = useRef(new Map<string, BaseRange | undefined>());
  /** Reads (entryId|sha256) whose MSA row already holds the analysis made on their frozen evidence (memory only). */
  const msaFrozen = useRef(new Set<string>());
  const freezeEvidence = (key: string | null, ev: ReadEvidence, result: CallResult) => {
    if (key === null) return;
    if (!frozenHighlights.current.has(key)) frozenHighlights.current.set(key, junctionHighlight(result));
    // The analysis revealed now is the one already in the MSA (the request matched this evidence).
    msaFrozen.current.add(key);
    setFrozen((m) => (m.has(key) ? m : new Map(m).set(key, ev)));
  };

  const [data, setData] = useState<AppData | null>(null);
  const [dataError, setDataError] = useState<string | null>(null);
  const [manifest, setManifest] = useState<Manifest | null>(null);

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
  // Open once any read of this site has a finished interpretation (saved reads count after a reload).
  const unlocked = locationUnlocked(interp) || (entry !== null && siteFootprintComplete(work.sites[entry.entryId]));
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
  const [locByEntry, setLocByEntry] = useState<ReadonlyMap<string, LocEntry>>(
    () => new Map(Object.values(initial.work.sites).filter((x) => x.location.phase !== "evidence").map((x) => [x.entryId, { state: x.location, error: null }])),
  );
  /** The explanation shown with the app's location, per site (kept for the report). */
  const [locExplanations, setLocExplanations] = useState<ReadonlyMap<string, string | null>>(
    () => new Map(Object.values(initial.work.sites).map((x) => [x.entryId, x.locationExplanation])),
  );
  useEffect(() => {
    loadAppData().then(
      (d) => {
        setData(d);
        // Come back to the last site the student worked on (its answers are restored below).
        const id = initial.work.lastEntryId;
        const e = id ? d.entries.find((x) => x.entryId === id) : undefined;
        if (!e) return;
        setSelection((s) => (s.entryId ? s : { population: e.population, line: e.line, entryId: e.entryId }));
        setLocByEntry((m) => {
          const cur = m.get(e.entryId);
          if (!cur || cur.state.phase === "evidence") return m;
          return new Map(m).set(e.entryId, { state: locationWorkflow.reducer(cur.state, { type: "resume" }), error: null });
        });
      },
      (e) => setDataError(errorText(e)),
    );
    // Only for the report's data version; the app works without it.
    loadManifest().then(setManifest, () => setManifest(null));
  }, [initial]);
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
  /** Apply location actions atomically; false (and the message shown) when the workflow refuses them. */
  const actLocation = (...actions: LocationAction[]): boolean => {
    if (!entry) return false;
    const id = entry.entryId;
    try {
      const state = actions.reduce(locationWorkflow.reducer, locCurrent.state);
      setLocByEntry((m) => new Map(m).set(id, { state, error: null }));
      return true;
    } catch (e) {
      if (!(e instanceof InterpretationError)) throw e;
      const error = e.message;
      setLocByEntry((m) => new Map(m).set(id, { ...locCurrent, error }));
      return false;
    }
  };
  const submitLocation = (answer: LocationAnswer, justification: string) => {
    if (!region) return;
    // The app's location is computed only now, after the student has committed.
    const app = appLocation(region);
    const id = entry?.entryId;
    // The explanation is kept only once the workflow has accepted the answer.
    if (actLocation({ type: "submit", answer, justification }, { type: "reveal", app }) && id)
      setLocExplanations((m) => new Map(m).set(id, explainLocation(app, region)));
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
  const [restored] = useState(() => restoredInterpretations(initial.work));
  const savedInterps = useRef(restored);
  const interpKey = useRef<string | null>(null);
  /** The read on screen as a saved record (updated after each render), committed to `work` when switching away. */
  const currentReadRef = useRef<{ entryId: string; read: ReadWork } | null>(null);
  /** What is needed to draw the open read's chromatogram snapshot for the report (kept in memory only). */
  const snapshotSource = useRef<{ sha256: string; trace: Trace; trim: BaseRange; highlight: BaseRange | undefined } | null>(null);
  /** sha256 → the picture and the trim it was drawn with ("first-last", 1-based, as printed in the report). */
  const [snapshots, setSnapshots] = useState<ReadonlyMap<string, { url: string; trim: string }>>(() => new Map());
  const captureSnapshot = () => {
    const src = snapshotSource.current;
    if (!src) return;
    // Reports print on paper: the current theme's light palette.
    const url = chromatogramSnapshot(src.trace, src.trim, src.highlight, TOKENS[getThemeState().theme].light);
    setSnapshots((m) => {
      const n = new Map(m);
      if (url) n.set(src.sha256, { url, trim: `${src.trim.start + 1}-${src.trim.end}` });
      else n.delete(src.sha256);
      return n;
    });
  };
  const commitCurrentRead = () => {
    const cur = currentReadRef.current;
    if (!cur) return;
    // The interpretation ref may be newer than the last render (an analysis can reveal in between).
    const latestInterp = interpKey.current === interpretationKey(cur.entryId, cur.read.sha256) ? interpRef.current : cur.read.interpretation;
    setWork((w) => upsertRead(w, cur.entryId, { ...cur.read, interpretation: latestInterp }));
    captureSnapshot();
  };
  const switchInterpretation = (entryId: string | undefined, sha256: string | undefined) => {
    const next = `${entryId ?? ""}|${sha256 ?? ""}`;
    if (next === interpKey.current) return;
    commitCurrentRead();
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
  // Multiple alignment (step 4): the latest analysis of every read opened this session, per site (entryId →
  // sha256 → read). Memory only, like traces; a read saved earlier joins after it is reopened.
  const traceFiles = useRef(new WeakMap<Trace, { fileName: string; sha256: string }>());
  const [msaReads, setMsaReads] = useState<ReadonlyMap<string, ReadonlyMap<string, MsaReadSource>>>(() => new Map());
  /** The last finished multiple-alignment run per site and the input it was made from (msa null = it failed). */
  const [msaRuns, setMsaRuns] = useState<ReadonlyMap<string, { fasta: string; msa: ReportMsa | null }>>(() => new Map());
  const onMsaResult = useCallback((entryId: string, fasta: string, msa: ReportMsa | null) => {
    setMsaRuns((m) => new Map(m).set(entryId, { fasta, msa }));
  }, []);
  /** Mirror of `frozen` for the analysis callback (a revealed read's MSA row follows its frozen evidence). */
  const frozenRef = useRef(frozen);
  useEffect(() => {
    frozenRef.current = frozen;
  }, [frozen]);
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
          // After the reveal a read's MSA row shows the evidence the call was made on (as the report does): later
          // trim/setting/strand changes update the pairwise view only. When the live request differs from the
          // frozen evidence (e.g. a read revealed in an earlier session, reopened and changed), the MSA gets its
          // own analysis of the frozen evidence, once per read.
          const f = traceFiles.current.get(request.trace);
          const id = request.entry.entryId;
          const key = f ? interpretationKey(id, f.sha256) : null;
          const ev = key ? frozenRef.current.get(key) : undefined;
          const putMsa = (r: CallResult) =>
            f && r.alleles && setMsaReads((m) => new Map(m).set(id, new Map(m.get(id)).set(f.sha256, { fileName: f.fileName, result: r })));
          const how = key ? msaRowSource(request, ev, msaFrozen.current.has(key)) : "live";
          if (how === "live" || how === "live-frozen") {
            if (how === "live-frozen" && key) msaFrozen.current.add(key);
            putMsa(result);
          } else if (how === "analyze-frozen" && key && ev) {
            msaFrozen.current.add(key);
            analyze(frozenRequest(request, ev)).then(
              (r) => msaFrozen.current.has(key) && putMsa(r),
              () => msaFrozen.current.delete(key),
            );
          }
          // A submitted call waiting for its analysis is revealed as soon as the analysis arrives.
          const s = interpRef.current;
          if (s.phase === "submitted") {
            freezeEvidence(interpKey.current, evidenceFrom(request, result), result);
            setInterp(interpretationReducer(s, { type: "reveal", automatic: result }));
          }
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
  /** The read is being lined up (first run or a re-run after a trim/settings change). */
  const analysing = request !== null && !fresh;
  const highlight = useMemo(() => junctionHighlight(result), [result]);

  // The open read as a saved record: metadata, trim, settings, log, alignment excerpt and its interpretation.
  const excerpt = useMemo(() => (result && locus ? alignmentExcerpt(result, locus.chrom) : null), [result, locus]);
  const currentRead = useMemo<{ entryId: string; read: ReadWork } | null>(() => {
    if (!file || !entry || !result) return null;
    const read: ReadWork = {
        sha256: file.info.sha256,
        fileName: file.info.fileName,
        sampleName: file.info.sampleName,
        bases: file.info.bases,
        demoId: file.info.demoId ?? null,
        orientation: forceOrientation ?? result.best?.orientation ?? null,
        orientationChosenBy: forceOrientation ? "student" : "app",
        trim,
        settings,
        toolLog,
        alignmentExcerpt: excerpt,
        interpretation: interp,
    };
    // After the reveal the saved evidence stays as it was when the call was made.
    return { entryId: entry.entryId, read: withFrozenEvidence(read, frozen.get(interpretationKey(entry.entryId, file.info.sha256))) };
  }, [file, entry, result, forceOrientation, trim, settings, toolLog, excerpt, interp, frozen]);
  useEffect(() => {
    currentReadRef.current = currentRead;
    // Revealed reads are drawn on the trim/highlight frozen at the reveal (the report prints that trim); others on the live ones.
    const key = entry && file ? interpretationKey(entry.entryId, file.info.sha256) : null;
    const ev = key ? frozen.get(key) : undefined;
    const basis = snapshotBasis(interp.phase, { trim, orientation: null, highlight }, ev && key ? { ...ev, highlight: frozenHighlights.current.get(key) } : undefined);
    snapshotSource.current = file ? { sha256: file.info.sha256, trace: file.trace, trim: basis.trim, highlight: basis.highlight } : null;
  });

  // Everything worth keeping, saved to this browser on every change.
  const effectiveWork = useMemo<SavedWork>(() => {
    let w = currentRead ? upsertRead(work, currentRead.entryId, currentRead.read) : work;
    for (const [id, l] of locByEntry) w = setSiteLocation(w, id, l.state, locExplanations.get(id) ?? null);
    return { ...w, lastEntryId: selection.entryId ?? w.lastEntryId };
  }, [work, currentRead, locByEntry, locExplanations, selection.entryId]);
  const effectiveWorkRef = useRef(effectiveWork);
  useEffect(() => {
    effectiveWorkRef.current = effectiveWork;
    // Nothing to keep (a fresh start, or just cleared): write nothing, so another tab's work is never wiped.
    if (isEmptyWork(effectiveWork)) return;
    // Merge with what another tab may have saved since: the furthest state of each answer wins.
    const { status } = saveWorkMerged(storage, effectiveWork);
    const problem = status === "saved" ? null : status;
    if (problem === lastSaveProblem.current) return;
    lastSaveProblem.current = problem;
    void Promise.resolve().then(() => {
      setSaveProblem(problem);
      if (problem) setNoticeDismissed(false);
    });
  }, [effectiveWork]);

  // Another tab saved: take in every answer that is further along there (a revealed answer is never downgraded).
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== null && e.key !== STORAGE_KEY) return;
      const incoming = loadWork(storage);
      if (incoming.status !== "ok" && incoming.status !== "migrated") return;
      const w = incoming.work;
      setWork((cur) => mergeWork(w, cur));
      setFrozen((m) => {
        const add = [...frozenEvidence(w)].filter(([k]) => !m.has(k));
        return add.length ? new Map([...m, ...add]) : m;
      });
      for (const site of Object.values(w.sites)) {
        for (const r of site.reads) {
          const key = interpretationKey(site.entryId, r.sha256);
          if (key === interpKey.current) {
            if (isFurther(r.interpretation, interpRef.current)) {
              interpRef.current = r.interpretation;
              setInterpState(r.interpretation);
            }
          } else {
            const saved = savedInterps.current.get(key);
            if (!saved || isFurther(r.interpretation, saved)) savedInterps.current.set(key, r.interpretation);
          }
        }
      }
      const wins = Object.values(w.sites).filter((x) => x.location.phase !== "evidence");
      setLocByEntry((m) => {
        let n = m;
        for (const x of wins) {
          const cur = m.get(x.entryId);
          if (!cur || isFurther(x.location, cur.state)) n = new Map(n).set(x.entryId, { state: x.location, error: null });
        }
        return n;
      });
      setLocExplanations((m) => {
        let n = m;
        for (const x of wins) if (x.locationExplanation && !m.get(x.entryId)) n = new Map(n).set(x.entryId, x.locationExplanation);
        return n;
      });
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // Report view (replaces the workflow on screen; the workflow stays mounted so nothing typed is lost).
  const [view, setView] = useState<View>({ kind: "workflow" });
  const returnScroll = useRef(0);
  const openReport = () => {
    if (!entry) return;
    captureSnapshot();
    returnScroll.current = window.scrollY;
    setView({ kind: "report", entryId: entry.entryId, generatedAt: new Date().toISOString() });
  };
  const backToWorkflow = () => {
    setView({ kind: "workflow" });
    const y = returnScroll.current;
    requestAnimationFrame(() => window.scrollTo({ top: y }));
  };
  // This site's analysed reads in saved-read order (read numbers match the report), then any not saved yet.
  // Keyed on the order as a string so typing an answer (which updates the site record) does not re-run MUSCLE.
  const msaSite = entry ? effectiveWork.sites[entry.entryId] : undefined;
  const savedOrder = msaSite?.reads.map((r) => r.sha256).join(",") ?? "";
  const msaSources = useMemo<MsaReadSource[]>(() => {
    const open = entry ? msaReads.get(entry.entryId) : undefined;
    if (!open) return [];
    const order = savedOrder ? savedOrder.split(",") : [];
    const unsaved = [...open.keys()].filter((k) => !order.includes(k));
    // readNumber = position in the site's read list (the report's order); reads not saved yet come after.
    return [
      ...order.flatMap((k, i) => (open.has(k) ? [{ ...open.get(k)!, readNumber: i + 1 }] : [])),
      ...unsaved.map((k, j) => ({ ...open.get(k)!, readNumber: order.length + j + 1 })),
    ];
  }, [entry, msaReads, savedOrder]);
  // Saved reads that are neither in the alignment nor the read open now (that one joins once analysed).
  const msaNotOpen =
    msaSite?.reads.filter((r) => r.sha256 !== file?.info.sha256 && !(entry && msaReads.get(entry.entryId)?.has(r.sha256))).length ?? 0;
  const msaInput = useMemo<MsaInput | null>(() => {
    const alleles = msaSources[0]?.result.alleles;
    return alleles ? buildMsaInput(msaSources, alleles) : null;
  }, [msaSources]);
  const msaReadCount = msaInput?.sequences.filter((x) => x.role === "read").length ?? 0;
  /** The current site's alignment for the report: only a run made from the current input; pending while running. */
  const msaRun = entry ? msaRuns.get(entry.entryId) : undefined;
  const msaCurrent = msaInput && msaReadCount > 0 && msaRun?.fasta === msaInput.fasta ? msaRun : undefined;
  const msaPending = msaInput !== null && msaReadCount > 0 && !msaCurrent;
  const liveReport = useMemo<ReportV1 | null>(() => {
    if (view.kind !== "report" || !data) return null;
    const e = data.entries.find((x) => x.entryId === view.entryId);
    if (!e) return null;
    const site: SiteWork = effectiveWork.sites[view.entryId] ?? emptySite(e.entryId);
    return buildReport(site, {
      generatedAt: view.generatedAt,
      appVersion: __APP_VERSION__,
      data: manifest ? { assembly: "MSU7", dataVersion: manifest.dataVersion, manifestHashes: manifest.inputs } : { assembly: "MSU7", dataVersion: "unknown", manifestHashes: {} },
      student: effectiveWork.student,
      site: siteInfo(e, entry?.entryId === e.entryId ? locus : null),
      chromatograms: Object.fromEntries([...snapshots].map(([k, v]) => [k, v.url])),
      ...(entry?.entryId === e.entryId && msaCurrent?.msa ? { msa: msaCurrent.msa } : {}),
    });
  }, [view, data, effectiveWork, manifest, entry, locus, snapshots, msaCurrent]);
  const snapshotTrims = useMemo(() => Object.fromEntries([...snapshots].map(([k, v]) => [k, v.trim])), [snapshots]);

  // Open a saved report file (read-only).
  const [savedError, setSavedError] = useState<string | null>(null);
  const openSavedReport = async (f: File) => {
    if (f.size > MAX_REPORT_FILE_BYTES) {
      setSavedError(`${f.name} is too large to be a report from this app (over 5 MB). Pick the .json file downloaded from the report page.`);
      return;
    }
    let text: string;
    try {
      text = await f.text();
    } catch {
      setSavedError(`Could not read ${f.name}.`);
      return;
    }
    const r = parseReport(text);
    if (!r.ok) {
      setSavedError(r.error);
      return;
    }
    setSavedError(null);
    returnScroll.current = window.scrollY;
    setView({ kind: "saved", report: r.report });
  };

  // "Clear my work": wipe this browser's saved work and start the workflow afresh.
  const [confirmClear, setConfirmClear] = useState(false);
  const [cleared, setCleared] = useState(false);
  const clearEverything = () => {
    fileRequest.current++; // ignore any file still loading
    clearWork(storage);
    lastSaveProblem.current = null;
    setSaveProblem(null);
    setFrozen(new Map());
    setWork(emptyWork());
    setLocByEntry(new Map());
    setLocExplanations(new Map());
    savedInterps.current = new Map();
    interpKey.current = null;
    currentReadRef.current = null;
    setSnapshots(new Map());
    setMsaReads(new Map());
    setMsaRuns(new Map());
    msaFrozen.current = new Set();
    setFile(null);
    setBusy(false);
    setFileError(null);
    setSelection({});
    setTrim({ start: 0, end: 0 });
    setSettings(DEFAULT_SETTINGS);
    setForceOrientation(undefined);
    setShowSecondary(false);
    setToolLog([]);
    resetInterpretation();
    setView({ kind: "workflow" });
    setNoticeDismissed(true);
    setConfirmClear(false);
    setCleared(true);
  };

  const siteWork = entry ? effectiveWork.sites[entry.entryId] : undefined;
  const otherSavedReads = siteWork?.reads.filter((r) => r.sha256 !== file?.info.sha256) ?? [];
  const siteDone = siteFootprintComplete(siteWork);
  const restoredSites = Object.values(initial.work.sites).filter(
    (x) => x.reads.length > 0 || x.location.phase !== "evidence" || Object.values(x.answers).some((a) => a.text.trim() !== ""),
  ).length;
  const storageNotice = storageWarning(initial.status, saveProblem);

  const demo = data?.demos.find((d) => d.id === file?.info.demoId);

  // Guided questions for this site. Outcome-specific ones are in `shownQs` only after the reveal and follow the
  // student's own final answers (core/questions.ts); answers autosave with the site's work and never gate a step.
  const qState = useMemo(() => questionState(siteWork), [siteWork]);
  const shownQs = useMemo(() => visibleQuestions(CONTENT, qState), [qState]);
  const at = (placement: Placement) => shownQs.filter((q) => q.placement === placement);
  const siteAnswers = useMemo(() => answerTexts(siteWork), [siteWork]);
  const answerProps = {
    answers: siteAnswers,
    disabled: !entry,
    onAnswer: (questionId: string, text: string) => {
      if (!entry) return;
      const id = entry.entryId;
      // The edit time lets two open tabs keep the newest edit of each answer (persistence.ts mergeWork).
      const editedAt = new Date().toISOString();
      setWork((w) => setSiteAnswer(w, id, questionId, text, editedAt));
    },
  };
  const toolCard = (toolId: string) => {
    const tool = CONTENT.tools.find((t) => t.id === toolId);
    return tool ? <ToolCard tool={tool} questions={shownQs.filter((q) => q.toolId === toolId)} {...answerProps} /> : null;
  };
  const geneIds = unlocked ? lookupGeneIds(loc, region) : [];

  const changeSelection = (s: Selection) => {
    setCleared(false);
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
    setCleared(false);
    try {
      const buf = await getBuffer();
      const trace = parseAbif(buf, fileName);
      const sha256 = await sha256Hex(buf);
      if (id !== fileRequest.current) return;
      traceFiles.current.set(trace, { fileName, sha256 });
      if (opts.select) {
        setSelection(opts.select);
        if (opts.select.entryId !== selection.entryId) visitLocation(opts.select.entryId);
      }
      setFile({ trace, info: { fileName, sha256, bases: trace.bases.length, sampleName: trace.sampleName, ...(opts.demoId ? { demoId: opts.demoId } : {}) } });
      // Reopening a saved read restores its trim, settings, troubleshooting log and chosen strand.
      const target = opts.select?.entryId ?? selection.entryId;
      const saved = target ? effectiveWorkRef.current.sites[target]?.reads.find((r) => r.sha256 === sha256) : undefined;
      if (saved) {
        const ev = evidenceOf(saved);
        setTrim(ev.trim);
        setSettings(ev.settings);
        setToolLog(saved.toolLog);
        setForceOrientation(ev.orientationChosenBy === "student" && ev.orientation ? ev.orientation : undefined);
      } else {
        setTrim(mottTrim(trace.quals, settings.trimCutoff));
        setForceOrientation(undefined);
        setToolLog([]);
      }
      setShowSecondary(false);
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
    <div className="app-shell min-h-dvh" data-analysing={analysing || undefined}>
      <header className={`mx-auto max-w-5xl px-4 pt-6 pb-4 sm:px-6 sm:pt-8 ${view.kind === "workflow" ? "" : "print:hidden"}`}>
        <div className="mb-5 flex flex-wrap items-end justify-between gap-x-6 gap-y-3 sm:mb-7">
          <p className="eyebrow">Rice genetics lab · Sanger read explorer</p>
          <ThemePicker />
        </div>
        <h1 className="font-display mt-1 text-4xl font-semibold tracking-tight sm:text-5xl">{APP_NAME}</h1>
        <p className="mt-3 max-w-2xl text-base text-muted-foreground">
          mPing is a small jumping gene in rice. When it jumps out of a site it can leave a{" "}
          <Term k="footprint">footprint</Term>. Use your sequencing read to work out what happened at one site — then
          compare your answer with the app's.
        </p>
      </header>

      {view.kind !== "workflow" && (
        <div className="mx-auto max-w-5xl px-4 pb-10 sm:px-6 print:max-w-none print:p-0">
          {view.kind === "saved" ? (
            <ReportView report={view.report} mode="saved" onBack={backToWorkflow} />
          ) : liveReport ? (
            <ReportView
              report={liveReport}
              mode="live"
              onBack={backToWorkflow}
              onStudentChange={(student) => setWork((w) => ({ ...w, student }))}
              snapshotTrims={snapshotTrims}
              missingChromatograms={liveReport.reads.filter((r) => !r.chromatogramPng).length}
              msaPending={view.kind === "report" && entry?.entryId === view.entryId && msaPending}
            />
          ) : (
            <p className="text-sm text-muted-foreground">Preparing your report…</p>
          )}
        </div>
      )}

      <main hidden={view.kind !== "workflow"} className="mx-auto max-w-5xl space-y-5 px-4 pb-10 sm:px-6">
        {!noticeDismissed && (storageNotice || restoredSites > 0) && (
          <Alert variant={storageNotice ? "destructive" : "default"} data-testid="restore-notice">
            <AlertTitle>{storageNotice ? "About your saved work" : "Welcome back: your saved work was restored"}</AlertTitle>
            <AlertDescription>
              {storageNotice ??
                `Your answers for ${restoredSites === 1 ? "1 site" : `${restoredSites} sites`} were restored from this browser, and reports for them are still available. Chromatograms are not saved: reopen the .ab1 file (or the example) to see one again. Answers that were locked stay locked.`}
              <Button variant="ghost" size="sm" className="mt-1 -ml-2 w-fit" onClick={() => setNoticeDismissed(true)}>
                Dismiss
              </Button>
            </AlertDescription>
          </Alert>
        )}
        {cleared && (
          <p role="status" data-testid="cleared-status" className="rounded-xl border border-dashed px-4 py-3 text-sm">
            Your work was cleared from this browser. Pick a site to start again.
          </p>
        )}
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
          {otherSavedReads.length > 0 && (
            <div className="rounded-xl border border-dashed p-3 text-sm" data-testid="saved-reads">
              <p className="eyebrow">Saved in this browser for this site</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5">
                {otherSavedReads.map((r) => (
                  <li key={r.sha256}>
                    <span className="font-mono text-xs break-all">{r.fileName}</span> · {readStatus(r)}
                  </li>
                ))}
              </ul>
              <p className="mt-1 text-xs text-muted-foreground">
                To see a read's chromatogram again, reopen its .ab1 file; its answers come back as you left them.
              </p>
              {siteDone && (
                <Button variant="outline" size="sm" className="mt-2" data-testid="report-button-saved" onClick={openReport}>
                  Get your report for this site
                </Button>
              )}
            </div>
          )}
          {toolCard("abif")}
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
          {toolCard("trim")}
          <QuestionBlock testId="questions-step3" eyebrow="Evidence questions" title="Read the chromatogram" questions={at("step3")} {...answerProps} />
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
          <div className="substep" data-testid="substep-4a" role="group" aria-labelledby="substep-4a-title">
            <h3 id="substep-4a-title" className="substep-head" aria-label="4a. Pairwise alignment">
              <span className="substep-num" aria-hidden>4a</span>
              <span className="font-display text-lg font-semibold">Pairwise alignment</span>
            </h3>
            <p className="-mt-2 text-xs text-muted-foreground">Your read against each expected sequence, one at a time.</p>
            {toolCard("sw")}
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
            <QuestionBlock testId="questions-step4a" eyebrow="Evidence questions" title="Read the alignment" questions={at("step4a")} {...answerProps} />
          </div>
          <div className="substep" data-testid="substep-4b" role="group" aria-labelledby="substep-4b-title">
            <h3 id="substep-4b-title" className="substep-head" aria-label="4b. Multiple alignment">
              <span className="substep-num" aria-hidden>4b</span>
              <span className="font-display text-lg font-semibold">Multiple alignment</span>
            </h3>
            <p className="-mt-2 text-xs text-muted-foreground">All your reads and both expected sequences together.</p>
            {toolCard("muscle")}
            {result && entry && msaInput ? (
              <MsaView key={entry.entryId} entryId={entry.entryId} chrom={locus?.chrom ?? ""} input={msaInput} notOpen={msaNotOpen} onResult={onMsaResult} />
            ) : (
              <p className="msa-placeholder" data-testid="msa-placeholder">
                {file ? "Your reads will line up here once this read has been compared in 4a." : "Open a read in step 2 to line up all your reads here."}
              </p>
            )}
            <QuestionBlock testId="questions-step4b" eyebrow="Evidence question" title="Two ways of aligning" questions={at("step4b")} {...answerProps} />
          </div>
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
              if (fresh && analysis.result) {
                if (act(submit, { type: "reveal", automatic: analysis.result })) freezeEvidence(interpKey.current, evidenceFrom(analysis.request, analysis.result), analysis.result);
              } else act(submit);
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
          <QuestionBlock testId="questions-step5" eyebrow="Evidence question" title="How sure are you?" questions={at("step5")} {...answerProps} />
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
          {interp.phase === "complete" && entry && (
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="outline" data-testid="report-button-step6" onClick={openReport}>
                Get your report for this site
              </Button>
              {loc.phase !== "complete" && (
                <span className="text-xs text-muted-foreground">The genome location section will be marked incomplete until you finish step 7.</span>
              )}
            </div>
          )}
          {/* Gated on the read on screen (its call revealed here, in step 6). With no read open (e.g. after a reload,
              when traces are not kept) the site's own revealed reads count, so saved answers stay reachable. */}
          {(file ? revealed : qState.footprintRevealed) && (
            <QuestionBlock
              testId="questions-step6"
              eyebrow="Footprint reflection"
              title="Explain the result"
              intro="These questions follow your own final call. Answer them in biological terms; there is no single right wording."
              questions={at("step6")}
              {...answerProps}
            />
          )}
        </StepCard>
        <StepCard
          n={7}
          title="Where is the site in the genome?"
          state={!unlocked || !entry ? "todo" : loc.phase === "complete" ? "done" : "active"}
          lede="The rice gene models around your site. Work out where the site lies relative to the genes before you see the app's answer."
        >
          {toolCard("annotation")}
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
          {unlocked && qState.locationRevealed && (
            <>
              <QuestionBlock
                testId="questions-step7-d"
                eyebrow="Genome context and impact on the host"
                title="What could this change do to the plant?"
                intro="Use the links to read about the genes near your site. The follow-up questions match your own final answers."
                questions={at("step7").filter((q) => q.part === "D")}
                {...answerProps}
              >
                <GeneLinks ids={geneIds} />
              </QuestionBlock>
              <QuestionBlock
                testId="questions-step7-e"
                eyebrow="Test your hypothesis"
                title="Design an experiment"
                questions={at("step7").filter((q) => q.part === "E")}
                {...answerProps}
              />
            </>
          )}
          <QuestionBlock testId="questions-wrapup" eyebrow="Wrap-up" title="Before you get your report" questions={at("wrapup")} {...answerProps} />
          <QuestionBlock
            testId="questions-optional"
            eyebrow="For ambitious students"
            title="Optional questions"
            optional
            intro={
              <>
                Each one is marked <OptionalBadge />. Skip any of them: your report does not need them, and any you answer appear under “Optional”.
              </>
            }
            questions={at("optional")}
            {...answerProps}
          />
          {unlocked && entry && (
            <div className="report-cta flex flex-wrap items-center gap-3 rounded-xl border-2 border-primary/40 p-4">
              <div className="min-w-0 flex-1">
                <p className="font-display text-lg font-semibold">Finished with this site?</p>
                <p className="text-sm text-muted-foreground">
                  Your report covers every read you analysed for this site. Print it as a PDF or download it as a file for your instructor.
                </p>
              </div>
              <Button size="lg" data-testid="report-button-step7" onClick={openReport}>
                Get your report for this site
              </Button>
            </div>
          )}
        </StepCard>
      </main>

      <footer className="mx-auto max-w-5xl px-4 pb-12 sm:px-6 print:hidden" data-testid="app-footer">
        <div className="flex flex-col gap-3 border-t pt-4 text-sm sm:flex-row sm:flex-wrap sm:items-start sm:justify-between">
          <p className="max-w-md text-muted-foreground">
            Your work is saved only in this browser, on this device. Nothing is uploaded.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex min-h-8 cursor-pointer items-center rounded-lg border px-3 text-sm font-medium focus-within:outline-2 focus-within:outline-ring hover:border-primary">
              Open a saved report
              <input
                type="file"
                accept=".json,application/json"
                aria-label="Open a saved report (.json)"
                className="sr-only"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) void openSavedReport(f);
                }}
              />
            </label>
            {!confirmClear ? (
              <Button variant="ghost" size="sm" onClick={() => setConfirmClear(true)}>
                Clear my work
              </Button>
            ) : (
              <div role="group" aria-label="Confirm clearing your work" className="flex flex-wrap items-center gap-2 rounded-lg border border-destructive/50 px-2 py-1">
                <span className="text-xs">Delete your saved answers for every site in this browser?</span>
                <Button variant="destructive" size="sm" onClick={clearEverything}>
                  Yes, clear my work
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setConfirmClear(false)}>
                  Cancel
                </Button>
              </div>
            )}
          </div>
        </div>
        {savedError && (
          <Alert variant="destructive" className="mt-3" data-testid="saved-report-error">
            <AlertTitle>That report could not be opened</AlertTitle>
            <AlertDescription>{savedError}</AlertDescription>
          </Alert>
        )}
      </footer>
    </div>
  );
}
