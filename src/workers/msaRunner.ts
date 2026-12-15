// Runs MUSCLE through an Aioli instance (created lazily by `createCli`): one alignment at a time, cached by input,
// with a load timeout and a separate run timeout. No Aioli import here, so the logic is unit-tested with a fake;
// msaClient.ts wires the real one.
//
// Queue: jobs run in order. A job that has not started is skipped when its caller is gone (`signal` aborted or
// `isCurrent()` false), and a newer job with the same `key` (one panel) replaces an older pending one, so a panel
// never waits behind its own stale inputs. Skipped jobs reject with a MsaCancelledError (name "AbortError").
//
// Verified in Chromium with the self-hosted Biowasm muscle/5.1.0 build (2026-12-14):
// - `muscle -align in.fa -output out.afa` writes aligned FASTA; rows come back in guide-tree order, not input order;
// - the module's main() runs only once unless the tool is created with `reinit: true`;
// - the binary reports itself as "muscle 5.2.linux32" on stderr.
import type { AioliCli } from "@biowasm/aioli";

export class MsaRunError extends Error {}
export class MsaCancelledError extends MsaRunError {
  override name = "AbortError";
}

export interface MsaRunResult {
  aligned: string;
  /** MUSCLE's self-reported version ("unknown" if not found). */
  version: string;
}

export interface MsaRunnerOptions {
  createCli: () => Promise<AioliCli>;
  /** Limit for one alignment, counted from when the aligner is ready. */
  timeoutMs: number;
  /** Limit for loading the aligner (WASM download + start); default 60 s. */
  loadTimeoutMs?: number;
  /** Most cached results kept (oldest dropped first). */
  maxCache?: number;
}

export interface MsaRunOptions {
  /** Jobs with the same key replace each other while waiting (one key per panel). */
  key?: string;
  signal?: AbortSignal;
  /** Checked when the job reaches the front of the queue; false = skip it. */
  isCurrent?: () => boolean;
}

export function muscleVersionFrom(text: string): string {
  return /muscle\s+(\d[^\s]*)/i.exec(text)?.[1] ?? "unknown";
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

interface Job {
  fasta: string;
  opts: MsaRunOptions;
  resolve: (r: MsaRunResult) => void;
  reject: (e: Error) => void;
}

/** Reject after `ms` unless `p` settles first; `onTimeout` runs before the rejection. */
function limit<T>(p: Promise<T>, ms: number, error: () => Error, onTimeout: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const t = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      onTimeout();
      reject(error());
    }, ms);
  });
  return Promise.race([p, t]).finally(() => clearTimeout(timer));
}

export function createMsaRunner(opts: MsaRunnerOptions): (fasta: string, run?: MsaRunOptions) => Promise<MsaRunResult> {
  const { createCli, timeoutMs, loadTimeoutMs = 60_000, maxCache = 20 } = opts;
  let cli: Promise<AioliCli> | null = null;
  let n = 0;
  let busy = false;
  const queue: Job[] = [];
  const cache = new Map<string, Promise<MsaRunResult>>();

  const dropCli = () => {
    const stuck = cli;
    cli = null;
    void stuck?.then((c) => c.close()).catch(() => undefined);
  };

  const getCli = (): Promise<AioliCli> => {
    if (!cli) {
      const loadError = (why: string) => new MsaRunError(`The alignment program could not be loaded (${why}). Check your connection and reload the page.`);
      const p: Promise<AioliCli> = limit(
        createCli(),
        loadTimeoutMs,
        () => loadError(`it took longer than ${Math.round(loadTimeoutMs / 1000)} s`),
        () => undefined,
      ).catch((e) => {
        if (cli === p) cli = null;
        throw e instanceof MsaRunError ? e : loadError(message(e));
      });
      cli = p;
    }
    return cli;
  };

  const once = async (fasta: string): Promise<MsaRunResult> => {
    const c = await getCli();
    const run = async () => {
      const id = ++n;
      const [input] = await c.mount([{ name: `msa-${id}.fa`, data: fasta }]);
      const output = `${input!.replace(/\/[^/]*$/, "")}/msa-${id}.afa`;
      const res = await c.exec(`muscle -align ${input} -output ${output}`);
      const log = typeof res === "string" ? res : `${res.stdout}\n${res.stderr}`;
      const aligned = await c.cat(output);
      if (!aligned) {
        const last = log.trim().split("\n").filter(Boolean).at(-1) ?? "no message";
        throw new MsaRunError(`The multiple alignment did not finish (MUSCLE said: ${last}).`);
      }
      return { aligned, version: muscleVersionFrom(log) };
    };
    // The run timeout starts only once the aligner is loaded; a stuck aligner is dropped so the next run starts afresh.
    return limit(
      run(),
      timeoutMs,
      () => new MsaRunError(`The multiple alignment took longer than ${Math.round(timeoutMs / 1000)} s and was stopped. Try again, or continue with the pairwise view.`),
      dropCli,
    );
  };

  const gone = (j: Job) => j.opts.signal?.aborted === true || (j.opts.isCurrent ? !j.opts.isCurrent() : false);
  const cancel = (j: Job) => {
    const i = queue.indexOf(j);
    if (i >= 0) queue.splice(i, 1);
    j.reject(new MsaCancelledError("The multiple alignment was skipped because its input changed."));
  };

  const pump = () => {
    if (busy) return;
    const job = queue.shift();
    if (!job) return;
    if (gone(job)) {
      cancel(job);
      pump();
      return;
    }
    busy = true;
    once(job.fasta)
      .then(job.resolve, job.reject)
      .finally(() => {
        busy = false;
        pump();
      });
  };

  return (fasta: string, run: MsaRunOptions = {}) => {
    const hit = cache.get(fasta);
    if (hit) return hit;
    const p = new Promise<MsaRunResult>((resolve, reject) => {
      const job: Job = { fasta, opts: run, resolve, reject };
      if (run.key !== undefined) for (const old of queue.filter((q) => q.opts.key === run.key)) cancel(old);
      run.signal?.addEventListener("abort", () => queue.includes(job) && cancel(job), { once: true });
      queue.push(job);
    });
    cache.set(fasta, p);
    if (cache.size > maxCache) cache.delete(cache.keys().next().value!);
    p.catch(() => {
      if (cache.get(fasta) === p) cache.delete(fasta);
    });
    pump();
    return p;
  };
}
