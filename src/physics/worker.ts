/// <reference lib="webworker" />
// Runs ray fans and searches off the main thread.
import { PathModel, type IonoOptions } from './ionosphere';
import { traceRay, type RayResult } from './raytrace';
import { findBestAngle, findMufLuf, type BestAngleResult, type MufLufResult } from './search';
import type { SignalSettings } from './signal';
import type { LatLon } from './geo';

export interface ModelSetup {
  station: LatLon;
  azimuth: number;
  timeMs: number;
  iono: IonoOptions;
}

export type WorkerRequest =
  | { id: number; kind: 'trace'; setup: ModelSetup; freqMHz: number; elevations: number[]; roughnessDb: number }
  | { id: number; kind: 'best'; setup: ModelSetup; freqMHz: number; targetKm: number; sig: SignalSettings; roughnessDb: number }
  | { id: number; kind: 'muf'; setup: ModelSetup; elevation: number; sig: SignalSettings; roughnessDb: number };

export type WorkerResponse =
  | { id: number; kind: 'trace'; rays: RayResult[]; ms: number }
  | { id: number; kind: 'best'; result: BestAngleResult }
  | { id: number; kind: 'muf'; result: MufLufResult }
  | { id: number; kind: 'error'; message: string };

let cacheKey = '';
let cached: PathModel | null = null;
function getModel(s: ModelSetup): PathModel {
  const key = JSON.stringify(s);
  if (key !== cacheKey || !cached) {
    cached = new PathModel(s.station, s.azimuth, s.timeMs, s.iono);
    cacheKey = key;
  }
  return cached;
}

const ctx = self as unknown as DedicatedWorkerGlobalScope;
ctx.onmessage = (e: MessageEvent<WorkerRequest>) => {
  const req = e.data;
  try {
    const model = getModel(req.setup);
    if (req.kind === 'trace') {
      const t0 = performance.now();
      const rays = req.elevations.map((el) =>
        traceRay(model, { freqMHz: req.freqMHz, elevationDeg: el, roughnessDb: req.roughnessDb }),
      );
      const msg: WorkerResponse = { id: req.id, kind: 'trace', rays, ms: performance.now() - t0 };
      ctx.postMessage(msg, rays.map((r) => r.pts.buffer as ArrayBuffer));
    } else if (req.kind === 'best') {
      const result = findBestAngle(model, req.freqMHz, req.targetKm, req.sig, req.roughnessDb);
      ctx.postMessage({ id: req.id, kind: 'best', result } satisfies WorkerResponse);
    } else {
      const result = findMufLuf(model, req.elevation, req.sig, req.roughnessDb);
      ctx.postMessage({ id: req.id, kind: 'muf', result } satisfies WorkerResponse);
    }
  } catch (err) {
    ctx.postMessage({ id: req.id, kind: 'error', message: String(err) } satisfies WorkerResponse);
  }
};
