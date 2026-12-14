/** Deterministic random DNA for tests. Same seed -> same sequence on every platform. */

/** mulberry32: tiny seeded PRNG returning floats in [0, 1). */
export function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BASES = "ACGT";

/** Uniform random ACGT string of `length` drawn from `rng`. */
export function randomDna(length: number, rng: () => number): string {
  let s = "";
  for (let i = 0; i < length; i++) s += BASES[Math.floor(rng() * 4)];
  return s;
}

/** Random integer in [lo, hi] (inclusive). */
export const randomInt = (lo: number, hi: number, rng: () => number) => lo + Math.floor(rng() * (hi - lo + 1));

/** Apply random point substitutions (each base mutated with probability `rate` to a different base). */
export function mutate(seq: string, rate: number, rng: () => number): string {
  let out = "";
  for (const c of seq) {
    if (rng() < rate) {
      const others = BASES.replace(c, "");
      out += others[Math.floor(rng() * others.length)];
    } else out += c;
  }
  return out;
}
