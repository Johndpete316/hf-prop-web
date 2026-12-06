# Around the World — HF propagation ray tracer as a Cloudflare Pages web app

## Context
CLAUDE.md describes a Windows Go+HTML5 desktop app ("AroundTheWorld.exe") that ray-traces an HF signal from an amateur station through a sun-driven D/E/F1/F2 ionosphere: it shows hops, chordal ducting, escape to space, and up to one trip around the Earth, and it adds a link budget (dBm, S-units, SNR). The original source isn't in this repo (it only holds CLAUDE.md), so this is a fresh build of the same feature set as a **static, client-side web app** for Cloudflare Pages. All physics runs in the browser.

Decisions made:
- **Vite + TypeScript, no framework.** Canvas rendering, plain DOM sidebar, Vitest for physics tests.
- **One small Pages Function** (`/api/stations`) passes through prop.kc2g.com ionosonde JSON. That API sends no CORS headers (checked). NOAA SWPC (flux, Kp) sends `Access-Control-Allow-Origin: *`, so the browser fetches it directly.

## Libraries
- `d3-geo` + `topojson-client` + `world-atlas` (land-110m bundled at build time, so no runtime coastline download) for the world map, great circles and the terminator.
- No UI framework. Ray fans are traced in a **Web Worker** (native Vite `?worker` import) so the 24 h animation stays smooth.

## Project layout
```
package.json, vite.config.ts (dev proxy /api/stations → kc2g), tsconfig.json
index.html
functions/api/stations.ts     Pages Function: fetch kc2g, cache 5 min via cf cacheTtl, return JSON
public/_headers               cache/security headers
src/
  main.ts                     bootstrap, state store, wiring
  state.ts                    app state + URL-hash/localStorage persistence (shareable links)
  physics/
    geo.ts                    Maidenhead ⇄ lat/lon, great-circle destination/distance/bearing
    sun.ts                    NOAA solar position, zenith angle, per-height shadow cutoff (sunlit at h until depression ≈ acos(R/(R+h)))
    ionosphere.ts             Chapman layers D/E/F1/F2 → Ne(h) and fp(h) at (lat, lon, UTC)
    raytrace.ts               2-D Hamiltonian ray tracer along the great-circle plane
    absorption.ts             collision frequency ν(h), non-deviative/deviative loss
    signal.ts                 link budget, ITU-R P.372 noise, S-units, copy rating
    search.ts                 best take-off angle to a target grid; MUF/LUF sweep
    worker.ts                 runs the trace fans off the main thread
  live/
    noaa.ts                   F10.7 + planetary Kp (SWPC JSON)
    ionosonde.ts              /api/stations → nearest-station foF2/hmF2/MUF(3000), model scaling
  ui/
    sidebar.ts                inputs (station, time, ionosphere source, freq/band, angles, signal)
    crossSection.ts           globe slice along the beam heading
    unrolled.ts               distance-vs-height chart
    worldMap.ts               d3-geo map: hop landings, path, night shade, grey-line band
    hopTable.ts, rayTable.ts  per-hop and per-ray results
    render-common.ts          ionosphere colour ramps (density mode / layer mode)
  styles.css
tests/                        Vitest specs for each physics module
```

## Physics (ported from the behaviour described in CLAUDE.md)
**Ionosphere** (`ionosphere.ts`). Each layer is a Chapman profile with its own sunlight cutoff height, so the grey-line effect comes out naturally.
- D: about 60–90 km, scales with cos χ, gone within minutes of ground sunset.
- E: foE ≈ 0.9·[(180+1.44R)·cos χ]^0.25, with a small night floor (~0.4 MHz).
- F1: daytime only, grows smoothly with solar elevation, merges into F2 before sunset.
- F2: foF2(local time, lat, flux) with a ~1.5 h lag behind the sun, sunlit at 300 km until the sun is ~17° below the horizon, and a slow night decay. hmF2 comes from M(3000)F2 via Bradley–Dudeney (hmF2 = 1490/(M+ΔM) − 176). At night F2 rises.
- Targets to tune against (EN82nm, SFI 150, today): noon foF2 ≈ 9.7 MHz, hmF2 ≈ 290 km; sunset ≈ 9.2; midnight ≈ 3.9 MHz, ≈ 350 km; noon foF1 ≈ 4.8.
- Sources: built-in model; user foF2 + MUF(3000) (M = MUF/foF2, scales the model); live ionosonde (scale the model to the measured foF2/hmF2 near the path).

**Ray tracer** (`raytrace.ts`). Polar (r, θ) in the great-circle plane, no magnetic field, n² = 1 − fp²/f². Use the Hamiltonian H = kr² + kθ² − n² so there's no singularity at reflection:
- dr/dτ = 2kr, dθ/dτ = 2kθ/r, dkr/dτ = ∂n²/∂r + 2kθ²/r, dkθ/dτ = (1/r)∂n²/∂θ − 2kr·kθ/r
- Adaptive RK4 with numerical gradients of n² from the model, which is evaluated per θ (lat/lon from the great circle) and cached on a θ×h grid per frame for speed.
- Events: apex (record layer + height), ground hit (specular reflect, +2 dB, new hop), escape (r > R+1500 km and moving outward), absorbed (loss over a threshold), and one full circumference (40 030 km), which stops the ray.
- Chordal/ducted segments (two apexes with no ground hit between them) are flagged and drawn dashed. An optional "roughness" setting leaks X dB per ionospheric bounce, as offered in the earlier conversation.
- Sanity requirement: a horizontally uniform ionosphere must give no ducting.

**Signal** (`signal.ts`). Pr = Pt + Gt + Gr − FSPL(actual ray path length) − absorption − 2 dB/ground hop − other losses.
- Noise: ITU-R P.372 Fa = c − d·log f(MHz) (city 76.8/27.7, residential 72.5/27.7, rural 67.2/27.7, quiet 53.6/28.6, galactic 52/23; take the larger), then N(dBm) = Fa − 174 + 10·log B.
- Bandwidth: SSB 2.4 kHz, CW 500 Hz, FT8 2.5 kHz with a −21 dB SNR threshold.
- S9 = −73 dBm, 6 dB per S-unit. Rating: solid, weak, or below noise, with per-mode thresholds.
- Check: 100 W SSB, 15 m, 14:00 UTC December, EN82nm→JN58 should give roughly S8 on hop 1 and S5/+7 dB on hop 3.

**Search** (`search.ts`). Golden-section/scan over take-off angle 1–60° to minimise the landing distance error to a target grid. MUF/LUF: frequency sweep at the selected angle (highest frequency that still returns, lowest frequency still above the noise).

## UI
- Sidebar:
  - station (callsign, grid; default AD8MP / EN82nm) and beam heading, which is auto-set from "Aim at" grid
  - UTC date/time with Midday, Midnight, Dawn grey line and Dusk grey line buttons, a 24 h slider and a ▶ 24 h play button
  - ionosphere source and solar flux / Kp, with a Fetch live button
  - frequency or band (160–6 m)
  - take-off angle: single value, fan of angles, or from dipole height
  - signal section: W, gains, losses, mode, noise environment
  - Find best angle and Find MUF/LUF buttons
- Main area:
  - tabs or a split for Cross-section, Unrolled and World map
  - hop table and ray table below
  - top bar showing Daylight/Grey/Night with foF2 and MUF at the station
- Cross-section and unrolled views:
  - ionosphere band coloured by density (or by layer in "layer mode", so F1 shows as its own band)
  - day/grey/night ground ring
  - layer labels at the station, plus at the terminator crossing and at mid-path (offered in the earlier conversation)
  - rays fade with loss; the selected ray is labelled at its apex and landings show S-units
- Responsive layout that works on a tablet. Dark theme.

## Deployment
- `npm run build` writes `dist/`. Pages project settings: build command `npm run build`, output `dist`, and `functions/` at the repo root is picked up automatically.
- Local full-stack test: `npx wrangler pages dev dist`.
- `README.md` covers deployment (Git integration or `wrangler pages deploy dist`).
- `git init` the repo; commit only when asked.

## Verification
1. `npm test` (Vitest):
   - Maidenhead round-trip and known great-circle distances
   - sun position against NOAA reference values
   - ionosphere values within ~10% of the targets above
   - uniform ionosphere: no chordal hops, and reflection height matches the secant-law expectation
   - a vertical ray above foF2 escapes
   - one-circumference stop
   - link-budget example and noise levels (residential about S7 on 80 m, S5 on 20 m)
2. `npm run build` with a clean `tsc --noEmit`.
3. `npm run dev`, then drive it in the browser (claude-in-chrome) and take screenshots:
   - Midday vs Midnight vs Dusk on 20 m and 40 m
   - ▶ 24 h animation runs smoothly
   - Find best angle to JN58
   - world map renders coastlines and the terminator
4. `npx wrangler pages dev dist`: confirm `/api/stations` returns kc2g JSON and "Fetch live" fills foF2/SFI/Kp.
