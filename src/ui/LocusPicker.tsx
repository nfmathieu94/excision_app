import { useMemo } from "react";
import type { IndexEntry, Locus } from "@/core/schema";
import { describeGeneContext, describeSiteSource } from "@/core/presentation";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Term } from "./Term";

export interface Selection {
  population?: string;
  line?: string;
  entryId?: string;
}

interface LocusPickerProps {
  entries: IndexEntry[];
  selection: Selection;
  onChange: (s: Selection) => void;
  entry: IndexEntry | null;
  locus: Locus | null;
  locusError: string | null;
}

const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
const uniq = (xs: string[]) => [...new Set(xs)].sort(natural);

function Picker(props: { id: string; label: string; placeholder: string; value?: string; options: { value: string; label: string }[]; onChange: (v: string) => void; disabled?: boolean }) {
  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={props.id}>{props.label}</Label>
      <Select value={props.value ?? ""} onValueChange={props.onChange} disabled={props.disabled}>
        <SelectTrigger id={props.id} className="h-10 w-full bg-background/70">
          <SelectValue placeholder={props.placeholder} />
        </SelectTrigger>
        <SelectContent position="popper" className="max-h-80">
          {props.options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

export function LocusPicker({ entries, selection, onChange, entry, locus, locusError }: LocusPickerProps) {
  const populations = useMemo(() => uniq(entries.map((e) => e.population)), [entries]);
  const lines = useMemo(
    () => uniq(entries.filter((e) => e.population === selection.population).map((e) => e.line)),
    [entries, selection.population],
  );
  const sites = useMemo(
    () =>
      entries
        .filter((e) => e.population === selection.population && e.line === selection.line)
        .sort((a, b) => natural(a.locusId, b.locusId)),
    [entries, selection.population, selection.line],
  );

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,0.7fr)_minmax(0,0.9fr)_minmax(0,1.6fr)]">
        <Picker
          id="pick-population"
          label="Population"
          placeholder="Choose a population"
          value={selection.population}
          options={populations.map((p) => ({ value: p, label: p }))}
          onChange={(population) => onChange({ population })}
        />
        <Picker
          id="pick-line"
          label="RIL (line)"
          placeholder={selection.population ? "Choose a line" : "Pick a population first"}
          value={selection.line}
          disabled={!selection.population}
          options={lines.map((l) => ({ value: l, label: l }))}
          onChange={(line) => onChange({ population: selection.population, line })}
        />
        <Picker
          id="pick-site"
          label="mPing site"
          placeholder={selection.line ? "Choose a site" : "Pick a line first"}
          value={selection.entryId}
          disabled={!selection.line}
          options={sites.map((e) => ({ value: e.entryId, label: e.label }))}
          onChange={(entryId) => onChange({ ...selection, entryId })}
        />
      </div>

      {entry && (
        <dl data-testid="site-summary" className="site-summary grid gap-x-6 gap-y-3 rounded-xl border border-dashed p-4 text-sm sm:grid-cols-2">
          <div>
            <dt className="eyebrow">Site</dt>
            <dd className="font-mono text-[0.95em]">{entry.locusId}</dd>
          </div>
          <div>
            <dt className="eyebrow">Parents of {entry.line}</dt>
            <dd>
              {entry.parentHeg4} × {entry.parentOther}
            </dd>
          </div>
          <div>
            <dt className="eyebrow">mPing came from</dt>
            <dd>
              {entry.donorParents.join(" and ")}{" "}
              <span className="text-muted-foreground">
                (the parent that carried this insertion{entry.donorParents.length > 1 ? "; both did, so the app uses " + entry.parentHeg4 + "'s sequence" : ""})
              </span>
            </dd>
          </div>
          <div>
            <dt className="eyebrow">Where in the genome</dt>
            <dd>{describeGeneContext(entry.siteFeatureClass, entry.siteGenes)}</dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="eyebrow">Site type</dt>
            <dd>
              {describeSiteSource(entry.siteSource)} The empty site keeps one copy of the <Term k="tsd">TSD</Term>.
            </dd>
          </div>
        </dl>
      )}
      {locus?.geometry === "unsupported" && (
        <Alert>
          <AlertDescription>
            This site needs instructor review: the app cannot call it automatically
            {locus.unsupportedReason ? ` (${locus.unsupportedReason})` : ""}. You can still look at the read.
          </AlertDescription>
        </Alert>
      )}
      {locusError && (
        <Alert variant="destructive">
          <AlertDescription>{locusError}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
