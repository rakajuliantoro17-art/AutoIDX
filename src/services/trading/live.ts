/**
==========================================================
AURA Trade OS
Live Trading Service (REAL MONEY)
Version : 0.0.3 Alpha

Perubahan dari 0.0.2: buy() sekarang menerima tradeAmountIdr
eksplisit (opsional) dari caller (TradingEngine), konsisten
dengan paper.ts -- supaya risk-gate validation di
TradingEngine dan nominal order asli yang benar-benar
dikirim ke Indodax SELALU sama persis. Sisanya (ambil
kredensial dari akun aktif Firestore) TIDAK berubah.

Perubahan dari 0.0.3: setiap buy()/sell() sekarang mencatat
seluruh siklus hidup order (ORDER_CREATED -> ORDER_VALIDATED
-> CANARY_APPROVED/REJECTED (BUY saja) -> ORDER_SUBMITTED ->
ORDER_FILLED/REJECTED/RECONCILIATION_UNKNOWN) lewat
services/liveTrading/audit/executionAudit.ts (Phase 38/Batch 4,
sebelumnya orphan) via executionAuditSink.ts. Best-effort/non-
fatal seperti recordCanarySafe -- lihat auditSafe().
==========================================================
*/

import { fetchBestBidAsk, buildSpreadSnapshot } from "@/services/trading/spreadSnapshot";
import { estimateRealizedPnlIdr } from "@/services/trading/pnlEstimate";
import { PhaseTimer, SLOW_ORDER_LOG_MS } from "./phaseTimer";
import { resolveCanaryPositionLimit } from "./canaryLimit";
import { IndodaxClient } from "@/services/liveTrading/exchange/indodaxClient";
import { getActiveIndodaxAccount } from "@/services/firebase/indodaxAccountsAdmin";
import { recordTrade, recordLog } from "@/services/firebase/logService";
import { getOpenPositionsCount } from "@/services/firebase/botState";
import { BOT_CONFIG } from "@/config/bot";
import { validateLiveOrder } from "./liveOrderValidator";
import { evaluateOrderBreaker } from "@/services/safety/orderBreaker";
import { raiseAlert } from "@/services/alerts/raiseAlert";
import { readOrderBreaker, recordOrderFailure, recordOrderSuccess } from "@/services/firebase/orderBreakerStore";
import { validateLiveSellOrder } from "./liveSellValidator";
import { BelowMinimumOrderError, isBelowMinOrderValue, isMinOrderError } from "./minOrder";
import { getCanarySnapshot, getRecentCanaryOrders, recordCanaryOrder } from "@/services/liveTrading/monitoring/canaryStore";
import { CanaryOrderMetric } from "@/services/liveTrading/monitoring/canaryMetrics";
import { getLiveTradingConfig } from "@/services/liveTrading/risk/liveTradingConfig";
import { getReconciliationStatus } from "@/services/firebase/reconciliationStatus";
import {
  acquireLiveOrderLock,
  releaseLiveOrderLock,
  markLiveOrderUncertain,
} from "@/services/firebase/liveOrderLock";
import executionAudit from "@/services/firebase/executionAuditSink";

export interface LiveTradeRequest {
  pair: string;
  price: number; // harga referensi saat sinyal (dipakai sbg fallback & estimasi)
  amount?: number; // WAJIB untuk SELL (jumlah koin dari posisi tercatat)
  /**
   * Nominal IDR eksplisit dari caller (TradingEngine).
   * Kalau tidak diisi, fallback ke BOT_CONFIG.defaultTradeAmount.
   */
  tradeAmountIdr?: number;
  /**
   * Batas posisi terbuka dari Settings (Max Open Position). Bila diisi, gerbang
   * canary MENGIKUTI nilai ini -- tidak perlu mengubah env/kode tiap batas
   * posisi diubah. Kosong -> fallback BOT_CANARY_MAX_OPEN_ORDERS.
   */
  maxOpenPositions?: number;
  /** Harga masuk posisi (SELL): dipakai menghitung perkiraan PnL untuk Canary Monitor. */
  entryPrice?: number;
  /** Konteks exit (alasan, PnL%, kondisi entry) -- dicatat ke dokumen trade SELL. */
  context?: Record<string, number | string>;
  /**
   * Nama strategi yang menghasilkan sinyal ini - dicatat ke
   * TradeLog untuk atribusi profit->strategi (strategyAnalytics.ts).
   * BUY: strategi yang menghasilkan sinyal BUY saat ini. SELL:
   * strategi yang MEMBUKA posisi ini (dari state.strategyAtEntry),
   * bukan strategi aktif saat SELL - supaya profit/loss teratribusi
   * ke strategi yang bertanggung jawab atas keputusan masuk.
   */
  strategy?: string;
}

export interface LiveTradeResult {
  success: boolean;
  orderId: string;
  pair: string;
  side: "BUY" | "SELL";
  price: number;
  amount: number;
  total: number;
  timestamp: string;
}

class LiveTradingService {

  /**
   * Local correlation ID untuk 1 percobaan order, dibuat SEBELUM
   * ada order_id dari Indodax (dipakai menyambungkan semua event
   * ExecutionAudit satu order yang sama dari ORDER_CREATED sampai
   * ORDER_FILLED/REJECTED, termasuk event yang terjadi SEBELUM
   * order_id asli diketahui).
   */
  private newLocalOrderId(pair: string, side: "BUY" | "SELL"): string {
    return `live_${side.toLowerCase()}_${pair}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }

  /**
   * Best-effort dengan sengaja - sama seperti recordCanarySafe().
   * Audit trail TIDAK PERNAH boleh menggagalkan order asli.
   */
  private async auditSafe(
    ...args: Parameters<typeof executionAudit.record>
  ): Promise<void> {
    try {
      await executionAudit.record(...args);
    } catch (error) {
      console.error("[LiveTrading] Gagal mencatat execution audit (non-fatal):", error);
    }
  }

  /**
   * Umur maksimum reconciliation yang masih dianggap "segar" --
   * kalau cron/reconcile.ts belum jalan lagi dalam rentang ini,
   * statusnya dianggap BASI dan BUY diblokir (fail-closed), bukan
   * dianggap "aman karena belum pernah ketahuan bermasalah".
   * Default 15 menit -- longgar dibanding interval scan (30
   * detik) supaya tidak mem-block gara-gara reconcile.ts sendiri
   * dipanggil di cron terpisah dengan interval lebih jarang,
   * tapi tetap cukup ketat untuk menangkap kalau cron itu
   * berhenti jalan sama sekali.
   */
  private readonly RECONCILIATION_MAX_AGE_MS =
    (Number(process.env.BOT_CANARY_RECONCILIATION_MAX_AGE_MINUTES) || 15) * 60_000;

  /**
   * Menegakkan `requireReconciliation` dari liveTradingConfig.ts
   * -- SEBELUMNYA field ini "disimpan untuk kelengkapan config
   * tapi tidak pernah ditegakkan oleh kode manapun". Dipanggil
   * HANYA dari buy() (bukan sell()) -- exit posisi yang sudah ada
   * tidak boleh terhambat oleh gerbang keamanan tambahan ini,
   * konsisten dengan prinsip Emergency Stop di seluruh sistem.
   */
  private async assertReconciliationFresh(): Promise<void> {

    const status = await getReconciliationStatus();

    if (!status) {

      const reason =
        "Belum ada hasil reconciliation posisi vs Indodax sama sekali " +
        "(cron/reconcile.ts belum pernah jalan sukses). Pastikan cron " +
        "itu sudah dikonfigurasi & sempat jalan minimal sekali sebelum live BUY.";

      await recordLog("RISK", "warning", `LIVE BUY ditolak: ${reason}`);
      throw new Error(reason);

    }

    const ageMs = Date.now() - status.checkedAt;

    if (ageMs > this.RECONCILIATION_MAX_AGE_MS) {

      const reason =
        `Hasil reconciliation terakhir sudah basi (${Math.round(ageMs / 60_000)} menit lalu, ` +
        `batas ${Math.round(this.RECONCILIATION_MAX_AGE_MS / 60_000)} menit). ` +
        `Cek apakah cron/reconcile.ts masih berjalan terjadwal.`;

      await recordLog("RISK", "warning", `LIVE BUY ditolak: ${reason}`);
      throw new Error(reason);

    }

    if (!status.consistent) {

      const reason =
        `Reconciliation terakhir menemukan ${status.mismatchCount} mismatch antara posisi ` +
        `tercatat dan saldo/order asli di Indodax -- kemungkinan emergency stop sudah aktif, ` +
        `tapi gerbang ini tetap memblokir BUY secara eksplisit sampai diverifikasi manual.`;

      await recordLog("RISK", "danger", `LIVE BUY ditolak: ${reason}`);
      throw new Error(reason);

    }

  }

  /**
   * Ambil client Indodax dengan kredensial akun yang sedang
   * aktif (didekripsi dari Firestore). Kalau tidak ada akun
   * aktif, lempar error - JANGAN fallback diam-diam ke env var,
   * supaya jelas kalau memang belum ada akun yang dikonfigurasi.
   */
  private async getClient(): Promise<IndodaxClient> {

    const account = await getActiveIndodaxAccount();

    if (!account) {

      throw new Error(
        "Tidak ada akun Indodax aktif yang ditemukan (cek BOT_OWNER_UID & isActive di dashboard settings)."
      );

    }

    return new IndodaxClient({
      apiKey: account.apiKey,
      secretKey: account.secretKey,
    });

  }

  /**
   * Helper best-effort - kegagalan mencatat metrik canary TIDAK
   * PERNAH boleh menggagalkan/membatalkan trade asli yang sudah
   * terjadi (order sudah dikirim ke Indodax, uang sudah bergerak).
   */
  private async recordCanarySafe(metric: CanaryOrderMetric): Promise<void> {
    try {
      await recordCanaryOrder(metric);
    } catch (error) {
      console.error("[LiveTrading] Gagal mencatat canary metric (non-fatal):", error);
    }
  }

  /**
   * BUY asli - market order.
   *
   * SEKARANG dibungkus DUA lapis pemeriksaan tambahan
   * (sebelumnya orphan total/tidak pernah dipakai):
   *
   * 1. Canary Metrics (canaryMetrics.ts/canaryStore.ts) - blokir
   *    kalau statistik eksekusi (win rate/error rate/drawdown)
   *    sedang CRITICAL.
   * 2. Live Trading Config (liveTradingConfig.ts) - gerbang
   *    TAMBAHAN khusus fase canary/testing skala kecil:
   *    - `BOT_CANARY_ENABLED` harus eksplisit "true" (default
   *      FALSE - fail-closed, terpisah dari BOT_MODE/BOT_LIVE_CONFIRM
   *      yang sudah ada).
   *    - Kalau `canaryOnly` aktif (default true), nominal per
   *      trade DIBATASI ke `maxTradeAmount` (default Rp25.000).
   *    - `maxOpenOrders` (default 1) dan `maxConsecutiveFailures`
   *      (default 3, dihitung dari histori canary) ditegakkan di
   *      sini juga.
   *
   * CATATAN: `requireReconciliation` di config BELUM ditegakkan -
   * butuh logika bandingkan posisi tercatat vs saldo/posisi asli
   * di Indodax yang belum ada.
   */
  async buy(
    request: LiveTradeRequest
  ): Promise<LiveTradeResult> {

    const localOrderId = this.newLocalOrderId(request.pair, "BUY");

    await this.auditSafe("ORDER_CREATED", localOrderId, {
      metadata: { pair: request.pair, side: "BUY", requestedTradeAmountIdr: request.tradeAmountIdr },
    });

    const canaryConfig = getLiveTradingConfig();

    if (!canaryConfig.enabled) {

      const reason =
        "Gerbang canary (BOT_CANARY_ENABLED) belum diaktifkan - set env var ini ke \"true\" di Vercel kalau memang sudah siap live trading skala kecil.";

      await recordLog("RISK", "warning", `LIVE BUY ditolak: ${reason}`);

      await this.auditSafe("CANARY_REJECTED", localOrderId, { metadata: { reason } });

      throw new Error(reason);

    }

    if (canaryConfig.requireReconciliation) {

      try {

        await this.assertReconciliationFresh();

      } catch (error) {

        await this.auditSafe("CANARY_REJECTED", localOrderId, {
          metadata: { reason: error instanceof Error ? error.message : String(error), gate: "reconciliation" },
        });

        throw error;

      }

    }

    const effectiveTradeAmountIdr =
      request.tradeAmountIdr ?? BOT_CONFIG.defaultTradeAmount;

    if (canaryConfig.canaryOnly && effectiveTradeAmountIdr > canaryConfig.maxTradeAmount) {

      const reason = `Fase canary aktif - nominal trade (Rp${effectiveTradeAmountIdr.toLocaleString("id-ID")}) melebihi batas Rp${canaryConfig.maxTradeAmount.toLocaleString("id-ID")}. Set BOT_CANARY_MAX_TRADE_AMOUNT lebih besar atau BOT_CANARY_ONLY=false kalau sudah siap keluar fase canary.`;

      await recordLog("RISK", "warning", `LIVE BUY ditolak: ${reason}`);

      await this.auditSafe("CANARY_REJECTED", localOrderId, { metadata: { reason, gate: "maxTradeAmount" } });

      throw new Error(reason);

    }

    const openPositions = await getOpenPositionsCount();

    const canaryPositionLimit = resolveCanaryPositionLimit(request.maxOpenPositions, canaryConfig.maxOpenOrders);

    if (openPositions >= canaryPositionLimit) {

      const reason = `Fase canary aktif - posisi terbuka (${openPositions}) sudah mencapai batas ${canaryPositionLimit}.`;

      await recordLog("RISK", "warning", `LIVE BUY ditolak: ${reason}`);

      await this.auditSafe("CANARY_REJECTED", localOrderId, { metadata: { reason, gate: "maxOpenOrders" } });

      throw new Error(reason);

    }

    const canarySnapshot = await getCanarySnapshot();

    if (canarySnapshot.status === "CRITICAL") {

      const reason = `Canary CRITICAL - BUY live diblokir otomatis (${canarySnapshot.reasons.join("; ") || "lihat snapshot"}).`;

      await recordLog("RISK", "danger", `LIVE BUY ditolak: ${reason}`);

      await this.auditSafe("CANARY_REJECTED", localOrderId, { metadata: { reason, gate: "canarySnapshot" } });

      throw new Error(reason);

    }

    // Consecutive failures TERBARU (bukan dari seluruh histori) -
    // ambil order terakhir dari canaryStore, hitung mundur selama
    // masih FAILED/REJECTED berturut-turut.
    const recentOrders = await getRecentCanaryOrders(canaryConfig.maxConsecutiveFailures + 5);

    if (recentOrders.length > 0) {

      let consecutiveFailures = 0;

      for (let i = recentOrders.length - 1; i >= 0; i--) {

        if (recentOrders[i].status === "FAILED" || recentOrders[i].status === "REJECTED") {
          consecutiveFailures++;
        } else {
          break;
        }

      }

      if (consecutiveFailures >= canaryConfig.maxConsecutiveFailures) {

        const reason = `${consecutiveFailures} kegagalan berturut-turut - melebihi batas ${canaryConfig.maxConsecutiveFailures}. Periksa dulu penyebabnya sebelum lanjut.`;

        await recordLog("RISK", "danger", `LIVE BUY ditolak: ${reason}`);

        await this.auditSafe("CANARY_REJECTED", localOrderId, { metadata: { reason, gate: "consecutiveFailures" } });

        throw new Error(reason);

      }

    }

    await this.auditSafe("CANARY_APPROVED", localOrderId);

    const startedAt = Date.now();

    try {

      const result = await this.buyInternal(request, localOrderId);

      await this.recordCanarySafe({
        orderId: result.orderId,
        symbol: result.pair,
        side: "BUY",
        amount: result.amount,
        price: result.price,
        status: "FILLED",
        latencyMs: Date.now() - startedAt,
        timestamp: Date.now(),
      });

      return result;

    } catch (error) {

      await this.auditSafe("EXECUTION_FAILED", localOrderId, {
        metadata: { error: error instanceof Error ? error.message : String(error) },
      });

      await this.recordCanarySafe({
        orderId: `failed_${startedAt}`,
        symbol: request.pair,
        side: "BUY",
        // CanaryMetrics.recordOrder() menolak amount<=0 - pakai
        // tradeAmountIdr sbg proxy jumlah order yang DICOBA (bukan
        // jumlah koin, karena order gagal sebelum sempat tahu itu),
        // dengan fallback kecil kalau nilainya somehow 0/negatif.
        amount: (request.tradeAmountIdr ?? BOT_CONFIG.defaultTradeAmount) || 1,
        status: "FAILED",
        latencyMs: Date.now() - startedAt,
        timestamp: Date.now(),
        error: error instanceof Error ? error.message : String(error),
      });

      throw error;

    }

  }

  private async buyInternal(
    request: LiveTradeRequest,
    localOrderId: string
  ): Promise<LiveTradeResult> {

    const tradeAmountIdr =
      request.tradeAmountIdr ?? BOT_CONFIG.defaultTradeAmount;

    // --- Pre-flight validation (pair format + minimum order
    // Indodax) SEBELUM panggilan API apa pun -- gagal cepat
    // dengan pesan jelas, bukan baru ketahuan setelah request
    // ke Indodax gagal dengan pesan mentah dari API mereka. ---
    const validation = validateLiveOrder({
      pair: request.pair,
      tradeAmountIdr,
    });

    if (!validation.valid) {

      await recordLog(
        "RISK",
        "danger",
        `LIVE BUY ditolak validasi pre-flight ${request.pair.toUpperCase()}: ${validation.message}`
      );

      await this.auditSafe("ORDER_REJECTED", localOrderId, {
        metadata: { stage: "preflight-validation", message: validation.message },
      });

      throw new Error(
        `Order tidak valid: ${validation.message}`
      );

    }

    await this.auditSafe("ORDER_VALIDATED", localOrderId, {
      metadata: { pair: request.pair, tradeAmountIdr },
    });

    const phases = new PhaseTimer();

    const client = await this.getClient();
    phases.mark("getClient");

    // --- Cek saldo IDR cukup sebelum order ---
    const info = await client.getInfo();
    phases.mark("getInfo");

    if (!info.success) {

      await recordLog(
        "BOT",
        "danger",
        `LIVE BUY GAGAL ${request.pair.toUpperCase()} - tidak bisa ambil saldo: ${info.message}`
      );

      throw new Error(`Gagal ambil saldo Indodax: ${info.message}`);

    }

    const idrBalance = Number(info.data.balance?.idr ?? 0);

    if (idrBalance < tradeAmountIdr) {

      await recordLog(
        "RISK",
        "warning",
        `LIVE BUY dibatalkan - saldo IDR tidak cukup (${idrBalance} < ${tradeAmountIdr})`
      );

      throw new Error(
        `Saldo IDR tidak cukup (tersedia ${idrBalance}, butuh ${tradeAmountIdr})`
      );

    }

    // --- Idempotency guard (services/firebase/liveOrderLock.ts,
    // sebelumnya orphan) - diambil SEBELUM order asli dikirim ke
    // Indodax. Kalau ada lock PENDING lain untuk pair+BUY yang
    // sama (mis. cron overlap), acquire() ini akan throw dan
    // order TIDAK dikirim sama sekali - fail-safe di sisi kita,
    // bukan cuma mengandalkan Indodax menolak duplikat.
    // --- Pemutus order (Phase 45): BUY dihentikan sementara setelah
    // kegagalan kirim order beruntun atau bila status pemutus tak terbaca
    // (fail-closed). SELL tidak pernah diblokir di sini. ---
    const breaker = await readOrderBreaker();
    const breakerDecision = breaker.readFailed
      ? null
      : evaluateOrderBreaker(breaker.state, Date.now());

    if (breaker.readFailed || (breakerDecision && !breakerDecision.allow)) {

      const retryMin =
        breakerDecision && !breakerDecision.allow
          ? Math.ceil(breakerDecision.retryInMs / 60_000)
          : null;

      if (!breaker.readFailed) {
        await raiseAlert(
          "ORDER_BREAKER",
          "Pemutus order aktif",
          `${breaker.state.consecutiveFailures} kegagalan kirim order beruntun; BUY diblokir sekitar ${retryMin} menit. Periksa koneksi/API Indodax.`
        );
      }

      await recordLog(
        "RISK",
        "warning",
        breaker.readFailed
          ? `LIVE BUY ${request.pair.toUpperCase()} diblokir - status pemutus order tidak bisa dibaca (fail-closed).`
          : `LIVE BUY ${request.pair.toUpperCase()} diblokir - pemutus order aktif setelah ${breaker.state.consecutiveFailures} kegagalan kirim order beruntun, coba lagi sekitar ${retryMin} menit.`
      );

      await this.auditSafe("ORDER_REJECTED", localOrderId, {
        metadata: { stage: "order-breaker", consecutiveFailures: breaker.state.consecutiveFailures },
      });

      throw new Error(
        breaker.readFailed
          ? "BUY diblokir: status pemutus order tidak terbaca."
          : `BUY diblokir: pemutus order aktif (${breaker.state.consecutiveFailures} kegagalan beruntun).`
      );

    }

    await acquireLiveOrderLock(request.pair, "BUY");
    phases.mark("lock");

    // Sengaja BUKAN try/finally biasa dengan release tanpa syarat
    // - kasus certainty==="UNCERTAIN" (exception network SEBELUM
    // dapat jawaban jelas dari Indodax) harus MENAHAN lock lewat
    // markLiveOrderUncertain(), bukan melepasnya seolah aman untuk
    // dicoba lagi. Flag lockResolved menandai jalur mana yang
    // sudah menangani lock supaya finally di bawah tidak
    // menimpanya dengan release biasa.
    let lockResolved = false;

    try {

      await this.auditSafe("ORDER_SUBMITTED", localOrderId, {
        metadata: { pair: request.pair, tradeAmountIdr },
      });

      // --- Tempatkan order asli ---
      // Observasi spread: dimulai bersamaan dengan order (tidak menambah latensi, tidak pernah melempar).
      const quotePromise = fetchBestBidAsk(request.pair);

      const result = await client.trade({
        pair: request.pair,
        type: "buy",
        orderType: "market",
        idr: tradeAmountIdr,
      });

      if (!result.success) {

        await recordOrderFailure();

        if (result.certainty === "UNCERTAIN") {

          await markLiveOrderUncertain(
            request.pair,
            "BUY",
            result.message ?? "Trade gagal via exception, status tidak pasti."
          );

          await raiseAlert(
            "ORDER_UNCERTAIN",
            "Status order tidak pasti (BUY)",
            `${request.pair.toUpperCase()}: respons Indodax tidak diterima, order mungkin tereksekusi. Cek riwayat order di Indodax lalu resolve lock manual.`
          );

          lockResolved = true;

          await recordLog(
            "BOT",
            "danger",
            `LIVE BUY ${request.pair.toUpperCase()} STATUS TIDAK PASTI (kemungkinan tereksekusi tapi respons gagal diterima) - lock ditahan, cek riwayat order asli di Indodax sebelum resolve manual: ${result.message}`
          );

          await this.auditSafe("RECONCILIATION_UNKNOWN", localOrderId, {
            metadata: { message: result.message, reason: "exception sebelum respons jelas dari Indodax - lihat uncertainOrderReconciler.ts" },
          });

        } else {

          await recordLog(
            "BOT",
            "danger",
            `LIVE BUY GAGAL ${request.pair.toUpperCase()}: ${result.message}`
          );

          await this.auditSafe("ORDER_REJECTED", localOrderId, {
            metadata: { message: result.message },
          });

        }

        throw new Error(result.message);

      }

      await recordOrderSuccess();

      phases.mark("trade");

      await releaseLiveOrderLock(request.pair, "BUY", true);
      lockResolved = true;

      await this.auditSafe("ORDER_FILLED", localOrderId, {
        exchangeOrderId: String(result.data.order_id),
        metadata: { rawResponse: result.data },
      });

      // --- Catat RAW response penuh, untuk verifikasi manual ---
      await recordLog(
        "SYSTEM",
        "info",
        `LIVE BUY raw response ${request.pair.toUpperCase()}: ${JSON.stringify(
          result.data
        )}`
      );

      const coin = request.pair.replace(/_idr$/i, "");

      const receivedCoin = Number(
        (result.data as any)[`receive_${coin}`] ?? 0
      );

      const spentIdr = Number(
        (result.data as any).spend_rp ?? tradeAmountIdr
      );

      const actualPrice =
        receivedCoin > 0
          ? spentIdr / receivedCoin
          : request.price;

      const buySpread = buildSpreadSnapshot(await quotePromise, "BUY", actualPrice);

      await recordTrade({

        pair: request.pair,

        type: "BUY",

        price: actualPrice,

        amount: receivedCoin,

        totalIdr: spentIdr,

        ...(buySpread ? { spread: { ...buySpread } } : {}),

        fee: Number((result.data as any).fee ?? 0),

        orderId: String(result.data.order_id),

        reason: "Live Trading BUY",

        mode: "live",

        strategy: request.strategy,

      });

      await recordLog(
        "BOT",
        "success",
        `LIVE BUY ${request.pair.toUpperCase()} @ ${actualPrice.toFixed(
          0
        )} (order_id: ${result.data.order_id})`
      );

      phases.mark("catat");

      if (phases.totalMs() > SLOW_ORDER_LOG_MS) {
        await recordLog(
          "RISK",
          "warning",
          `[LATENSI LAMBAT] BUY ${request.pair.toUpperCase()} total ${phases.totalMs()}ms: ${phases.summary()}`
        );
      }

      return {

        success: true,

        orderId: String(result.data.order_id),

        pair: request.pair,

        side: "BUY",

        price: actualPrice,

        amount: receivedCoin,

        total: spentIdr,

        timestamp: new Date().toISOString(),

      };

    } finally {

      // Jalur error mana pun yang belum menangani lock secara
      // eksplisit (mis. exception dari recordTrade/recordLog
      // setelah order sukses TIDAK akan sampai sini karena
      // lockResolved sudah true di atas; ini menangani jalur
      // gagal CERTAIN yang belum sempat release di atas).
      if (!lockResolved) {
        await releaseLiveOrderLock(request.pair, "BUY", false);
      }

    }

  }

  /**
   * SELL asli - market order.
   *
   * TIDAK ADA pemeriksaan Canary CRITICAL di sini secara sengaja -
   * konsisten dengan prinsip Emergency Stop yang sudah ada di
   * TradingEngine ("Emergency Stop HANYA memblokir BUY baru,
   * TIDAK PERNAH memblokir SELL/stop-loss/take-profit paksa").
   * Kalau canary lagi CRITICAL, yang perlu diblokir adalah posisi
   * BARU (BUY), bukan keluar dari posisi yang sudah ada.
   */
  async sell(
    request: LiveTradeRequest
  ): Promise<LiveTradeResult> {

    const localOrderId = this.newLocalOrderId(request.pair, "SELL");

    await this.auditSafe("ORDER_CREATED", localOrderId, {
      metadata: { pair: request.pair, side: "SELL", amount: request.amount },
    });

    const startedAt = Date.now();

    try {

      const result = await this.sellInternal(request, localOrderId);

      const pnl =
        request.entryPrice !== undefined
          ? estimateRealizedPnlIdr({
              entryPrice: request.entryPrice,
              exitPrice: result.price,
              amount: result.amount,
            })
          : undefined;

      await this.recordCanarySafe({
        orderId: result.orderId,
        symbol: result.pair,
        side: "SELL",
        amount: result.amount,
        price: result.price,
        status: "FILLED",
        latencyMs: Date.now() - startedAt,
        timestamp: Date.now(),
        ...(pnl !== undefined ? { pnl } : {}),
      });

      return result;

    } catch (error) {

      // Di bawah minimum order: tidak dicatat sebagai FAILED/EXECUTION_FAILED.
      if (error instanceof BelowMinimumOrderError) throw error;

      await this.auditSafe("EXECUTION_FAILED", localOrderId, {
        metadata: { error: error instanceof Error ? error.message : String(error) },
      });

      await this.recordCanarySafe({
        orderId: `failed_${startedAt}`,
        symbol: request.pair,
        side: "SELL",
        // Sama seperti di atas - amount<=0 ditolak CanaryMetrics,
        // pakai fallback kecil kalau amount asli tidak diketahui.
        amount: request.amount || 1e-8,
        status: "FAILED",
        latencyMs: Date.now() - startedAt,
        timestamp: Date.now(),
        error: error instanceof Error ? error.message : String(error),
      });

      throw error;

    }

  }

  private async sellInternal(
    request: LiveTradeRequest,
    localOrderId: string
  ): Promise<LiveTradeResult> {

    if (!request.amount || request.amount <= 0) {

      await this.auditSafe("ORDER_REJECTED", localOrderId, {
        metadata: { stage: "preflight-validation", message: "amount tidak valid" },
      });

      throw new Error(
        "LIVE SELL butuh amount (jumlah koin) dari posisi yang tercatat di bot_state."
      );

    }

    // --- Pre-flight validation FORMAT PAIR (services/validation/,
    // ObjectValidator+PrimitiveValidator - lihat liveSellValidator.ts
    // untuk penjelasan lengkap). Cek amount>0 di atas TETAP jadi
    // baris pertahanan utama untuk amount -- ini TAMBAHAN, bukan
    // pengganti, dan cakupannya khusus FORMAT PAIR yang SEBELUMNYA
    // tidak pernah dicek sama sekali untuk SELL.
    //
    // KONSISTEN dengan prinsip "SELL tidak pernah diblokir gerbang
    // bisnis" (CanaryGate/reconciliation/dst SENGAJA tidak berlaku
    // untuk SELL, lihat komentar sell() di atas) -- ini BUKAN
    // gerbang bisnis, ini sanity-check KORUPSI DATA (sama kategori
    // dengan cek amount>0 yang sudah ada SEBELUM file ini pernah
    // ditulis). pair selalu berasal dari bot_state yang sudah
    // divalidasi saat BUY, jadi dalam kondisi normal TIDAK PERNAH
    // gagal -- kalaupun gagal, itu tandanya ada bug upstream yang
    // justru harus menghentikan order, bukan diloloskan. ---
    const sellValidation = validateLiveSellOrder({
      pair: request.pair,
      amount: request.amount,
    });

    if (!sellValidation.valid) {

      await recordLog(
        "RISK",
        "danger",
        `LIVE SELL ditolak validasi pre-flight ${request.pair.toUpperCase()}: ${sellValidation.message}`
      );

      await this.auditSafe("ORDER_REJECTED", localOrderId, {
        metadata: { stage: "preflight-validation", message: sellValidation.message },
      });

      throw new Error(`Order tidak valid: ${sellValidation.message}`);

    }

    await this.auditSafe("ORDER_VALIDATED", localOrderId, {
      metadata: { pair: request.pair, amount: request.amount },
    });

    const phases = new PhaseTimer();

    const client = await this.getClient();
    phases.mark("getClient");

    // --- Idempotency guard, sama seperti buyInternal() di atas -
    // lihat komentar di sana untuk penjelasan lengkap pola
    // lockResolved. SELL sama pentingnya untuk dijaga dari
    // duplikat - overlap cron yang mengirim SELL dua kali bisa
    // menjual koin lebih dari posisi yang sebenarnya tercatat. ---
    // Di bawah minimum order Indodax: order pasti ditolak. Jangan kirim,
    // jangan ambil lock, jangan hitung sebagai kegagalan.
    if (request.price && isBelowMinOrderValue(request.amount, request.price)) {
      throw new BelowMinimumOrderError(request.pair, request.amount * request.price);
    }

    await acquireLiveOrderLock(request.pair, "SELL");
    phases.mark("lock");

    let lockResolved = false;

    try {

      await this.auditSafe("ORDER_SUBMITTED", localOrderId, {
        metadata: { pair: request.pair, amount: request.amount },
      });

      const quotePromise = fetchBestBidAsk(request.pair);

      const result = await client.trade({
        pair: request.pair,
        type: "sell",
        orderType: "market",
        coinAmount: request.amount,
      });

      if (!result.success) {

        if (result.certainty === "UNCERTAIN") {

          await markLiveOrderUncertain(
            request.pair,
            "SELL",
            result.message ?? "Trade gagal via exception, status tidak pasti."
          );

          await raiseAlert(
            "ORDER_UNCERTAIN",
            "Status order tidak pasti (SELL)",
            `${request.pair.toUpperCase()}: respons Indodax tidak diterima, order mungkin tereksekusi. Cek riwayat order di Indodax lalu resolve lock manual.`
          );

          lockResolved = true;

          await recordLog(
            "BOT",
            "danger",
            `LIVE SELL ${request.pair.toUpperCase()} STATUS TIDAK PASTI (kemungkinan tereksekusi tapi respons gagal diterima) - lock ditahan, cek riwayat order asli di Indodax sebelum resolve manual: ${result.message}`
          );

          await this.auditSafe("RECONCILIATION_UNKNOWN", localOrderId, {
            metadata: { message: result.message, reason: "exception sebelum respons jelas dari Indodax - lihat uncertainOrderReconciler.ts" },
          });

        } else if (isMinOrderError(result.message)) {

          // Ditolak karena di bawah minimum: bukan kegagalan sistem.
          throw new BelowMinimumOrderError(
            request.pair,
            request.amount * (request.price || 0),
            result.message
          );

        } else {

          await recordLog(
            "BOT",
            "danger",
            `LIVE SELL GAGAL ${request.pair.toUpperCase()}: ${result.message}`
          );

          await this.auditSafe("ORDER_REJECTED", localOrderId, {
            metadata: { message: result.message },
          });

        }

        throw new Error(result.message);

      }

      phases.mark("trade");

      await releaseLiveOrderLock(request.pair, "SELL", true);
      lockResolved = true;

      await this.auditSafe("ORDER_FILLED", localOrderId, {
        exchangeOrderId: String(result.data.order_id),
        metadata: { rawResponse: result.data },
      });

      // --- Catat RAW response penuh, untuk verifikasi manual ---
      await recordLog(
        "SYSTEM",
        "info",
        `LIVE SELL raw response ${request.pair.toUpperCase()}: ${JSON.stringify(
          result.data
        )}`
      );

      const data = result.data as any;

      const receivedIdr = Number(
        data.receive_idr ?? data.receive_rp ?? 0
      );

      const total =
        receivedIdr > 0
          ? receivedIdr
          : request.amount * request.price;

      const actualPrice =
        receivedIdr > 0
          ? receivedIdr / request.amount
          : request.price;

      const sellSpread = buildSpreadSnapshot(await quotePromise, "SELL", actualPrice);

      await recordTrade({

        pair: request.pair,

        type: "SELL",

        price: actualPrice,

        amount: request.amount,

        totalIdr: total,

        ...(sellSpread ? { spread: { ...sellSpread } } : {}),

        fee: Number(data.fee ?? 0),

        orderId: String(data.order_id),

        reason: "Live Trading SELL",

        ...(request.context ? { ctx: request.context } : {}),

        mode: "live",

        strategy: request.strategy,

      });

      await recordLog(
        "BOT",
        "success",
        `LIVE SELL ${request.pair.toUpperCase()} @ ${actualPrice.toFixed(
          0
        )} (order_id: ${data.order_id})`
      );

      phases.mark("catat");

      if (phases.totalMs() > SLOW_ORDER_LOG_MS) {
        await recordLog(
          "RISK",
          "warning",
          `[LATENSI LAMBAT] SELL ${request.pair.toUpperCase()} total ${phases.totalMs()}ms: ${phases.summary()}`
        );
      }

      return {

        success: true,

        orderId: String(data.order_id),

        pair: request.pair,

        side: "SELL",

        price: actualPrice,

        amount: request.amount,

        total,

        timestamp: new Date().toISOString(),

      };

    } finally {

      if (!lockResolved) {
        await releaseLiveOrderLock(request.pair, "SELL", false);
      }

    }

  }

}

const liveTradingService = new LiveTradingService();

export default liveTradingService;
