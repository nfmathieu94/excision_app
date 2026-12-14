/// <reference lib="webworker" />
// Thin shell: forwards each request to the pure analyzeRead (a CallResult) and always answers; only an unexpected
// exception becomes an error message.
import { analyzeRead } from "@/core/analysis";
import type { WorkerRequest, WorkerResponse } from "./protocol";

const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const id = ev.data?.id ?? -1;
  let response: WorkerResponse;
  try {
    response = { id, result: analyzeRead(ev.data.request) };
  } catch (e) {
    response = { id, error: `Analysis failed: ${e instanceof Error ? e.message : String(e)}` };
  }
  scope.postMessage(response);
};
