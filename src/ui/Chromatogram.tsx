import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Trace } from "@/core/abif";
import {
  type BaseRange,
  baseBoundary,
  baseRangeToX,
  chromatogramGeometry,
  clampView,
  defaultView,
  lettersFit,
  nearestBoundary,
  nudgeTrim,
  pickHandle,
  setTrimEdge,
  traceScale,
  type View,
  viewExtent,
  xToSample,
  zoomView,
} from "@/core/chromatogram";
import { Button } from "@/components/ui/button";
import { baseColours } from "./chromatogramColours";
import { useTheme, useThemeTokens } from "./themeStore";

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
const HANDLE_HIT = { mouse: 8, touch: 20 };

type Edge = "start" | "end";

export function Chromatogram({ trace, trim, onTrimChange, highlight }: ChromatogramProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  const length = viewExtent(trace);
  const n = trace.bases.length;
  // User-chosen view, remembered per trace. Until the user scrolls, zooms or edits the trim, show the default view.
  const [userView, setUserView] = useState<{ trace: Trace; view: View } | null>(null);
  const view = userView?.trace === trace ? userView.view : defaultView(trace, trim, width);
  const setView = (v: View | ((prev: View) => View)) =>
    setUserView({ trace, view: typeof v === "function" ? v(view) : v });
  const [dragging, setDragging] = useState<Edge | null>(null);

  const scale = useMemo(() => traceScale(trace, trim), [trace, trim]);
  const g = useMemo(
    () => chromatogramGeometry(trace, view, width, TRACE_H, scale),
    [trace, view, width, scale],
  );
  const showLetters = lettersFit(g.labels.length, width);
  // The canvas follows the theme on screen and redraws when it changes.
  const tokens = useThemeTokens();
  const { theme, mode } = useTheme();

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
    const bases = baseColours(tokens);
    ctx.fillStyle = tokens.chromSurface;
    ctx.fillRect(0, 0, width, HEIGHT);

    if (highlight) {
      const [x0, x1] = baseRangeToX(trace, highlight, view, width);
      ctx.fillStyle = tokens.chromSite;
      ctx.fillRect(x0, 0, x1 - x0, HEIGHT);
    }

    ctx.lineWidth = 1.25;
    for (const p of g.paths) {
      ctx.strokeStyle = bases[p.base];
      ctx.beginPath();
      p.points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y + LETTER_H) : ctx.lineTo(x, y + LETTER_H)));
      ctx.stroke();
    }

    ctx.font = "bold 12px ui-monospace, monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    const qualTop = LETTER_H + TRACE_H + 4;
    for (const l of g.labels) {
      if (showLetters) {
        ctx.fillStyle = l.base in bases ? bases[l.base as keyof typeof bases] : tokens.chromMuted;
        ctx.fillText(l.base, l.x, 3);
      }
      const h = l.qualFrac * QUAL_H;
      ctx.fillStyle = tokens.chromQual;
      ctx.fillRect(l.x - 3, qualTop + QUAL_H - h, 6, h);
    }

    // Trimmed-off regions and handles.
    const [sx, ex] = baseRangeToX(trace, trim, view, width);
    ctx.fillStyle = tokens.chromTrim;
    if (sx > 0) ctx.fillRect(0, 0, Math.min(sx, width), HEIGHT);
    if (ex < width) ctx.fillRect(Math.max(ex, 0), 0, width - Math.max(ex, 0), HEIGHT);
    for (const x of [sx, ex]) {
      if (x < -HANDLE_HIT.mouse || x > width + HANDLE_HIT.mouse) continue;
      ctx.fillStyle = tokens.chromHandle;
      ctx.fillRect(x - 1.5, 0, 3, HEIGHT);
      ctx.fillRect(x - 6, HEIGHT / 2 - 12, 12, 24);
    }
  }, [g, showLetters, trace, view, width, trim, highlight, tokens]);

  /** Trim edits freeze the current view so the default view doesn't jump to follow the handle. */
  const changeTrim = (next: BaseRange) => {
    if (next.start === trim.start && next.end === trim.end) return;
    if (userView?.trace !== trace) setUserView({ trace, view });
    onTrimChange(next);
  };

  const pointerX = (e: React.PointerEvent<HTMLCanvasElement>) =>
    e.clientX - e.currentTarget.getBoundingClientRect().left;
  const hitTolerance = (e: React.PointerEvent) => (e.pointerType === "touch" ? HANDLE_HIT.touch : HANDLE_HIT.mouse);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const [sx, ex] = baseRangeToX(trace, trim, view, width);
    const h = pickHandle(pointerX(e), sx, ex, hitTolerance(e));
    if (!h) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(h);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const x = pointerX(e);
    if (!dragging) {
      const [sx, ex] = baseRangeToX(trace, trim, view, width);
      e.currentTarget.style.cursor = pickHandle(x, sx, ex, hitTolerance(e)) ? "ew-resize" : "default";
      return;
    }
    changeTrim(setTrimEdge(trim, dragging, nearestBoundary(trace, xToSample(view, width, x)), n));
  };

  const stopDrag = () => setDragging(null);

  const span = view.end - view.start;
  const scrollMax = Math.max(0, length - span);
  const zoom = (f: number) => setView((v) => zoomView(v, f, length));
  const jumpTo = (sample: number) =>
    setView((v) => clampView({ start: sample - (v.end - v.start) / 2, end: sample + (v.end - v.start) / 2 }, length));
  const firstShown = g.labels[0]?.index;
  const lastShown = g.labels[g.labels.length - 1]?.index;
  const shownText =
    firstShown === undefined || lastShown === undefined
      ? "No bases in view"
      : `Showing bases ${firstShown + 1}–${lastShown + 1}`;

  const nudgeGroup = (edge: Edge, label: string) => (
    <div role="group" aria-label={label} className="flex items-center gap-1 text-sm">
      <span>
        {label}: base {edge === "start" ? trim.start + 1 : trim.end}
      </span>
      <Button
        variant="outline"
        size="icon-sm"
        aria-label={`Move ${label.toLowerCase()} one base left`}
        onClick={() => changeTrim(nudgeTrim(trim, edge, -1, n))}
      >
        ◀
      </Button>
      <Button
        variant="outline"
        size="icon-sm"
        aria-label={`Move ${label.toLowerCase()} one base right`}
        onClick={() => changeTrim(nudgeTrim(trim, edge, 1, n))}
      >
        ▶
      </Button>
      <Button variant="ghost" size="sm" onClick={() => jumpTo(baseBoundary(trace, edge === "start" ? trim.start : trim.end))}>
        Go to {label.toLowerCase()}
      </Button>
    </div>
  );

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={() => zoom(1 / 1.5)}>
          Zoom in
        </Button>
        <Button variant="outline" size="sm" onClick={() => zoom(1.5)}>
          Zoom out
        </Button>
        <Button variant="outline" size="sm" onClick={() => setView({ start: 0, end: length })}>
          Whole trace
        </Button>
        {highlight && (
          <Button variant="outline" size="sm" onClick={() => jumpTo(baseBoundary(trace, highlight.start))}>
            Go to the mPing site
          </Button>
        )}
        {!showLetters && <span className="text-sm text-muted-foreground">Zoom in to read the bases.</span>}
      </div>
      <canvas
        ref={canvasRef}
        data-testid="chromatogram"
        data-theme-drawn={`${theme}-${mode}`}
        role="img"
        aria-label={`Chromatogram of ${trace.sampleName}: ${n} bases, keeping ${trim.end - trim.start} (bases ${trim.start + 1} to ${trim.end})`}
        className="block w-full touch-pan-y rounded border"
        style={{ height: HEIGHT }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={stopDrag}
        onPointerCancel={stopDrag}
        onLostPointerCapture={stopDrag}
      />
      <input
        type="range"
        aria-label="Scroll along the trace"
        aria-valuetext={shownText}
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
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        {nudgeGroup("start", "Trim start")}
        {nudgeGroup("end", "Trim end")}
      </div>
      <p className="text-sm text-muted-foreground">
        {trim.end > trim.start
          ? `Keeping bases ${trim.start + 1}–${trim.end} of ${n} (shaded parts are trimmed off).`
          : `No bases kept: the whole read is trimmed off.`}{" "}
        Drag the purple handles (or use the arrow buttons) to change where the trim starts and ends; they snap between
        bases. Grey bars show how confident the sequencer is in each base. Taller = more confident. Peak colours:{" "}
        <span className="font-semibold text-base-a" data-testid="legend-A">A</span>{" "}
        <span className="font-semibold text-base-c" data-testid="legend-C">C</span>{" "}
        <span className="font-semibold text-base-g" data-testid="legend-G">G</span>{" "}
        <span className="font-semibold text-base-t" data-testid="legend-T">T</span>.
      </p>
    </div>
  );
}
