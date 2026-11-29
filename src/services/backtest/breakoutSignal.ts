/**
 * Sinyal entry "AURA_BREAKOUT" (kandidat, HANYA Backtest).
 * Murni (tanpa I/O). Bukan strategi terdaftar di strategyManager/registry,
 * jadi tidak ikut cek kontradiksi di jalur live.
 *
 * Aturan (hasil simulasi 29 Nov 2026, 10 pair Binance 1h, lihat docs/claude.md):
 *   close > high tertinggi N candle sebelumnya
 *   volume > volMultiple x rata-rata volume 20 candle sebelumnya
 *   ADX >= minAdx
 *   EMA50 > EMA200 (tren naik jangka lebih panjang)
 * Exit: SL/TP ATR yang sama dengan live + batas waktu maxHoldBars.
 */

export interface BreakoutConfig {
  lookback: number;
  volMultiple: number;
  minAdx: number;
  maxHoldBars: number;
}

export const DEFAULT_BREAKOUT: BreakoutConfig = {
  lookback: 48,
  volMultiple: 2.5,
  minAdx: 30,
  maxHoldBars: 72,
};

export const VOLUME_AVG_BARS = 20;
export const EMA_SLOW_BARS = 200;
export const EMA_MID_BARS = 50;

export interface BreakoutCandle {
  high: number;
  close: number;
  volume: number;
}

function emaLast(values: number[], period: number): number {
  const k = 2 / (period + 1);
  let e = values[0];
  for (let i = 1; i < values.length; i++) e = values[i] * k + e * (1 - k);
  return e;
}

/** Candle TERAKHIR di `candles` adalah candle yang baru close. Data kurang -> false (tidak menebak). */
export function evaluateBreakout(
  candles: BreakoutCandle[],
  adx: number | undefined,
  cfg: BreakoutConfig = DEFAULT_BREAKOUT
): boolean {
  const n = candles.length;
  const need = Math.max(EMA_SLOW_BARS, cfg.lookback + 1, VOLUME_AVG_BARS + 1);
  if (n < need) return false;
  if (typeof adx !== "number" || !Number.isFinite(adx) || adx < cfg.minAdx) return false;

  const last = candles[n - 1];
  let hh = -Infinity;
  for (let i = n - 1 - cfg.lookback; i < n - 1; i++) hh = Math.max(hh, candles[i].high);
  if (!(last.close > hh)) return false;

  let vs = 0;
  for (let i = n - 1 - VOLUME_AVG_BARS; i < n - 1; i++) vs += candles[i].volume;
  const vavg = vs / VOLUME_AVG_BARS;
  if (!(vavg > 0) || !(last.volume > cfg.volMultiple * vavg)) return false;

  const closes = candles.map((c) => c.close);
  return emaLast(closes, EMA_MID_BARS) > emaLast(closes, EMA_SLOW_BARS);
}
