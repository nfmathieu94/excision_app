// Promise client for the analysis worker. The worker is created lazily on first use and shared.
import type { AnalysisRequest, AnalysisResult } from "@/core/analysis";
import type { WorkerRequest, WorkerResponse } from "./protocol";

interface Pending {
  resolve: (r: AnalysisResult) => void;
  reject: (e: Error) => void;
}

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, Pending>();

function failAll(message: string) {
  for (const p of pending.values()) p.reject(new Error(message));
  pending.clear();
}

function getWorker(): Worker {
  if (worker) return worker;
  const w = new Worker(new URL("./analysis.worker.ts", import.meta.url), { type: "module" });
  w.onmessage = (ev: MessageEvent<WorkerResponse>) => {
    const msg = ev.data;
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if ("error" in msg) p.reject(new Error(msg.error));
    else p.resolve(msg.result);
  };
  // A crash (e.g. failed module load) or an uncloneable message: reject everything in flight and start fresh next time.
  w.onerror = (ev: ErrorEvent) => {
    ev.preventDefault();
    failAll(`Analysis worker error: ${ev.message || "unknown error"}`);
    w.terminate();
    if (worker === w) worker = null;
  };
  w.onmessageerror = () => failAll("Analysis worker sent an unreadable message.");
  worker = w;
  return w;
}

/** Analyse one read off the main thread. Rejects with a user-facing message on any failure. */
export function analyze(request: AnalysisRequest): Promise<AnalysisResult> {
  const id = nextId++;
  return new Promise<AnalysisResult>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    try {
      getWorker().postMessage({ id, request } satisfies WorkerRequest);
    } catch (e) {
      pending.delete(id);
      reject(e instanceof Error ? e : new Error(String(e)));
    }
  });
}

/** Terminate the worker and reject anything still pending. */
export function dispose(): void {
  failAll("Analysis worker was disposed.");
  worker?.terminate();
  worker = null;
}
