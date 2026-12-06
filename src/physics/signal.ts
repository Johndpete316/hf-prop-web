// Link budget, ITU-R P.372 noise, S-meter readings.
import { GROUND_LOSS_DB, type Landing } from './raytrace';

export type Mode = 'SSB' | 'CW' | 'FT8';
export type NoiseEnv = 'city' | 'residential' | 'rural' | 'quiet';

export interface SignalSettings {
  powerW: number;
  txGainDbi: number;
  rxGainDbi: number;
  otherLossDb: number;
  mode: Mode;
  noise: NoiseEnv;
}

export const defaultSignal: SignalSettings = {
  powerW: 100,
  txGainDbi: 2.15,
  rxGainDbi: 2.15,
  otherLossDb: 6,
  mode: 'SSB',
  noise: 'residential',
};

export const MODE_INFO: Record<Mode, { bwHz: number; solid: number; weak: number; label: string }> = {
  SSB: { bwHz: 2400, solid: 10, weak: 0, label: 'SSB (2.4 kHz)' },
  CW: { bwHz: 500, solid: 6, weak: -3, label: 'CW (500 Hz)' },
  FT8: { bwHz: 2500, solid: -14, weak: -21, label: 'FT8 (2.5 kHz ref.)' },
};

// ITU-R P.372 median man-made noise: Fam = c − d·log10(f MHz)
const NOISE_CD: Record<NoiseEnv, [number, number]> = {
  city: [76.8, 27.7],
  residential: [72.5, 27.7],
  rural: [67.2, 27.7],
  quiet: [53.6, 28.6],
};
export const NOISE_LABEL: Record<NoiseEnv, string> = {
  city: 'City',
  residential: 'Residential',
  rural: 'Rural',
  quiet: 'Quiet rural',
};

/** External noise factor Fa (dB above kT0b), man-made and galactic summed. */
export function noiseFa(freqMHz: number, env: NoiseEnv): number {
  const [c, d] = NOISE_CD[env];
  const lf = Math.log10(freqMHz);
  const man = c - d * lf;
  const gal = 52 - 23 * lf;
  return 10 * Math.log10(10 ** (man / 10) + 10 ** (gal / 10));
}

/** Noise power in dBm in the mode bandwidth. */
export function noiseDbm(freqMHz: number, env: NoiseEnv, mode: Mode): number {
  return noiseFa(freqMHz, env) - 174 + 10 * Math.log10(MODE_INFO[mode].bwHz);
}

export const wattsToDbm = (w: number) => 10 * Math.log10(Math.max(w, 1e-6) * 1000);

/** Free-space path loss (dB) for a path of d km at f MHz. */
export const fspl = (freqMHz: number, dKm: number) =>
  32.45 + 20 * Math.log10(freqMHz) + 20 * Math.log10(Math.max(dKm, 0.001));

/** S-meter reading (S9 = −73 dBm, 6 dB per S-unit). */
export function sUnits(dbm: number): string {
  if (dbm >= -73) {
    const over = Math.round(dbm + 73);
    return over >= 1 ? `S9+${over}` : 'S9';
  }
  const s = 9 + (dbm + 73) / 6;
  if (s < 0.5) return 'S0';
  return `S${Math.round(s)}`;
}

export type Rating = 'solid' | 'weak' | 'below';
export const RATING_LABEL: Record<Rating, string> = {
  solid: 'Solid copy',
  weak: 'Weak',
  below: 'Too weak',
};

export interface SignalAtLanding {
  dbm: number;
  s: string;
  snr: number;
  rating: Rating;
  spreadingDb: number;
  groundDb: number;
  totalLossDb: number;
}

export function signalAt(l: Landing, freqMHz: number, st: SignalSettings): SignalAtLanding {
  const spreading = fspl(freqMHz, l.pathKm);
  const ground = l.groundReflections * GROUND_LOSS_DB;
  const totalLoss = spreading + l.absorptionDb + ground + l.ductLeakDb + st.otherLossDb;
  const dbm = wattsToDbm(st.powerW) + st.txGainDbi + st.rxGainDbi - totalLoss;
  const snr = dbm - noiseDbm(freqMHz, st.noise, st.mode);
  const m = MODE_INFO[st.mode];
  const rating: Rating = snr >= m.solid ? 'solid' : snr >= m.weak ? 'weak' : 'below';
  return { dbm, s: sUnits(dbm), snr, rating, spreadingDb: spreading, groundDb: ground, totalLossDb: totalLoss };
}
