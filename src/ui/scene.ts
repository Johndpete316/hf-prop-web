import type { LatLon } from '../physics/geo';
import type { PathModel } from '../physics/ionosphere';
import type { RayResult } from '../physics/raytrace';
import type { SignalAtLanding } from '../physics/signal';
import type { FpGrid } from './render-common';

export interface SceneData {
  model: PathModel;
  grid: FpGrid;
  rays: RayResult[];
  selected: number;
  signals: SignalAtLanding[][]; // per ray, per landing
  call: string;
  station: LatLon;
  target: LatLon | null;
  targetKm: number | null;
  azimuth: number;
  timeMs: number;
  shading: 'density' | 'layers';
  exaggeration: number;
  range: number;
  mapProj: 'equirect' | 'azimuthal';
}

export interface View {
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, s: SceneData): void;
  hitTest(x: number, y: number, s: SceneData): number;
  zoomAt?(x: number, y: number, factor: number): void;
  pan?(dx: number, dy: number): void;
  reset?(): void;
  hint: string;
}
