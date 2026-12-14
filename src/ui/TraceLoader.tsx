import type { Demo } from "@/core/schema";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { FileUp, FlaskConical } from "lucide-react";

export interface LoadedTrace {
  fileName: string;
  sha256: string;
  demoId?: string;
  bases: number;
  sampleName: string;
}

interface TraceLoaderProps {
  demos: Demo[];
  loaded: LoadedTrace | null;
  error: string | null;
  busy: boolean;
  onFile: (file: File) => void;
  onDemo: (demo: Demo) => void;
}

const demoNumber = (d: Demo) => d.id.replace("demo-", "");
const demoLine = (d: Demo) => d.entryId.split("|")[1] ?? "";

export function TraceLoader({ demos, loaded, error, busy, onFile, onDemo }: TraceLoaderProps) {
  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
        <label className="file-drop group inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border-2 border-dashed px-4 py-2 text-sm font-medium transition-colors focus-within:outline-2 focus-within:outline-ring hover:border-primary">
          <FileUp aria-hidden className="size-4 text-primary" />
          <span>Open your .ab1 file</span>
          <input
            type="file"
            accept=".ab1"
            aria-label="Open your sequencing file (.ab1)"
            className="sr-only"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onFile(f);
              e.target.value = ""; // picking the same file again still fires onChange
            }}
          />
        </label>
        <p className="text-xs text-muted-foreground">
          Your file is read on this computer only. Nothing is uploaded.
        </p>
      </div>

      <div>
        <p className="eyebrow mb-2 flex items-center gap-1.5">
          <FlaskConical aria-hidden className="size-3.5" /> No file? Try an example
        </p>
        <div className="flex flex-wrap gap-2">
          {demos.map((d) => (
            <Button
              key={d.id}
              variant={loaded?.demoId === d.id ? "default" : "outline"}
              size="sm"
              disabled={busy}
              aria-label={`Try an example: example ${demoNumber(d)} (${d.id}), line ${demoLine(d)}, ${d.direction === "F" ? "forward" : "reverse"} read`}
              onClick={() => onDemo(d)}
            >
              Example {demoNumber(d)}
              <span className="font-normal opacity-70">
                {demoLine(d)} · {d.direction}
              </span>
            </Button>
          ))}
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          Examples pick their own RIL and site. What each one shows is revealed after you submit your interpretation.
        </p>
      </div>

      {loaded && (
        <p className="text-sm" data-testid="loaded-file">
          <span className="font-medium">{loaded.fileName}</span>
          <span className="text-muted-foreground">
            {" "}· sample <span data-testid="sample-name">{loaded.sampleName}</span> · {loaded.bases} bases · SHA-256{" "}
          </span>
          <code className="rounded bg-muted px-1 font-mono text-xs" title={loaded.sha256}>
            {loaded.sha256.slice(0, 12)}…
          </code>
        </p>
      )}
      {error && (
        <Alert variant="destructive">
          <AlertTitle>That file could not be opened</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
