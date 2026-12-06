// Hop table (selected ray) and ray table (all rays).
import { kmToMiles } from '../physics/geo';
import type { RayResult } from '../physics/raytrace';
import { RATING_LABEL, type SignalAtLanding } from '../physics/signal';
import { rayColor } from './render-common';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const fmt = (n: number, d = 0) => n.toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d });
const signed = (n: number, d = 1) => (n >= 0 ? '+' : '') + n.toFixed(d);

export function outcomeText(r: RayResult): string {
  const n = r.landings.length;
  switch (r.outcome) {
    case 'escaped':
      return n ? `Escaped into space after ${n} hop${n > 1 ? 's' : ''}` : 'Escaped into space, never returns to Earth';
    case 'around':
      return n ? 'Went all the way around the world' : 'Went all the way around the world without touching the ground';
    case 'absorbed':
      return n ? `Absorbed after ${n} hop${n > 1 ? 's' : ''}` : 'Absorbed before returning to Earth';
    default:
      return 'Stopped';
  }
}

export function renderHopTable(table: HTMLTableElement, ray: RayResult | undefined, sigs: SignalAtLanding[]) {
  if (!ray) {
    table.innerHTML = '';
    return;
  }
  const head = `<thead><tr><th>Hop</th><th class="l">Reflected by</th><th>Ground km</th><th>mi</th><th class="l">Grid</th><th>Absorb dB</th><th>Path loss dB</th><th>Signal dBm</th><th>S</th><th>SNR dB</th><th class="l">Copy</th></tr></thead>`;
  if (!ray.landings.length) {
    table.innerHTML = `${head}<tbody><tr><td colspan="11" class="l">Never returns to Earth — ${esc(outcomeText(ray))}.</td></tr></tbody>`;
    return;
  }
  const rows = ray.landings
    .map((l, i) => {
      const s = sigs[i];
      const layers = l.layers
        .map((ly, k) => `${ly} ${Math.round(l.apexHeights[k])} km`)
        .join(' → ');
      return `<tr>
        <td>${l.hop}</td>
        <td class="l">${esc(layers || '—')}${l.ducted ? ' <span class="duct" title="Chordal hop: stayed in the ionosphere between bounces">⤳ ducted</span>' : ''}</td>
        <td>${fmt(l.groundKm)}</td><td>${fmt(kmToMiles(l.groundKm))}</td>
        <td class="l" title="${l.lat.toFixed(2)}, ${l.lon.toFixed(2)}">${l.grid}</td>
        <td>${l.absorptionDb.toFixed(1)}</td>
        <td>${s ? s.totalLossDb.toFixed(1) : ''}</td>
        <td>${s ? s.dbm.toFixed(1) : ''}</td>
        <td>${s ? s.s : ''}</td>
        <td>${s ? signed(s.snr) : ''}</td>
        <td class="l r-${s?.rating}">${s ? RATING_LABEL[s.rating] : ''}</td>
      </tr>`;
    })
    .join('');
  table.innerHTML = `${head}<tbody>${rows}</tbody>`;
}

export function renderRayTable(
  table: HTMLTableElement,
  rays: RayResult[],
  sigs: SignalAtLanding[][],
  selected: number,
  onSelect: (i: number) => void,
) {
  const head = `<thead><tr><th class="l">Angle</th><th class="l">Outcome</th><th>Hops</th><th>1st land km</th><th>Signal</th><th class="l">1st layer</th></tr></thead>`;
  const rows = rays
    .map((r, i) => {
      const l = r.landings[0];
      const s = sigs[i]?.[0];
      return `<tr data-i="${i}" class="${i === selected ? 'sel' : ''}">
        <td class="l"><span class="swatch" style="background:${rayColor(i, rays.length)}"></span>${r.elevation.toFixed(1)}°</td>
        <td class="l">${esc(outcomeText(r))}</td>
        <td>${r.landings.length}</td>
        <td>${l ? fmt(l.groundKm) : '—'}</td>
        <td class="r-${s?.rating ?? ''}">${s ? `${s.s} (${signed(s.snr, 0)} dB)` : '—'}</td>
        <td class="l">${r.apexes[0] ? `${r.apexes[0].layer} ${Math.round(r.apexes[0].h)} km` : '—'}</td>
      </tr>`;
    })
    .join('');
  table.innerHTML = `${head}<tbody>${rows}</tbody>`;
  table.querySelectorAll<HTMLTableRowElement>('tbody tr').forEach((tr) => {
    tr.addEventListener('click', () => onSelect(Number(tr.dataset.i)));
  });
}
