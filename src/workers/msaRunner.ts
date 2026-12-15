// Runs MUSCLE through an Aioli instance (created lazily by `createCli`): one alignment at a time, cached by input,
// with a timeout. No Aioli import here, so the logic is unit-tested with a fake; msaClient.ts wires the real one.
//
// Verified in Chromium with the self-hosted Biowasm muscle/5.1.0 build (2026-12-14):
// - `muscle -align in.fa -output out.afa` writes aligned FASTA; rows come back in guide-tree order, not input order;
// - the module's main() runs only once unless the tool is created with `reinit: true`;
// - the binary reports itself as "muscle 5.2.linux32" on stderr.
import type { AioliCli } from "@biowasm/aioli";

export class MsaRunError extends Error {}

export interface MsaRunResult {
  aligned: string;
  /** MUSCLE's self-reported version ("unknown" if not found). */
  version: string;
}

export interface MsaRunnerOptions {
  createCli: () => Promise<AioliCli>;
  timeoutMs: number;
  /** Most cached results kept (oldest dropped first). */
  maxCache?: number;
}

export function muscleVersionFrom(text: string): string {
  return /muscle\s+(\d[^\s]*)/i.exec(text)?.[1] ?? "unknown";
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function createMsaRunner(opts: MsaRunnerOptions): (fasta: string) => Promise<MsaRunResult> {
  const { createCli, timeoutMs, maxCache = 20 } = opts;
  let cli: Promise<AioliCli> | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  let n = 0;
  const cache = new Map<string, Promise<MsaRunResult>>();

  const getCli = () => {
    if (!cli) {
      const p = createCli().catch((e) => {
        if (cli === p) cli = null;
        throw new MsaRunError(`The alignment program could not be loaded (${message(e)}). Check your connection and reload the page.`);
      });
      cli = p;
    }
    return cli;
  };

  const once = async (fasta: string): Promise<MsaRunResult> => {
    const c = await getCli();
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

  const withTimeout = (fasta: string): Promise<MsaRunResult> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        // The aligner may be stuck: drop it so the next run starts a fresh one.
        const stuck = cli;
        cli = null;
        void stuck?.then((c) => c.close()).catch(() => undefined);
        reject(new MsaRunError(`The multiple alignment took longer than ${Math.round(timeoutMs / 1000)} s and was stopped. Try again, or continue with the pairwise view.`));
      }, timeoutMs);
    });
    return Promise.race([once(fasta), timeout]).finally(() => clearTimeout(timer));
  };

  return (fasta: string) => {
    const hit = cache.get(fasta);
    if (hit) return hit;
    const p = queue.then(() => withTimeout(fasta));
    queue = p.catch(() => undefined);
    cache.set(fasta, p);
    if (cache.size > maxCache) cache.delete(cache.keys().next().value!);
    p.catch(() => cache.delete(fasta));
    return p;
  };
}
