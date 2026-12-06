// 2-D Hamiltonian ray tracer in the great-circle plane (polar r, θ).
// H = kr² + kθ² − n² = 0 with n² = 1 − fp²/f² (no magnetic field).
// Parameterising by τ keeps the equations regular at the reflection point (n → 0).
import { R_EARTH, latLonToGrid } from './geo';
import { collisionFreq, dominantLayer, type LayerName, type PathModel } from './ionosphere';

const H_LOW = 50; // below this the ionosphere is negligible: straight-line flight
const H_TOP = 1500; // above this a rising ray has escaped
const TWO_PI = 2 * Math.PI;
const NP_TO_DB = 8.685889638;
export const GROUND_LOSS_DB = 2;

export interface TraceParams {
  freqMHz: number;
  elevationDeg: number;
  roughnessDb?: number; // leak per ionospheric (duct) bounce
  maxLossDb?: number; // ray is considered absorbed past this
  maxGroundKm?: number; // stop distance (default one circumference)
  stopAfterLandings?: number; // used by searches to save time
}

export interface Apex {
  theta: number;
  h: number;
  layer: LayerName;
  ptIndex: number;
}

export interface Landing {
  hop: number;
  theta: number;
  groundKm: number;
  pathKm: number; // slant path length travelled so far
  absorptionDb: number;
  groundReflections: number; // ground bounces before this landing
  ductLeakDb: number;
  layers: LayerName[]; // reflecting layers since the previous landing
  apexHeights: number[];
  ducted: boolean; // contained chordal hops since the previous landing
  lat: number;
  lon: number;
  grid: string;
}

export type Outcome = 'escaped' | 'around' | 'absorbed' | 'stalled' | 'limit';

export interface RayResult {
  elevation: number;
  freqMHz: number;
  /** Flat array: θ (rad), h (km), loss so far (dB, excl. spreading), ducted (0/1). */
  pts: Float32Array;
  apexes: Apex[];
  landings: Landing[];
  outcome: Outcome;
  endTheta: number;
  totalPathKm: number;
  totalLossDb: number;
}

class PtBuf {
  a: number[] = [];
  push(t: number, h: number, loss: number, d: number) {
    this.a.push(t, h, loss, d);
  }
  get count() {
    return this.a.length / 4;
  }
  setDucted(from: number) {
    for (let i = from; i < this.count; i++) this.a[i * 4 + 3] = 1;
  }
}

export function traceRay(model: PathModel, p: TraceParams): RayResult {
  const f2 = p.freqMHz * p.freqMHz;
  const omega = 2 * Math.PI * p.freqMHz * 1e6;
  const omega2 = omega * omega;
  const rough = p.roughnessDb ?? 0;
  const maxLoss = p.maxLossDb ?? 120;
  const maxTheta = Math.min(TWO_PI, (p.maxGroundKm ?? Infinity) / R_EARTH);
  const R = R_EARTH;
  const rLow = R + H_LOW;
  const rTop = R + H_TOP;

  const pts = new PtBuf();
  const apexes: Apex[] = [];
  const landings: Landing[] = [];
  let groundRefl = 0;
  let leak = 0;
  let absNp = 0;
  let s = 0;
  let inDuct = false;
  let lastApexPt = 0;
  let hopLayers: LayerName[] = [];
  let hopApexH: number[] = [];
  let hopDucted = false;

  const lossDb = () => absNp * NP_TO_DB + groundRefl * GROUND_LOSS_DB + leak;

  // State
  const el = Math.min(89.9, Math.max(0, p.elevationDeg)) * (Math.PI / 180);
  let r = R;
  let th = 0;
  let kr = Math.sin(el);
  let kt = Math.cos(el);
  pts.push(0, 0, 0, 0);

  const ev = new Float64Array(3);

  /** Straight-line leg sampled for drawing. Monotonic in r. */
  const leg = (r1: number, r2: number, th0: number, b: number, outbound: boolean) => {
    const phi = (rr: number) => Math.acos(Math.min(1, b / rr));
    const p1 = phi(r1);
    const dth = Math.abs(phi(r2) - p1);
    const n = Math.max(2, Math.ceil(dth / 0.004) + Math.ceil(Math.abs(r2 - r1) / 25));
    for (let i = 1; i <= n; i++) {
      const rr = r1 + ((r2 - r1) * i) / n;
      const t = outbound ? th0 + (phi(rr) - p1) : th0 + (p1 - phi(rr));
      pts.push(t, rr - R, lossDb(), inDuct ? 1 : 0);
    }
  };
  const chord = (r1: number, r2: number) => Math.sqrt(Math.max(0, r2 * r2 - r1 * r1));

  const makeLanding = (): Landing => {
    const pt = model.pointAt(th);
    return {
      hop: landings.length + 1,
      theta: th,
      groundKm: th * R,
      pathKm: s,
      absorptionDb: absNp * NP_TO_DB,
      groundReflections: groundRefl,
      ductLeakDb: leak,
      layers: hopLayers,
      apexHeights: hopApexH,
      ducted: hopDucted,
      lat: pt.lat,
      lon: pt.lon,
      grid: latLonToGrid(pt.lat, pt.lon),
    };
  };

  const recordApex = (h: number) => {
    const layer = dominantLayer(model.columnAt(th), h);
    apexes.push({ theta: th, h, layer, ptIndex: pts.count - 1 });
    hopLayers = [...hopLayers, layer];
    hopApexH = [...hopApexH, h];
    lastApexPt = pts.count - 1;
    inDuct = false;
  };

  const bottomTurn = () => {
    // Turned upward without touching the ground: chordal hop / duct.
    pts.setDucted(lastApexPt);
    inDuct = true;
    hopDucted = true;
    leak += rough;
  };

  let outcome: Outcome = 'stalled';

  // --- free flight up from the ground to the ionosphere base ---
  const freeUp = (): void => {
    const b = r * kt;
    leg(r, rLow, th, b, true);
    th += Math.acos(Math.min(1, b / rLow)) - Math.acos(Math.min(1, b / r));
    s += chord(b, rLow) - chord(b, r);
    r = rLow;
    kt = b / rLow;
    kr = Math.sqrt(Math.max(0, 1 - kt * kt));
  };

  /** Free flight downward from rLow. Returns true if it hit the ground. */
  const freeDown = (): boolean => {
    const k = Math.hypot(kr, kt) || 1;
    kr /= k;
    kt /= k;
    const b = r * kt;
    if (b < R) {
      leg(r, R, th, b, false);
      th += Math.acos(Math.min(1, b / r)) - Math.acos(Math.min(1, b / R));
      s += chord(b, r) - chord(b, R);
      r = R;
      kt = b / R;
      kr = -Math.sqrt(Math.max(0, 1 - kt * kt));
      return true;
    }
    // Skims past the ground and rises again.
    leg(r, b, th, b, false);
    th += Math.acos(Math.min(1, b / r));
    s += chord(b, r);
    bottomTurn();
    leg(b, rLow, th, b, true);
    th += Math.acos(Math.min(1, b / rLow));
    s += chord(b, rLow);
    r = rLow;
    kt = b / rLow;
    kr = Math.sqrt(Math.max(0, 1 - kt * kt));
    return false;
  };

  // RK4 over y = [r, θ, kr, kθ, absNp, s]
  const y = new Float64Array(6);
  const k1 = new Float64Array(6);
  const k2 = new Float64Array(6);
  const k3 = new Float64Array(6);
  const k4 = new Float64Array(6);
  const yt = new Float64Array(6);
  const deriv = (Y: Float64Array, D: Float64Array) => {
    const rr = Y[0];
    model.eval(Y[1], rr - R, ev);
    const dn2dr = -ev[1] / f2;
    const dn2dth = -ev[2] / f2;
    const X = ev[0] / f2;
    const nu = collisionFreq(rr - R);
    D[0] = 2 * Y[2];
    D[1] = (2 * Y[3]) / rr;
    D[2] = dn2dr + (2 * Y[3] * Y[3]) / rr;
    D[3] = dn2dth / rr - (2 * Y[2] * Y[3]) / rr;
    D[4] = X > 0 ? ((X * nu * omega2) / (omega2 + nu * nu)) / 3e5 : 0;
    D[5] = 2 * Math.sqrt(Y[2] * Y[2] + Y[3] * Y[3]);
  };

  let steps = 0;
  const MAX_STEPS = 60000;
  freeUp();

  outer: while (steps < MAX_STEPS) {
    // ---- numeric integration inside the ionosphere ----
    y[0] = r;
    y[1] = th;
    y[2] = kr;
    y[3] = kt;
    y[4] = absNp;
    y[5] = s;
    let lastPushS = s;
    let prevKr = kr;
    while (true) {
      steps++;
      if (steps > MAX_STEPS) break outer;
      const h = y[0] - R;
      model.eval(y[1], h, ev);
      const grad = Math.hypot(ev[1], ev[2] / y[0]);
      let ds = Math.min(25, Math.max(0.4, (0.03 * f2) / (grad + 1e-9)));
      if (h < 125) ds = Math.min(ds, 3);
      const dtau = ds / 2;
      deriv(y, k1);
      for (let i = 0; i < 6; i++) yt[i] = y[i] + 0.5 * dtau * k1[i];
      deriv(yt, k2);
      for (let i = 0; i < 6; i++) yt[i] = y[i] + 0.5 * dtau * k2[i];
      deriv(yt, k3);
      for (let i = 0; i < 6; i++) yt[i] = y[i] + dtau * k3[i];
      deriv(yt, k4);
      for (let i = 0; i < 6; i++) y[i] += (dtau / 6) * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]);

      // Keep on the H = 0 surface.
      model.eval(y[1], y[0] - R, ev);
      const n2 = 1 - ev[0] / f2;
      if (n2 > 1e-4) {
        const kk = Math.hypot(y[2], y[3]);
        if (kk > 0) {
          const sc = Math.sqrt(n2) / kk;
          y[2] *= sc;
          y[3] *= sc;
        }
      }

      r = y[0];
      th = y[1];
      kr = y[2];
      kt = y[3];
      absNp = y[4];
      s = y[5];
      const hNow = r - R;

      if (prevKr > 0 && kr <= 0) {
        pts.push(th, hNow, lossDb(), inDuct ? 1 : 0);
        lastPushS = s;
        recordApex(hNow);
      } else if (prevKr < 0 && kr >= 0) {
        pts.push(th, hNow, lossDb(), inDuct ? 1 : 0);
        lastPushS = s;
        bottomTurn();
      } else if (s - lastPushS >= 4) {
        pts.push(th, hNow, lossDb(), inDuct ? 1 : 0);
        lastPushS = s;
      }
      prevKr = kr;

      if (th >= maxTheta) {
        outcome = 'around';
        break outer;
      }
      if (lossDb() > maxLoss) {
        outcome = 'absorbed';
        break outer;
      }
      if (hNow > H_TOP && kr > 0) {
        // Escaped: draw a little further out into space.
        const k = Math.hypot(kr, kt) || 1;
        const b = r * (kt / k);
        leg(r, rTop + 1500, th, b, true);
        outcome = 'escaped';
        break outer;
      }
      if (hNow < H_LOW && kr < 0) break; // leave the ionosphere downward
    }

    // ---- below the ionosphere ----
    const hitGround = freeDown();
    if (hitGround) {
      if (th >= maxTheta) {
        outcome = 'around';
        break;
      }
      landings.push(makeLanding());
      if (p.stopAfterLandings && landings.length >= p.stopAfterLandings) {
        outcome = 'limit';
        break;
      }
      hopLayers = [];
      hopApexH = [];
      hopDucted = false;
      groundRefl++;
      inDuct = false;
      lastApexPt = pts.count - 1;
      if (lossDb() > maxLoss) {
        outcome = 'absorbed';
        break;
      }
      kr = -kr; // specular ground reflection
      freeUp();
    }
    if (th >= maxTheta) {
      outcome = 'around';
      break;
    }
  }

  return {
    elevation: p.elevationDeg,
    freqMHz: p.freqMHz,
    pts: new Float32Array(pts.a),
    apexes,
    landings,
    outcome,
    endTheta: th,
    totalPathKm: s,
    totalLossDb: lossDb(),
  };
}

/** Dipole main-lobe take-off angle for a horizontal dipole at height hM over ground. */
export function dipoleTakeoff(freqMHz: number, heightM: number): number {
  const lambda = 299.792458 / freqMHz;
  const x = lambda / (4 * heightM);
  if (x >= 1) return 90;
  return (Math.asin(x) * 180) / Math.PI;
}
