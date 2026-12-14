// Plain-language text for the student UI (first-year genetics level): call types, site context, grouped reasons
// and metrics. Pure so the wording is unit-tested and shared by UI and any future report.
import type { CallMetrics, CallType } from "./classify";
import type { AnalysisSettings } from "./settings";

export const CALL_TYPES: readonly CallType[] = [
  "precise_excision",
  "insertion_footprint",
  "deletion_footprint",
  "complex_footprint",
  "unchanged_insertion",
  "inconclusive",
];

export const CALL_INFO: Record<CallType, { label: string; definition: string }> = {
  precise_excision: {
    label: "Precise excision",
    definition: "mPing has left and the site reads exactly like the empty site (one copy of the TSD), with nothing added or lost.",
  },
  insertion_footprint: {
    label: "Insertion footprint",
    definition: "mPing has left, but one or more extra bases were left behind at the site.",
  },
  deletion_footprint: {
    label: "Deletion footprint",
    definition: "mPing has left, and some bases next to the site were lost.",
  },
  complex_footprint: {
    label: "Complex footprint",
    definition: "mPing has left a mix of changes, such as lost bases together with changed bases.",
  },
  unchanged_insertion: {
    label: "Unchanged insertion",
    definition: "mPing is still in the site: the read runs from the rice DNA straight into mPing.",
  },
  inconclusive: {
    label: "Inconclusive",
    definition: "The evidence is not good enough to decide between the other answers.",
  },
};

const SITE_SOURCES: Record<string, string> = {
  nonreference:
    "This mPing copy is not in the reference genome (Nipponbare), so the reference sequence shows the empty site.",
  reference_genome:
    "The reference genome already contains this mPing copy; the empty site is predicted by removing it and one TSD copy.",
  adjacent_pair:
    "One of two mPing copies that inserted very close together; it is analysed like a copy that is not in the reference genome.",
};

export const describeSiteSource = (source: string): string => SITE_SOURCES[source] ?? source;

function list(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

const IN_GENE: Record<string, string> = {
  intron: "In an intron of",
  CDS: "In the protein-coding part of",
  five_prime_UTR: "In the 5′ untranslated region (UTR) of",
  three_prime_UTR: "In the 3′ untranslated region (UTR) of",
};

/** "In an intron of LOC_…", "Within about 1 kb upstream of LOC_…", … (feature classes from the sites table). */
export function describeGeneContext(featureClass: string, genes: string[]): string {
  if (featureClass === "intergenic") return "Between genes (not in or right next to a gene).";
  const g = list(genes);
  if (featureClass in IN_GENE) return `${IN_GENE[featureClass]} ${g}.`;
  const m = /^(\d+)kb_(upstream|downstream)$/.exec(featureClass);
  if (m) return `${m[1] === "1" ? "Within about" : "About"} ${m[1]} kb ${m[2]} of ${g}.`;
  return `${featureClass}: ${g}.`;
}

/** Reasons classify.ts writes about one specific change (see describeEvent / the homopolymer reason there). */
const EVENT_REASON = /^(The (\d+-bp deletion at|insertion of \S+ after|substitution \S+ at) |A \d+-bp change inside a run )/;

export interface GroupedReasons {
  general: string[];
  events: string[];
  eventSummary: string | null;
}

export function groupReasons(reasons: string[]): GroupedReasons {
  const events = reasons.filter((r) => EVENT_REASON.test(r));
  const general = reasons.filter((r) => !EVENT_REASON.test(r));
  const n = events.length;
  const eventSummary = n === 0 ? null : n === 1 ? "1 problem with a specific change the app found:" : `${n} problems with specific changes the app found:`;
  return { general, events, eventSummary };
}

export interface MetricLine {
  label: string;
  value: string;
  /** true = passes the threshold, false = fails, null = not applicable. */
  ok: boolean | null;
  help: string;
}

export function describeMetrics(m: CallMetrics, s: AnalysisSettings): MetricLine[] {
  return [
    {
      label: "Bases used after trimming",
      value: String(m.trimmedLength),
      ok: m.trimmedLength >= s.minReadLength,
      help: `Good-quality bases left after cutting off the noisy ends (need at least ${s.minReadLength}).`,
    },
    {
      label: "How clearly the read prefers one expected sequence",
      value: `${m.scoreMargin} points`,
      ok: m.trimmedLength >= s.minReadLength ? m.scoreMargin >= s.minAlleleScoreMargin : null,
      help: `Alignment score of the best match minus the best match to the other kind of allele (need at least ${s.minAlleleScoreMargin}).`,
    },
    {
      label: "Match away from the site",
      value: `${(m.flankIdentity * 100).toFixed(1)}%`,
      ok: m.trimmedLength >= s.minReadLength ? m.flankIdentity >= s.minFlankIdentity : null,
      help: `Share of aligned bases away from the site that match the expected sequence (need ${s.minFlankIdentity * 100}%).`,
    },
    {
      label: "Lowest quality score near the site",
      value: m.minJunctionQ === null ? "not reached" : String(m.minJunctionQ),
      ok: m.minJunctionQ === null ? null : m.minJunctionQ >= s.minJunctionQ,
      help: `Quality score 20 means about 1 error in 100 bases; 30 means 1 in 1,000 (need at least ${s.minJunctionQ}).`,
    },
    {
      label: "Tallest second peak near the site",
      value: m.maxJunctionSecondary === null ? "not reached" : `${Math.round(m.maxJunctionSecondary * 100)}% of the main peak`,
      ok: m.maxJunctionSecondary === null ? null : m.maxJunctionSecondary <= s.maxSecondaryRatio,
      help: `A tall second peak under a base suggests two different DNA molecules (limit ${Math.round(s.maxSecondaryRatio * 100)}%).`,
    },
  ];
}
