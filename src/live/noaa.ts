// NOAA SWPC solar flux and planetary Kp (CORS-enabled JSON).
export interface SpaceWeather {
  sfi: number;
  sfiTime: string;
  kp: number;
  kpTime: string;
}

export async function fetchSpaceWeather(): Promise<SpaceWeather> {
  const [fluxRes, kpRes] = await Promise.all([
    fetch('https://services.swpc.noaa.gov/json/f107_cm_flux.json'),
    fetch('https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json'),
  ]);
  if (!fluxRes.ok || !kpRes.ok) throw new Error('NOAA request failed');
  const flux = (await fluxRes.json()) as { time_tag: string; flux: number }[];
  const kpRaw = (await kpRes.json()) as unknown[];
  const fl = flux
    .filter((f) => Number.isFinite(f.flux))
    .sort((a, b) => b.time_tag.localeCompare(a.time_tag))[0];
  // Kp comes either as objects or as an array-of-arrays with a header row.
  const kps: { t: string; kp: number }[] = [];
  for (const row of kpRaw) {
    if (Array.isArray(row)) {
      const kp = Number(row[1]);
      if (Number.isFinite(kp)) kps.push({ t: String(row[0]), kp });
    } else if (row && typeof row === 'object') {
      const o = row as Record<string, unknown>;
      const kp = Number(o.Kp ?? o.kp);
      if (Number.isFinite(kp)) kps.push({ t: String(o.time_tag), kp });
    }
  }
  kps.sort((a, b) => b.t.localeCompare(a.t));
  if (!fl || !kps.length) throw new Error('NOAA data missing');
  return { sfi: Math.round(fl.flux), sfiTime: fl.time_tag, kp: kps[0].kp, kpTime: kps[0].t };
}
