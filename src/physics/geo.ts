// Geodesy helpers on a spherical Earth.
export const R_EARTH = 6371; // km
export const CIRCUMFERENCE = 2 * Math.PI * R_EARTH; // ≈ 40 030 km
export const DEG = Math.PI / 180;

export interface LatLon {
  lat: number; // degrees
  lon: number; // degrees, -180..180
}

export function normLon(lon: number): number {
  let l = ((lon + 180) % 360 + 360) % 360 - 180;
  if (l === -180) l = 180;
  return l;
}

/** Maidenhead locator (2–8 chars) → centre of the square. Returns null when invalid. */
export function gridToLatLon(grid: string): LatLon | null {
  const g = grid.trim();
  if (!/^[A-Ra-r]{2}(\d{2}([A-Xa-x]{2}(\d{2})?)?)?$/.test(g)) return null;
  const u = g.toUpperCase();
  let lon = (u.charCodeAt(0) - 65) * 20 - 180;
  let lat = (u.charCodeAt(1) - 65) * 10 - 90;
  let lonSize = 20;
  let latSize = 10;
  if (u.length >= 4) {
    lon += Number(u[2]) * 2;
    lat += Number(u[3]);
    lonSize = 2;
    latSize = 1;
  }
  if (u.length >= 6) {
    lon += (u.charCodeAt(4) - 65) * (2 / 24);
    lat += (u.charCodeAt(5) - 65) * (1 / 24);
    lonSize = 2 / 24;
    latSize = 1 / 24;
  }
  if (u.length >= 8) {
    lon += Number(u[6]) * (2 / 240);
    lat += Number(u[7]) * (1 / 240);
    lonSize = 2 / 240;
    latSize = 1 / 240;
  }
  return { lat: lat + latSize / 2, lon: lon + lonSize / 2 };
}

/** lat/lon → 6-character Maidenhead locator. */
export function latLonToGrid(lat: number, lon: number): string {
  let x = normLon(lon) + 180;
  let y = Math.min(Math.max(lat + 90, 0), 179.999999);
  if (x >= 360) x = 359.999999;
  const A = 'ABCDEFGHIJKLMNOPQR';
  const a = 'abcdefghijklmnopqrstuvwx';
  const f1 = Math.floor(x / 20);
  const f2 = Math.floor(y / 10);
  x -= f1 * 20;
  y -= f2 * 10;
  const s1 = Math.floor(x / 2);
  const s2 = Math.floor(y);
  x -= s1 * 2;
  y -= s2;
  const t1 = Math.min(23, Math.floor(x * 12));
  const t2 = Math.min(23, Math.floor(y * 24));
  return A[f1] + A[f2] + s1 + s2 + a[t1] + a[t2];
}

/** Point reached travelling `distKm` from `p` along initial bearing `azDeg`. */
export function destination(p: LatLon, azDeg: number, distKm: number): LatLon {
  const d = distKm / R_EARTH;
  const φ1 = p.lat * DEG;
  const λ1 = p.lon * DEG;
  const θ = azDeg * DEG;
  const sinφ2 = Math.sin(φ1) * Math.cos(d) + Math.cos(φ1) * Math.sin(d) * Math.cos(θ);
  const φ2 = Math.asin(Math.max(-1, Math.min(1, sinφ2)));
  const λ2 =
    λ1 +
    Math.atan2(Math.sin(θ) * Math.sin(d) * Math.cos(φ1), Math.cos(d) - Math.sin(φ1) * sinφ2);
  return { lat: φ2 / DEG, lon: normLon(λ2 / DEG) };
}

/** Great-circle distance in km. */
export function distance(a: LatLon, b: LatLon): number {
  const φ1 = a.lat * DEG;
  const φ2 = b.lat * DEG;
  const dφ = φ2 - φ1;
  const dλ = (b.lon - a.lon) * DEG;
  const h = Math.sin(dφ / 2) ** 2 + Math.cos(φ1) * Math.cos(φ2) * Math.sin(dλ / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial great-circle bearing from a to b, degrees 0..360. */
export function bearing(a: LatLon, b: LatLon): number {
  const φ1 = a.lat * DEG;
  const φ2 = b.lat * DEG;
  const dλ = (b.lon - a.lon) * DEG;
  const y = Math.sin(dλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(dλ);
  return ((Math.atan2(y, x) / DEG) % 360 + 360) % 360;
}

export const kmToMiles = (km: number) => km * 0.621371;
