/**
==========================================================
AURA Trade OS
Paper Trading Service
Version : 0.0.8 Alpha

Perubahan dari 0.0.7: buy() sekarang menerima tradeAmountIdr
eksplisit (opsional) dari caller (TradingEngine). Kalau
diberikan, dipakai APA ADANYA -- tidak fetch ulang
getBotSettings() sendiri -- supaya risk-gate validation di
TradingEngine dan eksekusi aktual di sini selalu memakai
angka yang SAMA PERSIS (sebelumnya bisa beda kalau caller
memvalidasi terhadap satu angka tapi service ini diam-diam
fetch angka lain dari Firestore).
==========================================================
*/

import {
  BOT_CONFIG,
} from "@/config/bot";

import {
  getBotState,
  updateBotState,
} from "@/services/firebase/botState";

import {
  getBotSettings,
} from "@/services/firebase/settingsService";

import {
  recordTrade,
  recordLog,
} from "@/services/firebase/logService";

import {
  getPaperPortfolio,
  savePaperPortfolio,
  savePaperPosition,
  logPaperTrade,
  getOpenPaperPositions,
} from "@/services/firebase/paperTradingStore";

import { fetchBestBidAsk, buildSpreadSnapshot } from "@/services/trading/spreadSnapshot";

import {
  paperBuyFeeRate,
  paperSellFeeRate,
  paperSlippageRate,
  paperFillPrice,
  computePaperRoundTrip,
  updatePaperStats,
} from "@/services/trading/paperFees";

/** Nilai beli posisi Paper terbuka di pair LAIN (untuk equity yang benar). */
async function otherOpenValue(pair: string): Promise<number> {
  try {
    const open = await getOpenPaperPositions();
    return open
      .filter((p) => p.pair !== pair)
      .reduce((sum, p) => sum + (p.entryValue || 0), 0);
  } catch {
    return 0;
  }
}

export interface PaperTradeRequest {
  pair: string;
  price: number;
  amount?: number;
  /**
   * Nominal IDR eksplisit dari caller (TradingEngine).
   * Kalau diisi, dipakai apa adanya -- tidak fetch ulang
   * getBotSettings() sendiri, supaya konsisten dengan
   * validasi risk-gate yang sudah dilakukan caller.
   */
  tradeAmountIdr?: number;
  /**
   * Nama strategi yang menghasilkan sinyal ini - lihat komentar
   * yang sama di trading/live.ts LiveTradeRequest.strategy.
   */
  strategy?: string;
}

export interface PaperTradeResult {
  success: boolean;
  orderId: string;
  pair: string;
  side: "BUY" | "SELL";
  price: number;
  amount: number;
  total: number;
  timestamp: string;
}

class PaperTradingService {

  /**
   * Simulasi BUY
   */
  async buy(
    request: PaperTradeRequest
  ): Promise<PaperTradeResult> {

    const state =
      await getBotState(request.pair);

    if (state.inPosition) {
      throw new Error(
        "Position already opened."
      );
    }

    let tradeAmountIdr = request.tradeAmountIdr;
    let stopLossPercent = BOT_CONFIG.stopLoss;
    let targetProfitPercent = BOT_CONFIG.targetProfit;

    if (tradeAmountIdr === undefined) {
      const settings = await getBotSettings();
      tradeAmountIdr = settings.tradeAmountIdr;
      stopLossPercent = settings.stopLossPercent;
      targetProfitPercent = settings.targetProfitPercent;
    }

    // Harga isi simulasi (slippage) dan fee beli.
    const fillPrice = paperFillPrice("BUY", request.price, paperSlippageRate());
    const buyFeeRate = paperBuyFeeRate();

    const amount =
      request.amount ??
      tradeAmountIdr /
        fillPrice;

    const total =
      amount * fillPrice;

    const buyFeeIdr = total * buyFeeRate;

    await updateBotState({

      pair: request.pair,

      inPosition: true,

      entryPrice: fillPrice,

      coinAmount: amount,

      lastTradeAt: Date.now(),

    });

    // Observasi: bandingkan harga pasar yang dipakai Paper dengan best bid/ask nyata.
    const buySpread = buildSpreadSnapshot(await fetchBestBidAsk(request.pair), "BUY", request.price);

    await recordTrade({

      pair: request.pair,

      type: "BUY",

      ...(buySpread ? { spread: { ...buySpread } } : {}),

      price: fillPrice,

      amount,

      totalIdr: total,

      reason: "Paper Trading BUY",

      mode: "paper",

    });

    await recordLog(
      "BOT",
      "success",
      `BUY ${request.pair.toUpperCase()} @ ${fillPrice.toLocaleString(
        "id-ID"
      )}`
    );

    // --- Sinkronisasi ke paperTradingStore (Firestore, dibaca dashboard) ---
    try {

      const portfolio =
        await getPaperPortfolio(BOT_CONFIG.startingBalance);

      const newAvailableBalance =
        portfolio.availableBalance - total - buyFeeIdr;

      const otherOpen = await otherOpenValue(request.pair);

      await savePaperPortfolio({

        ...portfolio,

        availableBalance: newAvailableBalance,

        equityIdr: newAvailableBalance + total + otherOpen,

        updatedAt: Date.now(),

      });

      const entryTime = Date.now();

      await savePaperPosition({

        pair: request.pair,

        inPosition: true,

        entryPrice: fillPrice,

        coinAmount: amount,

        entryValue: total,

        entryTime,

        stopLossPrice:
          fillPrice * (1 - stopLossPercent / 100),

        takeProfitPrice:
          fillPrice * (1 + targetProfitPercent / 100),

        updatedAt: entryTime,

      });

      await logPaperTrade({

        pair: request.pair,

        side: "BUY",

        price: fillPrice,

        marketPrice: request.price,

        feeIdr: buyFeeIdr,

        feeIncluded: true,

        quantity: amount,

        idrValue: total,

        timestamp: entryTime,

        executedAt: entryTime,

        strategy: request.strategy,

      });

    } catch (error) {

      console.error(
        "[PAPER TRADING STORE SYNC ERROR - BUY]",
        error
      );

    }

    return {

      success: true,

      orderId:
        `PAPER-BUY-${Date.now()}`,

      pair: request.pair,

      side: "BUY",

      price: fillPrice,

      amount,

      total,

      timestamp:
        new Date().toISOString(),

    };

  }

  /**
   * Simulasi SELL
   */
  async sell(
    request: PaperTradeRequest
  ): Promise<PaperTradeResult> {

    const state =
      await getBotState(request.pair);

    if (!state.inPosition) {
      throw new Error(
        "No open position."
      );
    }

    const fillPrice = paperFillPrice("SELL", request.price, paperSlippageRate());
    const buyFeeRate = paperBuyFeeRate();
    const sellFeeRate = paperSellFeeRate();

    const amount =
      request.amount ??
      state.coinAmount;

    const total =
      amount * fillPrice;

    const sellFeeIdr = total * sellFeeRate;

    await updateBotState({

      pair: request.pair,

      inPosition: false,

      entryPrice: 0,

      coinAmount: 0,

      lastTradeAt: Date.now(),

    });

    const sellSpread = buildSpreadSnapshot(await fetchBestBidAsk(request.pair), "SELL", request.price);

    await recordTrade({

      pair: request.pair,

      type: "SELL",

      ...(sellSpread ? { spread: { ...sellSpread } } : {}),

      price: fillPrice,

      amount,

      totalIdr: total,

      reason: "Paper Trading SELL",

      mode: "paper",

    });

    await recordLog(
      "BOT",
      "success",
      `SELL ${request.pair.toUpperCase()} @ ${fillPrice.toLocaleString(
        "id-ID"
      )}`
    );

    // --- Sinkronisasi ke paperTradingStore (Firestore, dibaca dashboard) ---
    try {

      // P&L BERSIH: sudah dikurangi fee beli + fee jual (entryPrice sudah termasuk slippage beli).
      const rt = computePaperRoundTrip(state.entryPrice, fillPrice, amount, buyFeeRate, sellFeeRate);
      const pnlIdr = rt.netPnlIdr;
      const pnlPercent = rt.netPercent;

      const portfolio =
        await getPaperPortfolio(BOT_CONFIG.startingBalance);

      const newAvailableBalance =
        portfolio.availableBalance + total - sellFeeIdr;

      const otherOpen = await otherOpenValue(request.pair);

      await savePaperPortfolio({

        ...portfolio,

        availableBalance: newAvailableBalance,

        equityIdr: newAvailableBalance + otherOpen,

        stats: updatePaperStats(portfolio.stats, rt.netPnlIdr, rt.netPercent, Date.now()),

        updatedAt: Date.now(),

      });

      const closedAt = Date.now();

      await savePaperPosition({

        pair: request.pair,

        inPosition: false,

        entryPrice: 0,

        coinAmount: 0,

        entryValue: 0,

        entryTime: 0,

        stopLossPrice: 0,

        takeProfitPrice: 0,

        updatedAt: closedAt,

      });

      await logPaperTrade({

        pair: request.pair,

        side: "SELL",

        price: fillPrice,

        marketPrice: request.price,

        feeIncluded: true,

        feeIdr: rt.feeIdr,

        grossPnlIdr: rt.grossPnlIdr,

        quantity: amount,

        idrValue: total,

        pnlIdr,

        pnlPercent,

        timestamp: closedAt,

        executedAt: closedAt,

        strategy: request.strategy,

      });

    } catch (error) {

      console.error(
        "[PAPER TRADING STORE SYNC ERROR - SELL]",
        error
      );

    }

    return {

      success: true,

      orderId:
        `PAPER-SELL-${Date.now()}`,

      pair: request.pair,

      side: "SELL",

      price: fillPrice,

      amount,

      total,

      timestamp:
        new Date().toISOString(),

    };

  }

  /**
   * Hitung unrealized P/L (%)
   */
  calculateProfitPercent(
    buyPrice: number,
    currentPrice: number
  ): number {

    if (buyPrice <= 0) {
      return 0;
    }

    return Number(
      (
        ((currentPrice - buyPrice) /
          buyPrice) *
        100
      ).toFixed(2)
    );

  }

  /**
   * Hitung unrealized P/L (IDR)
   */
  calculateProfitValue(
    buyPrice: number,
    currentPrice: number,
    amount: number
  ): number {

    return Number(
      (
        (currentPrice - buyPrice) *
        amount
      ).toFixed(2)
    );

  }

}

const paperTradingService =
  new PaperTradingService();

export default paperTradingService;
