import { expect, test } from 'vitest';
import { CIRCUMFERENCE, R_EARTH } from '../src/physics/geo';
import { PathModel, defaultIonoOptions } from '../src/physics/ionosphere';
import { dipoleTakeoff, traceRay } from '../src/physics/raytrace';

/** A horizontally uniform ionosphere: replace every column with the station column. */
function uniformModel(timeMs: number): PathModel {
  const m = new PathModel({ lat: 0, lon: 0 }, 90, timeMs, defaultIonoOptions);
  const c0 = m.cols[0];
  // Re-use internal arrays through the public constructor with a fixed time; then flatten.
  const anyM = m as unknown as { A: Float64Array; P: Float64Array; cols: unknown[] };
  for (let i = 0; i <= m.n; i++) {
    anyM.A.set([c0.aD, c0.aE, c0.aF1, c0.aF2], i * 4);
    anyM.P.set([c0.hmF2, c0.HF2b, c0.HF2t], i * 3);
    anyM.cols[i] = c0;
  }
  return m;
}

const noonAtZero = Date.UTC(2026, 2, 20, 12);

test('uniform ionosphere: no ducting, equal hops', () => {
  const m = uniformModel(noonAtZero);
  for (const el of [5, 10, 20]) {
    const r = traceRay(m, { freqMHz: 10, elevationDeg: el, maxGroundKm: 15000 });
    expect(r.landings.length).toBeGreaterThan(1);
    expect(r.landings.every((l) => !l.ducted)).toBe(true);
    const d1 = r.landings[0].groundKm;
    const d2 = r.landings[1].groundKm - d1;
    expect(Math.abs(d2 - d1)).toBeLessThan(0.02 * d1);
  }
});

test('vertical incidence: reflects below foF2, escapes above', () => {
  const m = uniformModel(noonAtZero);
  const fo = m.cols[0].foF2;
  const below = traceRay(m, { freqMHz: fo * 0.9, elevationDeg: 89.9, maxGroundKm: 1000 });
  expect(below.apexes.length).toBeGreaterThan(0);
  expect(below.apexes[0].h).toBeLessThan(m.cols[0].hmF2);
  const above = traceRay(m, { freqMHz: fo * 1.1, elevationDeg: 89.9 });
  expect(above.outcome).toBe('escaped');
  expect(above.landings.length).toBe(0);
});

test('secant law: oblique reflection at the height where fp = f·sin(el) (flat-Earth approx.)', () => {
  const m = uniformModel(noonAtZero);
  const el = 60;
  const fv = m.cols[0].foF2 * 0.8;
  const f = fv / Math.sin((el * Math.PI) / 180);
  const vert = traceRay(m, { freqMHz: fv, elevationDeg: 89.9, maxGroundKm: 1000 });
  const obl = traceRay(m, { freqMHz: f, elevationDeg: el, maxGroundKm: 3000 });
  expect(Math.abs(obl.apexes[0].h - vert.apexes[0].h)).toBeLessThan(10);
});

test('stops after one trip around the world', () => {
  const m = uniformModel(noonAtZero);
  const r = traceRay(m, { freqMHz: 7, elevationDeg: 10, maxLossDb: 1e9 });
  expect(r.outcome).toBe('around');
  expect(r.endTheta * R_EARTH).toBeGreaterThanOrEqual(CIRCUMFERENCE - 1);
  expect(r.landings.at(-1)!.groundKm).toBeLessThan(CIRCUMFERENCE);
});

test('dipole take-off angle', () => {
  expect(dipoleTakeoff(14.2, 10)).toBeCloseTo(31.9, 0);
  expect(dipoleTakeoff(3.6, 10)).toBe(90);
});
