// Fetch and validate the public data files. Paths are relative to the Vite base (the site is served under a
// sub-path on GitHub Pages), so never use absolute "/data/..." URLs.
import type { z } from "zod";
import { DemosSchema, IndexSchema, LocusSchema, MpingSchema, type Demo, type IndexEntry, type Locus } from "@/core/schema";

export const publicUrl = (path: string) => `${import.meta.env.BASE_URL}${path}`;

async function fetchJson<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  const res = await fetch(publicUrl(path));
  if (!res.ok) throw new Error(`Could not load ${path} (HTTP ${res.status}).`);
  const parsed = schema.safeParse(await res.json());
  if (!parsed.success) throw new Error(`${path} is not in the expected format.`);
  return parsed.data;
}

export interface AppData {
  entries: IndexEntry[];
  demos: Demo[];
  mping: string;
}

export async function loadAppData(): Promise<AppData> {
  const [index, demos, mping] = await Promise.all([
    fetchJson("data/index.json", IndexSchema),
    fetchJson("demo/demos.json", DemosSchema),
    fetchJson("data/mping.json", MpingSchema),
  ]);
  return { entries: index.entries, demos: demos.demos, mping: mping.sequence };
}

const locusCache = new Map<string, Promise<Locus>>();

export function loadLocus(locusFile: string): Promise<Locus> {
  let p = locusCache.get(locusFile);
  if (!p) {
    p = fetchJson(`data/loci/${locusFile}`, LocusSchema);
    p.catch(() => locusCache.delete(locusFile)); // allow a retry after a network error
    locusCache.set(locusFile, p);
  }
  return p;
}

export async function loadDemoFile(file: string): Promise<ArrayBuffer> {
  const res = await fetch(publicUrl(`demo/${file}`));
  if (!res.ok) throw new Error(`Could not load the example file (HTTP ${res.status}).`);
  return res.arrayBuffer();
}
