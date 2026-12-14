/**
 * ABIF (AB1) reader. Spec: Applied Biosystems "ABIF File Format" — big-endian.
 * Header: "ABIF" (4 bytes) + version (uint16) + root directory entry (28 bytes, at byte 6).
 * Directory entry: name(4) number(u32) elementType(u16) elementSize(u16) numElements(u32)
 *                  dataSize(u32) dataOffset(u32) dataHandle(u32).
 * If dataSize <= 4 the data is stored inline in the dataOffset field (entry byte 20).
 */
export type Base = "A" | "C" | "G" | "T";
export interface Trace {
  fileName: string;
  sampleName: string;
  bases: string;
  /** Per-base quality values (PCON), one per base. */
  quals: number[];
  /** Per-base peak positions (PLOC) as 0-based indices into the channel arrays. */
  peaks: number[];
  channels: Record<Base, Int16Array>;
  /** Channel order from FWO_, e.g. "GATC": DATA9 is G, DATA10 is A, ... */
  baseOrder: string;
}

export class AbifError extends Error {
  override name = "AbifError";
}

interface DirEntry {
  elementType: number;
  elementSize: number;
  numElements: number;
  dataSize: number;
  dataOffset: number;
  entryOffset: number;
}

const HEADER_BYTES = 34; // 4 signature + 2 version + 28 root entry
const ENTRY_BYTES = 28;

const tag = (v: DataView, o: number) =>
  String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));

function readDirectory(v: DataView): Map<string, DirEntry> {
  if (v.byteLength < HEADER_BYTES || tag(v, 0) !== "ABIF")
    throw new AbifError("This is not an AB1 file (no ABIF signature).");
  // Root entry starts at byte 6: numElements at 6+12, dataOffset at 6+20.
  const n = v.getUint32(18);
  const dirOffset = v.getUint32(26);
  if (dirOffset + n * ENTRY_BYTES > v.byteLength)
    throw new AbifError("AB1 file is truncated (directory out of range).");
  const dir = new Map<string, DirEntry>();
  for (let i = 0; i < n; i++) {
    const o = dirOffset + i * ENTRY_BYTES;
    const key = `${tag(v, o)}${v.getUint32(o + 4)}`;
    // Deliberate: the first entry wins if a tag is duplicated (Biopython keeps the last). Real files have no
    // duplicates, so this only matters for damaged input.
    if (dir.has(key)) continue;
    dir.set(key, {
      elementType: v.getUint16(o + 8),
      elementSize: v.getUint16(o + 10),
      numElements: v.getUint32(o + 12),
      dataSize: v.getUint32(o + 16),
      dataOffset: v.getUint32(o + 20),
      entryOffset: o,
    });
  }
  return dir;
}

/** Byte offset of an entry's data; checks that `need` bytes fit inside the entry and the file. */
function start(v: DataView, e: DirEntry, need: number): number {
  if (need > e.dataSize) throw new AbifError("AB1 file is corrupt (field shorter than its element count).");
  const s = e.dataSize <= 4 ? e.entryOffset + 20 : e.dataOffset;
  if (s + e.dataSize > v.byteLength) throw new AbifError("AB1 file is truncated (data out of range).");
  return s;
}

/** First present entry among `keys`; its element size must be `size` bytes. */
function get(dir: Map<string, DirEntry>, size: number, ...keys: string[]): DirEntry {
  for (const k of keys) {
    const e = dir.get(k);
    if (!e) continue;
    if (e.elementSize !== size)
      throw new AbifError(`AB1 field ${k} has element size ${e.elementSize}, expected ${size}.`);
    return e;
  }
  throw new AbifError(`AB1 file is missing required field ${keys.join(" / ")}.`);
}

/** IUPAC nucleotide codes plus gap, either case. */
const BASE_CALLS = /^[ACGTNRYKMSWBDHV-]*$/i;

const chars = (v: DataView, e: DirEntry) => {
  const s = start(v, e, e.numElements);
  let out = "";
  for (let i = 0; i < e.numElements; i++) out += String.fromCharCode(v.getUint8(s + i));
  return out;
};
const bytes = (v: DataView, e: DirEntry) => {
  const s = start(v, e, e.numElements);
  return Array.from({ length: e.numElements }, (_, i) => v.getUint8(s + i));
};
const shorts = (v: DataView, e: DirEntry) => {
  const s = start(v, e, 2 * e.numElements);
  const out = new Int16Array(e.numElements);
  for (let i = 0; i < e.numElements; i++) out[i] = v.getInt16(s + 2 * i);
  return out;
};
/** PLOC is typed as signed short, but values are scan indices: read unsigned so traces >32,767 points work. */
const ushorts = (v: DataView, e: DirEntry) => {
  const s = start(v, e, 2 * e.numElements);
  return Array.from({ length: e.numElements }, (_, i) => v.getUint16(s + 2 * i));
};
/** Pascal string: first byte is the length, then that many characters. */
const pString = (v: DataView, e: DirEntry) => {
  const s = start(v, e, 1);
  const len = Math.min(v.getUint8(s), e.dataSize - 1);
  let out = "";
  for (let i = 0; i < len; i++) out += String.fromCharCode(v.getUint8(s + 1 + i));
  return out;
};

export function parseAbif(buffer: ArrayBuffer, fileName: string): Trace {
  const v = new DataView(buffer);
  const dir = readDirectory(v);
  // Validate the raw string: toUpperCase can change length (e.g. 0xDF "ß" -> "SS").
  const rawBases = chars(v, get(dir, 1, "PBAS2", "PBAS1"));
  if (!BASE_CALLS.test(rawBases)) throw new AbifError("AB1 file has unexpected characters in its base calls.");
  const bases = rawBases.toUpperCase();
  const quals = bytes(v, get(dir, 1, "PCON2", "PCON1"));
  const peaks = ushorts(v, get(dir, 2, "PLOC2", "PLOC1"));
  const baseOrder = chars(v, get(dir, 1, "FWO_1")).toUpperCase();
  if (!/^[ACGT]{4}$/.test(baseOrder) || new Set(baseOrder).size !== 4)
    throw new AbifError(`Unexpected base order "${baseOrder}".`);
  const channels = {} as Record<Base, Int16Array>;
  for (let i = 0; i < 4; i++) channels[baseOrder[i] as Base] = shorts(v, get(dir, 2, `DATA${9 + i}`));
  const traceLength = channels.A.length;
  if (channels.C.length !== traceLength || channels.G.length !== traceLength || channels.T.length !== traceLength)
    throw new AbifError("AB1 file has trace channels of different lengths.");
  if (traceLength === 0) throw new AbifError("AB1 file contains no trace data.");
  if (quals.length !== bases.length || peaks.length !== bases.length)
    throw new AbifError("AB1 file has inconsistent base, quality and peak counts.");
  if (bases.length === 0) throw new AbifError("AB1 file contains no base calls.");
  if (peaks.some((p) => p >= traceLength)) throw new AbifError("AB1 file has peak positions beyond the trace.");
  return {
    fileName,
    sampleName: readSampleName(v, dir) ?? fileName,
    bases,
    quals,
    peaks,
    channels,
    baseOrder,
  };
}

/** SMPL1 is optional: a missing or unreadable sample name falls back to the file name, never rejects the file. */
function readSampleName(v: DataView, dir: Map<string, DirEntry>): string | undefined {
  const e = dir.get("SMPL1");
  if (!e) return undefined;
  try {
    return pString(v, e) || undefined;
  } catch (err) {
    if (err instanceof AbifError) return undefined;
    throw err;
  }
}

export async function sha256Hex(buffer: ArrayBuffer): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}
