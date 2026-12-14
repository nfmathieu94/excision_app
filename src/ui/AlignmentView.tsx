import { useMemo } from "react";
import type { Candidate, CallResult } from "@/core/classify";
import { alignmentRows, junctionWindow, type AlignmentColumn, type AlignmentLayout } from "@/core/alignmentLayout";
import { Term } from "./Term";

/** Bases shown on each side of the junction. */
export const ALIGNMENT_FLANK = 60;

interface AlignmentViewProps {
  result: CallResult;
  chrom: string;
  showSecondary: boolean;
  maxSecondaryRatio: number;
}

const fmt = (n: number) => n.toLocaleString("en-US");

function mark(c: AlignmentColumn): string {
  if (c.kind === "match") return "|";
  if (c.kind === "uncovered") return " ";
  return "×";
}

function counts(cols: AlignmentColumn[]) {
  const n = (k: AlignmentColumn["kind"]) => cols.filter((c) => c.kind === k).length;
  return { mismatch: n("mismatch"), insertion: n("insertion"), deletion: n("deletion"), uncovered: n("uncovered") };
}

function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}

function Panel(props: {
  title: string;
  hint: string;
  candidate: Candidate;
  layout: AlignmentLayout;
  chrom: string;
  showSecondary: boolean;
  maxSecondaryRatio: number;
  lowerElement?: boolean;
}) {
  const { layout, candidate, chrom, showSecondary, maxSecondaryRatio } = props;
  const c = counts(layout.columns);
  const mixed = layout.columns.filter((x) => x.secondary !== null && x.secondary > maxSecondaryRatio).length;
  const differences = [
    plural(c.mismatch, "changed base", "changed bases"),
    plural(c.insertion, "extra base in your read", "extra bases in your read"),
    plural(c.deletion, "base missing from your read", "bases missing from your read"),
  ].join(", ");
  return (
    <section className="space-y-2" aria-label={props.title}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="font-display text-base font-semibold">{props.title}</h3>
        <p className="text-xs text-muted-foreground">{props.hint}</p>
      </div>
      <p className="text-sm">
        {candidate.orientation === "reverse" ? (
          <>
            This read was <Term k="orientation">reverse-complemented</Term> to match the genome (it was sequenced from
            the other strand).
          </>
        ) : (
          <>
            This read matches the genome as sequenced (<Term k="orientation">forward orientation</Term>, no flipping
            needed).
          </>
        )}{" "}
        <span className="text-muted-foreground">
          In this window: {differences}
          {c.uncovered > 0 ? `; your read does not reach ${plural(c.uncovered, "base", "bases")}` : ""}.
        </span>
      </p>
      <div
        className="aln-scroll"
        role="region"
        tabIndex={0}
        aria-label={`${props.title}: scroll sideways to see the whole window`}
      >
        <div className="aln-ends" aria-hidden>
          <span>{layout.firstGpos !== null ? `${chrom}:${fmt(layout.firstGpos)}` : ""}</span>
          <span>{layout.lastGpos !== null ? `${chrom}:${fmt(layout.lastGpos)}` : ""}</span>
        </div>
        <div className="aln-grid">
          <div className="aln-col aln-labels" aria-hidden>
            <span className="aln-tick" />
            <span>Expected</span>
            <span />
            <span>Your read</span>
            {showSecondary && <span>2nd peak</span>}
          </div>
          {layout.columns.map((col, k) => (
            <div
              key={k}
              className="aln-col"
              data-kind={col.kind}
              data-tsd={col.inTsd || undefined}
              data-element={col.inElement || undefined}
              title={col.gpos !== null ? `${chrom}:${fmt(col.gpos)}` : col.inElement ? "mPing base" : undefined}
            >
              <span className="aln-tick">{col.gpos !== null && col.gpos % 10 === 0 ? <i>{fmt(col.gpos)}</i> : null}</span>
              <span className="aln-allele">{props.lowerElement && col.inElement ? col.allele.toLowerCase() : col.allele}</span>
              <span className="aln-mark">{mark(col)}</span>
              <span className="aln-read">{col.read}</span>
              {showSecondary && (
                <span
                  className="aln-sec"
                  data-high={col.secondary !== null && col.secondary > maxSecondaryRatio ? "" : undefined}
                  data-none={col.secondary === null ? "" : undefined}
                  style={{ ["--h" as string]: col.secondary ?? 0 }}
                  title={col.secondary !== null ? `second peak ${Math.round(col.secondary * 100)}% of the main peak` : undefined}
                />
              )}
            </div>
          ))}
        </div>
      </div>
      {showSecondary && (
        <p className="text-xs text-muted-foreground">
          Bars under your read show how tall the <Term k="secondPeak">second peak</Term> is at each base;{" "}
          {plural(mixed, "base is", "bases are")} above the {Math.round(maxSecondaryRatio * 100)}% limit in this window.
        </p>
      )}
    </section>
  );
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
    <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs" aria-label="Colour key">
      {item("tsd", "TSD (target site duplication)", "TAA")}
      {item("mismatch", "changed base", "G")}
      {item("insertion", "extra base in your read (gap in expected)", "-")}
      {item("deletion", "base missing from your read", "-")}
      {showElement && item("element", "mPing", "ggc")}
      {item("uncovered", "your read does not reach here", " ")}
    </ul>
  );
}

export function AlignmentView({ result, chrom, showSecondary, maxSecondaryRatio }: AlignmentViewProps) {
  const panels = useMemo(() => {
    const alleles = result.alleles;
    if (!alleles) return [];
    const out: { key: string; title: string; hint: string; candidate: Candidate; layout: AlignmentLayout; element: boolean }[] = [];
    const empty = result.candidates.find((c) => c.kind === "empty");
    const inserted = result.candidates.find((c) => c.kind === "inserted");
    if (empty) {
      const read = result.reads[empty.orientation];
      out.push({
        key: "empty",
        title: "Your read vs the empty site",
        hint: "What the site looks like if mPing left cleanly.",
        candidate: empty,
        layout: alignmentRows(empty.alignment, read, alleles.empty, junctionWindow(alleles.empty, empty.alignment, ALIGNMENT_FLANK)),
        element: false,
      });
    }
    if (inserted) {
      const allele = alleles.inserted[inserted.insertedIndex ?? 0]!;
      const read = result.reads[inserted.orientation];
      out.push({
        key: "inserted",
        title: "Your read vs the site with mPing",
        hint: "What the site looks like if mPing is still there.",
        candidate: inserted,
        layout: alignmentRows(inserted.alignment, read, allele, junctionWindow(allele, inserted.alignment, ALIGNMENT_FLANK)),
        element: true,
      });
    }
    return out;
  }, [result]);

  if (!panels.length)
    return (
      <p data-testid="alignment" className="text-sm text-muted-foreground">
        No alignment yet: the expected sequences for this site could not be built
        {result.reasons[0] ? ` (${result.reasons[0]})` : ""}.
      </p>
    );

  return (
    <figure data-testid="alignment" className="space-y-5">
      <Legend showElement={panels.some((p) => p.element)} />
      {panels.map((p) => (
        <Panel
          key={p.key}
          title={p.title}
          hint={p.hint}
          candidate={p.candidate}
          layout={p.layout}
          chrom={chrom}
          showSecondary={showSecondary}
          maxSecondaryRatio={maxSecondaryRatio}
          lowerElement={p.element}
        />
      ))}
      <figcaption className="text-xs text-muted-foreground">
        Showing {ALIGNMENT_FLANK} bases either side of the junction. Hover over a column to see its genome position.
      </figcaption>
    </figure>
  );
}
