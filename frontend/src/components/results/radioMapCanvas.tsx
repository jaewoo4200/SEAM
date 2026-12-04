import { useEffect, useRef } from "react";
import type { RadioMapResultSet } from "../../types/api";

// ----------------------------------------------------- radio-map colormaps

/** Jet colormap (blue → cyan → green → yellow → red), t in 0..1. Matches the
 *  viewer's radio-map convention so exported/compare heatmaps read the same. */
export function jet(t: number): [number, number, number] {
  const x = Math.max(0, Math.min(1, t));
  const four = 4 * x;
  const clamp = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255);
  return [
    clamp(Math.min(four - 1.5, -four + 4.5)),
    clamp(Math.min(four - 0.5, -four + 3.5)),
    clamp(Math.min(four + 0.5, -four + 2.5)),
  ];
}

/** Diverging blue → white → red colormap for the B−A delta, t in 0..1 with
 *  0.5 = zero. Used for the compare delta heatmap. */
export function diverging(t: number): [number, number, number] {
  const x = Math.max(0, Math.min(1, t));
  const lerp = (a: number, b: number, k: number) => Math.round(a + (b - a) * k);
  if (x < 0.5) {
    const k = x / 0.5; // blue (49,130,189) → white
    return [lerp(49, 255, k), lerp(130, 255, k), lerp(189, 255, k)];
  }
  const k = (x - 0.5) / 0.5; // white → red (222,45,38)
  return [lerp(255, 222, k), lerp(255, 45, k), lerp(255, 38, k)];
}

/** Coverage (fraction of non-null cells >= threshold) + mean of a radio map. */
export function radioMapStats(
  rm: RadioMapResultSet,
  thresholdDbm: number | null,
): { coverage: number | null; mean: number | null; count: number } {
  let total = 0;
  let above = 0;
  let sum = 0;
  for (const row of rm.values) {
    for (const v of row) {
      if (v === null || v === undefined || !Number.isFinite(v)) continue;
      total += 1;
      sum += v;
      if (thresholdDbm !== null && v >= thresholdDbm) above += 1;
    }
  }
  return {
    coverage: thresholdDbm === null || total === 0 ? null : above / total,
    mean: total ? sum / total : null,
    count: total,
  };
}

/** Non-null value range of a radio-map grid ([0,1] fallback when empty). */
export function gridRange(rm: RadioMapResultSet): [number, number] {
  let min = Infinity;
  let max = -Infinity;
  for (const row of rm.values) {
    for (const v of row) {
      if (v === null || v === undefined || !Number.isFinite(v)) continue;
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  return Number.isFinite(min) ? [min, max] : [0, 1];
}

/** Small jet/diverging heatmap of a value grid. Canvas rows grow downward and
 *  world +Y is row iy, so we flip vertically (same as the viewer texture). */
export function HeatmapCanvas({
  values,
  nx,
  ny,
  min,
  max,
  colorFn,
  cell = 3,
  title,
}: {
  values: (number | null)[][];
  nx: number;
  ny: number;
  min: number;
  max: number;
  colorFn: (t: number) => [number, number, number];
  cell?: number;
  title?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    canvas.width = nx * cell;
    canvas.height = ny * cell;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const span = max > min ? max - min : 1;
    for (let iy = 0; iy < ny; iy++) {
      const row = values[iy] ?? [];
      for (let ix = 0; ix < nx; ix++) {
        const v = row[ix];
        if (v === null || v === undefined || !Number.isFinite(v)) continue;
        const [r, g, b] = colorFn((v - min) / span);
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        ctx.fillRect(ix * cell, (ny - 1 - iy) * cell, cell, cell);
      }
    }
  }, [values, nx, ny, min, max, colorFn, cell]);
  return (
    <canvas
      ref={ref}
      title={title}
      style={{
        imageRendering: "pixelated",
        border: "1px solid var(--border, #333)",
        maxWidth: "100%",
        height: "auto",
      }}
    />
  );
}

/** Export a radio map as a jet heatmap PNG (canvas → toBlob → download). */
export function downloadRadioMapPng(rm: RadioMapResultSet): void {
  const { nx, ny } = rm.grid;
  const cell = 4;
  const canvas = document.createElement("canvas");
  canvas.width = nx * cell;
  canvas.height = ny * cell;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const [min, max] = gridRange(rm);
  const span = max > min ? max - min : 1;
  for (let iy = 0; iy < ny; iy++) {
    const row = rm.values[iy] ?? [];
    for (let ix = 0; ix < nx; ix++) {
      const v = row[ix];
      if (v === null || v === undefined || !Number.isFinite(v)) continue;
      const [r, g, b] = jet((v - min) / span);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(ix * cell, (ny - 1 - iy) * cell, cell, cell);
    }
  }
  canvas.toBlob((blob) => {
    if (!blob) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `radio_map_${rm.result_id}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }, "image/png");
}
