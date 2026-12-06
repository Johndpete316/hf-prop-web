// Solar position (NOAA / Meeus low-precision algorithm, ~0.01° accuracy).
import { DEG, R_EARTH, normLon, type LatLon } from './geo';

export interface SubSolar {
  lat: number; // declination, degrees
  lon: number; // subsolar longitude, degrees
  declination: number;
  eqTimeMin: number; // equation of time, minutes
}

export function subSolarPoint(timeMs: number): SubSolar {
  const jd = timeMs / 86400000 + 2440587.5;
  const T = (jd - 2451545.0) / 36525;
  const L0 = (280.46646 + T * (36000.76983 + T * 0.0003032)) % 360;
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
  const Mr = M * DEG;
  const C =
    Math.sin(Mr) * (1.914602 - T * (0.004817 + 0.000014 * T)) +
    Math.sin(2 * Mr) * (0.019993 - 0.000101 * T) +
    Math.sin(3 * Mr) * 0.000289;
  const trueLong = L0 + C;
  const omega = 125.04 - 1934.136 * T;
  const lambda = trueLong - 0.00569 - 0.00478 * Math.sin(omega * DEG);
  const eps0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
  const eps = eps0 + 0.00256 * Math.cos(omega * DEG);
  const decl = Math.asin(Math.sin(eps * DEG) * Math.sin(lambda * DEG)) / DEG;
  const y = Math.tan((eps * DEG) / 2) ** 2;
  const L0r = L0 * DEG;
  const eqTime =
    (4 / DEG) *
    (y * Math.sin(2 * L0r) -
      2 * e * Math.sin(Mr) +
      4 * e * y * Math.sin(Mr) * Math.cos(2 * L0r) -
      0.5 * y * y * Math.sin(4 * L0r) -
      1.25 * e * e * Math.sin(2 * Mr));
  const d = new Date(timeMs);
  const utcMin = d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60 + d.getUTCMilliseconds() / 60000;
  const lon = normLon(-(utcMin + eqTime - 720) / 4);
  return { lat: decl, lon, declination: decl, eqTimeMin: eqTime };
}

/** Cosine of the solar zenith angle at a point, given the subsolar point. */
export function cosZenith(p: LatLon, ss: LatLon): number {
  const φ = p.lat * DEG;
  const δ = ss.lat * DEG;
  return Math.sin(φ) * Math.sin(δ) + Math.cos(φ) * Math.cos(δ) * Math.cos((p.lon - ss.lon) * DEG);
}

/** Solar elevation in degrees at a point and time. */
export function solarElevation(p: LatLon, timeMs: number): number {
  const ss = subSolarPoint(timeMs);
  return Math.asin(Math.max(-1, Math.min(1, cosZenith(p, ss)))) / DEG;
}

/** Zenith angle (deg) beyond which a point at height h km is in Earth's shadow. */
export function shadowZenith(hKm: number): number {
  return 90 + Math.acos(R_EARTH / (R_EARTH + hKm)) / DEG;
}

export type Illumination = 'day' | 'grey' | 'night';

/** Ground illumination class. Grey line = sun within ±6° of the horizon. */
export function illumination(elevDeg: number): Illumination {
  if (elevDeg > 6) return 'day';
  if (elevDeg >= -6) return 'grey';
  return 'night';
}

/**
 * Find the next UTC time (searching a 24 h window starting at `startMs`) at which the
 * solar elevation at `p` crosses `targetElev` going up (rising=true) or down.
 * Returns null if it never crosses (polar day/night).
 */
export function findElevationCrossing(
  p: LatLon,
  startMs: number,
  targetElev: number,
  rising: boolean,
): number | null {
  const step = 10 * 60000;
  let prev = solarElevation(p, startMs) - targetElev;
  for (let t = startMs + step; t <= startMs + 86400000; t += step) {
    const cur = solarElevation(p, t) - targetElev;
    if ((rising && prev < 0 && cur >= 0) || (!rising && prev > 0 && cur <= 0)) {
      let lo = t - step;
      let hi = t;
      for (let i = 0; i < 30; i++) {
        const mid = (lo + hi) / 2;
        const v = solarElevation(p, mid) - targetElev;
        if ((rising && v < 0) || (!rising && v > 0)) lo = mid;
        else hi = mid;
      }
      return Math.round(hi / 60000) * 60000;
    }
    prev = cur;
  }
  return null;
}

/** Time of local solar noon on the UTC day containing `dayMs`, at longitude `lon`. */
export function solarNoon(lon: number, dayMs: number): number {
  const d = new Date(dayMs);
  const midnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  let t = midnight + 12 * 3600000;
  for (let i = 0; i < 3; i++) {
    const eq = subSolarPoint(t).eqTimeMin;
    t = midnight + (720 - 4 * lon - eq) * 60000;
  }
  // keep inside the chosen UTC day
  if (t < midnight) t += 86400000;
  if (t >= midnight + 86400000) t -= 86400000;
  return Math.round(t / 60000) * 60000;
}
