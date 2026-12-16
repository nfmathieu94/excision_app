import { useId, type ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import { MIN_TEXT_CHARS } from "@/core/interpretation";
import { geneLookupLinks, isAnswered, progress, type Answers, type Question, type Tool } from "@/core/questions";
import { Textarea } from "@/components/ui/textarea";

// Guided questions: free-text reflections saved per site (autosaved with the rest of the site's work). They never
// block the workflow. Outcome-specific questions are only ever passed in after the reveal (see core/questions.ts).

export interface AnswerProps {
  answers: Answers;
  onAnswer: (questionId: string, text: string) => void;
  /** No site picked yet: answers are saved per site, so the boxes wait. */
  disabled: boolean;
}

const letters = (s: string) => s.replace(/\s/g, "").length;

export function OptionalBadge() {
  return (
    <span className="q-optional" data-testid="optional-badge">
      Optional
    </span>
  );
}

export function QuestionField({ q, value, onChange, disabled }: { q: Question; value: string; onChange: (text: string) => void; disabled: boolean }) {
  const id = useId();
  const n = letters(value);
  const done = isAnswered(value);
  return (
    <div className="q-field" data-testid={`question-${q.id}`} data-question-id={q.id} data-answered={done ? "true" : "false"}>
      <div className="q-head">
        <span className="q-id" aria-hidden>
          {q.id.split(".")[0]}
        </span>
        {q.kind === "optional" && <OptionalBadge />}
      </div>
      <label htmlFor={id} className="q-text">
        {q.kind === "optional" && <span className="sr-only">Optional question: </span>}
        {q.text}
      </label>
      <Textarea
        id={id}
        value={value}
        disabled={disabled}
        maxLength={20_000}
        rows={3}
        onChange={(e) => onChange(e.target.value)}
        aria-describedby={`${id}-count`}
        className="q-input"
      />
      {/* Announced only when the answered state flips (its text depends on nothing else), never per keystroke. */}
      <span role="status" aria-live="polite" className="sr-only" data-testid="question-status">
        {done ? "This answer now counts as answered." : `Not counted as answered yet: write at least ${MIN_TEXT_CHARS} letters.`}
      </span>
      <p id={`${id}-count`} className="q-count" data-done={done ? "true" : undefined}>
        {done ? `Answered · ${n} letters` : n === 0 ? (q.kind === "optional" ? "Optional — skip it if you like." : `Not answered yet · write at least ${MIN_TEXT_CHARS} letters`) : `${n} of ${MIN_TEXT_CHARS} letters`}
      </p>
    </div>
  );
}

function Progress({ questions, answers, label }: { questions: readonly Question[]; answers: Answers; label: string }) {
  const p = progress(questions, answers);
  return (
    <>
      <span className="q-progress" data-testid="question-progress" data-complete={p.answered === p.total ? "true" : undefined} aria-hidden>
        {p.answered} of {p.total} answered
      </span>
      {/* Changes only when the count changes, so it is announced then and not per keystroke. */}
      <span role="status" aria-live="polite" className="sr-only" data-testid="question-progress-status">
        {label}: {p.answered} of {p.total} answered
      </span>
    </>
  );
}

const DisabledNote = () => <p className="text-xs text-muted-foreground">Pick your RIL and site in step 1 to answer: answers are saved for each site.</p>;

export function QuestionList({ questions, answers, onAnswer, disabled }: AnswerProps & { questions: readonly Question[] }) {
  return (
    <div className="q-list">
      {questions.map((q) => (
        <QuestionField key={q.id} q={q} value={answers[q.id] ?? ""} onChange={(t) => onAnswer(q.id, t)} disabled={disabled} />
      ))}
    </div>
  );
}

/** A titled group of questions with its progress ("3 of 5 answered"). */
export function QuestionBlock({
  testId,
  eyebrow,
  title,
  intro,
  questions,
  optional = false,
  children,
  ...answerProps
}: AnswerProps & { testId: string; eyebrow: string; title: string; intro?: ReactNode; questions: readonly Question[]; optional?: boolean; children?: ReactNode }) {
  const headingId = useId();
  if (questions.length === 0) return null;
  return (
    <section className="q-block" data-testid={testId} data-optional={optional ? "true" : undefined} aria-labelledby={headingId}>
      <header className="q-block-head">
        <div className="min-w-0">
          <p className="eyebrow">{eyebrow}</p>
          <h3 id={headingId} className="font-display text-lg font-semibold tracking-tight">
            {title}
          </h3>
        </div>
        <Progress questions={questions} answers={answerProps.answers} label={title} />
      </header>
      {intro && <div className="text-sm text-muted-foreground">{intro}</div>}
      {children}
      {answerProps.disabled && <DisabledNote />}
      <QuestionList questions={questions} {...answerProps} />
    </section>
  );
}

/** "Tool used here": the tool's name and what the app does with it; its three questions fold open. */
export function ToolCard({ tool, questions, ...answerProps }: AnswerProps & { tool: Tool; questions: readonly Question[] }) {
  return (
    <aside className="tool-card" data-testid={`tool-card-${tool.id}`} aria-label={`Tool used here: ${tool.name}`}>
      <p className="eyebrow">Tool used here · step {tool.step}</p>
      <p className="tool-name font-display">{tool.name}</p>
      <p className="text-sm text-muted-foreground">{tool.does}.</p>
      <details className="tool-qs">
        <summary>
          <span>Look it up: {questions.length} questions about this tool</span>
          <Progress questions={questions} answers={answerProps.answers} label={`Questions about ${tool.name}`} />
        </summary>
        {answerProps.disabled && <DisabledNote />}
        <QuestionList questions={questions} {...answerProps} />
      </details>
    </aside>
  );
}

/** Links to each gene's page on the Rice Genome Annotation Project (MSU7 ids only). */
export function GeneLinks({ ids }: { ids: readonly string[] }) {
  const links = geneLookupLinks(ids);
  if (links.length === 0) return null;
  return (
    <div className="gene-links" data-testid="gene-links">
      <p className="eyebrow">Look up the genes near your site</p>
      <ul className="flex flex-wrap gap-2">
        {links.map((l) => (
          <li key={l.id}>
            <a className="gene-link" href={l.url} target="_blank" rel="noopener noreferrer" data-testid="gene-link" data-gene={l.id}>
              <span className="font-mono">{l.id}</span>
              <ExternalLink aria-hidden className="size-3.5" />
              <span className="sr-only">(Rice Genome Annotation Project, opens in a new tab)</span>
            </a>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">
        Each link opens the gene's page on the Rice Genome Annotation Project (product name, GO terms, expression). Also search the
        gene ID in the literature (PubMed, Google Scholar) and in Oryzabase or RAP-DB.
      </p>
    </div>
  );
}
