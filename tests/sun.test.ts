import { expect, test } from 'vitest';
import { findElevationCrossing, solarElevation, solarNoon, subSolarPoint } from '../src/physics/sun';

test('declination at the solstices', () => {
  expect(subSolarPoint(Date.UTC(2026, 5, 21, 12)).lat).toBeCloseTo(23.44, 1);
  expect(subSolarPoint(Date.UTC(2026, 11, 21, 12)).lat).toBeCloseTo(-23.44, 1);
});

test('solar noon at Greenwich follows the equation of time', () => {
  // Early November: sun runs ~16 min fast → noon ≈ 11:44 UTC
  const t = solarNoon(0, Date.UTC(2026, 10, 3));
  const min = new Date(t).getUTCHours() * 60 + new Date(t).getUTCMinutes();
  expect(min).toBeGreaterThanOrEqual(11 * 60 + 42);
  expect(min).toBeLessThanOrEqual(11 * 60 + 46);
});

test('sunset in Detroit-ish on 6 Dec is about 21:55 UTC', () => {
  const p = { lat: 42.52, lon: -82.88 };
  const t = findElevationCrossing(p, Date.UTC(2026, 11, 6), 0, false)!;
  const min = new Date(t).getUTCHours() * 60 + new Date(t).getUTCMinutes();
  expect(Math.abs(min - (21 * 60 + 53))).toBeLessThan(10);
  expect(Math.abs(solarElevation(p, t))).toBeLessThan(0.1);
});
