// Fetch and validate the public data files. Paths are relative to the Vite base (the site is served under a
// sub-path on GitHub Pages), so never use absolute "/data/..." URLs.
import type { z } from "zod";
import { DemosSchema, IndexSchema, LocusSchema, ManifestSchema, MpingSchema, RegionSchema, type Demo, type IndexEntry, type Locus, type Region } from "@/core/schema";

export const publicUrl = (path: string) => `${import.meta.env.BASE_URL}${path}`;

async function fetchJson<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  const res = await fetch(publicUrl(path));
  if (!res.ok) throw new Error(`Could not load ${path} (HTTP ${res.status}).`);
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    // A missing file can come back as the HTML page (single-page-app fallback).
    throw new Error(`${path} is missing or not in the expected format.`);
  }
  const parsed = schema.safeParse(json);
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

const regionCache = new Map<string, Promise<Region>>();

/** Gene models around a site for the genome browser (public/data/regions/<same name as the locus file>). */
export function loadRegion(locusFile: string): Promise<Region> {
  let p = regionCache.get(locusFile);
  if (!p) {
    p = fetchJson(`data/regions/${locusFile}`, RegionSchema);
    p.catch(() => regionCache.delete(locusFile));
    regionCache.set(locusFile, p);
  }
  return p;
}

export async function loadDemoFile(file: string): Promise<ArrayBuffer> {
  const res = await fetch(publicUrl(`demo/${file}`));
  if (!res.ok) throw new Error(`Could not load the example file (HTTP ${res.status}).`);
  return res.arrayBuffer();
}

export type Manifest = z.infer<typeof ManifestSchema>;

/** Data version and input hashes for reports (public/data/manifest.json). */
export function loadManifest(): Promise<Manifest> {
  return fetchJson("data/manifest.json", ManifestSchema);
}
