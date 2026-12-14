// Every threshold the classifier uses, in one typed object (shown to instructors; overridable per call).
// Windows are in allele bases around the TSD copy of the expected empty allele.
import { DEFAULT_SCORING, type Scoring } from "./align";
import { DEFAULT_TRIM_CUTOFF } from "./trim";

export interface AnalysisSettings {
  /** Mott trimming cutoff as an error probability (see trim.ts). */
  trimCutoff: number;
  /** Fewest bases left after trimming for any call. */
  minReadLength: number;
  /** Footprint events are collected in [tsd.start − eventFlank, tsd.end + eventFlank). Real pipeline footprints
   *  reach ~54 bp left and ~12 bp right of the TSD. */
  eventFlank: number;
  /** Quality / secondary-peak guard window: [tsd.start − qualityFlank, tsd.end + qualityFlank). */
  qualityFlank: number;
  /** The alignment must cover at least this many allele bases beyond both sides of the TSD (or element boundary). */
  minAnchor: number;
  /** Lowest acceptable Phred quality in the quality window and at every reported event. */
  minJunctionQ: number;
  /** Lowest acceptable Phred quality at an event whose allele span lies entirely outside TSD ± qualityFlank (far
   *  events are rarer as real footprints, so they need stronger evidence). */
  minFarEventQ: number;
  /** An indel of any length (not only 1 bp — deliberately cautious) whose bases all lie in a homopolymer run at
   *  least this long is treated as a likely sequencing slip: inconclusive outside TSD ± qualityFlank; inside it the
   *  call stands, with a note. */
  minHomopolymerRun: number;
  /** Highest acceptable secondary/primary peak ratio in the quality window and at every reported event. */
  maxSecondaryRatio: number;
  /** Inconclusive when at least this many read positions in the event window have secondary peaks above
   *  maxSecondaryRatio (a mixture of molecules can start beyond the quality window, e.g. a heterozygous indel). */
  maxMixedPositions: number;
  /** Lowest acceptable identity of alignment columns outside the event window. */
  minFlankIdentity: number;
  /** Best alignment score must beat the best alignment to the other allele kind by at least this much. */
  minAlleleScoreMargin: number;
  scoring: Scoring;
}

export const DEFAULT_SETTINGS: AnalysisSettings = {
  trimCutoff: DEFAULT_TRIM_CUTOFF,
  minReadLength: 80,
  eventFlank: 60,
  qualityFlank: 20,
  minAnchor: 30,
  minJunctionQ: 20,
  minFarEventQ: 30,
  minHomopolymerRun: 6,
  maxSecondaryRatio: 0.3,
  maxMixedPositions: 3,
  minFlankIdentity: 0.95,
  minAlleleScoreMargin: 20,
  scoring: DEFAULT_SCORING,
};
