// Application state with URL-hash + localStorage persistence.
import { defaultSignal, type Mode, type NoiseEnv, type SignalSettings } from './physics/signal';

export type IonoSource = 'model' | 'manual' | 'live';
export type AngleMode = 'fan' | 'single' | 'dipole';
export type ViewTab = 'cross' | 'unrolled' | 'map';
export type Shading = 'density' | 'layers';
export type MapProj = 'equirect' | 'azimuthal';

export interface AppState {
  call: string;
  grid: string;
  aimGrid: string;
  aimOn: boolean;
  longPath: boolean;
  azimuth: number;
  timeMs: number;
  source: IonoSource;
  sfi: number;
  kp: number;
  manualFoF2: number;
  manualMuf: number;
  roughness: number;
  shading: Shading;
  freq: number;
  angleMode: AngleMode;
  fanFrom: number;
  fanTo: number;
  fanStep: number;
  single: number;
  dipoleH: number;
  selected: number; // index into the traced rays
  sig: SignalSettings;
  view: ViewTab;
  exaggeration: number;
  range: number; // unrolled view max distance (0 = auto)
  mapProj: MapProj;
}

export function defaultState(): AppState {
  const now = Date.now();
  return {
    call: 'AD8MP',
    grid: 'EN82nm',
    aimGrid: 'JN58',
    aimOn: true,
    longPath: false,
    azimuth: 50,
    timeMs: Math.round(now / 600000) * 600000,
    source: 'model',
    sfi: 150,
    kp: 2,
    manualFoF2: 8,
    manualMuf: 24,
    roughness: 0,
    shading: 'density',
    freq: 14.2,
    angleMode: 'fan',
    fanFrom: 2,
    fanTo: 30,
    fanStep: 2,
    single: 8,
    dipoleH: 10,
    selected: 3,
    sig: { ...defaultSignal },
    view: 'cross',
    exaggeration: 4,
    range: 0,
    mapProj: 'equirect',
  };
}

// Short keys for compact shareable URLs.
const KEYS: Record<string, keyof AppState> = {
  c: 'call', g: 'grid', a: 'aimGrid', ao: 'aimOn', lp: 'longPath', az: 'azimuth', t: 'timeMs',
  src: 'source', sfi: 'sfi', kp: 'kp', mf: 'manualFoF2', mm: 'manualMuf', ro: 'roughness',
  sh: 'shading', f: 'freq', am: 'angleMode', ff: 'fanFrom', ft: 'fanTo', fs: 'fanStep',
  el: 'single', dh: 'dipoleH', sel: 'selected', v: 'view', x: 'exaggeration', rg: 'range', mp: 'mapProj',
};
const SIG_KEYS: Record<string, keyof SignalSettings> = {
  pw: 'powerW', gt: 'txGainDbi', gr: 'rxGainDbi', ol: 'otherLossDb', md: 'mode', nz: 'noise',
};

export function encodeState(s: AppState): string {
  const p = new URLSearchParams();
  for (const [k, f] of Object.entries(KEYS)) p.set(k, String(s[f]));
  for (const [k, f] of Object.entries(SIG_KEYS)) p.set(k, String(s.sig[f]));
  return p.toString();
}

function coerce<T>(template: T, raw: string): T | undefined {
  if (typeof template === 'number') {
    const n = Number(raw);
    return Number.isFinite(n) ? (n as T) : undefined;
  }
  if (typeof template === 'boolean') return (raw === 'true') as T;
  return raw as T;
}

export function decodeState(str: string, base: AppState): AppState {
  const s: AppState = { ...base, sig: { ...base.sig } };
  const p = new URLSearchParams(str);
  for (const [k, f] of Object.entries(KEYS)) {
    const raw = p.get(k);
    if (raw === null) continue;
    const v = coerce(base[f], raw);
    if (v !== undefined) (s as unknown as Record<string, unknown>)[f] = v;
  }
  for (const [k, f] of Object.entries(SIG_KEYS)) {
    const raw = p.get(k);
    if (raw === null) continue;
    const v = coerce(base.sig[f], raw);
    if (v !== undefined) (s.sig as unknown as Record<string, unknown>)[f] = v;
  }
  // Validate enums
  if (!['model', 'manual', 'live'].includes(s.source)) s.source = 'model';
  if (!['fan', 'single', 'dipole'].includes(s.angleMode)) s.angleMode = 'fan';
  if (!['cross', 'unrolled', 'map'].includes(s.view)) s.view = 'cross';
  if (!['density', 'layers'].includes(s.shading)) s.shading = 'density';
  if (!['equirect', 'azimuthal'].includes(s.mapProj)) s.mapProj = 'equirect';
  if (!['SSB', 'CW', 'FT8'].includes(s.sig.mode)) s.sig.mode = 'SSB' as Mode;
  if (!['city', 'residential', 'rural', 'quiet'].includes(s.sig.noise)) s.sig.noise = 'residential' as NoiseEnv;
  return s;
}

const LS_KEY = 'atw-state-v1';

export function loadState(): AppState {
  const base = defaultState();
  const hash = location.hash.replace(/^#/, '');
  if (hash) return decodeState(hash, base);
  const saved = localStorage.getItem(LS_KEY);
  if (saved) {
    const s = decodeState(saved, base);
    s.timeMs = base.timeMs; // a fresh visit starts at "now"
    return s;
  }
  return base;
}

export function saveState(s: AppState) {
  const enc = encodeState(s);
  localStorage.setItem(LS_KEY, enc);
  history.replaceState(null, '', '#' + enc);
}
