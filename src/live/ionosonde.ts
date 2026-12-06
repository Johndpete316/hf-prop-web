// Live ionosonde data (KC2G / GIRO) via the same-origin Pages Function at /api/stations.
import { distance, type LatLon } from '../physics/geo';
import { column, solarState, type IonoOptions } from '../physics/ionosphere';

export interface IonosondeStation {
  name: string;
  code: string;
  lat: number;
  lon: number;
  fof2: number;
  hmf2: number | null;
  mufd: number | null;
  md: number | null;
  time: string;
  ageMin: number;
}

interface RawStation {
  fof2: number | null;
  hmf2: number | null;
  mufd: number | null;
  md: string | null;
  cs: number | null;
  time: string;
  station: { name: string; code: string; latitude: string; longitude: string };
}

export async function fetchIonosondes(): Promise<IonosondeStation[]> {
  const res = await fetch('/api/stations');
  if (!res.ok) throw new Error(`ionosonde feed: HTTP ${res.status}`);
  const raw = (await res.json()) as RawStation[];
  const now = Date.now();
  const out: IonosondeStation[] = [];
  for (const r of raw) {
    if (r.fof2 == null || !r.station) continue;
    if (r.cs != null && r.cs > 0 && r.cs < 25) continue; // poor autoscaling confidence
    const t = Date.parse(r.time + 'Z');
    const ageMin = (now - t) / 60000;
    if (!Number.isFinite(ageMin) || ageMin > 180) continue;
    let lon = Number(r.station.longitude);
    if (lon > 180) lon -= 360;
    out.push({
      name: r.station.name,
      code: r.station.code,
      lat: Number(r.station.latitude),
      lon,
      fof2: r.fof2,
      hmf2: r.hmf2,
      mufd: r.mufd,
      md: r.md != null ? Number(r.md) : null,
      time: r.time,
      ageMin: Math.round(ageMin),
    });
  }
  return out;
}

export interface LiveCorrection {
  f2Scale: number;
  hmOffset: number;
  used: (IonosondeStation & { distKm: number; modelFoF2: number })[];
}

/**
 * Scale the model to the measured foF2/hmF2 of ionosondes near the station
 * (inverse-distance weighting; falls back to the nearest station).
 */
export function liveCorrection(
  stations: IonosondeStation[],
  near: LatLon,
  timeMs: number,
  base: IonoOptions,
): LiveCorrection | null {
  if (!stations.length) return null;
  const sun = solarState(timeMs);
  const opt = { ...base, f2Scale: 1, hmOffset: 0 };
  const withDist = stations
    .map((s) => ({ ...s, distKm: distance(near, s) }))
    .sort((a, b) => a.distKm - b.distKm);
  let pool = withDist.filter((s) => s.distKm < 3000).slice(0, 5);
  if (!pool.length) pool = withDist.slice(0, 1);
  let wSum = 0;
  let ratio = 0;
  let hmW = 0;
  let hmD = 0;
  const used = pool.map((s) => {
    const c = column(s, sun, opt);
    const w = 1 / Math.max(200, s.distKm) ** 2;
    wSum += w;
    ratio += (w * s.fof2) / c.foF2;
    if (s.hmf2 != null) {
      hmW += w;
      hmD += w * (s.hmf2 - c.hmF2);
    }
    return { ...s, modelFoF2: c.foF2 };
  });
  return {
    f2Scale: ratio / wSum,
    hmOffset: hmW > 0 ? Math.max(-80, Math.min(80, hmD / hmW)) : 0,
    used,
  };
}
