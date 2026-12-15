// Where a site lies relative to genes, computed from the public gene models (public/data/regions).
// Pure. Categories mirror the pipeline's `site_feature_class` vocabulary (input/excision_data/README.md) so the
// private concordance test can compare them one to one.
//
// Rule (1-based inclusive coordinates; a feature "overlaps" the site if it shares at least one base):
//  1. Genic: every exon/CDS/UTR/intron of every transcript of every gene that overlaps the site is listed in
//     `overlapping`. The category is the highest-precedence type: CDS > five_prime_UTR > three_prime_UTR > exon >
//     intron. Isoforms are pooled (any transcript counts). Ties on type: gene id, then transcript id.
//     A site spanning an exon/intron boundary therefore takes the exon-side feature.
//  2. Flanking: for each gene not overlapping the site, distance = bases between the nearer site edge and the gene
//     (gene.start - site.end, or site.start - gene.end). Upstream = on the 5' side of the gene on its strand
//     (before gene.start on +, after gene.end on -). Bin N = ceil(distance / 1000); only N <= 5 counts.
//     Category `${N}kb_upstream|downstream` from the best candidate ordered by: smaller N, then upstream before
//     downstream, then smaller distance, then gene id.
//  3. Otherwise "intergenic" (> 5 kb from every gene).
//
// Tie rules derived from the pipeline (sites table `site_feature_types` vs `site_feature_class`, 2026-12-15):
// - smaller bin wins over direction: "1kb_downstream;2kb_upstream" -> 1kb_downstream (28 entries);
// - same bin, upstream wins: "1kb_downstream;1kb_upstream" -> 1kb_upstream (34), likewise at 2, 3 and 4 kb;
// - exon/intron boundary: "exon;five_prime_UTR;intron" -> five_prime_UTR, "exon;intron;three_prime_UTR" ->
//   three_prime_UTR.
// The pipeline's windows are 1-kb bins measured from the gene end and clipped where they meet another gene; a
// window cut short by gene B lies on the far side of B, where B itself is nearer, so pooling all genes and taking
// the nearest bin gives the same class. Checked on all 3,077 entries (tests/private/location-real.test.ts).
// Distance-only tie-breaks (nearer gene, gene id) pick the reported gene; the pipeline reports only the class and
// the set of genes (`site_genes`), so the gene is checked as membership.
// Exon asymmetry: `exon` ranks below the UTRs and pools exons of every transcript, but an exon of a coding
// transcript is always covered by its CDS/UTR rows, so `exon` only wins for transcripts with no CDS/UTR
// (non-coding). genomeLayout.ts draws exon blocks only for such transcripts, so the two views agree.
import type { Region } from "./schema";

export const GENIC_TYPES = ["CDS", "five_prime_UTR", "three_prime_UTR", "exon", "intron"] as const;
export type GenicType = (typeof GENIC_TYPES)[number];
export const FLANK_BINS = [1, 2, 3, 4, 5] as const;
export type FlankCategory = `${(typeof FLANK_BINS)[number]}kb_${"upstream" | "downstream"}`;
export type LocationCategory = GenicType | FlankCategory | "intergenic";
/** Every category, in the order listed above (for validation of saved answers and reports). */
export const LOCATION_CATEGORIES: readonly LocationCategory[] = [
  ...GENIC_TYPES,
  ...FLANK_BINS.flatMap((b) => [`${b}kb_upstream`, `${b}kb_downstream`] as FlankCategory[]),
  "intergenic",
];

export interface Overlap {
  geneId: string;
  transcriptId: string;
  type: GenicType;
}

export interface SiteLocation {
  category: LocationCategory;
  geneId?: string;
  transcriptId?: string;
  /** Flanking categories only: bases between the site and the gene. */
  distanceBp?: number;
  /** Genic features overlapping the site, best first. Empty for flanking/intergenic. */
  overlapping: Overlap[];
}

const TYPE_KEYS: [GenicType, "cds" | "fivePrimeUtr" | "threePrimeUtr" | "exons" | "introns"][] = [
  ["CDS", "cds"],
  ["five_prime_UTR", "fivePrimeUtr"],
  ["three_prime_UTR", "threePrimeUtr"],
  ["exon", "exons"],
  ["intron", "introns"],
];
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function siteLocation(region: Pick<Region, "genes">, site: { start: number; end: number }): SiteLocation {
  const overlapping: Overlap[] = [];
  for (const g of region.genes) {
    for (const t of g.transcripts) {
      for (const [type, key] of TYPE_KEYS) {
        if (t[key].some(([s, e]) => s <= site.end && e >= site.start)) {
          overlapping.push({ geneId: g.id, transcriptId: t.id, type });
        }
      }
    }
  }
  if (overlapping.length > 0) {
    overlapping.sort(
      (a, b) => GENIC_TYPES.indexOf(a.type) - GENIC_TYPES.indexOf(b.type) || cmp(a.geneId, b.geneId) || cmp(a.transcriptId, b.transcriptId),
    );
    const best = overlapping[0]!;
    return { category: best.type, geneId: best.geneId, transcriptId: best.transcriptId, overlapping };
  }

  let best: { bin: number; upstream: boolean; distance: number; geneId: string } | undefined;
  for (const g of region.genes) {
    const f = flank(g, site);
    if (!f) continue; // inside the gene span but on no feature (not seen in MSU7); not a flanking candidate
    const { distance, upstream } = f;
    const bin = flankBin(distance);
    if (bin > 5) continue;
    const c = { bin, upstream, distance, geneId: g.id };
    if (!best || better(c, best)) best = c;
  }
  if (!best) return { category: "intergenic", overlapping };
  return {
    category: `${best.bin}kb_${best.upstream ? "upstream" : "downstream"}` as FlankCategory,
    geneId: best.geneId,
    distanceBp: best.distance,
    overlapping,
  };
}

/** Where a site lies beside a gene it does not overlap: bases between them, and whether the site is on the
 *  gene's 5' side (upstream: before gene.start on +, after gene.end on −). null if the site is within the gene span. */
export function flank(
  g: { start: number; end: number; strand: "+" | "-" },
  site: { start: number; end: number },
): { distance: number; upstream: boolean } | null {
  if (site.end < g.start) return { distance: g.start - site.end, upstream: g.strand === "+" };
  if (site.start > g.end) return { distance: site.start - g.end, upstream: g.strand === "-" };
  return null;
}

/** 1-kb band of a flanking distance (1 = 1..1000 bp). */
export const flankBin = (distance: number): number => Math.ceil(distance / 1000);

function better(
  a: { bin: number; upstream: boolean; distance: number; geneId: string },
  b: { bin: number; upstream: boolean; distance: number; geneId: string },
): boolean {
  if (a.bin !== b.bin) return a.bin < b.bin;
  if (a.upstream !== b.upstream) return a.upstream;
  if (a.distance !== b.distance) return a.distance < b.distance;
  return a.geneId < b.geneId;
}
