// MUSCLE via Aioli, loaded only when the multiple-alignment panel imports this module (dynamic import → its own
// chunk). Aioli runs MUSCLE in its own Web Worker. Every Biowasm file comes from this site's public/wasm/biowasm/
// (see scripts/fetch_biowasm.sh); the app never contacts biowasm.com. urlCDN must be absolute: the worker is
// created from a blob: URL and loads the tool with importScripts.
import Aioli from "@biowasm/aioli";
import { createMsaRunner, type MsaRunOptions, type MsaRunResult } from "./msaRunner";

export { MsaCancelledError, MsaRunError, type MsaRunOptions, type MsaRunResult } from "./msaRunner";

/** The Biowasm package the app serves. */
export const MUSCLE_PACKAGE = "muscle/5.1.0";
/** One alignment, counted from when MUSCLE is loaded. */
export const MSA_TIMEOUT_MS = 30_000;
/** Downloading and starting the WASM (first use only). */
export const MSA_LOAD_TIMEOUT_MS = 60_000;

export const biowasmUrl = () => new URL(`${import.meta.env.BASE_URL}wasm/biowasm`, location.href).href;

const run = createMsaRunner({
  timeoutMs: MSA_TIMEOUT_MS,
  loadTimeoutMs: MSA_LOAD_TIMEOUT_MS,
  createCli: () =>
    new Aioli(["base/1.0.0", { tool: "muscle", version: "5.1.0", reinit: true }], {
      urlCDN: biowasmUrl(),
      printInterleaved: false,
      env: "prd", // explicit: "stg" would replace urlCDN with Biowasm's staging CDN
    }),
});

/** Align `fasta` with MUSCLE; resolves to the aligned FASTA (rows in MUSCLE's order) and MUSCLE's version. */
export const runMuscle = (fasta: string, opts?: MsaRunOptions): Promise<MsaRunResult> => run(fasta, opts);
