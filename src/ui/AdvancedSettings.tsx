import { DEFAULT_SETTINGS, type AnalysisSettings } from "@/core/settings";
import type { Scoring } from "@/core/align";
import { Button } from "@/components/ui/button";

type NumKey = Exclude<keyof AnalysisSettings, "scoring">;

const FIELDS: { key: NumKey; label: string; help: string; step: number }[] = [
  { key: "trimCutoff", label: "Trim cutoff (error probability)", help: "Higher keeps more of the noisy ends. Changing it re-trims the read.", step: 0.01 },
  { key: "minReadLength", label: "Shortest usable read (bases)", help: "Fewer good bases than this after trimming → inconclusive.", step: 1 },
  { key: "eventFlank", label: "Footprint search window (bases each side of the TSD)", help: "Changes are collected this far from the site.", step: 1 },
  { key: "qualityFlank", label: "Quality check window (bases each side of the TSD)", help: "Bases this close to the site must be clean.", step: 1 },
  { key: "minAnchor", label: "Read must reach past the site (bases)", help: "How far the read must match beyond both sides of the site.", step: 1 },
  { key: "minJunctionQ", label: "Lowest quality score near the site", help: "20 ≈ 1 error in 100 bases.", step: 1 },
  { key: "minFarEventQ", label: "Lowest quality score for changes far from the site", help: "Changes far from the site need stronger evidence.", step: 1 },
  { key: "minHomopolymerRun", label: "Run length treated as slippery", help: "Gaps inside runs this long (e.g. AAAAAA) may be sequencing slips.", step: 1 },
  { key: "maxSecondaryRatio", label: "Largest allowed second peak (fraction of main peak)", help: "0.3 = a second peak 30% as tall as the main one.", step: 0.05 },
  { key: "maxMixedPositions", label: "Mixed-peak positions allowed", help: "This many bases with tall second peaks near the site → inconclusive.", step: 1 },
  { key: "minFlankIdentity", label: "Required match away from the site (fraction)", help: "0.95 = 95% of bases must match.", step: 0.01 },
  { key: "minAlleleScoreMargin", label: "Required preference for one expected sequence (points)", help: "How much better the best match must be than the other kind.", step: 1 },
];

const SCORING: { key: keyof Scoring; label: string }[] = [
  { key: "match", label: "Match score" },
  { key: "mismatch", label: "Mismatch score" },
  { key: "gapOpen", label: "Gap opening penalty" },
  { key: "gapExtend", label: "Gap extension penalty" },
];

function NumberField(props: { id: string; label: string; help?: string; value: number; step: number; onChange: (v: number) => void }) {
  return (
    <div className="space-y-1">
      <label htmlFor={props.id} className="block text-xs font-medium">
        {props.label}
      </label>
      <input
        id={props.id}
        type="number"
        inputMode="decimal"
        step={props.step}
        defaultValue={props.value}
        key={props.value /* re-mount when reset from outside */}
        onBlur={(e) => {
          const v = Number(e.target.value);
          if (e.target.value !== "" && Number.isFinite(v) && v !== props.value) props.onChange(v);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        }}
        className="h-9 w-full rounded-lg border border-input bg-background px-2.5 font-mono text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      />
      {props.help && <p className="text-[0.7rem] leading-snug text-muted-foreground">{props.help}</p>}
    </div>
  );
}

export function AdvancedSettings(props: { settings: AnalysisSettings; onChange: (s: AnalysisSettings, what: string) => void; error: string | null }) {
  const { settings } = props;
  const isDefault = JSON.stringify(settings) === JSON.stringify(DEFAULT_SETTINGS);
  return (
    <details className="advanced group rounded-xl border p-3 sm:p-4">
      <summary className="cursor-pointer text-sm font-medium select-none">
        Advanced settings <span className="font-normal text-muted-foreground">(for instructors; changing them re-runs the analysis)</span>
      </summary>
      <div className="mt-4 space-y-4">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {FIELDS.map((f) => (
            <NumberField
              key={f.key}
              id={`setting-${f.key}`}
              label={f.label}
              help={f.help}
              step={f.step}
              value={settings[f.key]}
              onChange={(v) => props.onChange({ ...settings, [f.key]: v }, `${f.label} → ${v}`)}
            />
          ))}
        </div>
        <fieldset className="grid gap-4 sm:grid-cols-4">
          <legend className="mb-2 text-xs font-semibold">Alignment scoring</legend>
          {SCORING.map((f) => (
            <NumberField
              key={f.key}
              id={`setting-scoring-${f.key}`}
              label={f.label}
              step={1}
              value={settings.scoring[f.key]}
              onChange={(v) => props.onChange({ ...settings, scoring: { ...settings.scoring, [f.key]: v } }, `${f.label} → ${v}`)}
            />
          ))}
        </fieldset>
        {props.error && <p className="text-sm text-destructive">{props.error}</p>}
        <Button variant="outline" size="sm" disabled={isDefault} onClick={() => props.onChange(DEFAULT_SETTINGS, "reset to defaults")}>
          Reset to defaults
        </Button>
      </div>
    </details>
  );
}
