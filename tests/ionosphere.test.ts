import { expect, test } from 'vitest';
import { gridToLatLon } from '../src/physics/geo';
import { column, defaultIonoOptions, solarState, hmFromM3000, m3000FromHm } from '../src/physics/ionosphere';
import { findElevationCrossing, solarNoon } from '../src/physics/sun';

// Targets from the original desktop app at EN82nm, SFI 150, early December.
const st = gridToLatLon('EN82nm')!;
const day = Date.UTC(2026, 11, 6);
const noon = solarNoon(st.lon, day);
const sunset = findElevationCrossing(st, day, 0, false)!;
const midnight = noon + 12 * 3600000;
const at = (t: number) => column(st, solarState(t), { ...defaultIonoOptions, sfi: 150 });
const near = (v: number, target: number, frac = 0.1) => expect(Math.abs(v - target) / target).toBeLessThan(frac);

test('noon: strong F2, F1 present', () => {
  const c = at(noon);
  near(c.foF2, 9.7);
  near(c.hmF2, 290, 0.06);
  near(c.foF1, 4.8);
  expect(c.foE).toBeGreaterThan(2.8);
  expect(c.foD).toBeGreaterThan(0.1);
});

test('sunset: F2 still strong, F1 gone, D nearly gone', () => {
  const c = at(sunset);
  near(c.foF2, 9.2);
  expect(c.foF1).toBe(0);
  expect(c.foD).toBeLessThan(0.1);
});

test('midnight: weak, high F2', () => {
  const c = at(midnight);
  near(c.foF2, 3.9);
  near(c.hmF2, 350, 0.06);
  expect(c.foF1).toBe(0);
  expect(c.foD).toBe(0);
});

test('Bradley–Dudeney inversion round trip', () => {
  const m = m3000FromHm(300, 3, 100);
  expect(hmFromM3000(m, 3, 100)).toBeCloseTo(300, 6);
});
