import { describe, expect, it, vi } from "vitest";
import type { AioliCli } from "@biowasm/aioli";
import { createMsaRunner, MsaRunError, muscleVersionFrom } from "@/workers/msaRunner";

const STDERR = "\nmuscle 5.2.linux32 [-]  100Mb RAM, 1 cores\nBuilt Nov  8 2023 19:38:01\nInput: 3 seqs\n";

function fakeCli(over: Partial<AioliCli> = {}) {
  const files = new Map<string, string>();
  const cli: AioliCli = {
    mount: vi.fn(async (fs: { name: string; data: string | Blob }[]) => {
      for (const f of fs) files.set(f.name, String(f.data));
      return fs.map((f) => `/shared/data/${f.name}`);
    }),
    exec: vi.fn(async (cmd: string) => {
      const [, , input, , output] = cmd.split(" ");
      files.set(output!.split("/").pop()!, `ALIGNED:${files.get(input!.split("/").pop()!)}`);
      return { stdout: "", stderr: STDERR };
    }),
    cat: vi.fn(async (p: string) => files.get(p.split("/").pop()!) ?? false),
    close: vi.fn(async () => undefined),
    ...over,
  };
  return cli;
}

describe("muscleVersionFrom", () => {
  it("reads MUSCLE's self-reported version from its banner", () => {
    expect(muscleVersionFrom(STDERR)).toBe("5.2.linux32");
    expect(muscleVersionFrom("nothing here")).toBe("unknown");
  });
});

describe("createMsaRunner", () => {
  it("lazily starts the aligner once, runs muscle -align … -output … and returns the aligned FASTA", async () => {
    const cli = fakeCli();
    const create = vi.fn(async () => cli);
    const run = createMsaRunner({ createCli: create, timeoutMs: 1000 });
    expect(create).not.toHaveBeenCalled();
    const r = await run(">a\nAC\n>b\nAG\n");
    expect(r).toEqual({ aligned: "ALIGNED:>a\nAC\n>b\nAG\n", version: "5.2.linux32" });
    expect(vi.mocked(cli.exec).mock.calls[0]![0]).toMatch(/^muscle -align \/shared\/data\/msa-\d+\.fa -output \/shared\/data\/msa-\d+\.afa$/);
    await run(">a\nAC\n>b\nAT\n");
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("caches by input: the same FASTA is aligned only once", async () => {
    const cli = fakeCli();
    const run = createMsaRunner({ createCli: async () => cli, timeoutMs: 1000 });
    const [a, b] = await Promise.all([run(">a\nAC\n"), run(">a\nAC\n")]);
    expect(a).toBe(b);
    await run(">a\nAC\n");
    expect(cli.exec).toHaveBeenCalledTimes(1);
  });

  it("runs one alignment at a time (Aioli has one worker and one file system)", async () => {
    let active = 0, peak = 0;
    const base = fakeCli();
    const cli = fakeCli({
      exec: vi.fn(async (cmd: string) => {
        active++;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 5));
        active--;
        return base.exec(cmd);
      }),
      mount: base.mount,
      cat: base.cat,
    });
    const run = createMsaRunner({ createCli: async () => cli, timeoutMs: 1000 });
    await Promise.all([run(">a\nA\n"), run(">b\nC\n"), run(">c\nG\n")]);
    expect(peak).toBe(1);
  });

  it("times out with a friendly message, drops the stuck aligner and does not cache the failure", async () => {
    const stuck = fakeCli({ exec: vi.fn(() => new Promise<never>(() => {})) });
    const good = fakeCli();
    const create = vi.fn().mockResolvedValueOnce(stuck).mockResolvedValueOnce(good);
    const run = createMsaRunner({ createCli: create, timeoutMs: 20 });
    await expect(run(">a\nAC\n")).rejects.toThrow(MsaRunError);
    await expect(run(">a\nAC\n")).resolves.toMatchObject({ version: "5.2.linux32" });
    expect(stuck.close).toHaveBeenCalled();
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("turns a missing output file into an error that quotes MUSCLE's last message", async () => {
    const cli = fakeCli({ exec: vi.fn(async () => ({ stdout: "", stderr: "ERROR: bad input\n" })) });
    const run = createMsaRunner({ createCli: async () => cli, timeoutMs: 1000 });
    await expect(run(">a\nAC\n")).rejects.toThrow(/bad input/);
  });

  it("reports a loader failure in plain words", async () => {
    const run = createMsaRunner({ createCli: async () => Promise.reject(new Error("NetworkError: importScripts failed")), timeoutMs: 1000 });
    await expect(run(">a\nAC\n")).rejects.toThrow(/could not be loaded/);
  });
});

describe("stale and queued runs", () => {
  /** A CLI whose exec waits until released, so jobs pile up in the queue. */
  function gatedCli() {
    const base = fakeCli();
    const gates: (() => void)[] = [];
    const cli = fakeCli({
      mount: base.mount,
      cat: base.cat,
      exec: vi.fn(async (cmd: string) => {
        await new Promise<void>((r) => gates.push(r));
        return base.exec(cmd);
      }),
    });
    const release = async () => {
      while (!gates.length) await new Promise((r) => setTimeout(r, 1));
      gates.shift()!();
    };
    return { cli, release };
  }

  it("skips a queued job whose caller is gone (aborted signal) and does not cache it", async () => {
    const { cli, release } = gatedCli();
    const run = createMsaRunner({ createCli: async () => cli, timeoutMs: 1000 });
    const first = run(">a\nA\n");
    const ctrl = new AbortController();
    const stale = run(">b\nC\n", { signal: ctrl.signal });
    ctrl.abort();
    await release();
    await expect(first).resolves.toBeTruthy();
    await expect(stale).rejects.toMatchObject({ name: "AbortError" });
    expect(cli.exec).toHaveBeenCalledTimes(1);
    const again = run(">b\nC\n");
    await release();
    await expect(again).resolves.toBeTruthy();
  });

  it("keeps only the latest pending job per key", async () => {
    const { cli, release } = gatedCli();
    const run = createMsaRunner({ createCli: async () => cli, timeoutMs: 1000 });
    const running = run(">a\nA\n", { key: "panel" });
    const older = run(">b\nC\n", { key: "panel" });
    const other = run(">x\nT\n", { key: "other-panel" });
    const newest = run(">c\nG\n", { key: "panel" });
    await expect(older).rejects.toMatchObject({ name: "AbortError" });
    for (let i = 0; i < 3; i++) await release();
    await expect(Promise.all([running, other, newest])).resolves.toHaveLength(3);
    expect(cli.exec).toHaveBeenCalledTimes(3);
  });

  it("starts the run timeout only after the aligner has loaded (loading has its own, longer limit)", async () => {
    let ready!: (c: AioliCli) => void;
    const cli = fakeCli();
    const run = createMsaRunner({ createCli: () => new Promise<AioliCli>((r) => (ready = r)), timeoutMs: 20, loadTimeoutMs: 1000 });
    const p = run(">a\nAC\n");
    await new Promise((r) => setTimeout(r, 60)); // longer than the run timeout, shorter than the load timeout
    ready(cli);
    await expect(p).resolves.toMatchObject({ version: "5.2.linux32" });
  });

  it("gives up loading after the load timeout", async () => {
    const run = createMsaRunner({ createCli: () => new Promise<AioliCli>(() => {}), timeoutMs: 1000, loadTimeoutMs: 20 });
    await expect(run(">a\nAC\n")).rejects.toThrow(/could not be loaded/);
  });
});
