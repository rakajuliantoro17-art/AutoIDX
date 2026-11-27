/**
 * Gerbang entry opsional untuk Backtest (Tahap 1 "skill Trader").
 * Murni (tanpa I/O), default MATI. Hanya dipakai simulator untuk
 * membandingkan hasil dengan/tanpa gerbang -- tidak menyentuh live.
 */

export interface EntryGateConfig {
  /** Blok BUY bila ADX < nilai ini. 0/undefined = mati. */
  minAdx?: number;
  /** Blok BUY bila TP% < kelipatan ini x biaya bolak-balik%. 0/undefined = mati. */
  minMoveCostMultiple?: number;
  /** Blok BUY bila range candle terakhir > kelipatan ini x rata-rata range sebelumnya. 0/undefined = mati. */
  maxVolSpikeMultiple?: number;
  /** true = BUY wajib EMA cepat > EMA lambat (di strategi asli ini hanya berbobot). */
  requireEmaBullish?: boolean;
}

export interface EntryGateInput {
  adx?: number;
  emaFast?: number;
  emaSlow?: number;
  /** Persen take-profit hasil kalkulasi ATR untuk entry ini. */
  takeProfitPercent: number;
  /** Biaya bolak-balik dalam persen (fee 2 sisi + slippage 2 sisi). */
  roundTripCostPercent: number;
  /** Range candle (high-low)/close dalam persen: terakhir lalu riwayat sebelumnya. */
  lastRangePercent: number;
  prevRangePercents: number[];
}

export interface EntryGateResult {
  ok: boolean;
  reason?: "SIDEWAYS" | "EMA_NOT_BULLISH" | "MOVE_TOO_SMALL" | "VOL_SPIKE";
}

export const VOL_LOOKBACK = 20;

export function candleRangePercent(c: { high: number; low: number; close: number }): number {
  return c.close > 0 ? ((c.high - c.low) / c.close) * 100 : 0;
}

export function evaluateEntryGates(
  cfg: EntryGateConfig | undefined,
  input: EntryGateInput
): EntryGateResult {
  if (!cfg) return { ok: true };

  if (cfg.requireEmaBullish) {
    if (
      typeof input.emaFast === "number" &&
      typeof input.emaSlow === "number" &&
      !(input.emaFast > input.emaSlow)
    ) {
      return { ok: false, reason: "EMA_NOT_BULLISH" };
    }
  }

  if (cfg.minAdx && cfg.minAdx > 0) {
    // ADX tidak tersedia -> tidak diblok (tidak menebak).
    if (typeof input.adx === "number" && Number.isFinite(input.adx) && input.adx < cfg.minAdx) {
      return { ok: false, reason: "SIDEWAYS" };
    }
  }

  if (cfg.minMoveCostMultiple && cfg.minMoveCostMultiple > 0) {
    if (input.takeProfitPercent < cfg.minMoveCostMultiple * input.roundTripCostPercent) {
      return { ok: false, reason: "MOVE_TOO_SMALL" };
    }
  }

  if (cfg.maxVolSpikeMultiple && cfg.maxVolSpikeMultiple > 0 && input.prevRangePercents.length >= 5) {
    const avg =
      input.prevRangePercents.reduce((a, b) => a + b, 0) / input.prevRangePercents.length;
    if (avg > 0 && input.lastRangePercent > cfg.maxVolSpikeMultiple * avg) {
      return { ok: false, reason: "VOL_SPIKE" };
    }
  }

  return { ok: true };
}
