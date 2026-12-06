// Sun-driven D / E / F1 / F2 ionosphere built from Chapman layers.
// All densities are expressed as plasma frequency squared (MHz²): fp² = 80.6·Ne.
import { DEG, destination, type LatLon } from './geo';
import { cosZenith, shadowZenith, subSolarPoint, type SubSolar } from './sun';

export interface IonoOptions {
  sfi: number; // 10.7 cm solar flux
  kp: number; // planetary K index
  f2Scale: number; // multiplies foF2 everywhere (manual / live corrections)
  hmOffset: number; // km added to hmF2 everywhere (manual / live corrections)
}

export const defaultIonoOptions: IonoOptions = { sfi: 150, kp: 2, f2Scale: 1, hmOffset: 0 };

export type LayerName = 'D' | 'E' | 'F1' | 'F2';
export const LAYERS: LayerName[] = ['D', 'E', 'F1', 'F2'];

/** Profile parameters for one vertical column. a* are Chapman amplitudes in MHz². */
export interface Column {
  aD: number;
  aE: number;
  aF1: number;
  aF2: number;
  hmD: number;
  hmE: number;
  hmF1: number;
  hmF2: number;
  HD: number;
  HE: number;
  HF1: number;
  HF2b: number;
  HF2t: number;
  // Nominal critical frequencies (MHz) for display.
  foD: number;
  foE: number;
  foF1: number;
  foF2: number;
  m3000: number;
}

/** Sunspot number from 10.7 cm flux (CCIR relation). */
export function sunspotNumber(sfi: number): number {
  return Math.max(0, Math.sqrt(93918.4 + 1117.3 * sfi) - 406.37);
}

const smoothstep = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/**
 * Effective cos χ for a layer at height h: follows cos χ while the sun is well up,
 * then fades smoothly to zero at the zenith angle where height h enters Earth's shadow.
 * This gives every layer its own sunset, which produces the grey-line effect.
 */
export function sunlitCos(cosChi: number, hKm: number): number {
  const chi = Math.acos(Math.max(-1, Math.min(1, cosChi))) / DEG;
  if (chi <= 80) return cosChi;
  const chiC = shadowZenith(hKm);
  if (chi >= chiC) return 0;
  const s = (chi - 80) / (chiC - 80);
  return Math.cos(80 * DEG) * (1 - s) * (1 - s);
}

export function chapman(z: number): number {
  if (z < -8) return 0;
  return Math.exp(0.5 * (1 - z - Math.exp(-z)));
}

const F2_LAG_MS = 1.5 * 3600000;

/** Shared per-time solar state so columns along a path don't recompute the sun. */
export interface SolarState {
  now: SubSolar;
  lagged: SubSolar;
}

export function solarState(timeMs: number): SolarState {
  return { now: subSolarPoint(timeMs), lagged: subSolarPoint(timeMs - F2_LAG_MS) };
}

/** Compute the layer parameters over a point. */
export function column(p: LatLon, sun: SolarState, opt: IonoOptions): Column {
  const R = sunspotNumber(opt.sfi);
  const cosChi = cosZenith(p, sun.now);
  const cosLag = cosZenith(p, sun.lagged);
  const absLat = Math.abs(p.lat);

  // D layer: present only in direct sunlight, vanishes quickly after sunset.
  const cD = Math.max(0, sunlitCos(cosChi, 75));
  const aD = 0.05 * (1 + 0.008 * R) * cD;
  // Aurora-zone D enhancement during storms.
  const auroral = smoothstep(55, 65, absLat) * (1 - smoothstep(75, 80, absLat));
  const aDstorm = aD + 0.03 * Math.max(0, opt.kp - 4) * auroral;

  // E layer: CCIR foE formula with a small night-time residual.
  const cE = Math.max(0, sunlitCos(cosChi, 110));
  const foEday = cE > 0 ? 0.9 * Math.pow((180 + 1.44 * R) * cE, 0.25) : 0;
  const foE2 = 0.2 + foEday * foEday;

  // F1: daytime ledge, only with the sun fairly high; merges into F2 before sunset.
  const chi = Math.acos(Math.max(-1, Math.min(1, cosChi))) / DEG;
  const f1Fade = 1 - smoothstep(70, 84, chi);
  const foF1 = cosChi > 0 ? (4.3 + 0.0125 * R) * Math.pow(cosChi, 0.2) * f1Fade : 0;

  // F2: follows the sun with ~1.5 h lag, sunlit at 300 km until the sun is ~17° down.
  const g = Math.pow(Math.max(0, sunlitCos(cosLag, 300)), 0.4);
  const latFactor =
    1 + 0.15 * Math.exp(-(((absLat - 15) / 10) ** 2)) - 0.25 * smoothstep(55, 75, absLat);
  const night = (2.6 + 0.0125 * R) * latFactor;
  const day = 8.1 * Math.sqrt(1 + 0.0095 * R) * latFactor;
  let foF2 = Math.sqrt(night * night + (day * day - night * night) * g);
  const storm = 1 - 0.035 * Math.max(0, opt.kp - 4) * (0.4 + 0.6 * smoothstep(25, 60, absLat));
  foF2 *= storm * opt.f2Scale;
  const hmF2 = 362 - 102 * g + 0.12 * (R - 100) + opt.hmOffset;
  const HF2b = 45 + 15 * (1 - g);
  const HF2t = 70 + 10 * (1 - g);

  const hmE = 110;
  const hmF1 = 175;
  const HF1 = 30;
  const aF2 = foF2 * foF2;
  // F1 amplitude is what's left after the F2 bottomside and E tail at hmF1.
  const f2AtF1 = aF2 * chapman((hmF1 - hmF2) / HF2b);
  const eAtF1 = foE2 * chapman((hmF1 - hmE) / 10);
  const aF1 = foF1 > 0 ? Math.max(0, foF1 * foF1 - f2AtF1 - eAtF1) : 0;

  const foE = Math.sqrt(foE2);
  return {
    aD: aDstorm,
    aE: foE2,
    aF1,
    aF2,
    hmD: 75,
    hmE,
    hmF1,
    hmF2,
    HD: 6,
    HE: 10,
    HF1,
    HF2b,
    HF2t,
    foD: Math.sqrt(aDstorm),
    foE,
    foF1: aF1 > 0 ? foF1 : 0,
    foF2,
    m3000: m3000FromHm(hmF2, foF2 / Math.max(foE, 0.5), R),
  };
}

/** Bradley–Dudeney: hmF2 = 1490/(M+ΔM) − 176, inverted for M(3000)F2. */
export function m3000FromHm(hmF2: number, ratio: number, R: number): number {
  const dM = 0.18 / (Math.max(ratio, 1.7) - 1.4) + (0.096 * (R - 25)) / 150;
  return 1490 / (hmF2 + 176) - dM;
}

export function hmFromM3000(m: number, ratio: number, R: number): number {
  const dM = 0.18 / (Math.max(ratio, 1.7) - 1.4) + (0.096 * (R - 25)) / 150;
  return 1490 / (m + dM) - 176;
}

/** fp² (MHz²) and its height derivative at height h above a column. */
export function columnFp2(c: Column, h: number): { v: number; dh: number } {
  let v = 0;
  let dh = 0;
  const add = (a: number, hm: number, H: number) => {
    if (a <= 0) return;
    const z = (h - hm) / H;
    if (z < -8) return;
    const ez = Math.exp(-z);
    const ch = Math.exp(0.5 * (1 - z - ez));
    v += a * ch;
    dh += (a * ch * 0.5 * (ez - 1)) / H;
  };
  add(c.aD, c.hmD, c.HD);
  add(c.aE, c.hmE, c.HE);
  add(c.aF1, c.hmF1, c.HF1);
  add(c.aF2, c.hmF2, h < c.hmF2 ? c.HF2b : c.HF2t);
  return { v, dh };
}

/** Which layer contributes most electrons at height h. */
export function dominantLayer(c: Column, h: number): LayerName {
  const terms: [LayerName, number][] = [
    ['D', c.aD * chapman((h - c.hmD) / c.HD)],
    ['E', c.aE * chapman((h - c.hmE) / c.HE)],
    ['F1', c.aF1 * chapman((h - c.hmF1) / c.HF1)],
    ['F2', c.aF2 * chapman((h - c.hmF2) / (h < c.hmF2 ? c.HF2b : c.HF2t))],
  ];
  let best = terms[0];
  for (const t of terms) if (t[1] > best[1]) best = t;
  return best[0];
}

/** Electron collision frequency (s⁻¹) vs height. */
export function collisionFreq(h: number): number {
  return 3e6 * Math.exp(-(h - 75) / 6) + 800 * Math.exp(-(h - 300) / 80);
}

/**
 * The ionosphere sampled along one full great circle starting at the station,
 * with columns every `stepDeg` of ground angle. θ (radians) is the ground angle from the station.
 */
export class PathModel {
  readonly n: number;
  readonly step: number; // radians
  readonly cols: Column[];
  readonly points: LatLon[];
  // Flat arrays for the hot loop.
  private A: Float64Array; // 4 amplitudes per column
  private P: Float64Array; // hmF2, HF2b, HF2t, (hmD, hmE, hmF1 constant)

  constructor(
    readonly station: LatLon,
    readonly azimuth: number,
    readonly timeMs: number,
    readonly opt: IonoOptions,
    stepDeg = 0.5,
  ) {
    this.n = Math.round(360 / stepDeg);
    this.step = (2 * Math.PI) / this.n;
    const sun = solarState(timeMs);
    this.cols = [];
    this.points = [];
    this.A = new Float64Array((this.n + 1) * 4);
    this.P = new Float64Array((this.n + 1) * 3);
    for (let i = 0; i <= this.n; i++) {
      const p = destination(station, azimuth, i * this.step * 6371);
      const c = column(p, sun, opt);
      this.points.push(p);
      this.cols.push(c);
      this.A.set([c.aD, c.aE, c.aF1, c.aF2], i * 4);
      this.P.set([c.hmF2, c.HF2b, c.HF2t], i * 3);
    }
  }

  private colFp2(i: number, h: number, out: Float64Array, o: number) {
    const A = this.A;
    const k = i * 4;
    let v = 0;
    let dh = 0;
    // D
    let a = A[k];
    if (a > 0) {
      const z = (h - 75) / 6;
      if (z > -8) {
        const ez = Math.exp(-z);
        const ch = a * Math.exp(0.5 * (1 - z - ez));
        v += ch;
        dh += (ch * 0.5 * (ez - 1)) / 6;
      }
    }
    a = A[k + 1];
    {
      const z = (h - 110) / 10;
      if (z > -8) {
        const ez = Math.exp(-z);
        const ch = a * Math.exp(0.5 * (1 - z - ez));
        v += ch;
        dh += (ch * 0.5 * (ez - 1)) / 10;
      }
    }
    a = A[k + 2];
    if (a > 0) {
      const z = (h - 175) / 30;
      if (z > -8) {
        const ez = Math.exp(-z);
        const ch = a * Math.exp(0.5 * (1 - z - ez));
        v += ch;
        dh += (ch * 0.5 * (ez - 1)) / 30;
      }
    }
    a = A[k + 3];
    {
      const j = i * 3;
      const hm = this.P[j];
      const H = h < hm ? this.P[j + 1] : this.P[j + 2];
      const z = (h - hm) / H;
      if (z > -8) {
        const ez = Math.exp(-z);
        const ch = a * Math.exp(0.5 * (1 - z - ez));
        v += ch;
        dh += (ch * 0.5 * (ez - 1)) / H;
      }
    }
    out[o] = v;
    out[o + 1] = dh;
  }

  private tmp = new Float64Array(4);

  /**
   * fp² at ground angle θ (rad) and height h (km), plus ∂/∂h (per km) and ∂/∂θ (per rad).
   * Linear interpolation between columns.
   */
  eval(theta: number, h: number, out: Float64Array) {
    const twoPi = 2 * Math.PI;
    let t = theta % twoPi;
    if (t < 0) t += twoPi;
    const x = t / this.step;
    let i = Math.floor(x);
    if (i >= this.n) i = this.n - 1;
    const w = x - i;
    const tmp = this.tmp;
    this.colFp2(i, h, tmp, 0);
    this.colFp2(i + 1, h, tmp, 2);
    out[0] = tmp[0] + (tmp[2] - tmp[0]) * w;
    out[1] = tmp[1] + (tmp[3] - tmp[1]) * w;
    out[2] = (tmp[2] - tmp[0]) / this.step;
  }

  /** Column nearest to ground angle θ. */
  columnAt(theta: number): Column {
    const twoPi = 2 * Math.PI;
    let t = theta % twoPi;
    if (t < 0) t += twoPi;
    return this.cols[Math.min(this.n, Math.round(t / this.step))];
  }

  pointAt(theta: number): LatLon {
    return destination(this.station, this.azimuth, theta * 6371);
  }
}
