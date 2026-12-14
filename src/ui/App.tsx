import { useRef, useState } from "react";
import { APP_NAME } from "@/core/meta";
import { AbifError, parseAbif, type Trace } from "@/core/abif";
import type { BaseRange } from "@/core/chromatogram";
import { mottTrim } from "@/core/trim";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Chromatogram } from "@/ui/Chromatogram";

// Temporary wiring (Task 12) so the chromatogram can be viewed; replaced by the slice UI in Task 22.
export function App() {
  const [trace, setTrace] = useState<Trace | null>(null);
  const [trim, setTrim] = useState<BaseRange>({ start: 0, end: 0 });
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0); // ignore results from an older file if a newer one was picked meanwhile

  const openFile = async (file: File) => {
    const id = ++request.current;
    try {
      const t = parseAbif(await file.arrayBuffer(), file.name);
      if (id !== request.current) return;
      setTrace(t);
      setTrim(mottTrim(t.quals));
      setError(null);
    } catch (e) {
      if (id !== request.current) return;
      if (!(e instanceof AbifError)) console.error(e);
      setTrace(null);
      setError(e instanceof AbifError ? e.message : `Could not read ${file.name}.`);
    }
  };

  return (
    <main className="mx-auto max-w-6xl space-y-4 p-4">
      <h1 className="text-2xl font-semibold">{APP_NAME}</h1>
      <label className="block text-sm">
        <span className="mb-1 block font-medium">Open a Sanger trace (.ab1)</span>
        <input
          type="file"
          accept=".ab1"
          aria-label="Open a Sanger trace (.ab1)"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void openFile(f);
            e.target.value = ""; // so picking the same file again still fires onChange
          }}
        />
      </label>
      {error && (
        <Alert variant="destructive">
          <AlertTitle>That file could not be opened</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {trace && (
        <section className="space-y-2">
          <p className="text-sm">
            Sample <strong data-testid="sample-name">{trace.sampleName}</strong> · {trace.bases.length} bases
          </p>
          <Chromatogram trace={trace} trim={trim} onTrimChange={setTrim} />
        </section>
      )}
    </main>
  );
}
