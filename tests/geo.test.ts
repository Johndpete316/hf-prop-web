import { describe, expect, test } from 'vitest';
import { bearing, destination, distance, gridToLatLon, latLonToGrid } from '../src/physics/geo';

describe('geo', () => {
  test('Maidenhead round trip', () => {
    for (const g of ['EN82nm', 'JN58td', 'FN31pr', 'QF56od', 'AA00aa', 'RR99xx']) {
      const p = gridToLatLon(g)!;
      expect(latLonToGrid(p.lat, p.lon)).toBe(g.slice(0, 4).toUpperCase() + g.slice(4).toLowerCase());
    }
    expect(gridToLatLon('ZZ99')).toBeNull();
    const en = gridToLatLon('EN82nm')!;
    expect(en.lat).toBeCloseTo(42.52, 1);
    expect(en.lon).toBeCloseTo(-82.88, 1);
  });
  test('great circle distance and bearing', () => {
    const lon = { lat: 51.5074, lon: -0.1278 };
    const ny = { lat: 40.7128, lon: -74.006 };
    expect(distance(lon, ny)).toBeGreaterThan(5550);
    expect(distance(lon, ny)).toBeLessThan(5590);
    expect(bearing(ny, lon)).toBeCloseTo(51.2, 0);
    const p = destination(ny, bearing(ny, lon), distance(ny, lon));
    expect(p.lat).toBeCloseTo(lon.lat, 3);
    expect(p.lon).toBeCloseTo(lon.lon, 3);
  });
});
