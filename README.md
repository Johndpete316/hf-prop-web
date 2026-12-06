# Around the World — HF propagation ray tracer (web)

An interactive HF radio propagation simulator that runs entirely in the browser. It follows a signal
from an amateur station as it refracts through the D, E, F1 and F2 layers, hops along the ground, ducts
between layers, escapes into space, or travels once around the world. The ionosphere changes with the real
sun position through day, night and the grey line.

## Features
- **2-D Hamiltonian ray tracer** in the great-circle plane (no geomagnetic field), with apex/landing events,
  chordal-hop (duct) detection and an optional duct "leak" per bounce.
- **Sun-driven Chapman-layer ionosphere**: D, E, F1 and F2, each with its own sunlight cutoff height
  (grey-line effect). F2 lags the sun by about 1.5 h, and hmF2 rises at night.
- **Ionosphere source**:
  - built-in model driven by SFI and Kp
  - your own foF2 + MUF(3000)
  - live ionosondes (KC2G/GIRO), which scale the model near your station
- **Live space weather**: SFI and Kp from NOAA SWPC.
- **Views**:
  - globe cross-section (zoom and pan, height exaggeration)
  - unrolled distance–height chart
  - world map (equirectangular or azimuthal from your station) with the grey line
- **Link budget**: dBm, S-units and SNR at every landing. It counts free-space spreading over the actual ray
  path, ionospheric absorption, 2 dB per ground reflection and your other losses. Noise uses ITU-R P.372
  (city, residential, rural or quiet rural) in the bandwidth of SSB, CW or FT8.
- **Tools**: find the best take-off angle to a grid square; MUF/LUF at the selected angle; dipole-height
  take-off angle; a 24 h animation.
- Shareable links: all settings live in the URL hash.

All physics is client-side TypeScript, and ray fans are traced in a Web Worker. The site is deployed as a
Cloudflare Worker with static assets. The only server code is `worker/index.ts`, which serves `dist/` and
proxies the KC2G ionosonde feed at `/api/stations`, because that feed doesn't send CORS headers.

## Develop
```sh
npm install
npm run dev             # http://localhost:5173 (Vite proxies /api/stations to KC2G)
npm test                # Vitest physics tests
npm run build           # type-check + production build into dist/
npm run preview:worker  # build, then serve dist/ + the Worker locally with wrangler
```

## Deploy
The GitHub repo is linked to Cloudflare **Workers Builds** (Workers & Pages → the `hf-prop-web` Worker →
Settings → Build). Every push to `main` runs:

- Build command: `npm run build`
- Deploy command: `npx wrangler deploy` (reads `wrangler.toml`: `main = worker/index.ts`, assets from `dist/`)

The Node.js version (22) comes from `.node-version` in the repo, so the build needs no environment
variables. Pushes to other branches create preview versions if "Builds for non-production branches" is enabled.
GitHub Actions (`.github/workflows/ci.yml`) only runs the tests and the build; it doesn't deploy.

Manual deploy from your machine: `npx wrangler login`, then `npm run deploy`.

## Model limitations
This is a teaching and planning model, not VOACAP:
- It has no magnetic field (no O/X splitting) and works in a 2-D slice.
- The ionosphere is smooth and has no winter anomaly.
- Ducting is idealised, so it probably appears more often than in reality.
- The antenna gain you enter is used at every take-off angle.
- Focusing and scatter are ignored.

Expect real signals to swing several S-units with fading.
