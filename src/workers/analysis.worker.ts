/// <reference lib="webworker" />
// Thin shell: forwards each request to the pure analyzeRead and always answers (errors included).
import { analyzeRead } from "@/core/analysis";
import type { WorkerRequest, WorkerResponse } from "./protocol";

const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const id = ev.data?.id ?? -1;
  let response: WorkerResponse;
  try {
    const outcome = analyzeRead(ev.data.request);
    response = "error" in outcome ? { id, error: outcome.error } : { id, result: outcome };
  } catch (e) {
    response = { id, error: `Analysis failed: ${e instanceof Error ? e.message : String(e)}` };
  }
  scope.postMessage(response);
};
