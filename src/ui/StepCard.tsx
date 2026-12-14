import type { ReactNode, Ref } from "react";
import { cn } from "@/lib/utils";

interface StepCardProps {
  n: number;
  title: string;
  /** Short line under the title. */
  lede?: ReactNode;
  state?: "todo" | "active" | "done";
  id?: string;
  children: ReactNode;
  className?: string;
  /** Lets the page move focus to this step's heading (it is focusable from script only). */
  headingRef?: Ref<HTMLHeadingElement>;
}

/** A numbered notebook entry: large serif step number in the margin, title, then content. */
export function StepCard({ n, title, lede, state = "active", id, children, className, headingRef }: StepCardProps) {
  const headingId = `step-${n}-title`;
  return (
    <section
      id={id}
      aria-labelledby={headingId}
      data-state={state}
      className={cn("step-card group relative min-w-0 rounded-2xl border bg-card/90 p-4 shadow-sm backdrop-blur-[2px] sm:p-6", className)}
    >
      <header className="mb-4 flex items-start gap-3 sm:gap-4">
        <span aria-hidden className="step-num font-display text-4xl leading-none sm:text-5xl">
          {n}
        </span>
        <div className="min-w-0 pt-1">
          <h2 id={headingId} ref={headingRef} tabIndex={-1} className="font-display scroll-mt-4 text-xl font-semibold tracking-tight outline-none sm:text-2xl">
            <span className="sr-only">Step {n}: </span>
            {title}
          </h2>
          {lede && <p className="mt-1 text-sm text-muted-foreground">{lede}</p>}
        </div>
      </header>
      <div className="min-w-0 space-y-4">{children}</div>
    </section>
  );
}
