/**
==========================================================
AURA Trade OS
Backtest Simulator
Version : 0.2.0 Alpha
==========================================================
Strategy Simulation Runtime

PERBAIKAN BESAR dari 0.1.0 -- versi lama punya beberapa bug
yang membuat hasil backtest TIDAK VALID untuk memvalidasi
strategi yang sekarang jalan live:

1. Feature vector yang dikirim ke strategy cuma
   { close, volume, timestamp } -- rsi/emaFast/emaSlow/macd/atr/
   adx/stochastic/bollinger semuanya undefined. filterRules dan
   entryRules AURA_TREND/EMA_CROSSOVER/MOMENTUM praktis selalu
   gagal tanpa data ini. Sekarang pakai buildFeatureVector() yang
   SAMA PERSIS dipakai cron.ts di jalur live (services/strategy/
   featureBuilder.ts), dihitung dari rolling window candle asli.

2. Posisi (NONE/LONG) tidak pernah dilacak/dikirim ke strategy --
   selalu default "NONE", jadi exitRules (SELL) TIDAK PERNAH
   dievaluasi sepanjang backtest. Posisi yang sudah dibeli tidak
   akan pernah dijual lewat sinyal strategi. Sekarang posisi
   dilacak dari VirtualPortfolio.hasOpenPosition().

3. Parameter `strategy` dari request API (mis. "AURA_TREND")
   tidak pernah benar-benar dipakai -- backtest selalu jalan
   pakai mode aktif strategyManager saat itu. Sekarang dipilih
   eksplisit lewat core/strategyEngine.evaluate(strategyName, ...)
   -- LANGSUNG ke engine tingkat rendah, BUKAN lewat
   strategyManager.setMode(), supaya TIDAK mengubah mode yang
   sedang dipakai trading LIVE (strategyManager adalah singleton
   yang di-share dengan services/trading/engine.ts -- mengubah
   activeMode-nya dari sini bisa mengacaukan siklus live yang
   kebetulan berjalan bersamaan di server yang sama).

4. Tidak ada simulasi stop-loss/take-profit sama sekali -- posisi
   cuma ditutup kalau strategi eksplisit bilang SELL. Sekarang
   pakai RiskManager.calculateAtrStopLevels/evaluateWithLevels
   (module yang SAMA dipakai live engine.ts) supaya backtest
   punya fidelitas perilaku yang sama dengan live.

Lihat juga portfolio/virtualPortfolio.ts (positionManager yang
sebelumnya singleton di-share lintas semua backtest run --
diperbaiki terpisah).
==========================================================
*/


import type {

    BacktestCandle,

    BacktestConfig,

    BacktestTrade,

    EquityPoint

}

from "./types";

import coreStrategyEngine

from "@/services/strategy/core/strategyEngine";

import strategyManager

from "@/services/strategy/manager";

import type { IndicatorFeatureVector } from "@/services/indicators";

import { evaluateEntryGates, candleRangePercent, VOL_LOOKBACK } from "./entryGates";
import { buildFeatureVector, MIN_CANDLES_FOR_FEATURES } from "@/services/strategy/featureBuilder";

import type { Candle } from "@/services/indodax/candles";

import RiskManager from "@/services/trading/risk";

import orderSimulator

from "./execution/orderSimulator";

import fillSimulator

from "./execution/fillSimulator";

import { evaluateBreakout } from "./breakoutSignal";
import VirtualPortfolio

from "./portfolio/virtualPortfolio";



const VALID_STRATEGY_NAMES = [
  "AURA_TREND",
  "EMA_CROSSOVER",
  "MOMENTUM",
];

function resolveStrategyName(requested: string): string {
  return VALID_STRATEGY_NAMES.includes(requested)
    ? requested
    : "AURA_TREND";
}

/**
 * Adaptor: BacktestCandle[] -> Candle[] (bentuk yang diharapkan
 * buildFeatureVector, sama persis dipakai jalur live cron.ts).
 * Field-nya identik kecuali nama field waktu (timestamp vs time).
 */
function toIndicatorCandles(candles: BacktestCandle[]): Candle[] {
  return candles.map((c) => ({
    time: c.timestamp,
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    volume: c.volume,
  }));
}



export class BacktestSimulator {



    private portfolio:VirtualPortfolio;


    private trades:BacktestTrade[];


    private equityCurve:EquityPoint[];


    private strategyName:string;


    private candleHistory:BacktestCandle[];


    private stopLossPrice:number;


    private takeProfitPrice:number;

    /** Jumlah BUY yang diblok gerbang, per alasan (untuk laporan perbandingan). */
    public gateBlocks:Record<string,number> = {};

    /** Waktu candle saat BUY terisi (jam simulasi, bukan jam dinding). */
    private entryTimestamp = 0;

    /** Indeks candleHistory saat BUY terisi (untuk batas waktu tahan breakout). */
    private entryBarIndex = -1;




    constructor(

        private config:BacktestConfig

    ){

        this.portfolio =

            new VirtualPortfolio({

                initialCapital:

                    config.initialCapital,

                feeRate:

                    config.feeRate

            });

        this.trades=[];

        this.equityCurve=[];

        this.candleHistory=[];

        this.stopLossPrice=0;

        this.takeProfitPrice=0;

        this.strategyName =
            resolveStrategyName(config.strategy);

        // Memastikan ketiga strategi (AURA_TREND/EMA_CROSSOVER/
        // MOMENTUM) sudah terdaftar di core/strategyEngine --
        // idempotent, murni efek samping registrasi, TIDAK
        // menyentuh activeMode singleton (aman dipanggil dari
        // backtest tanpa risiko mengganggu live trading).
        strategyManager.initialize();

    }




    /**
     * Run one candle simulation
     */
    processCandle(

        candle:BacktestCandle

    ){

        this.candleHistory.push(candle);

        const hasOpenPosition =
            this.portfolio.hasOpenPosition();

        // --- 1. Cek stop-loss/take-profit paksa (kalau sedang
        //    posisi) -- dicek TERPISAH dari sinyal strategi, sama
        //    persis urutan di live engine.ts, supaya posisi tetap
        //    ditutup walau strategi belum kasih sinyal SELL. ---
        if (hasOpenPosition && this.stopLossPrice > 0) {

            const position = this.portfolio.getPositionSnapshot();

            const riskEval = RiskManager.evaluateWithLevels(
                position ? position.entryPrice : 0,
                candle.close,
                true,
                this.stopLossPrice,
                this.takeProfitPrice
            );

            if (riskEval.shouldStopLoss || riskEval.shouldTakeProfit) {

                this.executeSell(candle);

                this.stopLossPrice = 0;
                this.takeProfitPrice = 0;

                this.portfolio.updatePrice(candle.close);
                this.recordEquity(candle.timestamp);

                return;

            }

        }

        // Belum cukup data historis untuk menghitung indikator
        // penuh (MACD butuh paling banyak, 35 candle) -- sama
        // persis ambang MIN_CANDLES_FOR_FEATURES yang dipakai
        // cron.ts di jalur live. Sebelum itu, HOLD saja.
        if (this.candleHistory.length >= MIN_CANDLES_FOR_FEATURES) {

            const features: IndicatorFeatureVector = buildFeatureVector(
                candle.pair,
                toIndicatorCandles(this.candleHistory)
            );

            const position: "NONE" | "LONG" =
                hasOpenPosition ? "LONG" : "NONE";

            let decision = coreStrategyEngine.evaluate(
                this.strategyName,
                features,
                position
            );

            if (this.config.breakout) {

                // Kandidat AURA_BREAKOUT: BUY murni dari aturan breakout, SELL dari SL/TP ATR
                // di atas atau batas waktu tahan (bukan sinyal SELL strategi AURA_TREND).
                const bo = this.config.breakout;
                const buy = !hasOpenPosition && evaluateBreakout(
                    this.candleHistory,
                    (features as { adx?: number }).adx,
                    bo
                );
                const timeStop = hasOpenPosition && this.entryBarIndex >= 0 &&
                    this.candleHistory.length - 1 - this.entryBarIndex >= bo.maxHoldBars;
                decision = { ...(decision ?? {}), action: buy ? "BUY" : timeStop ? "SELL" : "HOLD" } as typeof decision;

            }

            let gateBlocked = false;

            if (decision?.action === "BUY" && !hasOpenPosition && this.config.entryGates) {

                const lv = RiskManager.calculateAtrStopLevels(candle.close, features.atr);
                const hist = this.candleHistory;
                const prev = hist
                    .slice(Math.max(0, hist.length - 1 - VOL_LOOKBACK), hist.length - 1)
                    .map(candleRangePercent);

                const gate = evaluateEntryGates(this.config.entryGates, {
                    adx: (features as { adx?: number }).adx,
                    emaFast: (features as { emaFast?: number }).emaFast,
                    emaSlow: (features as { emaSlow?: number }).emaSlow,
                    takeProfitPercent: lv.takeProfitPercent,
                    roundTripCostPercent: (this.config.feeRate + this.config.slippage) * 2 * 100,
                    lastRangePercent: candleRangePercent(candle),
                    prevRangePercents: prev
                });

                if (!gate.ok) {
                    gateBlocked = true;
                    const k = gate.reason ?? "BLOCKED";
                    this.gateBlocks[k] = (this.gateBlocks[k] ?? 0) + 1;
                }

            }

            if (decision?.action === "BUY" && !hasOpenPosition && !gateBlocked && this.config.allowEntryAt && !this.config.allowEntryAt(candle.timestamp)) {

                gateBlocked = true;
                this.gateBlocks["REGIME"] = (this.gateBlocks["REGIME"] ?? 0) + 1;

            }

            if (decision?.action === "BUY" && !hasOpenPosition && !gateBlocked) {

                const filledPrice = this.executeBuy(candle);

                if (filledPrice !== null) {

                    const atrLevels =
                        RiskManager.calculateAtrStopLevels(
                            filledPrice,
                            features.atr
                        );

                    this.stopLossPrice = atrLevels.stopLossPrice;
                    this.takeProfitPrice = atrLevels.takeProfitPrice;
                    this.entryBarIndex = this.candleHistory.length - 1;

                }

            }

            if (decision?.action === "SELL" && hasOpenPosition) {

                this.executeSell(candle);

                this.stopLossPrice = 0;
                this.takeProfitPrice = 0;

            }

        }


        this.portfolio.updatePrice(

            candle.close

        );


        this.recordEquity(

            candle.timestamp

        );


    }




    /**
     * Execute BUY. Mengembalikan harga eksekusi (null kalau order
     * tidak terisi) -- dipakai untuk menghitung level ATR SL/TP.
     */
    private executeBuy(

        candle:BacktestCandle

    ): number | null {


        const amount =

            this.calculateAmount(

                candle.close

            );


        const order =

            orderSimulator.execute({


                pair:

                    candle.pair,


                side:

                    "BUY",


                price:

                    candle.close,


                amount,


                timestamp:

                    candle.timestamp


            });



        const fill =

            fillSimulator.fill(

                order,

                {


                    volume:

                        candle.volume,


                    averageVolume:

                        candle.volume,


                    spread:

                        0.001,


                    volatility:

                        0.02


                }

            );



        if(fill.status==="FILLED"){

            this.portfolio.buy(

                candle.pair,

                fill.executionPrice,

                fill.filledAmount

            );

            this.entryTimestamp = candle.timestamp;

            return fill.executionPrice;

        }

        return null;

    }




    /**
     * Execute SELL
     */
    private executeSell(

        candle:BacktestCandle

    ){


        const closed =

            this.portfolio.sell(

                candle.close

            );


        if(!closed)

            return;



        
        // Profit BERSIH setelah fee beli+jual (portfolio sudah memotong
        // fee dari kas; sebelumnya tabel/PF/win rate memakai selisih
        // harga KOTOR sehingga tak cocok dengan Net Profit).
        const feePaid =
            (closed.entryPrice + closed.exitPrice) *
            closed.quantity *
            this.config.feeRate;
        const netProfit = closed.profitLoss - feePaid;
        const cost = closed.entryPrice * closed.quantity;
        const netReturnPercent =
            cost > 0 ? (netProfit / cost) * 100 : 0;

        this.trades.push({


            id:

                "TRD-"+(this.trades.length+1)+"-"+candle.timestamp,


            pair:

                closed.pair,


            entryPrice:

                closed.entryPrice,


            exitPrice:

                closed.exitPrice,


            quantity:

                closed.quantity,


            profitLoss:
                netProfit,


            returnPercent:
                netReturnPercent,


            // Jam simulasi (timestamp candle), BUKAN Date.now() dari portfolio.
            duration:
                candle.timestamp -
                this.entryTimestamp,

            openedAt:
                this.entryTimestamp,

            closedAt:
                candle.timestamp


        });

    }




    /**
     * Berapa persen SALDO KAS SAAT INI yang dibelanjakan per order.
     *
     * BUG SEBELUMNYA (ditemukan dari laporan user): dasar perhitungan
     * pakai `this.config.initialCapital` (modal awal statis) alih-alih
     * saldo kas yang SESUNGGUHNYA tersedia sekarang. Untuk trade
     * PERTAMA keduanya sama, tapi trade KEDUA dst -- setelah kas
     * berkurang oleh fee/rugi trade sebelumnya -- ukuran order tetap
     * dihitung seolah modal awal masih penuh, jadi `totalCost` bisa
     * melebihi kas yang tersisa (order mencoba belanja lebih dari
     * yang benar-benar dipunya). Trace nyata dari user: modal habis
     * ke Rp14.638 tapi order berikutnya minta Rp14.759 -- dihitung
     * dari initialCapital, bukan dari sisa kas Rp14.638 itu.
     *
     * SEKARANG: dasar perhitungan `this.portfolio.getBalance().cash`
     * (saldo kas real-time), bukan initialCapital.
     *
     * SEBELUMNYA (sesi lalu): hardcode 0.95 (buffer tetap 5%) --
     * gagal untuk modal kecil begitu fee sungguhan + sedikit slippage
     * eksekusi menggerus buffer itu, error "Insufficient balance"
     * generic tanpa angka jelas.
     *
     * SEKARANG: dinamis dari this.config.feeRate (nilai form yang
     * SESUNGGUHNYA dipakai VirtualPortfolio.buy() untuk hitung fee),
     * plus buffer keamanan tetap kecil untuk slippage eksekusi.
     * BUFFER_MIN memastikan tidak pernah mendekati 100% walau
     * feeRate di-set 0 oleh user.
     */
    private static readonly SLIPPAGE_SAFETY_BUFFER = 0.01;

    private static readonly BUFFER_MIN = 0.02;

    private calculateAmount(

        price:number

    ){

        const safetyMargin =
            Math.max(
                this.config.feeRate +
                BacktestSimulator.SLIPPAGE_SAFETY_BUFFER,
                BacktestSimulator.BUFFER_MIN
            );

        const spendableFraction =
            1 - safetyMargin;

        const availableCash =
            this.portfolio.getBalance().cash;

        return (

            availableCash *

            spendableFraction

        )

        /

        price;

    }




    private recordEquity(

        timestamp:number

    ){

        const snapshot =

            this.portfolio.snapshot();


        this.equityCurve.push({


            timestamp,

            equity:

                snapshot.equity,

            cash:

                snapshot.cash,

            assetValue:

                snapshot.assetValue


        });

    }




    /**
     * Final simulation result
     */
    result(){

        return {


            trades:

                this.trades,


            equityCurve:

                this.equityCurve,


            portfolio:

                this.portfolio.getBalance(),

            gateBlocks:

                this.gateBlocks


        };

    }


}



export default BacktestSimulator;
