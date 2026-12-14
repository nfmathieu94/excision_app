/** Mott cutoff as an error probability; 0.05 is the phred/Staden/Biopython convention. */
export const DEFAULT_TRIM_CUTOFF = 0.05;

/**
 * Modified Mott trimming (as in phred/Staden/Biopython): the maximal-scoring contiguous run of
 * (cutoffError - errorProb), errorProb = 10^(-Q/10). Returns a 0-based half-open range;
 * { start: 0, end: 0 } when no base scores > 0. Ties keep the earliest run.
 */
export function mottTrim(
  quals: ArrayLike<number>,
  cutoffError: number = DEFAULT_TRIM_CUTOFF,
): { start: number; end: number } {
  let best = 0;
  let bestStart = 0;
  let bestEnd = 0;
  let run = 0;
  let runStart = 0;
  for (let i = 0; i < quals.length; i++) {
    run += cutoffError - 10 ** (-(quals[i] ?? 0) / 10);
    if (run <= 0) {
      run = 0;
      runStart = i + 1;
      continue;
    }
    if (run > best) {
      best = run;
      bestStart = runStart;
      bestEnd = i + 1;
    }
  }
  return { start: bestStart, end: bestEnd };
}
