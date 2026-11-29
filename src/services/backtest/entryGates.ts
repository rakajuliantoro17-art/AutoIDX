/**
 * Gerbang entry opsional untuk Backtest (Tahap 1 "skill Trader").
 * Murni (tanpa I/O), default MATI. Hanya dipakai simulator untuk
 * membandingkan hasil dengan/tanpa gerbang -- tidak menyentuh live.
 */

import { DEFAULT_BREAKOUT, type BreakoutConfig } from "./breakoutSignal";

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

/**
 * Preset kandidat "AURA_QUALITY" (hanya Backtest): AURA_TREND + EMA wajib.
 * ADX >= 30 sengaja DIBUANG: membantu di ETH 2026 tapi merugikan di ETH 2021
 * (simulasi 28 Nov 2026), jadi tidak robust. EMA wajib memperbaiki hasil di semua jendela uji.
 */
export const QUALITY_PRESET: EntryGateConfig = { requireEmaBullish: true };

/**
 * Terjemahkan nama strategi dari API Backtest. AURA_QUALITY BUKAN strategi
 * terdaftar di strategyManager/registry (supaya tak ikut mempengaruhi cek
 * kontradiksi di jalur live): ia AURA_TREND + gerbang preset.
 */
export function resolveBacktestStrategy(
  name: string,
  gates: EntryGateConfig | undefined
): { strategy: string; entryGates: EntryGateConfig | undefined; breakout?: BreakoutConfig } {
  if (name === "AURA_BREAKOUT") {
    // Fitur/ATR tetap dari AURA_TREND; sinyal BUY diganti aturan breakout di simulator.
    return { strategy: "AURA_TREND", entryGates: gates, breakout: DEFAULT_BREAKOUT };
  }
  if (name === "AURA_QUALITY") {
    return { strategy: "AURA_TREND", entryGates: { ...QUALITY_PRESET, ...stripUndefined(gates) } };
  }
  return { strategy: name, entryGates: gates };
}

function stripUndefined(g: EntryGateConfig | undefined): EntryGateConfig {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(g ?? {})) if (v !== undefined) out[k] = v;
  return out as EntryGateConfig;
}

/** Ambil gerbang dari body request: hanya angka > 0 dan boolean true yang diterima. */
export function parseEntryGates(raw: unknown): EntryGateConfig | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined);
  return {
    minAdx: num(r.minAdx),
    minMoveCostMultiple: num(r.minMoveCostMultiple),
    maxVolSpikeMultiple: num(r.maxVolSpikeMultiple),
    requireEmaBullish: r.requireEmaBullish === true ? true : undefined,
  };
}
