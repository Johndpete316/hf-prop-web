// World map: path, hop landings, night side and grey-line band.
import {
  geoAzimuthalEquidistant,
  geoCircle,
  geoEquirectangular,
  geoGraticule10,
  geoPath,
  type GeoProjection,
} from 'd3-geo';
import { feature } from 'topojson-client';
import type { Topology, GeometryCollection } from 'topojson-specification';
import landTopo from 'world-atlas/land-110m.json';
import { destination, CIRCUMFERENCE, DEG, R_EARTH } from '../physics/geo';
import { cosZenith, subSolarPoint } from '../physics/sun';
import { label, rayColor } from './render-common';
import type { SceneData, View } from './scene';

const topo = landTopo as unknown as Topology<{ land: GeometryCollection }>;
const land = feature(topo, topo.objects.land);
const graticule = geoGraticule10();

export class WorldMap implements View {
  hint = 'Click a landing to select its ray · coloured dots are where each ray comes down';
  private proj: GeoProjection | null = null;

  private makeProjection(w: number, h: number, s: SceneData): GeoProjection {
    const sphere = { type: 'Sphere' } as const;
    if (s.mapProj === 'azimuthal') {
      return geoAzimuthalEquidistant()
        .rotate([-s.station.lon, -s.station.lat])
        .clipAngle(179.9)
        .fitExtent([[8, 8], [w - 8, h - 8]], sphere);
    }
    return geoEquirectangular().fitExtent([[8, 8], [w - 8, h - 8]], sphere);
  }

  private night = document.createElement('canvas');
  private nightKey = '';
  private drawNight(ctx: CanvasRenderingContext2D, proj: GeoProjection, w: number, h: number, timeMs: number) {
    const scale = 0.35;
    const W = Math.ceil(w * scale);
    const H = Math.ceil(h * scale);
    const key = [W, H, timeMs, proj.scale(), ...proj.rotate(), ...proj.translate()].join('|');
    if (key !== this.nightKey) {
      this.nightKey = key;
      this.night.width = W;
      this.night.height = H;
      const nctx = this.night.getContext('2d')!;
      const img = nctx.createImageData(W, H);
      const ss = subSolarPoint(timeMs);
      for (let py = 0; py < H; py++) {
        for (let px = 0; px < W; px++) {
          const ll = proj.invert!([px / scale, py / scale]);
          if (!ll || !Number.isFinite(ll[0])) continue;
          const el = Math.asin(Math.max(-1, Math.min(1, cosZenith({ lat: ll[1], lon: ll[0] }, ss)))) / DEG;
          const o = (py * W + px) * 4;
          if (el > 6) continue;
          if (el >= -6) {
            // grey line: orange glow, darkening toward night
            const t = (6 - el) / 12;
            img.data[o] = 240;
            img.data[o + 1] = 102;
            img.data[o + 2] = 58;
            img.data[o + 3] = 40 + 30 * (1 - Math.abs(el) / 6) + 60 * t;
          } else {
            const t = Math.min(1, (-6 - el) / 12);
            img.data[o] = 2;
            img.data[o + 1] = 4;
            img.data[o + 2] = 14;
            img.data[o + 3] = 150 + 50 * t;
          }
        }
      }
      nctx.putImageData(img, 0, 0);
    }
    ctx.save();
    ctx.beginPath();
    geoPath(proj, ctx)({ type: 'Sphere' });
    ctx.clip();
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.night, 0, 0, w, h);
    ctx.restore();
  }

  hitTest(x: number, y: number, s: SceneData) {
    if (!this.proj) return -1;
    let best = -1;
    let bestD = 10 * 10;
    s.rays.forEach((r, i) => {
      for (const l of r.landings) {
        const p = this.proj!([l.lon, l.lat]);
        if (!p) continue;
        const d = (p[0] - x) ** 2 + (p[1] - y) ** 2;
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
    });
    return best;
  }

  draw(ctx: CanvasRenderingContext2D, w: number, h: number, s: SceneData) {
    const proj = this.makeProjection(w, h, s);
    this.proj = proj;
    const path = geoPath(proj, ctx);
    ctx.fillStyle = '#070b17';
    ctx.fillRect(0, 0, w, h);

    ctx.beginPath();
    path({ type: 'Sphere' });
    ctx.fillStyle = '#15305a';
    ctx.fill();

    ctx.beginPath();
    path(graticule);
    ctx.strokeStyle = 'rgba(180,195,225,0.14)';
    ctx.lineWidth = 0.6;
    ctx.stroke();

    ctx.beginPath();
    path(land);
    ctx.fillStyle = '#3a5478';
    ctx.fill();
    ctx.strokeStyle = '#5a7398';
    ctx.lineWidth = 0.6;
    ctx.stroke();

    // Night side and grey line: per-pixel solar elevation overlay
    this.drawNight(ctx, proj, w, h, s.timeMs);
    const ss = subSolarPoint(s.timeMs);
    const anti: [number, number] = [ss.lon + 180, -ss.lat];
    ctx.beginPath();
    path(geoCircle().center(anti).radius(90).precision(2)());
    ctx.strokeStyle = 'rgba(240,102,58,0.55)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // Sun
    const sp = proj([ss.lon, ss.lat]);
    if (sp) {
      ctx.fillStyle = '#ffd36b';
      ctx.beginPath();
      ctx.arc(sp[0], sp[1], 6, 0, Math.PI * 2);
      ctx.fill();
    }

    // Beam path: whole great circle faint, travelled part bright
    let travelled = 0;
    for (const r of s.rays) travelled = Math.max(travelled, Math.min(r.endTheta * R_EARTH, CIRCUMFERENCE));
    const line = (fromKm: number, toKm: number) => {
      const coords: [number, number][] = [];
      for (let d = fromKm; d <= toKm; d += 100) {
        const p = destination(s.station, s.azimuth, d);
        coords.push([p.lon, p.lat]);
      }
      return { type: 'LineString' as const, coordinates: coords };
    };
    ctx.beginPath();
    path(line(0, CIRCUMFERENCE));
    ctx.strokeStyle = 'rgba(92,200,255,0.25)';
    ctx.setLineDash([4, 5]);
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    path(line(0, travelled));
    ctx.strokeStyle = 'rgba(92,200,255,0.75)';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // Landings for all rays
    s.rays.forEach((r, i) => {
      if (i === s.selected) return;
      ctx.fillStyle = rayColor(i, s.rays.length, 0.75);
      for (const l of r.landings) {
        const p = proj([l.lon, l.lat]);
        if (!p) continue;
        ctx.beginPath();
        ctx.arc(p[0], p[1], 2.6, 0, Math.PI * 2);
        ctx.fill();
      }
    });
    const sel = s.rays[s.selected];
    const sigs = s.signals[s.selected] ?? [];
    sel?.landings.forEach((l, k) => {
      const p = proj([l.lon, l.lat]);
      if (!p) return;
      const sg = sigs[k];
      const col = sg ? (sg.rating === 'solid' ? '#4ade80' : sg.rating === 'weak' ? '#facc15' : '#f87171') : '#fff';
      ctx.fillStyle = col;
      ctx.strokeStyle = '#000';
      ctx.beginPath();
      ctx.arc(p[0], p[1], 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      if (k < 14) label(ctx, `#${l.hop}${sg ? ' ' + sg.s : ''}`, p[0] + 8, p[1] - 8, { size: 10, color: col });
    });

    // Station and target
    const st = proj([s.station.lon, s.station.lat]);
    if (st) {
      ctx.fillStyle = '#5cc8ff';
      ctx.strokeStyle = '#000';
      ctx.beginPath();
      ctx.arc(st[0], st[1], 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      label(ctx, s.call || 'Station', st[0] + 9, st[1] + 10, { size: 11, color: '#5cc8ff' });
    }
    if (s.target) {
      const tp = proj([s.target.lon, s.target.lat]);
      if (tp) {
        ctx.strokeStyle = '#ffb84d';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(tp[0] - 6, tp[1] - 6);
        ctx.lineTo(tp[0] + 6, tp[1] + 6);
        ctx.moveTo(tp[0] + 6, tp[1] - 6);
        ctx.lineTo(tp[0] - 6, tp[1] + 6);
        ctx.stroke();
        label(ctx, 'Target', tp[0] + 9, tp[1] - 9, { size: 10, color: '#ffb84d' });
      }
    }
  }
}
