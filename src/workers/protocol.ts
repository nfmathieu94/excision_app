// Messages between the main thread (client.ts) and the analysis worker. Typed arrays in Trace are structured-cloned.
import type { AnalysisRequest, AnalysisResult } from "@/core/analysis";

export interface WorkerRequest {
  id: number;
  request: AnalysisRequest;
}

export type WorkerResponse = { id: number; result: AnalysisResult } | { id: number; error: string };
