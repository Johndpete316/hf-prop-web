// Distance vs height chart.
import { R_EARTH, kmToMiles } from '../physics/geo';
import {
  H_MAX,
  ILLUM_COLOR,
  drawRays,
  drawSelectedAnnotations,
  hitTestRay,
  label,
  layerSummary,
  shadeCell,
  terminatorCrossings,
  type Project,
} from './render-common';
import type { SceneData, View } from './scene';

const M = { l: 56, r: 30, t: 14, b: 58 };

export class Unrolled implements View {
  hint = 'Click a ray to select it · choose the distance range above';
  private off = document.createElement('canvas');
  private offKey = '';
  private geom = { pw: 1, ph: 1, xMax: 5000 };

  private project: Project = (theta, h) => {
    const { pw, ph, xMax } = this.geom;
    return [M.l + ((theta * R_EARTH) / xMax) * pw, M.t + ph - (h / H_MAX) * ph];
  };

  hitTest(x: number, y: number, s: SceneData) {
    return hitTestRay(s.rays, this.project, x, y, this.geom.xMax / R_EARTH);
  }

  private autoRange(s: SceneData): number {
    if (s.range > 0) return s.range;
    let m = 2000;
    for (const r of s.rays) {
      const lastLand = r.landings.length ? r.landings[r.landings.length - 1].groundKm : 0;
      const end = r.outcome === 'escaped' ? Math.min(r.endTheta * R_EARTH, lastLand + 3000) : r.endTheta * R_EARTH;
      m = Math.max(m, lastLand + 400, Math.min(end, 40030));
    }
    if (s.targetKm != null) m = Math.max(m, s.targetKm * 1.08);
    return Math.min(40030, m);
  }

  draw(ctx: CanvasRenderingContext2D, w: number, h: number, s: SceneData) {
    const xMax = this.autoRange(s);
    const pw = w - M.l - M.r;
    const ph = h - M.t - M.b;
    this.geom = { pw, ph, xMax };
    const maxTheta = xMax / R_EARTH;
    ctx.fillStyle = '#070b17';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#0b1226';
    ctx.fillRect(M.l, M.t, pw, ph);

    // Ionosphere raster
    const scale = 0.5;
    const key = [s.model.timeMs, s.model.azimuth, s.model.station.lat, s.model.station.lon, s.model.opt.sfi, s.model.opt.kp,
      s.model.opt.f2Scale, s.model.opt.hmOffset, s.shading, pw, ph, xMax].join('|');
    if (key !== this.offKey) {
      this.offKey = key;
      const W = Math.max(1, Math.ceil(pw * scale));
      const H = Math.max(1, Math.ceil(ph * scale));
      this.off.width = W;
      this.off.height = H;
      const octx = this.off.getContext('2d')!;
      const img = octx.createImageData(W, H);
      const g = s.grid;
      for (let px = 0; px < W; px++) {
        const th = ((px / W) * xMax) / R_EARTH;
        const col = Math.min(g.nCols - 1, Math.round(th / g.step));
        for (let py = 0; py < H; py++) {
          const hk = (1 - py / H) * H_MAX;
          shadeCell(g, col, hk, s.shading, img.data, (py * W + px) * 4);
        }
      }
      octx.putImageData(img, 0, 0);
    }
    ctx.drawImage(this.off, M.l, M.t, pw, ph);

    // Grid + axes
    ctx.strokeStyle = 'rgba(141,154,187,0.18)';
    ctx.lineWidth = 1;
    ctx.font = '10px Inter, system-ui, sans-serif';
    ctx.fillStyle = '#8d9abb';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let hk = 0; hk <= H_MAX; hk += 100) {
      const y = M.t + ph - (hk / H_MAX) * ph;
      ctx.beginPath();
      ctx.moveTo(M.l, y);
      ctx.lineTo(M.l + pw, y);
      ctx.stroke();
      ctx.fillText(`${hk}`, M.l - 6, y);
    }
    ctx.save();
    ctx.translate(14, M.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.fillText('Height (km)', 0, 0);
    ctx.restore();
    const steps = [250, 500, 1000, 2000, 2500, 5000, 10000];
    const step = steps.find((st) => xMax / st <= 10) ?? 10000;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let km = 0; km <= xMax; km += step) {
      const x = M.l + (km / xMax) * pw;
      ctx.beginPath();
      ctx.moveTo(x, M.t);
      ctx.lineTo(x, M.t + ph);
      ctx.stroke();
      ctx.fillStyle = '#c4cde0';
      ctx.fillText(`${km.toLocaleString()} km`, x, M.t + ph + 10);
      ctx.fillStyle = '#6f7b99';
      ctx.fillText(`${Math.round(kmToMiles(km)).toLocaleString()} mi`, x, M.t + ph + 23);
    }

    // Ground illumination strip
    const g = s.grid;
    for (let i = 0; i < g.nCols; i++) {
      const th0 = (i - 0.5) * g.step;
      if (th0 > maxTheta) break;
      const x0 = M.l + Math.max(0, ((th0 * R_EARTH) / xMax) * pw);
      const x1 = M.l + Math.min(pw, (((i + 0.5) * g.step * R_EARTH) / xMax) * pw);
      ctx.fillStyle = ILLUM_COLOR[g.illum[i]];
      ctx.fillRect(x0, M.t + ph, x1 - x0 + 0.5, 6);
    }

    // Terminator lines
    for (const c of terminatorCrossings(g, maxTheta).slice(0, 3)) {
      const [x] = this.project(c.theta, 0);
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = 'rgba(240,102,58,0.8)';
      ctx.beginPath();
      ctx.moveTo(x, M.t);
      ctx.lineTo(x, M.t + ph);
      ctx.stroke();
      ctx.restore();
      label(ctx, `${c.to === 'night' ? 'Sunset' : 'Sunrise'} · ${layerSummary(s.model.columnAt(c.theta))}`, x, M.t + 12, {
        align: 'center', size: 10, color: '#ff9a62',
      });
    }

    // Rays (clipped to plot)
    ctx.save();
    ctx.beginPath();
    ctx.rect(M.l, M.t - 2, pw, ph + 4);
    ctx.clip();
    drawRays(ctx, s.rays, s.selected, this.project, maxTheta);
    ctx.restore();
    drawSelectedAnnotations(ctx, s.rays[s.selected], s.signals[s.selected] ?? [], this.project, maxTheta, -14);

    // Target
    if (s.targetKm != null && s.targetKm <= xMax) {
      const [x, y] = this.project(s.targetKm / R_EARTH, 0);
      ctx.strokeStyle = '#ffb84d';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x, y - 40);
      ctx.stroke();
      label(ctx, 'Target', x, y - 48, { size: 10, align: 'center', color: '#ffb84d' });
    }

    // Station layer labels
    const c0 = s.model.cols[0];
    const entries: [string, number, number, string][] = [
      ['F2', c0.foF2, c0.hmF2, '#a6b0ff'],
      ['F1', c0.foF1, c0.hmF1, '#6fe3ff'],
      ['E', c0.foE, c0.hmE, '#ffb45c'],
      ['D', c0.foD > 0.08 ? c0.foD : 0, c0.hmD, '#ff8a8a'],
    ];
    let lastY = -Infinity;
    for (const [n, fo, hm, col] of entries) {
      if (fo <= 0.05) continue;
      let y = M.t + ph - (hm / H_MAX) * ph;
      if (y - lastY < 15) y = lastY + 15;
      lastY = y;
      label(ctx, `${n} ${fo.toFixed(1)} MHz`, M.l + 6, y, { size: 10, color: col });
    }
    label(ctx, s.call || 'Station', M.l + 4, M.t + ph - 14, { size: 11, color: '#5cc8ff' });
  }
}
