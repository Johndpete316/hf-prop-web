import { expect, test } from 'vitest';
import { bearing, gridToLatLon } from '../src/physics/geo';
import { PathModel, defaultIonoOptions } from '../src/physics/ionosphere';
import { traceRay } from '../src/physics/raytrace';
import { defaultSignal, noiseDbm, signalAt, sUnits } from '../src/physics/signal';

test('S-meter scale', () => {
  expect(sUnits(-73)).toBe('S9');
  expect(sUnits(-63)).toBe('S9+10');
  expect(sUnits(-79)).toBe('S8');
  expect(sUnits(-127)).toBe('S0');
});

test('residential noise ≈ S7 on 80 m, S5 on 20 m (SSB)', () => {
  expect(sUnits(noiseDbm(3.6, 'residential', 'SSB'))).toBe('S7');
  expect(sUnits(noiseDbm(14.2, 'residential', 'SSB'))).toBe('S5');
});

test('100 W SSB, 15 m, 14:00 UTC December, EN82 → JN58', () => {
  const st = gridToLatLon('EN82nm')!;
  const tg = gridToLatLon('JN58')!;
  const m = new PathModel(st, bearing(st, tg), Date.UTC(2026, 11, 6, 14), defaultIonoOptions);
  const r = traceRay(m, { freqMHz: 21.2, elevationDeg: 8.4 });
  const s = r.landings.map((l) => signalAt(l, 21.2, defaultSignal));
  // Hop 1 around S7–S8, signal falls with each hop.
  expect(s[0].dbm).toBeGreaterThan(-90);
  expect(s[0].dbm).toBeLessThan(-75);
  for (let i = 1; i < s.length; i++) expect(s[i].dbm).toBeLessThan(s[i - 1].dbm);
});
