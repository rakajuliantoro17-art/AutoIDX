/**
==========================================================
AURA Trade OS
Backtest Run Endpoint
Version : 0.1.0 Alpha
==========================================================
Fetches historical candles from Indodax and runs them
through the BacktestRunner engine, returning a full
BacktestReport.
==========================================================
*/

import type { NextApiRequest, NextApiResponse } from "next";
import { verifyOperatorAccess } from "@/lib/auth/operatorAuth";

import { getCandles } from "@/services/indodax/candles";
import backtestRunner from "@/services/backtest/runner";
import backtestReport from "@/services/backtest/report";
import { calculateBuyAndHold, evaluateEvidence } from "@/services/backtest/benchmark";
import metricsEngine from "@/services/backtest/metrics";
import type {
  BacktestCandle,
  BacktestConfig,
  BacktestResult,
} from "@/services/backtest/types";
import { createSchemaValidator } from "@/services/validation/schemaValidator";
import type { Schema } from "@/services/validation/schema";
import TimeframeValidator from "@/lib/validators/timeframe";
import PairValidator from "@/lib/validators/pair";

/**
 * Validasi body request sebelum dipakai -- sebelumnya cuma
 * destructuring + default value TANPA validasi tipe/range sama
 * sekali (mis. initialCapital negatif, feeRate > 100%, days
 * negatif semua akan lolos begitu saja ke backtestRunner).
 * Mengaktifkan services/validation/* yang sebelumnya orphan.
 */
const BACKTEST_REQUEST_SCHEMA: Schema = {
  fields: [
    { name: "pair", rules: ["string"] },
    { name: "timeframe", rules: ["string"] },
    { name: "days", rules: ["number", "min", "max"], options: { min: 1, max: 365 } },
    { name: "initialCapital", rules: ["number", "min"], options: { min: 10_000 } },
    { name: "strategy", rules: ["string"] },
    { name: "feeRate", rules: ["number", "min", "max"], options: { min: 0, max: 0.1 } },
    { name: "slippage", rules: ["number", "min", "max"], options: { min: 0, max: 0.1 } },
  ],
};

const backtestRequestValidator = createSchemaValidator(BACKTEST_REQUEST_SCHEMA);

const RESOLUTION_BY_TIMEFRAME: Record<string, string> = {
  "1h": "60",
  "4h": "240",
  "1d": "1D",
};

const CANDLES_PER_DAY: Record<string, number> = {
  "1h": 24,
  "4h": 6,
  "1d": 1,
};

const MAX_CANDLES = 1000;

const VALID_STRATEGIES = ["AURA_TREND", "EMA_CROSSOVER", "MOMENTUM"];

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  // Endpoint berat (banyak request ke Indodax + CPU): wajib CRON_SECRET
  // atau Firebase ID token (lihat lib/auth/operatorAuth.ts).
  if (!(await verifyOperatorAccess(req, "BACKTEST RUN"))) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  try {
    const rawBody = req.body ?? {};

    const validation = backtestRequestValidator.validate(rawBody);

    if (!validation.valid) {

      return res.status(400).json({
        error: "Parameter backtest tidak valid.",
        issues: validation.issues,
      });

    }

    const {
      pair: rawPair = "btc_idr",
      timeframe: rawTimeframe = "1h",
      days = 30,
      initialCapital = 1000000,
      strategy = "EMA_CROSSOVER",
      feeRate = 0.003,
      slippage = 0.001,
      entryGates: rawGates,
    } = rawBody;

    // Gerbang entry opsional (Tahap 1): hanya angka >= 0 yang diterima.
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined);
    const entryGates = rawGates && typeof rawGates === "object"
      ? {
          minAdx: num(rawGates.minAdx),
          minMoveCostMultiple: num(rawGates.minMoveCostMultiple),
          maxVolSpikeMultiple: num(rawGates.maxVolSpikeMultiple),
          requireEmaBullish: rawGates.requireEmaBullish === true ? true : undefined,
        }
      : undefined;

    // Normalize SAJA (trim/lowercase/format) -- BUKAN
    // PairValidator.validate()/TimeframeValidator.validate() yang
    // masing-masing punya whitelist sendiri (10 pair / 13 timeframe)
    // yang TIDAK cocok dengan kapabilitas endpoint backtest ini
    // (cuma 3 timeframe: 1h/4h/1d, lihat RESOLUTION_BY_TIMEFRAME).
    // Gerbang "didukung atau tidak" yang sesungguhnya tetap
    // pengecekan RESOLUTION_BY_TIMEFRAME di bawah, seperti semula --
    // normalize() di sini cuma supaya "1H"/" 1h "/"BTC-IDR" tidak
    // salah ditolak gara-gara format, bukan menambah pair/timeframe
    // yang benar-benar didukung.
    const pair = PairValidator.normalize(rawPair);
    const timeframe = TimeframeValidator.normalize(rawTimeframe);

    if (!VALID_STRATEGIES.includes(strategy)) {
      return res.status(400).json({
        error: `Strategi tidak dikenal: "${strategy}". Pilihan yang valid: ${VALID_STRATEGIES.join(", ")}.`,
      });
    }

    const resolution = RESOLUTION_BY_TIMEFRAME[timeframe];

    if (!resolution) {
      return res.status(400).json({
        error: `Timeframe tidak didukung: ${timeframe}`,
      });
    }

    const perDay = CANDLES_PER_DAY[timeframe];
    const limit = Math.min(
      MAX_CANDLES,
      Math.max(perDay * Number(days), perDay)
    );

    const rawCandles = await getCandles({
      pair,
      resolution,
      limit,
    });

    if (!rawCandles.length) {
      return res.status(502).json({
        error:
          "Gagal mengambil data candle historis dari Indodax. Coba lagi beberapa saat.",
      });
    }

    const candles: BacktestCandle[] = rawCandles.map((c) => ({
      timestamp: c.time,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
      pair,
    }));

    const config: BacktestConfig = {
      pair,
      timeframe,
      startTime: candles[0].timestamp,
      endTime: candles[candles.length - 1].timestamp,
      initialCapital: Number(initialCapital),
      feeRate: Number(feeRate),
      slippage: Number(slippage),
      strategy,
      entryGates,
    };

    const { result: rawResult, duration } = backtestRunner.run(
      candles,
      config
    );

    const metrics = metricsEngine.calculate(
      rawResult.trades,
      rawResult.equityCurve
    );

    const finalCapital = rawResult.portfolio.equity;

    const result: BacktestResult = {
      strategy,
      pair,
      status: "COMPLETED",
      initialCapital: config.initialCapital,
      finalCapital,
      profitLoss: finalCapital - config.initialCapital,
      metrics,
      trades: rawResult.trades,
      equityCurve: rawResult.equityCurve,
      createdAt: Date.now(),
    };

    const report = backtestReport.generate(result);

    // Pembanding buy & hold + vonis bukti (lihat backtest/benchmark.ts).
    const buyHold = calculateBuyAndHold(
      candles,
      config.initialCapital,
      config.feeRate,
      config.slippage
    );
    const strategyReturnPercent =
      config.initialCapital > 0
        ? Math.round((result.profitLoss / config.initialCapital) * 10000) / 100
        : 0;
    const benchmark = {
      buyHoldReturnPercent: buyHold.returnPercent,
      buyHoldFinalCapital: buyHold.finalCapital,
      strategyReturnPercent,
      ...evaluateEvidence({
        strategyReturnPercent,
        benchmarkReturnPercent: buyHold.returnPercent,
        totalTrades: metrics.totalTrades,
      }),
    };

    return res.status(200).json({
      report,
      benchmark,
      // Batas MAX_CANDLES bisa memotong rentang yang diminta (mis. 1h x 365 hari).
      coveredDays: Math.round((candles.length / perDay) * 10) / 10,
      trades: result.trades,
      candleCount: candles.length,
      durationMs: duration,
      gateBlocks: rawResult.gateBlocks ?? {},
      requestedDays: Number(days),
      firstCandleAt: candles[0].timestamp,
      lastCandleAt: candles[candles.length - 1].timestamp,
    });
  } catch (error) {
    console.error("[BACKTEST RUN ERROR]", error);
    return res.status(500).json({
      error:
        error instanceof Error
          ? error.message
          : "Gagal menjalankan backtest.",
    });
  }
}
