import { useEffect, useMemo, useRef, useState } from "react";
import { MSA_FLANK, type MsaInput } from "@/core/msaInput";
import { buildMsaLayout, DIFFERS_LABEL, msaDisplayItems, msaExcerpt, parseAlignedFasta, type MsaCell, type MsaLayout } from "@/core/msaLayout";
import type { ReportMsa } from "@/core/report";
import { Button } from "@/components/ui/button";
import { Term } from "./Term";

// Step 4, "Multiple alignment (all your reads)": every analysed read of the site plus the donor's expected alleles,
// aligned together by MUSCLE (self-hosted WebAssembly, loaded on first use). Evidence only, like the pairwise view:
// the automatic call never uses it. Runs automatically whenever the set of reads (or a trim) changes.

/** Wait this long after the input settles before running MUSCLE (trim nudges re-run the analysis). */
const MSA_DEBOUNCE_MS = 300;
/** Runs of at least this many mPing-only columns are folded. */
const COLLAPSE_MIN = 20;

interface MsaViewProps {
  entryId: string;
  chrom: string;
  /** Expected alleles + this site's analysed reads (saved-read order), cropped (buildMsaInput). */
  input: MsaInput;
  /** Reads saved for this site whose trace is not open in this session (they are not in the alignment). */
  notOpen: number;
  /** A finished run for the report: the input FASTA it was made from and the result (null when it failed). */
  onResult: (entryId: string, fasta: string, msa: ReportMsa | null) => void;
}

type RunState =
  | { fasta: string; status: "done"; layout: MsaLayout; version: string }
  | { fasta: string; status: "error"; error: string };

const fmt = (n: number) => n.toLocaleString("en-US");
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** "5.2.linux32" → "5.2". */
const shortVersion = (v: string) => /^\d+(\.\d+)*/.exec(v)?.[0] ?? v;
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function cellText(c: MsaCell): string {
  if (c.kind === "uncovered") return " ";
  return c.element ? c.char.toLowerCase() : c.char.toUpperCase();
}

function Legend({ showElement }: { showElement: boolean }) {
  const item = (kind: string, label: string, sample: string) => (
    <li className="flex items-center gap-1.5">
      <span className="aln-swatch" data-kind={kind} aria-hidden>
        {sample}
      </span>
      {label}
    </li>
  );
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs" aria-label="Colour key for the multiple alignment">
      {item("tsd", "TSD (target site duplication)", "TAA")}
      {item("mismatch", "base differs from the empty site", "G")}
      {item("insertion", "base the empty site does not have", "T")}
      {item("deletion", "empty-site base missing here", "-")}
      {showElement && item("element", "mPing", "ggc")}
      {item("uncovered", "this read does not reach here", " ")}
    </ul>
  );
}

function Grid({ layout, chrom, expanded }: { layout: MsaLayout; chrom: string; expanded: boolean }) {
  const items = useMemo(() => (expanded ? msaDisplayItems(layout, Infinity) : msaDisplayItems(layout, COLLAPSE_MIN)), [layout, expanded]);
  const box = useRef<HTMLDivElement>(null);
  // Start with the empty site's TSD in the middle of the box (the window is ~300+ columns wide).
  useEffect(() => {
    const el = box.current;
    const tsd = el?.querySelector<HTMLElement>(".msa-col[data-tsd]");
    if (el && tsd) el.scrollLeft = Math.max(0, tsd.offsetLeft - el.clientWidth / 2);
  }, [layout, expanded]);
  return (
    <div ref={box} className="aln-scroll" role="region" tabIndex={0} aria-label="Multiple alignment: scroll sideways to see the whole window">
      <div className="aln-ends" aria-hidden>
        <span>{layout.firstGpos !== null ? `${chrom}:${fmt(layout.firstGpos)}` : ""}</span>
        <span>{layout.lastGpos !== null ? `${chrom}:${fmt(layout.lastGpos)}` : ""}</span>
      </div>
      <div className="aln-grid msa-grid">
        <div className="aln-col aln-labels msa-labels">
          <span className="aln-tick" />
          {layout.rows.map((r) => (
            <span key={r.name} title={r.fileName ? `${r.name} (${r.fileName})` : r.name} data-testid="msa-row" data-name={r.name} data-role={r.role}>
              {r.label}
            </span>
          ))}
          <span title="× where a read differs from the expected empty site">{DIFFERS_LABEL}</span>
        </div>
        {items.map((it) => {
          if (it.kind === "collapsed") {
            const n = it.end - it.start;
            return (
              <div key={`c${it.start}`} className="aln-col msa-col msa-collapsed" data-element title={`${n} mPing bases folded; use "Show all mPing bases" to see them`}>
                <span className="aln-tick" />
                {layout.rows.map((r) => (
                  <span key={r.name} data-role={r.role}>
                    {r.role === "expected_inserted" ? `‹${n} bp›` : "‹ – ›"}
                  </span>
                ))}
                <span />
              </div>
            );
          }
          const k = it.index;
          const col = layout.columns[k]!;
          return (
            <div
              key={k}
              className="aln-col msa-col"
              data-tsd={col.tsd || undefined}
              data-element={col.element || undefined}
              title={col.gpos !== null ? `${chrom}:${fmt(col.gpos)}` : col.element ? "mPing base" : "no position on the empty site"}
            >
              <span className="aln-tick">{col.gpos !== null && col.gpos % 10 === 0 ? <i>{fmt(col.gpos)}</i> : null}</span>
              {layout.rows.map((r) => {
                const c = r.cells[k]!;
                return (
                  <span key={r.name} className="msa-cell" data-kind={c.kind} data-tsd={c.tsd || undefined} data-element={c.element || undefined}>
                    {cellText(c)}
                  </span>
                );
              })}
              <span className="aln-mark" data-differs={col.readDiffers || undefined}>{col.readDiffers ? "×" : ""}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function MsaView({ entryId, chrom, input, notOpen, onResult }: MsaViewProps) {
  const readCount = input.sequences.filter((s) => s.role === "read").length;
  const [run, setRun] = useState<RunState | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [expanded, setExpanded] = useState(false);

  // Keyed on the FASTA text: a new `input` object with the same sequences (e.g. a re-render) does not re-run MUSCLE.
  const fasta = input.fasta;
  const inputRef = useRef(input);
  useEffect(() => {
    inputRef.current = input;
  }, [input]);
  useEffect(() => {
    if (readCount === 0) return;
    const inp = inputRef.current;
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      import("@/workers/msaClient")
        .then(async ({ runMuscle, MUSCLE_PACKAGE }) => {
          // One pending job per panel; a job whose input changed before it started is skipped.
          const res = await runMuscle(fasta, { key: `msa-panel:${entryId}`, signal: ctrl.signal });
          const layout = buildMsaLayout(inp, parseAlignedFasta(res.aligned));
          return { res, layout, pkg: MUSCLE_PACKAGE };
        })
        .then(
          ({ res, layout, pkg }) => {
            if (ctrl.signal.aborted) return;
            setRun({ fasta, status: "done", layout, version: res.version });
            onResult(entryId, fasta, {
              tool: "MUSCLE",
              version: res.version,
              package: `biowasm ${pkg}`,
              sequences: layout.rows.map((r) => r.name),
              excerpt: msaExcerpt(layout, chrom),
            });
          },
          (e) => {
            if (ctrl.signal.aborted || (e instanceof Error && e.name === "AbortError")) return;
            setRun({ fasta, status: "error", error: errorText(e) });
            onResult(entryId, fasta, null);
          },
        );
    }, MSA_DEBOUNCE_MS);
    return () => {
      ctrl.abort();
      clearTimeout(t);
    };
  }, [fasta, readCount, entryId, chrom, onResult, attempt]);

  const current = run && run.fasta === input.fasta ? run : null;
  const shown = current ?? (run?.status === "done" ? run : null); // keep the last picture while re-running
  const hasCollapsible = shown?.status === "done" && msaDisplayItems(shown.layout, COLLAPSE_MIN).some((d) => d.kind === "collapsed");
  const notes = input.sequences.filter((s) => s.note);

  return (
    <section data-testid="msa" data-status={current?.status ?? "running"} className="space-y-3 border-t pt-4" aria-labelledby="msa-title">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 id="msa-title" className="font-display text-base font-semibold">
          Multiple alignment (all your reads)
        </h3>
        <p className="text-xs text-muted-foreground">Expected sequences and every read you analysed for this site, side by side.</p>
      </div>
      <p className="text-sm">
        A <Term k="msa">multiple alignment</Term> made by MUSCLE lines up {plural(readCount, "read", "reads")} with the empty site and the
        site with mPing, {MSA_FLANK} bases either side of the <Term k="tsd">TSD</Term>. Each read is shown the way it matches the genome
        (R = reverse-complemented). Colours compare every row with the empty site.
      </p>
      {notOpen > 0 && (
        <p className="text-xs text-muted-foreground" data-testid="msa-not-open">
          {plural(notOpen, "read saved", "reads saved")} for this site {notOpen === 1 ? "is" : "are"} not open in this session; reopen{" "}
          {notOpen === 1 ? "it" : "them"} in step 2 to add {notOpen === 1 ? "it" : "them"} here.
        </p>
      )}
      {input.skipped.map((s) => (
        <p key={s.fileName} className="text-xs text-muted-foreground">
          Not included: <span className="font-mono break-all">{s.fileName}</span>. {s.reason}
        </p>
      ))}
      {readCount > 0 && !current && (
        <p className="text-sm text-muted-foreground" aria-live="polite">
          Lining up all your reads with MUSCLE…
        </p>
      )}
      {current?.status === "error" && (
        <div className="rounded-xl border border-destructive/50 p-3 text-sm" role="alert">
          <p>The multiple alignment could not be made: {current.error}</p>
          <p className="mt-1 text-xs text-muted-foreground">The pairwise view above is unaffected.</p>
          <Button variant="outline" size="sm" className="mt-2" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </Button>
        </div>
      )}
      {shown?.status === "done" && (
        <>
          <Legend showElement={shown.layout.columns.some((c) => c.element)} />
          {hasCollapsible && (
            <Button variant="outline" size="sm" aria-pressed={expanded} onClick={() => setExpanded((v) => !v)}>
              {expanded ? "Fold the mPing bases" : "Show all mPing bases"}
            </Button>
          )}
          <Grid layout={shown.layout} chrom={chrom} expanded={expanded} />
          {notes.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">
              {notes.map((s) => (
                <li key={s.name}>
                  {s.label}: {s.note}
                </li>
              ))}
            </ul>
          )}
          <p className="text-xs text-muted-foreground" data-testid="msa-note">
            Why can this look different from the pairwise view above? Where the same bases repeat (the TSD itself, or runs such as
            TTTT), a gap can sit in several places that are all equally good. The pairwise view always places such a gap at its
            leftmost possible position; MUSCLE weighs all the sequences together and may choose another, equally valid place. Both
            describe the same change, so count the bases rather than the gap position, and use the chromatogram to settle anything
            unclear. Hover a column to see its genome position.
          </p>
          <p className="text-xs text-muted-foreground" data-testid="msa-licence">
            Aligned with MUSCLE {shortVersion(shown.version)} (GPL-3.0, self-hosted) —{" "}
            <a className="underline underline-offset-2" href={`${import.meta.env.BASE_URL}wasm/biowasm/LICENSES.md`} target="_blank" rel="noreferrer">
              licence
            </a>
            . MUSCLE runs unmodified in your browser as a separate program; the app's own code is MIT-licensed.
          </p>
        </>
      )}
    </section>
  );
}
