import { useId } from "react";
import type { CallType } from "@/core/classify";
import { CALL_INFO, CALL_TYPES } from "@/core/presentation";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Label } from "@/components/ui/label";

/** The six call types as a radio group, each with its one-line definition. */
export function CallChoice(props: {
  value: CallType | undefined;
  onChange: (c: CallType) => void;
  disabled?: boolean;
  ariaLabel: string;
  /** Restrict to these calls (default all six). */
  options?: readonly CallType[];
}) {
  const base = useId();
  const options = props.options ?? CALL_TYPES;
  return (
    <RadioGroup
      aria-label={props.ariaLabel}
      value={props.value ?? ""}
      onValueChange={(v) => props.onChange(v as CallType)}
      disabled={props.disabled}
      className="grid gap-2 sm:grid-cols-2"
    >
      {options.map((c) => {
        const id = `${base}-${c}`;
        return (
          <div
            key={c}
            className="call-option flex items-start gap-3 rounded-xl border p-3 transition-colors has-data-checked:border-primary has-data-checked:bg-primary/5"
          >
            <RadioGroupItem id={id} value={c} aria-describedby={`${id}-def`} className="mt-0.5" />
            <div className="min-w-0">
              <Label htmlFor={id} className="cursor-pointer font-semibold">
                {CALL_INFO[c].label}
              </Label>
              <p id={`${id}-def`} className="mt-0.5 text-xs text-muted-foreground">
                {CALL_INFO[c].definition}
              </p>
            </div>
          </div>
        );
      })}
    </RadioGroup>
  );
}
