import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import {
  formatBp,
  genomeLayout,
  panView,
  siteView,
  wholeView,
  zoomView,
  RULER_H,
  type BlockType,
  type View,
} from "@/core/genomeLayout";
import type { Region } from "@/core/schema";
import { Button } from "@/components/ui/button";

type FeatureType = BlockType | "intron";

/** Plain names for feature types (evidence: shown in tooltips and the table, never which one holds the site). */
export const FEATURE_NAMES: Record<FeatureType, string> = {
  CDS: "CDS (protein-coding part)",
  five_prime_UTR: "5′ UTR",
  three_prime_UTR: "3′ UTR",
  exon: "exon (non-coding gene)",
  intron: "intron",
};

interface Tip {
  type: FeatureType;
  geneId: string;
  strand: "+" | "-";
  transcriptId: string;
  start: number;
  end: number;
  x: number;
  y: number;
}

const DEFAULT_WIDTH = 640;
const PAN_FRACTION = 0.2;
const SITE_SPAN = 2000;
const CHAR_W = 6.7; // approx. width of an 11px monospace character

const range = (s: number, e: number) => `${formatBp(s)}–${formatBp(e)}`;
const spanText = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)} kb` : `${n} bp`);
const strandWords = (s: "+" | "-") => (s === "+" ? "points right, + strand" : "points left, − strand");

function featureLabel(t: Omit<Tip, "x" | "y">): string {
  return `${FEATURE_NAMES[t.type]} of ${t.transcriptId} (${t.geneId}, ${strandWords(t.strand)}), ${range(t.start, t.end)}, ${formatBp(t.end - t.start + 1)} bp`;
}

/** Chevron path centred on (x, y) pointing right (+) or left (−). */
const chevron = (x: number, y: number, strand: "+" | "-") =>
  strand === "+" ? `M${x - 2},${y - 3} L${x + 1.5},${y} L${x - 2},${y + 3}` : `M${x + 2},${y - 3} L${x - 1.5},${y} L${x + 2},${y + 3}`;

/** A mini genome browser: MSU7 gene models around the site, with the site marked. */
export function GenomeBrowser({ region }: { region: Region }) {
  const bounds = useMemo(() => wholeView(region), [region]);
  const [view, setView] = useState<View>(bounds);
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  const [tip, setTip] = useState<Tip | null>(null);
  const [showTable, setShowTable] = useState(false);
  const frameRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; view: View; id: number } | null>(null);
  const helpId = useId();
  const tableId = useId();

  useEffect(() => {
    const el = frameRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      const w = Math.floor(e!.contentRect.width);
      if (w > 0) setWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const L = useMemo(() => genomeLayout(region, view, width), [region, view, width]);
  const n = view.end - view.start + 1;

  const zoom = (factor: number) => setView((v) => zoomView(v, factor, bounds));
  const pan = (dir: -1 | 1) => setView((v) => panView(v, dir * PAN_FRACTION * (v.end - v.start + 1), bounds));

  /** Roving focus: the plot is one tab stop; [ and ] move focus between gene parts in left-to-right order. */
  const stepPart = (dir: -1 | 1) => {
    const frame = frameRef.current;
    if (!frame) return;
    const parts = [...frame.querySelectorAll<SVGElement>("[data-part]")].sort(
      (a, b) => Number(a.getAttribute("x")) - Number(b.getAttribute("x")) || Number(a.getAttribute("y")) - Number(b.getAttribute("y")),
    );
    if (parts.length === 0) return;
    const i = parts.indexOf(document.activeElement as SVGElement);
    const next = i < 0 ? (dir > 0 ? 0 : parts.length - 1) : (i + dir + parts.length) % parts.length;
    parts[next]!.focus();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const k = e.key;
    if (k === "[" || k === "]") {
      e.preventDefault();
      stepPart(k === "]" ? 1 : -1);
      return;
    }
    if (k === "ArrowLeft" || k === "ArrowRight") pan(k === "ArrowLeft" ? -1 : 1);
    else if (k === "+" || k === "=") zoom(2);
    else if (k === "-" || k === "_") zoom(0.5);
    else if (k !== "Escape") return;
    e.preventDefault();
    setTip(null);
    // The focused part may move or leave the view: keep focus on the plot itself.
    if (document.activeElement !== frameRef.current) frameRef.current?.focus();
  };
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    drag.current = { x: e.clientX, view, id: e.pointerId };
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x;
    if (Math.abs(dx) < 3) return;
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.setPointerCapture(e.pointerId);
    setTip(null);
    setView(panView(d.view, (-dx / width) * (d.view.end - d.view.start + 1), bounds));
  };
  const endDrag = () => {
    drag.current = null;
  };

  const showTip = (t: Omit<Tip, "x" | "y">, x: number, y: number) => setTip({ ...t, x, y });
  const hideTip = () => setTip(null);

  const allFeatures = useMemo(() => {
    const rows: Omit<Tip, "x" | "y">[] = [];
    for (const g of region.genes)
      for (const t of g.transcripts) {
        const coding = t.cds.length + t.fivePrimeUtr.length + t.threePrimeUtr.length > 0;
        const parts: [FeatureType, [number, number][]][] = coding
          ? [["five_prime_UTR", t.fivePrimeUtr], ["CDS", t.cds], ["three_prime_UTR", t.threePrimeUtr], ["intron", t.introns]]
          : [["exon", t.exons], ["intron", t.introns]];
        const feats = parts.flatMap(([type, ivs]) => ivs.map(([start, end]) => ({ type, geneId: g.id, strand: g.strand, transcriptId: t.id, start, end })));
        feats.sort((a, b) => a.start - b.start);
        rows.push(...feats);
      }
    return rows;
  }, [region]);

  const site = L.site;
  // Keep the flag (≈ 7 px per character) inside the plot.
  const flagHalf = (("mPing site · ".length + site.label.length) * 7) / 2 + 10;
  const flagLeft = width <= 2 * flagHalf ? width / 2 : Math.min(Math.max(site.x, flagHalf), width - flagHalf);

  return (
    <div className="genome space-y-3" data-testid="genome-browser">
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Genome view controls">
        <Button variant="outline" size="sm" onClick={() => zoom(2)} aria-label="Genome zoom in" disabled={n <= 100}>
          + Zoom in
        </Button>
        <Button variant="outline" size="sm" onClick={() => zoom(0.5)} aria-label="Genome zoom out" disabled={view.start === bounds.start && view.end === bounds.end}>
          − Zoom out
        </Button>
        <Button variant="outline" size="sm" onClick={() => pan(-1)} aria-label="Genome pan left" disabled={view.start <= bounds.start}>
          ←
        </Button>
        <Button variant="outline" size="sm" onClick={() => pan(1)} aria-label="Genome pan right" disabled={view.end >= bounds.end}>
          →
        </Button>
        <Button variant="ghost" size="sm" onClick={() => setView(bounds)}>
          Whole region
        </Button>
        <Button variant="secondary" size="sm" onClick={() => setView(siteView(region, SITE_SPAN))}>
          Zoom to site
        </Button>
        <span className="ml-auto font-mono text-[0.72rem] text-muted-foreground" data-testid="genome-view-range" aria-live="polite">
          {region.chrom}:{range(view.start, view.end)} · {spanText(n)}
        </span>
      </div>

      <div className="genome-flag-strip" aria-hidden>
        {site.visible ? (
          <span className="genome-flag" style={{ left: flagLeft }}>
            mPing site · {site.label}
          </span>
        ) : (
          <span className={`genome-flag genome-flag-off ${site.x < 0 ? "left-0" : "right-0"}`}>
            {site.x < 0 ? "← " : ""}mPing site is off view{site.x < 0 ? "" : " →"}
          </span>
        )}
      </div>
      <div
        ref={frameRef}
        className="genome-frame"
        tabIndex={0}
        role="group"
        aria-label={`Genome view of ${region.chrom} around the mPing site at ${site.label}`}
        aria-describedby={helpId}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onMouseLeave={hideTip}
      >
        <p id={helpId} className="sr-only">
          Drag sideways or use the left and right arrow keys to move along the chromosome; plus and minus zoom. Press
          the right bracket and left bracket keys to step through the gene parts and hear their type and coordinates;
          Escape returns to the view. The feature table below lists every part.
        </p>
        <svg width={width} height={L.height} className="block" data-testid="genome-svg">
          {/* ruler */}
          <g className="gb-ruler">
            <line x1={0} x2={width} y1={RULER_H - 10} y2={RULER_H - 10} />
            {L.ticks.map((t) => (
              <g key={t.pos}>
                <line x1={t.x} x2={t.x} y1={RULER_H - 14} y2={RULER_H - 10} />
                <line className="gb-grid" x1={t.x} x2={t.x} y1={RULER_H - 6} y2={L.height} />
                <text x={t.x} y={RULER_H - 17} textAnchor={t.x < 30 ? "start" : t.x > width - 30 ? "end" : "middle"}>
                  {t.label}
                </text>
              </g>
            ))}
          </g>

          {/* site: amber band (the TSD/element span) and marker line, under the genes */}
          {site.visible && (
            <g data-testid="site-marker" data-x={site.x.toFixed(1)}>
              <rect className="gb-site-band" x={site.x1} width={Math.max(2, site.x2 - site.x1)} y={RULER_H - 10} height={L.height - RULER_H + 10} />
              <line className="gb-site-line" x1={site.x} x2={site.x} y1={RULER_H - 10} y2={L.height} />
              <path className="gb-site-head" d={`M${site.x - 5},${RULER_H - 16} L${site.x + 5},${RULER_H - 16} L${site.x},${RULER_H - 9} Z`} />
            </g>
          )}

          {L.tracks.length === 0 && (
            <text className="gb-empty" x={width / 2} y={RULER_H + 26} textAnchor="middle">
              No genes in this window: the nearest genes are further away.
            </text>
          )}

          {L.tracks.map((t) => {
            const arrow = t.strand === "+" ? "→" : "←";
            const label = t.strand === "+" ? `${t.geneId} ${arrow}` : `${arrow} ${t.geneId}`;
            const labelW = label.length * CHAR_W;
            let lx = t.labelX + 2;
            let anchor: "start" | "end" = "start";
            let text = label;
            if (t.offside === "left") {
              lx = 2;
              text = `‹ ${t.geneId} (${t.strand}) is to the left`;
            } else if (t.offside === "right") {
              lx = width - 2;
              anchor = "end";
              text = `${t.geneId} (${t.strand}) is to the right ›`;
            } else if (lx + labelW > width) {
              lx = width - 2;
              anchor = "end";
            }
            return (
              <g key={t.geneId} className="gb-track" data-gene={t.geneId} data-strand={t.strand}>
                <text className={t.offside ? "gb-label gb-label-off" : "gb-label"} x={lx} y={t.y + 11} textAnchor={anchor}>
                  {text}
                </text>
                {t.rows.map((r, ri) =>
                  r.transcripts.map((tx) => (
                    <g key={`${ri}-${tx.id}`} className="gb-tx">
                      {tx.introns.map((i) => {
                        const info = { type: "intron" as const, geneId: t.geneId, strand: t.strand, transcriptId: tx.id, start: i.start, end: i.end };
                        return (
                          <g key={`i${i.start}`}>
                            <line className="gb-intron" x1={i.x1} x2={i.x2} y1={i.y} y2={i.y} />
                            {i.chevrons.map((c) => (
                              <path key={c} className="gb-chev" d={chevron(c, i.y, t.strand)} />
                            ))}
                            <rect
                              className="gb-hit"
                              x={i.x1}
                              width={Math.max(2, i.x2 - i.x1)}
                              y={i.y - 6}
                              height={12}
                              tabIndex={-1}
                              data-part=""
                              role="img"
                              aria-label={featureLabel(info)}
                              onMouseEnter={() => showTip(info, (i.x1 + i.x2) / 2, i.y)}
                              onFocus={() => showTip(info, (i.x1 + i.x2) / 2, i.y)}
                              onBlur={hideTip}
                            />
                          </g>
                        );
                      })}
                      {tx.blocks.map((b) => {
                        const info = { type: b.type, geneId: t.geneId, strand: t.strand, transcriptId: tx.id, start: b.start, end: b.end };
                        return (
                          <rect
                            key={`${b.type}${b.start}`}
                            className={`gb-block gb-${b.type}`}
                            x={b.x}
                            width={b.w}
                            y={b.y}
                            height={b.h}
                            rx={1.5}
                            tabIndex={-1}
                            data-part=""
                            role="img"
                            aria-label={featureLabel(info)}
                            onMouseEnter={() => showTip(info, b.x + b.w / 2, b.y + b.h / 2)}
                            onFocus={() => showTip(info, b.x + b.w / 2, b.y + b.h / 2)}
                            onBlur={hideTip}
                          />
                        );
                      })}
                    </g>
                  )),
                )}
              </g>
            );
          })}
        </svg>
        {tip && (
          <div
            className="genome-tip"
            role="tooltip"
            data-testid="genome-tooltip"
            style={{ left: Math.min(Math.max(tip.x, 90), Math.max(90, width - 90)), top: tip.y + 12 }}
          >
            <strong>{FEATURE_NAMES[tip.type]}</strong>
            <span>
              {tip.transcriptId} · {tip.strand} strand
            </span>
            <span className="font-mono">
              {range(tip.start, tip.end)} ({formatBp(tip.end - tip.start + 1)} bp)
            </span>
          </div>
        )}
      </div>

      <Legend />

      <div>
        <Button variant="outline" size="sm" aria-expanded={showTable} aria-controls={tableId} onClick={() => setShowTable((v) => !v)}>
          {showTable ? "Hide feature table" : "Show feature table"}
        </Button>
        {showTable && (
          <div id={tableId} className="mt-2 max-h-80 max-w-full overflow-auto rounded-xl border" data-testid="feature-table">
            <table className="w-full min-w-[34rem] text-left text-xs">
              <caption className="px-3 py-2 text-left text-muted-foreground">
                Every gene part in the window ({region.chrom}:{range(region.regionStart, region.regionEnd)}). The mPing
                site is at {region.chrom}:{range(region.site.start, region.site.end)}.
              </caption>
              <thead className="sticky top-0 bg-muted">
                <tr>
                  {["Gene", "Strand", "Transcript", "Part", "Start", "End", "Length (bp)"].map((h) => (
                    <th key={h} scope="col" className="px-3 py-1.5 font-semibold">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="font-mono">
                {allFeatures.map((f) => (
                  <tr key={`${f.transcriptId}-${f.type}-${f.start}`} className="border-t">
                    <td className="px-3 py-1">{f.geneId}</td>
                    <td className="px-3 py-1">{f.strand === "+" ? "+ (→)" : "− (←)"}</td>
                    <td className="px-3 py-1">{f.transcriptId}</td>
                    <td className="px-3 py-1 font-sans">{FEATURE_NAMES[f.type]}</td>
                    <td className="px-3 py-1 text-right">{formatBp(f.start)}</td>
                    <td className="px-3 py-1 text-right">{formatBp(f.end)}</td>
                    <td className="px-3 py-1 text-right">{formatBp(f.end - f.start + 1)}</td>
                  </tr>
                ))}
                {allFeatures.length === 0 && (
                  <tr>
                    <td colSpan={7} className="px-3 py-2 font-sans text-muted-foreground">
                      No genes in this window.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function Swatch({ kind }: { kind: "cds" | "utr" | "exon" | "intron" | "site" }) {
  return (
    <svg width={34} height={14} aria-hidden className="shrink-0">
      {kind === "cds" && <rect className="gb-block gb-CDS" x={2} y={1} width={30} height={12} rx={1.5} />}
      {kind === "utr" && <rect className="gb-block gb-five_prime_UTR" x={2} y={3.5} width={30} height={7} rx={1.5} />}
      {kind === "exon" && <rect className="gb-block gb-exon" x={2} y={3.5} width={30} height={7} rx={1.5} />}
      {kind === "intron" && (
        <g>
          <line className="gb-intron" x1={2} x2={32} y1={7} y2={7} />
          {[10, 22].map((x) => (
            <path key={x} className="gb-chev" d={chevron(x, 7, "+")} />
          ))}
        </g>
      )}
      {kind === "site" && (
        <g>
          <rect className="gb-site-band" x={13} y={0} width={8} height={14} />
          <line className="gb-site-line" x1={17} x2={17} y1={0} y2={14} />
        </g>
      )}
    </svg>
  );
}

/** What the glyphs mean, and what upstream/downstream mean (teaches the words; never says which applies). */
function Legend() {
  const items: [Parameters<typeof Swatch>[0]["kind"], string][] = [
    ["cds", "Thick box: protein-coding part of an exon (CDS)."],
    ["utr", "Medium box: untranslated part of an exon (UTR). The 5′ UTR is at the gene's start, the 3′ UTR at its end."],
    ["exon", "Open box: exon of a gene that does not code for protein."],
    ["intron", "Thin line: intron (spliced out of the mRNA). The arrows show the direction the gene is read."],
    ["site", "Amber line: the mPing site."],
  ];
  return (
    <div className="genome-legend rounded-xl border border-dashed p-3 text-xs">
      <p className="eyebrow mb-2">How to read the genome view</p>
      <ul className="grid gap-x-6 gap-y-1.5 sm:grid-cols-2">
        {items.map(([k, text]) => (
          <li key={k} className="flex items-start gap-2">
            <Swatch kind={k} />
            <span>{text}</span>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-muted-foreground">
        Each gene has its own row (several rows if it has several transcripts). A gene labelled → is read left to right
        (+ strand); ← means right to left (− strand). <strong className="text-foreground">Upstream</strong> means before
        the gene's start, against its arrow; <strong className="text-foreground">downstream</strong> means after its
        end, in the direction of its arrow. So for a ← gene, upstream is on its right.
      </p>
      <p className="mt-2 text-muted-foreground">
        <span className="font-medium text-foreground">Keyboard:</span> click or Tab into the view, then{" "}
        <kbd className="font-mono">←</kbd> <kbd className="font-mono">→</kbd> move along the chromosome,{" "}
        <kbd className="font-mono">+</kbd> <kbd className="font-mono">−</kbd> zoom, and{" "}
        <kbd className="font-mono">[</kbd> and <kbd className="font-mono">]</kbd> step through the gene parts (Esc to
        return).
      </p>
    </div>
  );
}
