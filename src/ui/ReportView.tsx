import { useEffect, useRef, type ReactNode } from "react";
import { ArrowLeft, Download, Printer } from "lucide-react";
import type { CallType } from "@/core/classify";
import { MIN_TEXT_CHARS } from "@/core/interpretation";
import { categoryPhrase } from "@/core/locationAnswer";
import type { LocationCategory } from "@/core/location";
import { CALL_INFO, describeSiteSource } from "@/core/presentation";
import { footprintAgreement, locationAgreement, partitionReads, reportFileName, reportToJson, type ReportFootprint, type ReportLocation, type ReportQuestions, type ReportRead, type ReportV1 } from "@/core/report";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";

// The per-site report: a lab-notebook record sheet that prints cleanly (Print → Save as PDF) and renders the same
// from a live site or from a saved JSON file (read-only, for instructors).

interface ReportViewProps {
  report: ReportV1;
  mode: "live" | "saved";
  onBack: () => void;
  /** Live only: the name/section fields (stored only in this browser). */
  onStudentChange?: (student: ReportV1["student"]) => void;
  /** Live only: reads whose chromatogram is not open (no snapshot), to explain how to add it. */
  missingChromatograms?: number;
  /** Live only: sha256 → the trim ("first-last", 1-based) each chromatogram picture was drawn with. */
  snapshotTrims?: Readonly<Record<string, string>>;
  /** Live only: the multiple alignment is still being made (the JSON waits for it). */
  msaPending?: boolean;
}

const fmt = (n: number) => n.toLocaleString("en-US");
const callLabel = (c: string) => CALL_INFO[c as CallType]?.label ?? c;
const placeLabel = (a: { category: string; geneId: string | null }) => {
  const phrase = categoryPhrase(a.category as LocationCategory);
  return `${phrase.charAt(0).toUpperCase()}${phrase.slice(1)}${a.geneId ? ` · nearest gene ${a.geneId}` : " · no gene"}`;
};

function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("en-US", { dateStyle: "long", timeStyle: "short" });
}

/** Download the report JSON: Blob + temporary link. Nothing is uploaded. */
function downloadJson(report: ReportV1) {
  const blob = new Blob([reportToJson(report)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = reportFileName(report);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

const STATUS_TEXT: Record<ReportFootprint["status"], string> = {
  not_started: "Incomplete: no answer recorded yet.",
  submitted: "Incomplete: answer recorded; the app's answer has not been shown yet.",
  revealed: "Incomplete: the app's answer was shown, but this section was not finished.",
  complete: "",
};

function Incomplete({ status, what }: { status: ReportFootprint["status"]; what: string }) {
  if (status === "complete") return null;
  return (
    <p className="rpt-incomplete" data-testid="report-incomplete">
      <span className="rpt-flag">Incomplete</span> {what}: {STATUS_TEXT[status].replace(/^Incomplete: /, "")}
    </p>
  );
}

function Field({ label, children, mono }: { label: string; children: ReactNode; mono?: boolean }) {
  return (
    <div className="rpt-field">
      <dt>{label}</dt>
      <dd className={mono ? "font-mono text-[0.8em] break-all" : undefined}>{children}</dd>
    </div>
  );
}

function Agreement({ value }: { value: "agree" | "disagree" | null }) {
  if (!value) return null;
  return <p className={value === "agree" ? "rpt-agree" : "rpt-disagree"}>{value === "agree" ? "Same answer as the app" : "Different from the app"}</p>;
}

function FootprintBlock({ f }: { f: ReportFootprint }) {
  return (
    <section className="rpt-answer" data-testid="report-footprint" data-status={f.status} aria-label="Footprint">
      <h4 className="rpt-h4">Footprint</h4>
      <Incomplete status={f.status} what="Footprint" />
      {f.student && (
        <div className="rpt-pair">
          <div>
            <p className="eyebrow">Student's call</p>
            <p className="rpt-call">{callLabel(f.student.call)}</p>
            <p className="rpt-quote">{f.student.justification}</p>
          </div>
          <div>
            <p className="eyebrow">App's call</p>
            {f.app ? (
              <>
                <p className="rpt-call" data-testid="report-app-call">{callLabel(f.app.call)}</p>
                {f.app.call === "inconclusive" && f.app.tentativeCall !== "inconclusive" && (
                  <p className="text-sm">Tentatively: {callLabel(f.app.tentativeCall)}</p>
                )}
                {f.app.signature && (
                  <p className="text-sm">
                    Signature <code className="font-mono">{f.app.signature}</code>
                  </p>
                )}
                {f.app.reasons.length > 0 && (
                  <>
                    <p className="rpt-sub">Why not a confident call</p>
                    <ul className="rpt-list">{f.app.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
                  </>
                )}
                {f.app.notes.length > 0 && (
                  <>
                    <p className="rpt-sub">Things to double-check</p>
                    <ul className="rpt-list">{f.app.notes.map((r, i) => <li key={i}>{r}</li>)}</ul>
                  </>
                )}
              </>
            ) : (
              <p className="text-sm text-muted-foreground italic">Not shown yet.</p>
            )}
          </div>
        </div>
      )}
      <Agreement value={footprintAgreement(f)} />
      {f.reconciliation && (
        <div>
          <p className="rpt-sub">Reconciliation</p>
          <p className="rpt-quote">{f.reconciliation}</p>
        </div>
      )}
      {f.finalCall && (
        <p className="rpt-final">
          Final call: <strong>{callLabel(f.finalCall)}</strong>
        </p>
      )}
    </section>
  );
}

function LocationBlock({ l }: { l: ReportLocation }) {
  return (
    <section className="rpt-answer" data-testid="report-location" data-status={l.status} aria-label="Genome location">
      <Incomplete status={l.status} what="Genome location" />
      {l.student && (
        <div className="rpt-pair">
          <div>
            <p className="eyebrow">Student's answer</p>
            <p className="rpt-call text-base">{placeLabel(l.student)}</p>
            <p className="rpt-quote">{l.student.justification}</p>
          </div>
          <div>
            <p className="eyebrow">App's answer</p>
            {l.app ? (
              <>
                <p className="rpt-call text-base" data-testid="report-app-location">{placeLabel(l.app)}</p>
                {l.app.explanation && <p className="text-sm">{l.app.explanation}</p>}
              </>
            ) : (
              <p className="text-sm text-muted-foreground italic">Not shown yet.</p>
            )}
          </div>
        </div>
      )}
      <Agreement value={locationAgreement(l)} />
      {l.reconciliation && (
        <div>
          <p className="rpt-sub">Reconciliation</p>
          <p className="rpt-quote">{l.reconciliation}</p>
        </div>
      )}
      {l.final && (
        <p className="rpt-final">
          Final answer: <strong>{placeLabel(l.final)}</strong>
        </p>
      )}
    </section>
  );
}

function ReadBlock({ r, i, n, mode, snapshotTrim }: { r: ReportRead; i: number; n: number; mode: ReportViewProps["mode"]; snapshotTrim?: string }) {
  return (
    <article className="rpt-read" data-testid="report-read" aria-label={`Read ${i + 1}: ${r.fileName}`}>
      <h3 className="rpt-h3">
        <span className="rpt-readno">Read {i + 1}{n > 1 ? ` of ${n}` : ""}</span> {r.fileName}
        {r.example && <span className="rpt-flag ml-2 align-middle">Example trace</span>}
      </h3>
      <dl className="rpt-fields">
        <Field label="SHA-256" mono>{r.sha256}</Field>
        <Field label="Sample name">{r.sampleName || "—"}</Field>
        <Field label="Orientation used">
          {r.orientation ?? "—"} ({r.orientationChosenBy === "student" ? "chosen by the student" : "chosen by the app"})
        </Field>
        <Field label="Trim">
          {r.trim.keptBases > 0 ? `bases ${fmt(r.trim.firstBase)}–${fmt(r.trim.lastBase)} kept (${fmt(r.trim.keptBases)} of ${fmt(r.bases)})` : "no bases kept"}
        </Field>
        <Field label="Settings">
          {r.nonDefaultSettings.length === 0
            ? "defaults"
            : r.nonDefaultSettings.map((s) => `${s.setting} = ${s.value} (default ${s.default})`).join("; ")}
        </Field>
        <Field label="Troubleshooting">
          {r.troubleshooting.length === 0 ? (
            "none used"
          ) : (
            <ol className="rpt-list list-decimal" data-testid="report-tool-log">
              {r.troubleshooting.map((t) => (
                <li key={t.n}>
                  {t.tool}: {t.detail}
                </li>
              ))}
            </ol>
          )}
        </Field>
      </dl>
      <figure className="rpt-figure">
        <figcaption className="eyebrow">Chromatogram at the junction</figcaption>
        {r.chromatogramPng ? (
          <img src={r.chromatogramPng} alt={`Chromatogram of ${r.sampleName || r.fileName} around the mPing site (highlighted in yellow)`} className="rpt-chrom" data-testid="report-chromatogram" data-trim={snapshotTrim} />
        ) : (
          <p className="text-sm text-muted-foreground italic">
            {mode === "live"
              ? "Not included: the .ab1 file for this read is not open (or the read does not reach the site). Reopen it in step 2 and come back to add it."
              : "Not included in this report."}
          </p>
        )}
      </figure>
      <figure className="rpt-figure">
        <figcaption className="eyebrow">Alignment excerpt (TSD ± 30 bases)</figcaption>
        {r.alignmentExcerpt ? (
          <pre className="rpt-pre" data-testid="report-alignment" tabIndex={0}>{r.alignmentExcerpt}</pre>
        ) : (
          <p className="text-sm text-muted-foreground italic">No alignment could be made for this read.</p>
        )}
      </figure>
      <FootprintBlock f={r.footprint} />
    </article>
  );
}

function QuestionsSection({ q }: { q: ReportQuestions }) {
  const all = q.parts.flatMap((p) => p.items);
  const missing = all.filter((i) => i.kind === "required" && !i.answered);
  return (
    <section className="rpt-section" data-testid="report-questions" aria-labelledby="rpt-questions">
      <h2 id="rpt-questions" className="rpt-h2">
        <span className="rpt-sec">§4</span> Guided questions
      </h2>
      {missing.length > 0 ? (
        <p className="rpt-incomplete" data-testid="report-questions-missing">
          <span className="rpt-flag">Incomplete</span> {missing.length === 1 ? "1 required question was" : `${missing.length} required questions were`} not answered.
        </p>
      ) : (
        <p className="rpt-agree">Every required question shown was answered</p>
      )}
      {q.parts.map((p) => {
        const required = p.items.filter((i) => i.kind === "required");
        let lastTool: string | null = null;
        return (
          <section key={p.part} className="rpt-part" data-testid="report-question-part" data-part={p.part} aria-label={p.title}>
            <h3 className="rpt-h4">
              {p.part === "X" ? "Optional" : `${p.part}. ${p.title}`}
              <span className="ml-2 font-sans text-xs font-normal text-muted-foreground">
                {p.part === "X"
                  ? `${p.items.filter((i) => i.answered).length} of ${p.items.length} answered`
                  : `${required.filter((i) => i.answered).length} of ${required.length} answered`}
              </span>
            </h3>
            {p.items.map((i) => {
              const toolHead = i.tool && i.tool !== lastTool ? i.tool : null;
              lastTool = i.tool;
              return (
                <div key={i.id}>
                  {toolHead && <p className="eyebrow mt-3">Tool: {toolHead}</p>}
                  <div className="rpt-q" data-testid="report-question" data-id={i.id} data-answered={i.answered ? "true" : "false"}>
                    <p className="rpt-q-text">
                      <span className="mr-1.5 font-mono text-[0.7rem] text-muted-foreground">{i.id.split(".")[0]}</span>
                      {i.text}
                    </p>
                    {i.answer && <p className="rpt-quote">{i.answer}</p>}
                    {!i.answered &&
                      (i.kind === "optional" ? (
                        <p className="rpt-q-missing">Skipped (optional).</p>
                      ) : (
                        <p className="rpt-q-missing">
                          <span className="rpt-flag">Not answered</span>
                          {i.answer ? ` (too short to count: at least ${MIN_TEXT_CHARS} letters)` : ""}
                        </p>
                      ))}
                  </div>
                </div>
              );
            })}
          </section>
        );
      })}
    </section>
  );
}

export function ReportView({ report, mode, onBack, onStudentChange, missingChromatograms = 0, snapshotTrims, msaPending = false }: ReportViewProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  }, []);
  const s = report.site;
  const locus = `${s.chrom}:${fmt(s.siteStart)}–${fmt(s.siteEnd)}`;
  // Files opened but never interpreted get a compact list, not full read sections (they stay in the JSON).
  const { interpreted, notInterpreted } = partitionReads(report.reads);
  const anyComplete = interpreted.some((r) => r.footprint.status === "complete");

  return (
    <div className="space-y-5" data-testid="report-view" data-mode={mode}>
      <div className="rpt-toolbar print:hidden" role="group" aria-label="Report actions">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft aria-hidden /> Back to the workflow
        </Button>
        <div className="flex flex-wrap gap-2">
          {mode === "live" && (
            <Button variant="outline" size="sm" disabled={msaPending} title={msaPending ? "Waiting for the multiple alignment" : undefined} onClick={() => downloadJson(report)}>
              <Download aria-hidden /> Download JSON
            </Button>
          )}
          <Button size="sm" onClick={() => window.print()}>
            <Printer aria-hidden /> Print / Save as PDF
          </Button>
        </div>
      </div>

      {mode === "saved" && (
        <Alert className="print:hidden" data-testid="saved-report-banner">
          <AlertTitle>Viewing a saved report</AlertTitle>
          <AlertDescription>
            This is a read-only copy opened from a file. It shows exactly what the file contains; nothing here can be changed.
          </AlertDescription>
        </Alert>
      )}

      {mode === "live" && onStudentChange && (
        <div className="rpt-fields-form print:hidden">
          <div className="space-y-1">
            <Label htmlFor="report-name">Your name</Label>
            <input id="report-name" className="rpt-input" autoComplete="name" maxLength={200} value={report.student.name} onChange={(e) => onStudentChange({ ...report.student, name: e.target.value })} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="report-section">Lab section</Label>
            <input id="report-section" className="rpt-input" maxLength={200} value={report.student.section} onChange={(e) => onStudentChange({ ...report.student, section: e.target.value })} />
          </div>
          <p className="text-xs text-muted-foreground sm:col-span-2">
            Saved only in this browser. Use <strong>Print / Save as PDF</strong> and choose “Save as PDF” as the printer to keep a PDF copy.
            {missingChromatograms > 0 && ` ${missingChromatograms === 1 ? "One read has" : `${missingChromatograms} reads have`} no chromatogram picture: reopen the .ab1 file in step 2 to add it.`}
          </p>
        </div>
      )}

      <article className="rpt-sheet" aria-labelledby="report-title">
        {report.example && (
          <div className="rpt-example" data-testid="report-example" role="note">
            <strong>Example — not your data.</strong> This report was made from the app's example traces.
          </div>
        )}
        <header className="rpt-head">
          <p className="eyebrow">{report.app.name} · Site report</p>
          <h1 id="report-title" ref={heading} tabIndex={-1} className="font-display rpt-title outline-none">
            {s.line} <span className="rpt-dot">·</span> {locus}
          </h1>
          <dl className="rpt-meta">
            <Field label="Student">{report.student.name || <span className="rpt-blank" aria-label="not given" />}</Field>
            <Field label="Section">{report.student.section || <span className="rpt-blank" aria-label="not given" />}</Field>
            <Field label="Generated">{when(report.generatedAt)}</Field>
            <Field label="App version" mono>{report.app.version}</Field>
            <Field label="Data version">
              {report.data.dataVersion} · {report.data.assembly}
            </Field>
          </dl>
        </header>

        <section className="rpt-section" data-testid="report-site" aria-labelledby="rpt-site">
          <h2 id="rpt-site" className="rpt-h2"><span className="rpt-sec">§1</span> Site</h2>
          <dl className="rpt-fields">
            <Field label="Population">{s.population}</Field>
            <Field label="Line (RIL)">{s.line}</Field>
            <Field label="Locus">{locus} (MSU7)</Field>
            <Field label="Parents">{s.parentOther} × {s.parentHeg4}</Field>
            <Field label="Donor parent">{s.donorParents.join(", ")}</Field>
            <Field label="Site type">{describeSiteSource(s.siteType)}</Field>
          </dl>
        </section>

        <section className="rpt-section" aria-labelledby="rpt-reads">
          <h2 id="rpt-reads" className="rpt-h2">
            <span className="rpt-sec">§2</span> Reads and footprint{interpreted.length > 1 ? ` (${interpreted.length} reads)` : ""}
          </h2>
          {interpreted.length === 0 ? (
            <p className="rpt-incomplete" data-testid="report-incomplete">
              <span className="rpt-flag">Incomplete</span> No read was interpreted for this site.
            </p>
          ) : (
            interpreted.map((r, i) => <ReadBlock key={r.sha256} r={r} i={i} n={interpreted.length} mode={mode} snapshotTrim={snapshotTrims?.[r.sha256]} />)
          )}
          {interpreted.length > 0 && !anyComplete && (
            <p className="rpt-incomplete"><span className="rpt-flag">Incomplete</span> No footprint interpretation for this site was finished.</p>
          )}
          {msaPending && (
            <p className="text-sm text-muted-foreground italic print:hidden" data-testid="report-msa-pending" aria-live="polite">
              The multiple alignment of your reads is still being made; it will appear here in a moment.
            </p>
          )}
          {report.msa && (
            <figure className="rpt-figure" data-testid="report-msa-figure">
              <figcaption className="eyebrow">Multiple alignment of all reads (MUSCLE {report.msa.version}, {report.msa.package})</figcaption>
              <pre className="rpt-pre" data-testid="report-msa" tabIndex={0}>{report.msa.excerpt}</pre>
              <p className="text-xs text-muted-foreground">
                Columns around the empty site's TSD; × in the “Differs from empty site” row marks a column where a read differs from the empty site, ^ the TSD. MUSCLE may place a
                gap in a repeat differently from the pairwise excerpt above; both describe the same change. Sequences: {report.msa.sequences.join(", ")}.
              </p>
            </figure>
          )}
        </section>

        {notInterpreted.length > 0 && (
          <section className="rpt-others" data-testid="report-not-interpreted" aria-labelledby="rpt-others">
            <h3 id="rpt-others" className="rpt-h4">Other files opened (not interpreted)</h3>
            <ul className="rpt-list">
              {notInterpreted.map((r) => (
                <li key={r.sha256}>
                  <span className="font-mono text-[0.8em] break-all">{r.fileName}</span> · SHA-256 <span className="font-mono text-[0.8em]">{r.sha256.slice(0, 12)}…</span> · sample {r.sampleName || "—"}
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="rpt-section" aria-labelledby="rpt-location">
          <h2 id="rpt-location" className="rpt-h2"><span className="rpt-sec">§3</span> Genome location</h2>
          <LocationBlock l={report.location} />
        </section>

        {report.questions && <QuestionsSection q={report.questions} />}

        <footer className="rpt-foot">
          Generated by {report.app.name} (version {report.app.version}); automatic calls are aids, not ground truth.
          <span className="rpt-foot-hash">
            Data {report.data.dataVersion}: {Object.entries(report.data.manifestHashes).map(([f, h]) => `${f} ${h.slice(0, 12)}`).join(" · ") || "hashes unavailable"}
          </span>
        </footer>
      </article>
    </div>
  );
}
