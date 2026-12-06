// Globe slice along the beam heading, with exaggerated altitude.
import { R_EARTH } from '../physics/geo';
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

const TWO_PI = Math.PI * 2;

export class CrossSection implements View {
  zoom = 1;
  panX = 0;
  panY = 0;
  hint = 'Scroll to zoom · drag to pan · double-click to reset · click a ray to select it';
  private off = document.createElement('canvas');
  private offKey = '';
  private geom = { cx: 0, cy: 0, Rpx: 1, k: 4, w: 1, h: 1 };

  private layout(w: number, h: number, k: number) {
    const base = Math.min(w, h);
    const Rpx = ((0.46 * base) / (1 + (k * (H_MAX + 60)) / R_EARTH)) * this.zoom;
    this.geom = { cx: w / 2 + this.panX, cy: h / 2 + this.panY, Rpx, k, w, h };
  }

  private project: Project = (theta, hKm) => {
    const { cx, cy, Rpx, k } = this.geom;
    const rho = Rpx * (1 + (k * hKm) / R_EARTH);
    return [cx + rho * Math.sin(theta), cy - rho * Math.cos(theta)];
  };

  /** Screen point at (θ, h) pushed `px` pixels further out along the radius. */
  private radial(theta: number, h: number, px: number): [number, number] {
    const [x, y] = this.project(theta, h);
    return [x + px * Math.sin(theta), y - px * Math.cos(theta)];
  }

  zoomAt(x: number, y: number, factor: number) {
    const nz = Math.min(60, Math.max(0.5, this.zoom * factor));
    const f = nz / this.zoom;
    const { cx, cy, w, h } = this.geom;
    this.panX = x - (x - cx) * f - w / 2;
    this.panY = y - (y - cy) * f - h / 2;
    this.zoom = nz;
  }
  pan(dx: number, dy: number) {
    this.panX += dx;
    this.panY += dy;
  }
  reset() {
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
  }

  hitTest(x: number, y: number, s: SceneData) {
    return hitTestRay(s.rays, this.project, x, y);
  }

  private raster(ctx: CanvasRenderingContext2D, s: SceneData) {
    const { cx, cy, Rpx, k, w, h } = this.geom;
    const scale = 0.5;
    const key = [s.model.timeMs, s.model.azimuth, s.model.station.lat, s.model.station.lon, s.model.opt.sfi,
      s.model.opt.kp, s.model.opt.f2Scale, s.model.opt.hmOffset, s.shading, cx, cy, Rpx, k, w, h].join('|');
    if (key !== this.offKey) {
      this.offKey = key;
      const W = Math.ceil(w * scale);
      const H = Math.ceil(h * scale);
      this.off.width = W;
      this.off.height = H;
      const octx = this.off.getContext('2d')!;
      const img = octx.createImageData(W, H);
      const d = img.data;
      const g = s.grid;
      const rOut = Rpx * (1 + (k * H_MAX) / R_EARTH);
      const x0 = Math.max(0, Math.floor((cx - rOut) * scale));
      const x1 = Math.min(W, Math.ceil((cx + rOut) * scale));
      const y0 = Math.max(0, Math.floor((cy - rOut) * scale));
      const y1 = Math.min(H, Math.ceil((cy + rOut) * scale));
      const hPer = R_EARTH / (k * Rpx);
      for (let py = y0; py < y1; py++) {
        const dy = py / scale - cy;
        for (let px = x0; px < x1; px++) {
          const dx = px / scale - cx;
          const rho = Math.sqrt(dx * dx + dy * dy);
          const hk = (rho - Rpx) * hPer;
          if (hk < 0 || hk > H_MAX) continue;
          let th = Math.atan2(dx, -dy);
          if (th < 0) th += TWO_PI;
          const col = Math.min(g.nCols - 1, Math.round(th / g.step));
          shadeCell(g, col, hk, s.shading, d, (py * W + px) * 4);
        }
      }
      octx.putImageData(img, 0, 0);
    }
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.off, 0, 0, w, h);
  }

  draw(ctx: CanvasRenderingContext2D, w: number, h: number, s: SceneData) {
    this.layout(w, h, s.exaggeration);
    const { cx, cy, Rpx } = this.geom;
    ctx.fillStyle = '#070b17';
    ctx.fillRect(0, 0, w, h);

    // Earth
    const grad = ctx.createRadialGradient(cx, cy - Rpx * 0.3, Rpx * 0.1, cx, cy, Rpx);
    grad.addColorStop(0, '#16233f');
    grad.addColorStop(1, '#0d1730');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, Rpx, 0, TWO_PI);
    ctx.fill();

    this.raster(ctx, s);

    // Height rings
    ctx.save();
    ctx.setLineDash([2, 6]);
    ctx.strokeStyle = 'rgba(141,154,187,0.25)';
    ctx.lineWidth = 1;
    for (const hk of [100, 200, 300, 400, 500, 600]) {
      const r = Rpx * (1 + (s.exaggeration * hk) / R_EARTH);
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, TWO_PI);
      ctx.stroke();
    }
    ctx.restore();
    for (const hk of [100, 300, 500]) {
      const [x, y] = this.project(Math.PI, hk);
      label(ctx, `${hk} km`, x, y, { size: 9, color: '#8d9abb', align: 'center', bg: 'rgba(7,11,23,0.5)' });
    }

    // Ground illumination ring
    const g = s.grid;
    ctx.lineWidth = Math.max(4, 5 * Math.min(2, this.zoom));
    let start = 0;
    for (let i = 1; i <= g.nCols; i++) {
      if (i === g.nCols || g.illum[i] !== g.illum[start]) {
        ctx.strokeStyle = ILLUM_COLOR[g.illum[start]];
        ctx.beginPath();
        ctx.arc(cx, cy, Rpx, (start - 0.5) * g.step - Math.PI / 2, (i - 0.5) * g.step - Math.PI / 2);
        ctx.stroke();
        start = i;
      }
    }

    // Terminator lines
    const crossings = terminatorCrossings(g, TWO_PI).slice(0, 2);
    for (const c of crossings) {
      const [x0, y0] = this.project(c.theta, 0);
      const [x1, y1] = this.project(c.theta, H_MAX);
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = 'rgba(240,102,58,0.8)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
      ctx.restore();
      const [lx, ly] = this.radial(c.theta, H_MAX, 16);
      const col = s.model.columnAt(c.theta);
      label(ctx, `${c.to === 'night' ? 'Sunset' : 'Sunrise'} line · ${layerSummary(col)}`, lx, ly, {
        size: 10, align: 'center', color: '#ff9a62',
      });
    }

    // Rays
    drawRays(ctx, s.rays, s.selected, this.project);
    drawSelectedAnnotations(ctx, s.rays[s.selected], s.signals[s.selected] ?? [], this.project);

    // Mid-hop layer summary for the selected ray
    const sel = s.rays[s.selected];
    if (sel?.landings[0]) {
      const mid = sel.landings[0].theta / 2;
      const [mx, my] = this.radial(mid, H_MAX, 34);
      label(ctx, `Mid-hop 1 · ${layerSummary(s.model.columnAt(mid))}`, mx, my, { size: 10, align: 'center', color: '#a5d8ff' });
    }

    // Target flag
    if (s.targetKm != null) {
      const th = s.targetKm / R_EARTH;
      const [tx, ty] = this.project(th, 0);
      const [fx, fy] = this.project(th, 160 / s.exaggeration);
      ctx.strokeStyle = '#ffb84d';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(fx, fy);
      ctx.stroke();
      label(ctx, 'Target', fx, fy - 8, { size: 10, align: 'center', color: '#ffb84d' });
    }

    // Station + layer labels at the station
    const [sx, sy] = this.project(0, 0);
    ctx.fillStyle = '#5cc8ff';
    ctx.beginPath();
    ctx.moveTo(sx, sy - 10);
    ctx.lineTo(sx - 6, sy + 2);
    ctx.lineTo(sx + 6, sy + 2);
    ctx.closePath();
    ctx.fill();
    const c0 = s.model.cols[0];
    const items: { y: number; x: number; text: string; color: string }[] = [];
    const add = (name: string, fo: number, hm: number, color: string) => {
      if (fo <= 0.05) return;
      const [x, y] = this.project(-0.004 * Math.max(1, 3 / this.zoom), hm);
      items.push({ x, y, text: `${name} ${fo.toFixed(1)} MHz · ${Math.round(hm)} km`, color });
    };
    if (c0.foD > 0.08) add('D', c0.foD, c0.hmD, '#ff8a8a');
    add('E', c0.foE, c0.hmE, '#ffb45c');
    if (c0.foF1 > 0) add('F1', c0.foF1, c0.hmF1, '#6fe3ff');
    add('F2', c0.foF2, c0.hmF2, '#a6b0ff');
    items.sort((a, b) => b.y - a.y);
    for (let i = 1; i < items.length; i++) {
      if (items[i - 1].y - items[i].y < 15) items[i].y = items[i - 1].y - 15;
    }
    for (const it of items) label(ctx, it.text, it.x - 8, it.y, { align: 'right', size: 10, color: it.color });
    const [cxl, cyl] = this.radial(0, 0, -52);
    label(ctx, `${s.call || 'Station'} · heading ${s.azimuth.toFixed(0)}°`, cxl, cyl, { align: 'center', size: 12, color: '#5cc8ff' });
  }
}
