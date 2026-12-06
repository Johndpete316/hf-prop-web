import './styles.css';
import { CIRCUMFERENCE, bearing, distance, gridToLatLon, kmToMiles, type LatLon } from './physics/geo';
import {
  PathModel,
  column,
  hmFromM3000,
  solarState,
  sunspotNumber,
  type IonoOptions,
} from './physics/ionosphere';
import type { RayResult } from './physics/raytrace';
import { dipoleTakeoff } from './physics/raytrace';
import type { BestAngleResult, MufLufResult } from './physics/search';
import { MODE_INFO, RATING_LABEL, noiseDbm, sUnits, signalAt, type SignalAtLanding } from './physics/signal';
import { findElevationCrossing, illumination, solarElevation, solarNoon } from './physics/sun';
import type { ModelSetup, WorkerRequest, WorkerResponse } from './physics/worker';
import { fetchSpaceWeather } from './live/noaa';
import { fetchIonosondes, liveCorrection, type IonosondeStation, type LiveCorrection } from './live/ionosonde';
import { defaultState, loadState, saveState, type AppState } from './state';
import { CrossSection } from './ui/crossSection';
import { Unrolled } from './ui/unrolled';
import { WorldMap } from './ui/worldMap';
import { buildFpGrid, densityGradientCss, setupCanvas, ILLUM_COLOR, LAYER_RGB, type FpGrid } from './ui/render-common';
import { outcomeText, renderHopTable, renderRayTable } from './ui/tables';
import type { SceneData, View } from './ui/scene';
import TraceWorker from './physics/worker?worker';

// ---------- DOM helpers ----------
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const inp = (id: string) => $<HTMLInputElement>(id);
const sel = (id: string) => $<HTMLSelectElement>(id);

let state: AppState = loadState();

// ---------- derived values ----------
interface Derived {
  station: LatLon | null;
  target: LatLon | null;
  targetKm: number | null;
  azimuth: number;
  iono: IonoOptions;
  elevations: number[];
  liveNote: string;
}

let ionosondes: IonosondeStation[] = [];
let lastLive: LiveCorrection | null = null;

function derive(): Derived {
  const station = gridToLatLon(state.grid);
  const target = state.aimGrid ? gridToLatLon(state.aimGrid) : null;
  let azimuth = state.azimuth;
  let targetKm: number | null = null;
  if (station && target) {
    const d = distance(station, target);
    const b = bearing(station, target);
    if (state.aimOn) {
      azimuth = state.longPath ? (b + 180) % 360 : b;
      targetKm = state.longPath ? CIRCUMFERENCE - d : d;
    }
  }
  const base: IonoOptions = { sfi: state.sfi, kp: state.kp, f2Scale: 1, hmOffset: 0 };
  let iono = base;
  let liveNote = '';
  if (station && state.source === 'manual') {
    const c = column(station, solarState(state.timeMs), base);
    const f2Scale = state.manualFoF2 / c.foF2;
    const m = state.manualMuf / state.manualFoF2;
    const hm = hmFromM3000(m, state.manualFoF2 / Math.max(c.foE, 0.5), sunspotNumber(state.sfi));
    iono = { ...base, f2Scale, hmOffset: Math.max(-120, Math.min(150, hm - c.hmF2)) };
  } else if (station && state.source === 'live' && ionosondes.length) {
    lastLive = liveCorrection(ionosondes, station, state.timeMs, base);
    if (lastLive) iono = { ...base, f2Scale: lastLive.f2Scale, hmOffset: lastLive.hmOffset };
    if (Math.abs(state.timeMs - Date.now()) > 3 * 3600000) liveNote = 'Live data describes the sky now; you are viewing a different time.';
  }
  let elevations: number[];
  if (state.angleMode === 'fan') {
    const a = Math.max(0.5, Math.min(state.fanFrom, state.fanTo));
    const b = Math.min(89, Math.max(state.fanFrom, state.fanTo));
    const st = Math.max(0.5, state.fanStep);
    elevations = [];
    for (let e = a; e <= b + 1e-9 && elevations.length < 60; e += st) elevations.push(Math.round(e * 100) / 100);
  } else if (state.angleMode === 'single') {
    elevations = [Math.max(0.5, Math.min(89, state.single))];
  } else {
    elevations = [Math.round(dipoleTakeoff(state.freq, state.dipoleH) * 10) / 10];
  }
  return { station, target, targetKm, azimuth, iono, elevations, liveNote };
}

// ---------- worker ----------
const worker = new TraceWorker();
let reqId = 0;
let traceInFlight = false;
let tracePending = false;
const toolWaiters = new Map<number, (r: WorkerResponse) => void>();

let current: {
  model: PathModel;
  grid: FpGrid;
  rays: RayResult[];
  signals: SignalAtLanding[][];
  d: Derived;
  ms: number;
} | null = null;
let pendingScene: { model: PathModel; grid: FpGrid; d: Derived } | null = null;

worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
  const msg = e.data;
  const waiter = toolWaiters.get(msg.id);
  if (waiter) {
    toolWaiters.delete(msg.id);
    waiter(msg);
    return;
  }
  if (msg.kind === 'trace') {
    traceInFlight = false;
    $('busy').hidden = true;
    if (pendingScene) {
      const { model, grid, d } = pendingScene;
      const signals = msg.rays.map((r) => r.landings.map((l) => signalAt(l, state.freq, state.sig)));
      current = { model, grid, rays: msg.rays, signals, d, ms: msg.ms };
      if (state.selected >= msg.rays.length) state.selected = Math.max(0, msg.rays.length - 1);
      updateResults();
      requestRender();
    }
    if (tracePending) {
      tracePending = false;
      startTrace();
    } else if (playing) {
      scheduleNextFrame();
    }
  } else if (msg.kind === 'error') {
    traceInFlight = false;
    $('busy').hidden = true;
    $('toolOut').textContent = `Error: ${msg.message}`;
  }
};

function setupFor(d: Derived): ModelSetup | null {
  if (!d.station) return null;
  return { station: d.station, azimuth: d.azimuth, timeMs: state.timeMs, iono: d.iono };
}

function startTrace() {
  const d = derive();
  const setup = setupFor(d);
  if (!setup) return;
  if (traceInFlight) {
    tracePending = true;
    return;
  }
  const model = new PathModel(setup.station, setup.azimuth, setup.timeMs, setup.iono);
  pendingScene = { model, grid: buildFpGrid(model), d };
  traceInFlight = true;
  $('busy').hidden = playing;
  const req: WorkerRequest = {
    id: ++reqId,
    kind: 'trace',
    setup,
    freqMHz: state.freq,
    elevations: d.elevations,
    roughnessDb: state.roughness,
  };
  worker.postMessage(req);
  updateStatus(model, d);
}

function askWorker(req: WorkerRequest): Promise<WorkerResponse> {
  return new Promise((resolve) => {
    toolWaiters.set(req.id, resolve);
    worker.postMessage(req);
  });
}

let traceQueued = false;
function update() {
  saveStateSoon();
  refreshInfo();
  if (traceQueued) return;
  traceQueued = true;
  requestAnimationFrame(() => {
    traceQueued = false;
    startTrace();
  });
}

let saveTimer = 0;
function saveStateSoon() {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => saveState(state), 300);
}

// ---------- rendering ----------
const canvas = $<HTMLCanvasElement>('view');
const views: Record<AppState['view'], View> = {
  cross: new CrossSection(),
  unrolled: new Unrolled(),
  map: new WorldMap(),
};
let renderQueued = false;
function requestRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    render();
  });
}

function scene(): SceneData | null {
  if (!current || !current.d.station) return null;
  return {
    model: current.model,
    grid: current.grid,
    rays: current.rays,
    selected: state.selected,
    signals: current.signals,
    call: state.call,
    station: current.d.station,
    target: current.d.target,
    targetKm: current.d.targetKm,
    azimuth: current.d.azimuth,
    timeMs: current.model.timeMs,
    shading: state.shading,
    exaggeration: state.exaggeration,
    range: state.range,
    mapProj: state.mapProj,
  };
}

function render() {
  const { ctx, w, h } = setupCanvas(canvas);
  const s = scene();
  if (!s) {
    ctx.fillStyle = '#070b17';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#8d9abb';
    ctx.font = '14px system-ui';
    ctx.textAlign = 'center';
    ctx.fillText('Enter a valid grid square for your station.', w / 2, h / 2);
    return;
  }
  views[state.view].draw(ctx, w, h, s);
}

new ResizeObserver(() => requestRender()).observe($('canvasWrap'));

// Pointer interaction
let drag: { x: number; y: number; moved: boolean; id: number } | null = null;
canvas.addEventListener('pointerdown', (e) => {
  drag = { x: e.clientX, y: e.clientY, moved: false, id: e.pointerId };
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const dx = e.clientX - drag.x;
  const dy = e.clientY - drag.y;
  if (!drag.moved && Math.hypot(dx, dy) < 4) return;
  drag.moved = true;
  const v = views[state.view];
  if (v.pan) {
    v.pan(dx, dy);
    drag.x = e.clientX;
    drag.y = e.clientY;
    requestRender();
  }
});
canvas.addEventListener('pointerup', (e) => {
  if (drag && !drag.moved) {
    const s = scene();
    if (s) {
      const r = canvas.getBoundingClientRect();
      const i = views[state.view].hitTest(e.clientX - r.left, e.clientY - r.top, s);
      if (i >= 0) selectRay(i);
    }
  }
  drag = null;
});
canvas.addEventListener(
  'wheel',
  (e) => {
    const v = views[state.view];
    if (!v.zoomAt) return;
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    v.zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.0015));
    requestRender();
  },
  { passive: false },
);
canvas.addEventListener('dblclick', () => {
  views[state.view].reset?.();
  requestRender();
});

function selectRay(i: number) {
  state.selected = i;
  saveStateSoon();
  updateResults();
  requestRender();
}

// ---------- status & results ----------
function updateStatus(model: PathModel, d: Derived) {
  const c = model.cols[0];
  const el = d.station ? solarElevation(d.station, state.timeMs) : 0;
  const ill = illumination(el);
  const illLabel = { day: 'Daylight', grey: 'Grey line', night: 'Night' }[ill];
  const src = { model: 'Model', manual: 'Your foF2/MUF', live: 'Live ionosonde' }[state.source];
  $('status').innerHTML = [
    `<span class="chip ${ill}"><b>${illLabel}</b> · sun ${el.toFixed(0)}°</span>`,
    `<span class="chip">foF2 <b>${c.foF2.toFixed(1)}</b> MHz</span>`,
    `<span class="chip">MUF(3000) <b>${(c.foF2 * c.m3000).toFixed(1)}</b> MHz</span>`,
    `<span class="chip">hmF2 <b>${Math.round(c.hmF2)}</b> km</span>`,
    c.foF1 > 0 ? `<span class="chip">foF1 <b>${c.foF1.toFixed(1)}</b></span>` : '',
    `<span class="chip">foE <b>${c.foE.toFixed(1)}</b></span>`,
    `<span class="chip">SFI ${state.sfi} · Kp ${state.kp} · ${src}</span>`,
  ].join('');
}

function updateResults() {
  if (!current) return;
  const { rays, signals } = current;
  const ray = rays[state.selected];
  const sigs = signals[state.selected] ?? [];
  renderHopTable($<HTMLTableElement>('hopTable'), ray, sigs);
  renderRayTable($<HTMLTableElement>('rayTable'), rays, signals, state.selected, selectRay);
  const noise = noiseDbm(state.freq, state.sig.noise, state.sig.mode);
  if (ray) {
    $('hopTitle').textContent = `Hops — ray at ${ray.elevation.toFixed(1)}° on ${state.freq} MHz`;
    let best = -1;
    sigs.forEach((s, i) => {
      if (best < 0 || s.dbm > sigs[best].dbm) best = i;
    });
    const bestTxt =
      best >= 0
        ? `Strongest landing: <b>hop ${best + 1}</b>, ${sigs[best].s} (${sigs[best].dbm.toFixed(1)} dBm, SNR ${sigs[best].snr >= 0 ? '+' : ''}${sigs[best].snr.toFixed(1)} dB, ${RATING_LABEL[sigs[best].rating].toLowerCase()}).`
        : '';
    $('raySummary').innerHTML =
      `<b>${outcomeText(ray)}.</b> ${bestTxt} Noise at the receiver: <b>${sUnits(noise)}</b> (${noise.toFixed(1)} dBm in ${MODE_INFO[state.sig.mode].label}). ` +
      `Traced ${rays.length} ray${rays.length > 1 ? 's' : ''} in ${current.ms.toFixed(0)} ms.`;
  }
}

function updateLegend() {
  const lg = $('legend');
  const ground = (['day', 'grey', 'night'] as const)
    .map((k) => `<span><span class="sw" style="background:${ILLUM_COLOR[k]}"></span>${{ day: 'Day', grey: 'Grey line', night: 'Night' }[k]}</span>`)
    .join(' &nbsp;');
  let top = '';
  if (state.view === 'map') {
    top = `<div>Shaded: night · orange band: grey line</div>`;
  } else if (state.shading === 'density') {
    top = `<div>Plasma frequency (MHz)</div><div class="bar" style="background:${densityGradientCss()}"></div>
      <div class="ticks"><span>0</span><span>4</span><span>8</span><span>12</span><span>16</span></div>`;
  } else {
    top = `<div>${['D', 'E', 'F1', 'F2']
      .map((n, i) => `<span class="sw" style="background:rgb(${LAYER_RGB[i].join(',')})"></span>${n}`)
      .join(' &nbsp;')}</div>`;
  }
  lg.innerHTML = `${top}<div style="margin-top:4px">${ground}</div><div style="margin-top:2px">- - - ducted (chordal hop)</div>`;
  $('canvasHint').textContent = views[state.view].hint;
}

// ---------- inputs ----------
function fmtDate(ms: number) {
  return new Date(ms).toISOString().slice(0, 10);
}
function fmtTime(ms: number) {
  return new Date(ms).toISOString().slice(11, 16);
}
function dayStart(ms: number) {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

function populate() {
  inp('call').value = state.call;
  inp('grid').value = state.grid;
  inp('aimGrid').value = state.aimGrid;
  inp('aimOn').checked = state.aimOn;
  inp('longPath').checked = state.longPath;
  inp('azimuth').value = String(Math.round(derive().azimuth * 10) / 10);
  syncTimeInputs();
  document.querySelectorAll<HTMLInputElement>('input[name=source]').forEach((r) => (r.checked = r.value === state.source));
  document.querySelectorAll<HTMLInputElement>('input[name=shading]').forEach((r) => (r.checked = r.value === state.shading));
  document.querySelectorAll<HTMLInputElement>('input[name=angleMode]').forEach((r) => (r.checked = r.value === state.angleMode));
  inp('sfi').value = String(state.sfi);
  inp('kp').value = String(state.kp);
  inp('manualFoF2').value = String(state.manualFoF2);
  inp('manualMuf').value = String(state.manualMuf);
  inp('roughness').value = String(state.roughness);
  inp('freq').value = String(state.freq);
  syncBand();
  inp('fanFrom').value = String(state.fanFrom);
  inp('fanTo').value = String(state.fanTo);
  inp('fanStep').value = String(state.fanStep);
  inp('single').value = String(state.single);
  inp('dipoleH').value = String(state.dipoleH);
  inp('powerW').value = String(state.sig.powerW);
  inp('txGainDbi').value = String(state.sig.txGainDbi);
  inp('rxGainDbi').value = String(state.sig.rxGainDbi);
  inp('otherLossDb').value = String(state.sig.otherLossDb);
  sel('mode').value = state.sig.mode;
  sel('noise').value = state.sig.noise;
  sel('exaggeration').value = String(state.exaggeration);
  sel('range').value = String(state.range);
  sel('mapProj').value = state.mapProj;
  syncVisibility();
  refreshInfo();
}

function syncTimeInputs() {
  inp('date').value = fmtDate(state.timeMs);
  inp('time').value = fmtTime(state.timeMs);
  const min = Math.round((state.timeMs - dayStart(state.timeMs)) / 60000);
  inp('daySlider').value = String(min);
  $('timeLabel').textContent = `${fmtTime(state.timeMs)} UTC`;
}

function syncBand() {
  const b = sel('band');
  const match = [...b.options].find((o) => o.value && Math.abs(Number(o.value) - state.freq) < 0.6);
  b.value = match ? match.value : '';
}

function syncVisibility() {
  $('manualBox').hidden = state.source !== 'manual';
  $('liveBox').hidden = state.source !== 'live';
  $('fanBox').hidden = state.angleMode !== 'fan';
  $('singleBox').hidden = state.angleMode !== 'single';
  $('dipoleBox').hidden = state.angleMode !== 'dipole';
  inp('azimuth').disabled = state.aimOn && !!gridToLatLon(state.aimGrid);
  document.querySelectorAll<HTMLButtonElement>('.tabs button[role=tab]').forEach((b) => {
    b.setAttribute('aria-selected', String(b.dataset.view === state.view));
  });
  $('exagBox').hidden = state.view !== 'cross';
  $('rangeBox').hidden = state.view !== 'unrolled';
  $('projBox').hidden = state.view !== 'map';
  updateLegend();
}

function refreshInfo() {
  const d = derive();
  $('gridInfo').innerHTML = d.station
    ? `${Math.abs(d.station.lat).toFixed(2)}°${d.station.lat >= 0 ? 'N' : 'S'} ${Math.abs(d.station.lon).toFixed(2)}°${d.station.lon >= 0 ? 'E' : 'W'}`
    : '<span class="r-below">Invalid grid square</span>';
  if (d.station && d.target) {
    const dist = distance(d.station, d.target);
    const b = bearing(d.station, d.target);
    $('aimInfo').innerHTML = `${state.aimGrid.toUpperCase()}: <b>${Math.round(dist).toLocaleString()} km</b> (${Math.round(kmToMiles(dist)).toLocaleString()} mi), short path ${b.toFixed(0)}°, long path ${((b + 180) % 360).toFixed(0)}° / ${Math.round(CIRCUMFERENCE - dist).toLocaleString()} km`;
  } else {
    $('aimInfo').textContent = state.aimGrid ? 'Target grid not recognised.' : '';
  }
  if (state.aimOn && d.target) inp('azimuth').value = String(Math.round(d.azimuth * 10) / 10);
  $('dipoleInfo').innerHTML = `Main lobe ≈ <b>${dipoleTakeoff(state.freq, state.dipoleH).toFixed(1)}°</b> on ${state.freq} MHz`;
  const n = noiseDbm(state.freq, state.sig.noise, state.sig.mode);
  $('noiseInfo').innerHTML = `Noise at the receiver: <b>${n.toFixed(1)} dBm (${sUnits(n)})</b> in ${MODE_INFO[state.sig.mode].label}`;
  $('roughLabel').textContent = `${state.roughness} dB`;
  if (state.source === 'live') renderLiveInfo(d.liveNote);
}

function renderLiveInfo(note: string) {
  const box = $('liveInfo');
  if (!ionosondes.length) {
    box.innerHTML = 'No ionosonde data loaded yet.';
    return;
  }
  if (!lastLive) return;
  const list = lastLive.used
    .map((s) => `${s.name} (${Math.round(s.distKm).toLocaleString()} km): foF2 <b>${s.fof2.toFixed(1)}</b> vs model ${s.modelFoF2.toFixed(1)}, ${s.ageMin} min old`)
    .join('<br>');
  box.innerHTML = `Model scaled <b>×${lastLive.f2Scale.toFixed(2)}</b>, hmF2 ${lastLive.hmOffset >= 0 ? '+' : ''}${lastLive.hmOffset.toFixed(0)} km from:<br>${list}${note ? `<br><span class="r-weak">${note}</span>` : ''}`;
}

const num = (id: string, fallback: number) => {
  const v = Number(inp(id).value);
  return Number.isFinite(v) && inp(id).value !== '' ? v : fallback;
};

function bindInputs() {
  const on = (id: string, ev: string, fn: () => void) => $(id).addEventListener(ev, fn);
  on('call', 'input', () => {
    state.call = inp('call').value.toUpperCase();
    update();
  });
  on('grid', 'input', () => {
    state.grid = inp('grid').value.trim();
    update();
  });
  on('aimGrid', 'input', () => {
    state.aimGrid = inp('aimGrid').value.trim();
    syncVisibility();
    update();
  });
  on('aimOn', 'change', () => {
    state.aimOn = inp('aimOn').checked;
    syncVisibility();
    update();
  });
  on('longPath', 'change', () => {
    state.longPath = inp('longPath').checked;
    update();
  });
  on('azimuth', 'input', () => {
    state.azimuth = ((num('azimuth', state.azimuth) % 360) + 360) % 360;
    update();
  });
  const setTimeFromInputs = () => {
    const [y, m, d] = inp('date').value.split('-').map(Number);
    const [hh, mm] = inp('time').value.split(':').map(Number);
    if ([y, m, d, hh, mm].every(Number.isFinite)) {
      state.timeMs = Date.UTC(y, m - 1, d, hh, mm);
      syncTimeInputs();
      update();
    }
  };
  on('date', 'change', setTimeFromInputs);
  on('time', 'change', setTimeFromInputs);
  on('daySlider', 'input', () => {
    state.timeMs = dayStart(state.timeMs) + Number(inp('daySlider').value) * 60000;
    syncTimeInputs();
    update();
  });
  document.querySelectorAll<HTMLButtonElement>('[data-time]').forEach((b) =>
    b.addEventListener('click', () => setPresetTime(b.dataset.time!)),
  );
  on('play', 'click', togglePlay);

  document.querySelectorAll<HTMLInputElement>('input[name=source]').forEach((r) =>
    r.addEventListener('change', () => {
      state.source = r.value as AppState['source'];
      syncVisibility();
      if (state.source === 'live' && !ionosondes.length) loadIonosondes();
      update();
    }),
  );
  document.querySelectorAll<HTMLInputElement>('input[name=shading]').forEach((r) =>
    r.addEventListener('change', () => {
      state.shading = r.value as AppState['shading'];
      updateLegend();
      saveStateSoon();
      requestRender();
    }),
  );
  document.querySelectorAll<HTMLInputElement>('input[name=angleMode]').forEach((r) =>
    r.addEventListener('change', () => {
      state.angleMode = r.value as AppState['angleMode'];
      state.selected = 0;
      syncVisibility();
      update();
    }),
  );
  const numBind = (id: string, set: (v: number) => void, get: () => number) =>
    on(id, 'input', () => {
      set(num(id, get()));
      update();
    });
  numBind('sfi', (v) => (state.sfi = Math.max(50, Math.min(400, v))), () => state.sfi);
  numBind('kp', (v) => (state.kp = Math.max(0, Math.min(9, v))), () => state.kp);
  numBind('manualFoF2', (v) => (state.manualFoF2 = Math.max(0.5, v)), () => state.manualFoF2);
  numBind('manualMuf', (v) => (state.manualMuf = Math.max(1, v)), () => state.manualMuf);
  numBind('roughness', (v) => (state.roughness = v), () => state.roughness);
  numBind('freq', (v) => {
    state.freq = Math.max(1, Math.min(60, v));
    syncBand();
  }, () => state.freq);
  on('band', 'change', () => {
    const v = Number(sel('band').value);
    if (v) {
      state.freq = v;
      inp('freq').value = String(v);
      update();
    }
  });
  numBind('fanFrom', (v) => (state.fanFrom = v), () => state.fanFrom);
  numBind('fanTo', (v) => (state.fanTo = v), () => state.fanTo);
  numBind('fanStep', (v) => (state.fanStep = v), () => state.fanStep);
  numBind('single', (v) => (state.single = v), () => state.single);
  numBind('dipoleH', (v) => (state.dipoleH = Math.max(0.5, v)), () => state.dipoleH);
  numBind('powerW', (v) => (state.sig.powerW = Math.max(0.01, v)), () => state.sig.powerW);
  numBind('txGainDbi', (v) => (state.sig.txGainDbi = v), () => state.sig.txGainDbi);
  numBind('rxGainDbi', (v) => (state.sig.rxGainDbi = v), () => state.sig.rxGainDbi);
  numBind('otherLossDb', (v) => (state.sig.otherLossDb = v), () => state.sig.otherLossDb);
  on('mode', 'change', () => {
    state.sig.mode = sel('mode').value as AppState['sig']['mode'];
    update();
  });
  on('noise', 'change', () => {
    state.sig.noise = sel('noise').value as AppState['sig']['noise'];
    update();
  });
  // Signal settings don't need a re-trace, but recomputing is cheap enough to keep one path.

  document.querySelectorAll<HTMLButtonElement>('.tabs button[role=tab]').forEach((b) =>
    b.addEventListener('click', () => {
      state.view = b.dataset.view as AppState['view'];
      syncVisibility();
      saveStateSoon();
      requestRender();
    }),
  );
  on('exaggeration', 'change', () => {
    state.exaggeration = Number(sel('exaggeration').value);
    saveStateSoon();
    requestRender();
  });
  on('range', 'change', () => {
    state.range = Number(sel('range').value);
    saveStateSoon();
    requestRender();
  });
  on('mapProj', 'change', () => {
    state.mapProj = sel('mapProj').value as AppState['mapProj'];
    saveStateSoon();
    requestRender();
  });

  on('fetchNoaa', 'click', loadNoaa);
  on('fetchIono', 'click', loadIonosondes);
  on('findBest', 'click', runBestAngle);
  on('findMuf', 'click', runMufLuf);
  on('copyLink', 'click', async () => {
    saveState(state);
    try {
      await navigator.clipboard.writeText(location.href);
      $('toolOut').textContent = 'Link copied to the clipboard.';
    } catch {
      $('toolOut').textContent = 'Copy failed; use the address bar.';
    }
  });
  on('reset', 'click', () => {
    localStorage.clear();
    state = defaultState();
    history.replaceState(null, '', location.pathname);
    populate();
    update();
  });
  on('sidebarToggle', 'click', () => $('sidebar').classList.toggle('open'));
}

function setPresetTime(kind: string) {
  const st = gridToLatLon(state.grid);
  if (!st) return;
  const day = dayStart(state.timeMs);
  let t: number | null = null;
  if (kind === 'now') t = Math.round(Date.now() / 60000) * 60000;
  else if (kind === 'noon') t = solarNoon(st.lon, day);
  else if (kind === 'midnight') {
    t = solarNoon(st.lon, day) + 12 * 3600000;
    if (t >= day + 86400000) t -= 86400000;
  } else if (kind === 'dawn') t = findElevationCrossing(st, day, 0, true);
  else if (kind === 'dusk') t = findElevationCrossing(st, day, 0, false);
  if (t == null) {
    $('toolOut').textContent = 'The sun does not cross the horizon at your station on this date.';
    return;
  }
  state.timeMs = t;
  syncTimeInputs();
  update();
}

// ---------- animation ----------
let playing = false;
let playStart = 0;
let lastFrame = 0;
function togglePlay() {
  playing = !playing;
  $('play').textContent = playing ? '❚❚ Pause' : '▶ 24 h';
  if (playing) {
    playStart = state.timeMs;
    lastFrame = 0;
    scheduleNextFrame();
  }
}
function scheduleNextFrame() {
  const wait = Math.max(0, 70 - (performance.now() - lastFrame));
  setTimeout(() => {
    if (!playing) return;
    lastFrame = performance.now();
    state.timeMs += Number(sel('playSpeed').value) * 60000;
    if (state.timeMs - playStart >= 86400000) {
      state.timeMs = playStart;
      togglePlay();
    }
    syncTimeInputs();
    refreshInfo();
    saveStateSoon();
    startTrace();
  }, wait);
}

// ---------- live data ----------
async function loadNoaa() {
  const btn = $<HTMLButtonElement>('fetchNoaa');
  btn.disabled = true;
  try {
    const sw = await fetchSpaceWeather();
    state.sfi = sw.sfi;
    state.kp = Math.round(sw.kp * 100) / 100;
    inp('sfi').value = String(state.sfi);
    inp('kp').value = String(state.kp);
    $('toolOut').innerHTML = `NOAA: SFI <b>${sw.sfi}</b> (${sw.sfiTime.replace('T', ' ').slice(0, 16)} UTC), Kp <b>${state.kp}</b> (${sw.kpTime.replace('T', ' ').slice(0, 16)} UTC)`;
    update();
  } catch (e) {
    $('toolOut').textContent = `Couldn't reach NOAA: ${String(e)}`;
  } finally {
    btn.disabled = false;
  }
}

async function loadIonosondes() {
  const btn = $<HTMLButtonElement>('fetchIono');
  btn.disabled = true;
  $('liveInfo').textContent = 'Fetching ionosonde data…';
  try {
    ionosondes = await fetchIonosondes();
    if (!ionosondes.length) $('liveInfo').textContent = 'No recent ionosonde reports available.';
    update();
  } catch (e) {
    $('liveInfo').textContent = `Couldn't load ionosondes: ${String(e)}`;
  } finally {
    btn.disabled = false;
  }
}

// ---------- tools ----------
async function runBestAngle() {
  const d = derive();
  const setup = setupFor(d);
  if (!setup || d.targetKm == null) {
    $('toolOut').textContent = 'Enter a target grid under "Aim at" and tick "Point beam at target".';
    return;
  }
  const btn = $<HTMLButtonElement>('findBest');
  btn.disabled = true;
  $('toolOut').textContent = 'Searching take-off angles…';
  const res = await askWorker({
    id: ++reqId, kind: 'best', setup, freqMHz: state.freq, targetKm: d.targetKm, sig: state.sig, roughnessDb: state.roughness,
  });
  btn.disabled = false;
  if (res.kind !== 'best') return;
  const r: BestAngleResult = res.result;
  if (!r.found || !r.landing) {
    $('toolOut').innerHTML = `No take-off angle between 1° and 50° brings ${state.freq} MHz back to Earth near the target.`;
    return;
  }
  state.angleMode = 'single';
  state.single = r.elevation;
  state.selected = 0;
  inp('single').value = String(r.elevation);
  document.querySelectorAll<HTMLInputElement>('input[name=angleMode]').forEach((x) => (x.checked = x.value === 'single'));
  syncVisibility();
  const s = r.signal!;
  $('toolOut').innerHTML = `Best take-off <b>${r.elevation}°</b>: hop ${r.landing.hop} lands ${Math.round(r.landing.groundKm).toLocaleString()} km out (${Math.round(r.errorKm)} km from target) at <b>${s.s}</b>, SNR ${s.snr >= 0 ? '+' : ''}${s.snr.toFixed(1)} dB — <span class="r-${s.rating}">${RATING_LABEL[s.rating]}</span>.`;
  update();
}

async function runMufLuf() {
  const d = derive();
  const setup = setupFor(d);
  const ray = current?.rays[state.selected];
  if (!setup || !ray) return;
  const btn = $<HTMLButtonElement>('findMuf');
  btn.disabled = true;
  $('toolOut').textContent = `Sweeping frequencies at ${ray.elevation}°…`;
  const res = await askWorker({ id: ++reqId, kind: 'muf', setup, elevation: ray.elevation, sig: state.sig, roughnessDb: state.roughness });
  btn.disabled = false;
  if (res.kind !== 'muf') return;
  const r: MufLufResult = res.result;
  if (r.muf == null) {
    $('toolOut').textContent = `At ${ray.elevation}° no frequency returns to Earth.`;
    return;
  }
  $('toolOut').innerHTML = `At <b>${ray.elevation}°</b>: highest usable <b>${r.muf.toFixed(2)} MHz</b>${r.mufLandingKm ? ` (lands ${Math.round(r.mufLandingKm).toLocaleString()} km)` : ''}, lowest usable <b>${r.luf != null ? r.luf.toFixed(2) + ' MHz' : 'none (all below noise)'}</b> for ${state.sig.mode}.`;
}

// ---------- boot ----------
const freshVisit = !location.hash;
populate();
bindInputs();
update();
if (freshVisit) loadNoaa();
if (state.source === 'live') loadIonosondes();
