// A PNG of the chromatogram around the junction for the report (drawn on an offscreen canvas; never stored).
import type { Trace } from "@/core/abif";
import type { ThemeTokens } from "@/core/theme";
import { baseBoundary, baseRangeToX, chromatogramGeometry, traceScale, type BaseRange } from "@/core/chromatogram";
import { MAX_CHROMATOGRAM_DATA_URL_CHARS } from "@/core/report";
import { baseColours } from "./chromatogramColours";

/** Bases shown either side of the highlighted junction. */
const PAD_BASES = 18;
const W = 720;
const LETTER_H = 18;
const TRACE_H = 150;
const QUAL_H = 30;
const NUM_H = 14;
const H = LETTER_H + TRACE_H + 4 + QUAL_H + NUM_H;

/**
 * PNG data URL of the trace around `highlight` (trimmed parts shaded), or null (no canvas, or too large). Drawn with
 * `tokens`: the App passes the current theme's light palette, so the report prints ink-friendly in any mode.
 */
export function chromatogramSnapshot(trace: Trace, trim: BaseRange, highlight: BaseRange | undefined, tokens: ThemeTokens): string | null {
  const bases = baseColours(tokens);
  if (!highlight || typeof document === "undefined") return null;
  const n = trace.bases.length;
  const lo = Math.max(0, highlight.start - PAD_BASES), hi = Math.min(n, highlight.end + PAD_BASES);
  const view = { start: baseBoundary(trace, lo), end: baseBoundary(trace, hi) };
  if (!(view.end > view.start)) return null;
  const g = chromatogramGeometry(trace, view, W, TRACE_H, traceScale(trace, trim));
  // Retina-sharp first; fall back to 1× if the image would be too large for the report.
  for (const dpr of [2, 1.5, 1]) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = tokens.chromSurface;
    ctx.fillRect(0, 0, W, H);
    const [x0, x1] = baseRangeToX(trace, highlight, view, W);
    ctx.fillStyle = tokens.chromSite;
    ctx.fillRect(x0, 0, x1 - x0, H - NUM_H);
    ctx.lineWidth = 1.25;
    for (const p of g.paths) {
      ctx.strokeStyle = bases[p.base];
      ctx.beginPath();
      p.points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y + LETTER_H) : ctx.lineTo(x, y + LETTER_H)));
      ctx.stroke();
    }
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    const qualTop = LETTER_H + TRACE_H + 4;
    for (const l of g.labels) {
      ctx.font = "bold 12px ui-monospace, monospace";
      ctx.fillStyle = l.base in bases ? bases[l.base as keyof typeof bases] : tokens.chromMuted;
      ctx.fillText(l.base, l.x, 3);
      const h = l.qualFrac * QUAL_H;
      ctx.fillStyle = tokens.chromQual;
      ctx.fillRect(l.x - 3, qualTop + QUAL_H - h, 6, h);
      if ((l.index + 1) % 10 === 0) {
        ctx.font = "10px ui-monospace, monospace";
        ctx.fillStyle = tokens.chromMuted;
        ctx.fillText(String(l.index + 1), l.x, qualTop + QUAL_H + 2);
      }
    }
    const [sx, ex] = baseRangeToX(trace, trim, view, W);
    ctx.fillStyle = tokens.chromTrim;
    if (sx > 0) ctx.fillRect(0, 0, Math.min(sx, W), H - NUM_H);
    if (ex < W) ctx.fillRect(Math.max(ex, 0), 0, W - Math.max(ex, 0), H - NUM_H);
    let url: string;
    try {
      url = canvas.toDataURL("image/png");
    } catch {
      return null;
    }
    if (url.startsWith("data:image/png;base64,") && url.length <= MAX_CHROMATOGRAM_DATA_URL_CHARS) return url;
  }
  return null;
}
