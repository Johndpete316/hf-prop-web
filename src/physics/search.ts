// Take-off angle search and MUF/LUF sweeps.
import type { PathModel } from './ionosphere';
import { traceRay, type Landing, type RayResult } from './raytrace';
import { MODE_INFO, signalAt, type SignalAtLanding, type SignalSettings } from './signal';

export interface BestAngleResult {
  found: boolean;
  elevation: number;
  errorKm: number;
  landing?: Landing;
  signal?: SignalAtLanding;
}

function closestLanding(ray: RayResult, targetKm: number) {
  let best: Landing | undefined;
  let err = Infinity;
  for (const l of ray.landings) {
    const e = Math.abs(l.groundKm - targetKm);
    if (e < err) {
      err = e;
      best = l;
    }
  }
  return { landing: best, err };
}

/**
 * Find the take-off angle whose landing comes closest to `targetKm` along the path.
 * Among angles that land within tolerance, the strongest signal wins.
 */
export function findBestAngle(
  model: PathModel,
  freqMHz: number,
  targetKm: number,
  sig: SignalSettings,
  roughnessDb = 0,
): BestAngleResult {
  const tol = Math.max(100, targetKm * 0.03);
  const maxGroundKm = targetKm + 3000;
  const evalAt = (el: number) => {
    const ray = traceRay(model, { freqMHz, elevationDeg: el, roughnessDb, maxGroundKm });
    const { landing, err } = closestLanding(ray, targetKm);
    const signal = landing ? signalAt(landing, freqMHz, sig) : undefined;
    return { el, landing, err, signal };
  };
  const samples = [];
  for (let el = 1; el <= 50; el += 1) samples.push(evalAt(el));
  // Refine around each local minimum of the error.
  const refined = [...samples];
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (!s.landing) continue;
    const l = samples[i - 1]?.err ?? Infinity;
    const r = samples[i + 1]?.err ?? Infinity;
    if (s.err <= l && s.err <= r) {
      let a = s.el - 1;
      let b = s.el + 1;
      const gr = 0.618034;
      let c = b - gr * (b - a);
      let d = a + gr * (b - a);
      let fc = evalAt(Math.max(0.5, c));
      let fd = evalAt(d);
      for (let k = 0; k < 10; k++) {
        if (fc.err < fd.err) {
          b = d;
          d = c;
          fd = fc;
          c = b - gr * (b - a);
          fc = evalAt(Math.max(0.5, c));
        } else {
          a = c;
          c = d;
          fc = fd;
          d = a + gr * (b - a);
          fd = evalAt(d);
        }
      }
      refined.push(fc, fd);
    }
  }
  const within = refined.filter((s) => s.landing && s.err <= tol);
  let pick;
  if (within.length) {
    pick = within.reduce((a, b) => ((b.signal?.dbm ?? -999) > (a.signal?.dbm ?? -999) ? b : a));
  } else {
    pick = refined.reduce((a, b) => (b.err < a.err ? b : a));
  }
  return {
    found: !!pick.landing,
    elevation: Math.round(pick.el * 10) / 10,
    errorKm: pick.err,
    landing: pick.landing,
    signal: pick.signal,
  };
}

export interface MufLufResult {
  muf: number | null; // highest frequency that still returns to Earth at this angle
  luf: number | null; // lowest frequency whose first landing is at least "weak" copy
  mufLandingKm?: number;
}

export function findMufLuf(
  model: PathModel,
  elevationDeg: number,
  sig: SignalSettings,
  roughnessDb = 0,
): MufLufResult {
  const first = (f: number) =>
    traceRay(model, { freqMHz: f, elevationDeg, roughnessDb, stopAfterLandings: 1 }).landings[0];
  // MUF: coarse descending scan, then bisection.
  let hi: number | null = null;
  for (let f = 60; f >= 1.5; f -= 1) {
    if (first(f)) {
      hi = f;
      break;
    }
  }
  let muf: number | null = null;
  let mufLandingKm: number | undefined;
  if (hi !== null) {
    let lo = hi;
    let up = hi + 1;
    for (let i = 0; i < 12; i++) {
      const mid = (lo + up) / 2;
      if (first(mid)) lo = mid;
      else up = mid;
    }
    muf = Math.round(lo * 100) / 100;
    mufLandingKm = first(lo)?.groundKm;
  }
  // LUF: lowest frequency with a usable first landing.
  let luf: number | null = null;
  if (muf !== null) {
    const weak = MODE_INFO[sig.mode].weak;
    for (let f = 1.5; f <= muf; f += 0.25) {
      const l = first(f);
      if (l && signalAt(l, f, sig).snr >= weak) {
        luf = Math.round(f * 100) / 100;
        break;
      }
    }
  }
  return { muf, luf, mufLandingKm };
}
