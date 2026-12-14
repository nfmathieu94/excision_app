import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Trace } from "@/core/abif";
import {
  BASE_COLORS,
  type BaseRange,
  baseBoundary,
  baseRangeToX,
  chromatogramGeometry,
  clampView,
  nearestBoundary,
  pickHandle,
  viewExtent,
  lettersFit,
  type View,
  xToSample,
  zoomView,
} from "@/core/chromatogram";
import { Button } from "@/components/ui/button";

interface ChromatogramProps {
  trace: Trace;
  /** Bases kept after trimming, 0-based half-open. */
  trim: BaseRange;
  onTrimChange: (trim: BaseRange) => void;
  /** Optional base range to highlight (e.g. the mPing site), 0-based half-open. */
  highlight?: BaseRange;
}

// Vertical layout in CSS pixels.
const LETTER_H = 18;
const TRACE_H = 160;
const QUAL_H = 36;
const HEIGHT = LETTER_H + TRACE_H + 4 + QUAL_H;
const HANDLE_HIT = 8;
const SAMPLES_PER_PX = 2; // initial zoom: roughly 50 bases across a 1000-px canvas

export function Chromatogram({ trace, trim, onTrimChange, highlight }: ChromatogramProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  const length = viewExtent(trace);
  // User-chosen view, remembered per trace; until the user scrolls/zooms, show the default zoom at the read start.
  const [userView, setUserView] = useState<{ trace: Trace; view: View } | null>(null);
  const view =
    userView?.trace === trace ? userView.view : clampView({ start: 0, end: width * SAMPLES_PER_PX }, length);
  const setView = (v: View | ((prev: View) => View)) =>
    setUserView({ trace, view: typeof v === "function" ? v(view) : v });
  const [dragging, setDragging] = useState<"start" | "end" | null>(null);

  // Track the canvas's CSS width.
  useLayoutEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(Math.floor(el.clientWidth)));
    ro.observe(el);
    setWidth(Math.floor(el.clientWidth));
    return () => ro.disconnect();
  }, []);

  // Draw.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || width === 0 || view.end <= view.start) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(HEIGHT * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, HEIGHT);

    const g = chromatogramGeometry(trace, view, width, TRACE_H);

    if (highlight) {
      const [x0, x1] = baseRangeToX(trace, highlight, view, width);
      ctx.fillStyle = "rgba(250, 204, 21, 0.25)";
      ctx.fillRect(x0, 0, x1 - x0, HEIGHT);
    }

    ctx.lineWidth = 1.25;
    for (const p of g.paths) {
      ctx.strokeStyle = BASE_COLORS[p.base];
      ctx.beginPath();
      p.points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y + LETTER_H) : ctx.lineTo(x, y + LETTER_H)));
      ctx.stroke();
    }

    ctx.font = "bold 12px ui-monospace, monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    const qualTop = LETTER_H + TRACE_H + 4;
    const showLetters = lettersFit(g.labels.length, width);
    for (const l of g.labels) {
      if (showLetters) {
        ctx.fillStyle = l.base in BASE_COLORS ? BASE_COLORS[l.base as keyof typeof BASE_COLORS] : "#6b7280";
        ctx.fillText(l.base, l.x, 3);
      }
      const h = l.qualFrac * QUAL_H;
      ctx.fillStyle = "#9ca3af";
      ctx.fillRect(l.x - 3, qualTop + QUAL_H - h, 6, h);
    }

    // Trimmed-off regions and handles.
    const [sx, ex] = baseRangeToX(trace, trim, view, width);
    ctx.fillStyle = "rgba(100, 116, 139, 0.35)";
    if (sx > 0) ctx.fillRect(0, 0, Math.min(sx, width), HEIGHT);
    if (ex < width) ctx.fillRect(Math.max(ex, 0), 0, width - Math.max(ex, 0), HEIGHT);
    for (const x of [sx, ex]) {
      if (x < -HANDLE_HIT || x > width + HANDLE_HIT) continue;
      ctx.fillStyle = "#7c3aed";
      ctx.fillRect(x - 1.5, 0, 3, HEIGHT);
      ctx.fillRect(x - 6, HEIGHT / 2 - 12, 12, 24);
    }
  }, [trace, view, width, trim, highlight]);

  const pointerX = (e: React.PointerEvent<HTMLCanvasElement>) =>
    e.clientX - e.currentTarget.getBoundingClientRect().left;

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const [sx, ex] = baseRangeToX(trace, trim, view, width);
    const h = pickHandle(pointerX(e), sx, ex, HANDLE_HIT);
    if (!h) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(h);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const x = pointerX(e);
    if (!dragging) {
      const [sx, ex] = baseRangeToX(trace, trim, view, width);
      e.currentTarget.style.cursor = pickHandle(x, sx, ex, HANDLE_HIT) ? "ew-resize" : "default";
      return;
    }
    const i = nearestBoundary(trace, xToSample(view, width, x));
    const next = dragging === "start" ? { start: Math.min(i, trim.end), end: trim.end } : { start: trim.start, end: Math.max(i, trim.start) };
    if (next.start !== trim.start || next.end !== trim.end) onTrimChange(next);
  };

  const stopDrag = () => setDragging(null);

  const span = view.end - view.start;
  const scrollMax = Math.max(0, length - span);
  const zoom = (f: number) => setView((v) => zoomView(v, f, length));
  const jumpTo = (sample: number) => setView((v) => clampView({ start: sample - (v.end - v.start) / 2, end: sample + (v.end - v.start) / 2 }, length));

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" aria-label="Zoom in" title="Zoom in" onClick={() => zoom(1 / 1.5)}>
          Zoom +
        </Button>
        <Button variant="outline" size="sm" aria-label="Zoom out" title="Zoom out" onClick={() => zoom(1.5)}>
          Zoom −
        </Button>
        <Button variant="outline" size="sm" aria-label="Show whole trace" title="Show whole trace" onClick={() => setView({ start: 0, end: length })}>
          Whole trace
        </Button>
        <Button variant="outline" size="sm" aria-label="Go to trim start" title="Go to trim start" onClick={() => jumpTo(baseBoundary(trace, trim.start))}>
          Trim start
        </Button>
        <Button variant="outline" size="sm" aria-label="Go to trim end" title="Go to trim end" onClick={() => jumpTo(baseBoundary(trace, trim.end))}>
          Trim end
        </Button>
      </div>
      <canvas
        ref={canvasRef}
        data-testid="chromatogram"
        role="img"
        aria-label={`Chromatogram of ${trace.sampleName}: ${trace.bases.length} bases, keeping ${trim.end - trim.start} (bases ${trim.start + 1} to ${trim.end})`}
        className="block w-full touch-none rounded border"
        style={{ height: HEIGHT }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={stopDrag}
        onPointerCancel={stopDrag}
      />
      <input
        type="range"
        aria-label="Scroll along the trace"
        className="w-full"
        min={0}
        max={scrollMax}
        step={1}
        value={Math.round(view.start)}
        disabled={scrollMax === 0}
        onChange={(e) => {
          const s = Number(e.target.value);
          setView((v) => clampView({ start: s, end: s + (v.end - v.start) }, length));
        }}
      />
      <p className="text-sm text-muted-foreground">
        {trim.end > trim.start
          ? `Keeping bases ${trim.start + 1}–${trim.end} of ${trace.bases.length} (shaded parts are trimmed off).`
          : `No bases kept: the whole read is trimmed off.`} Drag the
        purple handles to change where the trim starts and ends; they snap between bases. Grey bars show how confident
        the sequencer is in each base. Taller = more confident. Peak colours: <span style={{ color: BASE_COLORS.A }}>A</span>{" "}
        <span style={{ color: BASE_COLORS.C }}>C</span> <span style={{ color: BASE_COLORS.G }}>G</span>{" "}
        <span style={{ color: BASE_COLORS.T }}>T</span>.
      </p>
    </div>
  );
}
