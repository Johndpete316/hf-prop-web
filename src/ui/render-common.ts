// Shared rendering helpers: ionosphere raster grid, colour ramps, ray drawing, labels.
import { R_EARTH } from '../physics/geo';
import { columnFp2, dominantLayer, LAYERS, type Column, type PathModel } from '../physics/ionosphere';
import type { RayResult } from '../physics/raytrace';
import type { SignalAtLanding } from '../physics/signal';
import { cosZenith, illumination, subSolarPoint, type Illumination } from '../physics/sun';

export const H_MAX = 700; // km drawn
export const H_STEP = 5;
export const FP_MAX = 16; // MHz at top of colour scale

export interface FpGrid {
  nCols: number;
  nH: number;
  step: number; // rad per column
  fp: Float32Array; // [col * nH + hIdx]
  layer: Uint8Array;
  illum: Illumination[];
  elev: Float32Array; // ground solar elevation per column
}

export function buildFpGrid(model: PathModel): FpGrid {
  const nCols = model.n + 1;
  const nH = Math.floor(H_MAX / H_STEP) + 1;
  const fp = new Float32Array(nCols * nH);
  const layer = new Uint8Array(nCols * nH);
  const ss = subSolarPoint(model.timeMs);
  const illum: Illumination[] = [];
  const elev = new Float32Array(nCols);
  for (let i = 0; i < nCols; i++) {
    const c = model.cols[i];
    for (let j = 0; j < nH; j++) {
      const h = j * H_STEP;
      const v = columnFp2(c, h).v;
      fp[i * nH + j] = Math.sqrt(Math.max(0, v));
      layer[i * nH + j] = LAYERS.indexOf(dominantLayer(c, h));
    }
    const e = (Math.asin(Math.max(-1, Math.min(1, cosZenith(model.points[i], ss)))) * 180) / Math.PI;
    elev[i] = e;
    illum.push(illumination(e));
  }
  return { nCols, nH, step: model.step, fp, layer, illum, elev };
}

// ---- colour ramps ----
type RGBA = [number, number, number, number];
const DENSITY_STOPS: [number, RGBA][] = [
  [0, [30, 8, 60, 0]],
  [0.06, [55, 18, 100, 70]],
  [0.25, [45, 70, 170, 140]],
  [0.5, [25, 150, 150, 175]],
  [0.75, [140, 205, 70, 200]],
  [1, [250, 230, 70, 225]],
];
function buildLut(stops: [number, RGBA][]): Uint8ClampedArray {
  const lut = new Uint8ClampedArray(256 * 4);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let k = 0;
    while (k < stops.length - 2 && t > stops[k + 1][0]) k++;
    const [t0, c0] = stops[k];
    const [t1, c1] = stops[k + 1];
    const w = Math.min(1, Math.max(0, (t - t0) / (t1 - t0)));
    for (let ch = 0; ch < 4; ch++) lut[i * 4 + ch] = c0[ch] + (c1[ch] - c0[ch]) * w;
  }
  return lut;
}
export const DENSITY_LUT = buildLut(DENSITY_STOPS);
export const LAYER_RGB: [number, number, number][] = [
  [255, 90, 90], // D
  [255, 170, 60], // E
  [70, 225, 255], // F1
  [130, 140, 255], // F2
];
export const ILLUM_COLOR: Record<Illumination, string> = {
  day: '#e8b33a',
  grey: '#f0663a',
  night: '#3d63d8',
};

export function densityGradientCss(): string {
  const parts: string[] = [];
  for (let i = 0; i <= 10; i++) {
    const k = Math.round((i / 10) * 255) * 4;
    const a = Math.max(0.15, DENSITY_LUT[k + 3] / 255);
    parts.push(`rgba(${DENSITY_LUT[k]},${DENSITY_LUT[k + 1]},${DENSITY_LUT[k + 2]},${a.toFixed(2)}) ${i * 10}%`);
  }
  return `linear-gradient(90deg, ${parts.join(',')})`;
}

/** Write the RGBA for grid cell (col, h) into `out` at offset o. */
export function shadeCell(
  g: FpGrid,
  col: number,
  hKm: number,
  mode: 'density' | 'layers',
  out: Uint8ClampedArray,
  o: number,
) {
  const jf = hKm / H_STEP;
  const j = Math.min(g.nH - 1, Math.max(0, Math.round(jf)));
  const idx = col * g.nH + j;
  const fp = g.fp[idx];
  const t = Math.min(1, fp / FP_MAX);
  if (mode === 'density') {
    const k = Math.round(t * 255) * 4;
    out[o] = DENSITY_LUT[k];
    out[o + 1] = DENSITY_LUT[k + 1];
    out[o + 2] = DENSITY_LUT[k + 2];
    out[o + 3] = DENSITY_LUT[k + 3];
  } else {
    const c = LAYER_RGB[g.layer[idx]];
    const a = Math.min(1, Math.pow(t, 0.75) * 1.25);
    out[o] = c[0];
    out[o + 1] = c[1];
    out[o + 2] = c[2];
    out[o + 3] = 230 * a;
  }
}

// ---- rays ----
export type Project = (theta: number, h: number) => [number, number];

export function rayColor(i: number, n: number, alpha = 1): string {
  const hue = n <= 1 ? 190 : 185 + (i / (n - 1)) * 160;
  return `hsla(${hue.toFixed(0)}, 90%, 62%, ${alpha})`;
}

const lossAlpha = (lossDb: number) => Math.max(0.12, 1 - lossDb / 70);

export function drawRay(
  ctx: CanvasRenderingContext2D,
  ray: RayResult,
  color: (a: number) => string,
  project: Project,
  width: number,
  maxTheta = Infinity,
) {
  const p = ray.pts;
  const n = p.length / 4;
  if (n < 2) return;
  ctx.lineWidth = width;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  let i = 0;
  while (i < n - 1) {
    const bucket = Math.round(lossAlpha(p[i * 4 + 2]) * 10);
    const ducted = p[i * 4 + 3] > 0;
    ctx.beginPath();
    let [x, y] = project(p[i * 4], p[i * 4 + 1]);
    ctx.moveTo(x, y);
    let j = i + 1;
    for (; j < n; j++) {
      if (p[j * 4] > maxTheta) break;
      [x, y] = project(p[j * 4], p[j * 4 + 1]);
      ctx.lineTo(x, y);
      if (Math.round(lossAlpha(p[j * 4 + 2]) * 10) !== bucket || (p[j * 4 + 3] > 0) !== ducted) break;
    }
    ctx.setLineDash(ducted ? [5, 4] : []);
    ctx.strokeStyle = color(bucket / 10);
    ctx.stroke();
    if (j >= n || p[j * 4] > maxTheta) break;
    i = j;
  }
  ctx.setLineDash([]);
}

export function drawRays(
  ctx: CanvasRenderingContext2D,
  rays: RayResult[],
  selected: number,
  project: Project,
  maxTheta = Infinity,
) {
  rays.forEach((r, i) => {
    if (i === selected) return;
    drawRay(ctx, r, (a) => rayColor(i, rays.length, a * 0.75), project, 1.2, maxTheta);
  });
  const sel = rays[selected];
  if (sel) {
    ctx.save();
    ctx.shadowColor = 'rgba(255,255,255,0.6)';
    ctx.shadowBlur = 6;
    drawRay(ctx, sel, (a) => `rgba(255,255,255,${Math.max(0.35, a)})`, project, 2.6, maxTheta);
    ctx.restore();
  }
}

export function label(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  opts: { color?: string; bg?: string; align?: CanvasTextAlign; size?: number } = {},
) {
  const size = opts.size ?? 11;
  ctx.font = `${size}px Inter, system-ui, sans-serif`;
  ctx.textAlign = opts.align ?? 'left';
  ctx.textBaseline = 'middle';
  const w = ctx.measureText(text).width;
  const pad = 3;
  let bx = x - pad;
  if (ctx.textAlign === 'center') bx = x - w / 2 - pad;
  else if (ctx.textAlign === 'right') bx = x - w - pad;
  ctx.fillStyle = opts.bg ?? 'rgba(7,11,23,0.78)';
  ctx.fillRect(bx, y - size / 2 - 3, w + pad * 2, size + 6);
  ctx.fillStyle = opts.color ?? '#dfe6f5';
  ctx.fillText(text, x, y);
}

export function drawSelectedAnnotations(
  ctx: CanvasRenderingContext2D,
  ray: RayResult | undefined,
  signals: SignalAtLanding[],
  project: Project,
  maxTheta = Infinity,
  landingLabelDy = 14,
) {
  if (!ray) return;
  // Apex labels (limit clutter)
  const apexes = ray.apexes.filter((a) => a.theta <= maxTheta).slice(0, 14);
  for (const a of apexes) {
    const [x, y] = project(a.theta, a.h);
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(x, y, 2.5, 0, Math.PI * 2);
    ctx.fill();
    label(ctx, `${a.layer} ${Math.round(a.h)} km`, x, y - 12, { align: 'center', size: 10 });
  }
  ray.landings.forEach((l, i) => {
    if (l.theta > maxTheta) return;
    const [x, y] = project(l.theta, 0);
    const s = signals[i];
    const col = s ? (s.rating === 'solid' ? '#4ade80' : s.rating === 'weak' ? '#facc15' : '#f87171') : '#fff';
    ctx.fillStyle = col;
    ctx.strokeStyle = '#000';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(x, y, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    if (i < 12) label(ctx, `#${l.hop}${s ? ' ' + s.s : ''}`, x, y + landingLabelDy, { align: 'center', size: 10, color: col });
  });
}

/** Nearest ray to a screen point (for click selection). */
export function hitTestRay(rays: RayResult[], project: Project, x: number, y: number, maxTheta = Infinity): number {
  let best = -1;
  let bestD = 12 * 12;
  rays.forEach((r, i) => {
    const p = r.pts;
    for (let k = 0; k < p.length; k += 8) {
      if (p[k] > maxTheta) break;
      const [px, py] = project(p[k], p[k + 1]);
      const d = (px - x) ** 2 + (py - y) ** 2;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
  });
  return best;
}

export function layerSummary(c: Column): string {
  const parts = [`F2 ${c.foF2.toFixed(1)}`];
  if (c.foF1 > 0) parts.push(`F1 ${c.foF1.toFixed(1)}`);
  parts.push(`E ${c.foE.toFixed(1)}`);
  if (c.foD > 0.08) parts.push('D');
  return parts.join(' · ') + ' MHz';
}

/** Ground angles where the illumination class changes (sunrise/sunset lines). */
export function terminatorCrossings(g: FpGrid, maxTheta: number): { theta: number; to: Illumination; from: Illumination }[] {
  const out: { theta: number; to: Illumination; from: Illumination }[] = [];
  for (let i = 1; i < g.nCols; i++) {
    const th = i * g.step;
    if (th > maxTheta) break;
    // Use the 0° elevation crossing as the "line".
    if ((g.elev[i - 1] > 0) !== (g.elev[i] > 0)) {
      out.push({ theta: th, from: g.elev[i - 1] > 0 ? 'day' : 'night', to: g.elev[i] > 0 ? 'day' : 'night' });
    }
  }
  return out;
}

export function thetaToKm(theta: number) {
  return theta * R_EARTH;
}

export function setupCanvas(canvas: HTMLCanvasElement): { ctx: CanvasRenderingContext2D; w: number; h: number; dpr: number } {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(10, rect.width);
  const h = Math.max(10, rect.height);
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h, dpr };
}
