import { useId, useState, type ReactNode } from "react";

/** Plain-language definitions for the jargon students meet in the workflow. */
export const GLOSSARY = {
  tsd: "Target site duplication: when mPing inserts, a short stretch of DNA at the site (here 3 bases, often TAA) is copied, so it appears on both sides of mPing.",
  footprint: "Bases added, lost or changed at the site after mPing jumps out again.",
  chromatogram: "The raw sequencing signal: one coloured peak per base. Clean, single, evenly spaced peaks mean a confident read.",
  quality: "How sure the sequencer is about a base. Score 20 means about 1 error in 100; 30 means 1 in 1,000.",
  orientation: "Which DNA strand the read comes from. A read from the other strand is reverse-complemented (flipped and paired A↔T, C↔G) to line up with the genome.",
  secondPeak: "A smaller peak underneath the main one. Tall second peaks suggest two different DNA molecules were sequenced together.",
  trim: "Cutting off the noisy start and end of the read, where the sequencer is unsure.",
  alignment: "Lining up two sequences base by base to see where they match, differ, or have gaps.",
  msa: "A multiple alignment lines up three or more sequences at once, so every read and every expected version share one set of columns.",
  allele: "One version of a stretch of DNA. Here: the site with mPing, or the empty site after mPing left.",
} as const;

export type GlossaryKey = keyof typeof GLOSSARY;

/** A jargon word that reveals its definition inline when clicked (works with touch and keyboard). */
export function Term({ k, children }: { k: GlossaryKey; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <>
      <button
        type="button"
        className="term cursor-help rounded-sm underline decoration-dotted decoration-1 underline-offset-4 hover:decoration-solid focus-visible:outline-2 focus-visible:outline-ring"
        aria-expanded={open}
        aria-controls={id}
        title={GLOSSARY[k]}
        onClick={() => setOpen((o) => !o)}
      >
        {children}
      </button>
      {open && (
        <span id={id} role="note" className="mx-1 rounded bg-accent px-1.5 py-0.5 text-[0.85em] text-accent-foreground">
          {GLOSSARY[k]}
        </span>
      )}
    </>
  );
}
