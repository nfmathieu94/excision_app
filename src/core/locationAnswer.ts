// The "Where is the site in the genome?" step: answer types, the record-then-reveal workflow instance, plain-
// language labels, and the explanation shown after the reveal. Pure.
//
// Answers use the pipeline's category vocabulary (location.ts), so the student's answer and the app's answer are
// compared one to one: they agree when both the category (including the 1-kb distance band) and the nearest gene
// match. "Between genes" has no gene (null). If the site lies in the winning feature type of more than one gene
// (e.g. an intron of two overlapping genes), any of those genes counts as the matching gene.
// Flanking sites: the pipeline's rule (location.ts) prefers an upstream gene over a nearer downstream gene in the
// same 1-kb band, so a student who names the truly nearest gene is not wrong: the accepted genes are the reported
// gene, every gene giving the identical category (band + direction), and the nearest gene.
import { formatBp } from "./genomeLayout";
import { flank, flankBin, siteLocation, type LocationCategory, type SiteLocation } from "./location";
import { recordReveal } from "./recordReveal";
import type { Region } from "./schema";

export interface LocationAnswer {
  category: LocationCategory;
  /** Nearest gene (the gene the site is in, or the closest one); null = none. */
  geneId: string | null;
}

/** The app's location, JSON-friendly (null instead of missing fields). */
export interface AppLocation {
  category: LocationCategory;
  geneId: string | null;
  /** Every gene that equally answers "which gene": genic = all genes with the winning feature type at the site
   *  (sorted, geneId first); flanking = [geneId]; intergenic = []. */
  geneIds: string[];
  transcriptId: string | null;
  distanceBp: number | null;
  /** Flanking only: a gene nearer than the reported one (same band, other direction), else null. */
  nearer: { geneId: string; distanceBp: number; direction: "upstream" | "downstream" } | null;
}

/** JSON-friendly app location. Pass the region to also accept equivalent genes for flanking sites. */
export function toAppLocation(loc: SiteLocation, region?: Pick<Region, "site" | "genes">): AppLocation {
  const tied = loc.overlapping.filter((o) => o.type === loc.category).map((o) => o.geneId);
  let nearer: AppLocation["nearer"] = null;
  if (region && loc.geneId && loc.distanceBp !== undefined) {
    const kind = splitCategory(loc.category);
    let nearest: { id: string; distance: number; upstream: boolean } | undefined;
    for (const g of region.genes) {
      const f = flank(g, region.site);
      if (!f) continue;
      if (flankBin(f.distance) === kind.band && f.upstream === (kind.kind === "upstream")) tied.push(g.id);
      if (!nearest || f.distance < nearest.distance || (f.distance === nearest.distance && g.id < nearest.id)) nearest = { id: g.id, ...f };
    }
    if (nearest && nearest.id !== loc.geneId && nearest.distance < loc.distanceBp && !tied.includes(nearest.id))
      nearer = { geneId: nearest.id, distanceBp: nearest.distance, direction: nearest.upstream ? "upstream" : "downstream" };
  }
  const geneIds = loc.geneId ? [...new Set([loc.geneId, ...[...tied].sort(), ...(nearer ? [nearer.geneId] : [])])] : [];
  return {
    category: loc.category,
    geneId: loc.geneId ?? null,
    geneIds,
    transcriptId: loc.transcriptId ?? null,
    distanceBp: loc.distanceBp ?? null,
    nearer,
  };
}

/** The app's location for a region's site (computed only when the student submits). */
export function appLocation(region: Pick<Region, "site" | "genes">): AppLocation {
  return toAppLocation(siteLocation(region, region.site), region);
}

export function locationDifferences(student: LocationAnswer, app: Pick<AppLocation, "category" | "geneId" | "geneIds">): { category: boolean; gene: boolean } {
  const geneMatches = student.geneId === app.geneId || (student.geneId !== null && app.geneIds.includes(student.geneId));
  return { category: student.category !== app.category, gene: !geneMatches };
}

export const locationWorkflow = recordReveal<LocationAnswer, AppLocation>({
  agrees: (s, a) => {
    const d = locationDifferences(s, a);
    return !d.category && !d.gene;
  },
  noun: { answer: "location answer", app: "app's location" },
});
export type LocationState = ReturnType<typeof locationWorkflow.initial>;
export type LocationAction = Parameters<typeof locationWorkflow.reducer>[1];

// ---- Form vocabulary --------------------------------------------------------------------------------------------

export type LocationKind = "CDS" | "five_prime_UTR" | "three_prime_UTR" | "exon" | "intron" | "upstream" | "downstream" | "intergenic";
export type DistanceBand = 1 | 2 | 3 | 4 | 5;
export const DISTANCE_BANDS: readonly DistanceBand[] = [1, 2, 3, 4, 5];

/** Radio options, in the order shown. Hints define the words; they never say which one applies. */
export const LOCATION_KINDS: readonly { kind: LocationKind; label: string; hint: string }[] = [
  { kind: "CDS", label: "Inside a protein-coding part (CDS)", hint: "The part of an exon that is translated into protein." },
  { kind: "five_prime_UTR", label: "Inside a 5′ UTR", hint: "Untranslated part at the start of the mRNA, before the protein-coding part." },
  { kind: "three_prime_UTR", label: "Inside a 3′ UTR", hint: "Untranslated part at the end of the mRNA, after the protein-coding part." },
  { kind: "exon", label: "Inside an exon of a non-coding gene", hint: "A gene whose RNA is not translated into protein." },
  { kind: "intron", label: "Inside an intron", hint: "Inside a gene, in a part that is spliced out of the mRNA." },
  { kind: "upstream", label: "Upstream of a gene, within 5 kb", hint: "Before the gene's start, against the direction of its arrow." },
  { kind: "downstream", label: "Downstream of a gene, within 5 kb", hint: "After the gene's end, in the direction of its arrow." },
  { kind: "intergenic", label: "Between genes, more than 5 kb from any gene", hint: "Not inside a gene and more than 5 kb from every gene." },
];

export const bandPhrase = (n: DistanceBand | number): string => (n === 1 ? "within 1 kb" : `${n - 1}–${n} kb away`);
export const bandLabel = (n: DistanceBand): string => (n === 1 ? "within 1 kb" : `${n - 1}–${n} kb`);

export function composeCategory(kind: LocationKind, band: DistanceBand | undefined): LocationCategory | null {
  if (kind === "upstream" || kind === "downstream") return band ? (`${band}kb_${kind}` as LocationCategory) : null;
  return kind;
}

export function splitCategory(c: LocationCategory): { kind: LocationKind; band?: DistanceBand } {
  const m = /^(\d)kb_(upstream|downstream)$/.exec(c);
  if (m) return { kind: m[2] as LocationKind, band: Number(m[1]) as DistanceBand };
  return { kind: c as LocationKind };
}

/** Lower-case phrase for a category, e.g. "inside an intron", "upstream of a gene, 1–2 kb away". */
export function categoryPhrase(c: LocationCategory): string {
  const { kind, band } = splitCategory(c);
  if (band) return `${kind} of a gene, ${bandPhrase(band)}`;
  const label = LOCATION_KINDS.find((k) => k.kind === kind)!.label;
  return label.charAt(0).toLowerCase() + label.slice(1);
}

export function describeLocationAnswer(a: Pick<LocationAnswer, "category" | "geneId">): string {
  return `${categoryPhrase(a.category)} · ${a.geneId ? `nearest gene ${a.geneId}` : "no gene"}`;
}

// ---- Explanation ------------------------------------------------------------------------------------------------

export function siteText(chrom: string, site: { start: number; end: number }): string {
  return site.start === site.end ? `${chrom}:${formatBp(site.start)}` : `${chrom}:${formatBp(site.start)}–${formatBp(site.end)}`;
}

const POINTS = { "+": "points right (+ strand)", "-": "points left (− strand)" } as const;

const GENIC: Record<string, { what: string; tail: string }> = {
  CDS: { what: "a protein-coding part (CDS)", tail: ", so it is inside a CDS." },
  five_prime_UTR: { what: "the 5′ UTR", tail: ": the untranslated start of the mRNA, before the protein-coding part. So it is inside a 5′ UTR." },
  three_prime_UTR: { what: "the 3′ UTR", tail: ": the untranslated end of the mRNA, after the protein-coding part. So it is inside a 3′ UTR." },
  exon: { what: "an exon", tail: ", a gene with no protein-coding part. So it is inside an exon of a non-coding gene." },
  intron: { what: "an intron", tail: ": inside the gene, in a part that is spliced out of the mRNA. So it is inside an intron." },
};

/** Bases between the site and a gene (0 if they overlap), as in location.ts. */
function gap(site: { start: number; end: number }, g: { start: number; end: number }): number {
  if (site.end < g.start) return g.start - site.end;
  if (site.start > g.end) return site.start - g.end;
  return 0;
}

/** A plain-language explanation of the app's location, built from the gene models. */
export function explainLocation(app: AppLocation, region: Pick<Region, "chrom" | "site" | "genes">): string {
  const site = region.site;
  const here = `The site at ${siteText(region.chrom, site)}`;
  const gene = app.geneId ? region.genes.find((g) => g.id === app.geneId) : undefined;

  const genic = GENIC[app.category];
  if (genic) {
    const others = app.geneIds.filter((g) => g !== app.geneId);
    const also = others.length
      ? ` It also lies in ${genic.what} of ${others.join(" and ")}, so ${others.length > 1 ? "any of these genes" : "either gene"} counts as the nearest gene.`
      : "";
    return `${here} lies in ${genic.what} of ${app.geneId}${app.transcriptId ? ` (transcript ${app.transcriptId})` : ""}${genic.tail}${also}`;
  }

  const { kind, band } = splitCategory(app.category);
  if (band && gene) {
    const d = formatBp(app.distanceBp ?? gap(site, gene));
    const b = bandPhrase(band).replace(" away", "");
    const before = site.end < gene.start;
    const main =
      gene.strand === "+"
        ? before
          ? `${here} lies ${d} bp before the start of ${gene.id}, which ${POINTS["+"]}, so it is ${b} ${kind}.`
          : `${here} lies ${d} bp after the end of ${gene.id}, which ${POINTS["+"]}, so it is ${b} ${kind}.`
        : before
          ? `${here} lies ${d} bp to the left of ${gene.id}, which ${POINTS["-"]}: its end is on the left, so the site is ${b} ${kind}.`
          : `${here} lies ${d} bp to the right of ${gene.id}, which ${POINTS["-"]}: its start is on the right, so the site is ${b} ${kind}.`;
    const extra: string[] = [];
    for (const id of app.geneIds) {
      if (id === gene.id || id === app.nearer?.geneId) continue;
      const g = region.genes.find((x) => x.id === id);
      if (g) extra.push(`It is also ${b} ${kind} of ${id} (${formatBp(gap(site, g))} bp away), so either gene counts as the nearest gene.`);
    }
    if (app.nearer)
      extra.push(
        `It is also ${formatBp(app.nearer.distanceBp)} bp ${app.nearer.direction} of ${app.nearer.geneId}; when a site is near two genes, the pipeline reports the upstream one, so either gene counts as the nearest gene.`,
      );
    return [main, ...extra].join(" ");
  }

  const base = `${here} is more than 5 kb from every gene, so it lies between genes (intergenic).`;
  let nearest: { id: string; d: number } | undefined;
  for (const g of region.genes) {
    const d = gap(site, g);
    if (!nearest || d < nearest.d || (d === nearest.d && g.id < nearest.id)) nearest = { id: g.id, d };
  }
  return nearest
    ? `${base} The nearest gene in the window shown, ${nearest.id}, is ${formatBp(nearest.d)} bp away.`
    : `${base} There are no genes in the window shown.`;
}
