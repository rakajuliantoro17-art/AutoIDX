/**
==========================================================
AURA Trade OS
Backtesting Dashboard
Version : 0.2.0 Alpha

Perubahan dari 0.1.0: sebelumnya seluruh halaman ini statis
(summary hardcode, tidak ada cara menjalankan backtest sama
sekali - tidak ada tombol run). Sekarang berbentuk form
(pair/timeframe/periode/strategi) yang memanggil
/api/backtest/run, mengambil candle historis asli dari
Indodax, dan menampilkan hasil simulasi sesungguhnya.
==========================================================
*/
"use client";

import { useState } from "react";
import { useAuth } from "@/services/auth/AuthContext";
import { formatIDR, POPULAR_PAIRS } from "@/utils";

interface BacktestReport {
  title: string;
  strategy: string;
  pair: string;
  summary: {
    initialCapital: number;
    finalCapital: number;
    profitLoss: number;
    returnPercent: number;
  };
  performance: {
    totalTrades: number;
    winningTrades: number;
    losingTrades: number;
    winRate: number;
    totalProfit: number;
    totalReturn: number;
    maxDrawdown: number;
    profitFactor: number;
    sharpeRatio: number;
  };
  trading: {
    totalTrades: number;
    winningTrades: number;
    losingTrades: number;
    averageTrade: number;
  };
  risk: {
    maxDrawdown: number;
    sharpeRatio: number;
    riskLevel: string;
  };
  equityCurve: { timestamp: number; equity: number }[];
  generatedAt: number;
}

interface BacktestTradeRow {
  id: string;
  pair: string;
  entryPrice: number;
  exitPrice: number;
  profitLoss: number;
  openedAt: number;
  closedAt: number;
}

interface RunResponse {
  report: BacktestReport;
  candleCount: number;
  durationMs: number;
  trades?: BacktestTradeRow[];
  coveredDays?: number;
  requestedDays?: number;
  firstCandleAt?: number;
  lastCandleAt?: number;
  gateBlocks?: Record<string, number>;
  benchmark?: {
    buyHoldReturnPercent: number;
    strategyReturnPercent: number;
  };
}

const TIMEFRAME_OPTIONS = [
  { value: "1h", label: "1 Jam" },
  { value: "4h", label: "4 Jam" },
  { value: "1d", label: "1 Hari" },
];
const STRATEGY_OPTIONS = [
  { value: "EMA_CROSSOVER", label: "EMA 9 / EMA 21 Crossover" },
  { value: "AURA_TREND", label: "AURA Trend (EMA + MACD + ADX + RSI)" },
  { value: "MOMENTUM", label: "Momentum (RSI + Stochastic + MACD)" },
  { value: "AURA_QUALITY", label: "AURA Quality (kandidat: AURA Trend + EMA wajib)" },
  { value: "AURA_BREAKOUT", label: "AURA Breakout (kandidat eksperimen, uji di 1 jam)" },
];

interface BatchPairResult {
  pair: string;
  status: "OK" | "ERROR";
  error?: string;
  returnPercent?: number;
  buyHoldReturnPercent?: number;
  totalTrades?: number;
  winRate?: number;
  maxDrawdown?: number;
  profitFactor?: number;
}

interface BatchResponse {
  results: BatchPairResult[];
  note?: string;
  aggregate: {
    pairsTested: number;
    pairsFailed: number;
    avgReturnPercent: number;
    avgWinRate: number;
    profitablePairs: number;
  } | null;
}

const DEFAULT_BATCH_PAIRS = "btc_idr,eth_idr,xrp_idr,sol_idr,doge_idr,ada_idr";

const GATE_LABELS: Record<string, string> = {
  SIDEWAYS: "ADX di bawah minimum",
  EMA_NOT_BULLISH: "EMA belum bullish",
  MOVE_TOO_SMALL: "TP terlalu kecil vs biaya",
  VOL_SPIKE: "Lonjakan volatilitas",
};

function formatIdr(value: number): string {
  return formatIDR(value);
}

function formatDate(ts: number): string {
  if (!ts) return "-";
  const date = ts > 10_000_000_000 ? new Date(ts) : new Date(ts * 1000);
  return date.toLocaleDateString("id-ID", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

export default function BacktestPage() {
  const [pair, setPair] = useState(POPULAR_PAIRS[0].pair);
  const [timeframe, setTimeframe] = useState(TIMEFRAME_OPTIONS[0].value);
  const [days, setDays] = useState(30);
  const [strategy, setStrategy] = useState(STRATEGY_OPTIONS[0].value);
  const [initialCapital, setInitialCapital] = useState(1000000);
  // Gerbang entry opsional (eksperimen Backtest saja; kosong/0 = mati).
  const [minAdx, setMinAdx] = useState(0);
  const [minMoveCostMultiple, setMinMoveCostMultiple] = useState(0);
  const [maxVolSpikeMultiple, setMaxVolSpikeMultiple] = useState(0);
  const [requireEmaBullish, setRequireEmaBullish] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<RunResponse | null>(null);
  const { user } = useAuth();

  const [batchPairs, setBatchPairs] = useState(DEFAULT_BATCH_PAIRS);
  const [batchLoading, setBatchLoading] = useState(false);
  const [batchError, setBatchError] = useState<string | null>(null);
  const [batchData, setBatchData] = useState<BatchResponse | null>(null);

  async function runBatch() {
    setBatchLoading(true);
    setBatchError(null);
    try {
      if (!user) {
        throw new Error("Silakan login dulu untuk menjalankan batch.");
      }
      const idToken = await user.getIdToken();
      const pairs = batchPairs
        .split(",")
        .map((p) => p.trim().toLowerCase())
        .filter(Boolean);
      const response = await fetch("/api/backtest/batch", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          pairs,
          timeframe,
          days,
          strategy,
          initialCapital,
          entryGates: { minAdx, minMoveCostMultiple, maxVolSpikeMultiple, requireEmaBullish },
        }),
      });
      const json = await response.json();
      if (!response.ok) {
        throw new Error(json?.error ?? "Gagal menjalankan batch.");
      }
      setBatchData(json);
    } catch (err) {
      setBatchError(err instanceof Error ? err.message : "Gagal menjalankan batch.");
    } finally {
      setBatchLoading(false);
    }
  }

  async function runBacktest() {
    setLoading(true);
    setError(null);

    try {
      // Endpoint backtest butuh login (lib/auth/operatorAuth.ts).
      if (!user) {
        throw new Error("Silakan login dulu untuk menjalankan backtest.");
      }
      const idToken = await user.getIdToken();

      const response = await fetch("/api/backtest/run", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          pair,
          timeframe,
          days,
          strategy,
          initialCapital,
          entryGates: {
            minAdx,
            minMoveCostMultiple,
            maxVolSpikeMultiple,
            requireEmaBullish,
          },
        }),
      });

      const json = await response.json();

      if (!response.ok) {
        throw new Error(json?.error ?? "Gagal menjalankan backtest.");
      }

      setData(json);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Gagal menjalankan backtest."
      );
    } finally {
      setLoading(false);
    }
  }

  const report = data?.report;

  return (
    <section className="space-y-8">
      <div className="glass p-8">
        <h1 className="text-3xl font-bold">Strategy Backtesting</h1>
        <p className="mt-2 text-[var(--text-secondary)]">
          Simulasi performa strategi sebelum digunakan pada mode Live
          Trading.
        </p>
      </div>

      {/* Run Form */}
      <div className="card">
        <h2 className="text-xl font-semibold">Konfigurasi Backtest</h2>

        <div className="mt-6 grid gap-4 md:grid-cols-5">
          <div>
            <label className="text-sm text-[var(--text-secondary)]">Pair</label>
            <select
              className="mt-2 w-full rounded-lg bg-white/5 border border-white/10 px-3 py-2"
              value={pair}
              onChange={(e) => setPair(e.target.value)}
              disabled={loading}
            >
              {POPULAR_PAIRS.map((p) => (
                <option key={p.pair} value={p.pair}>
                  {p.name} ({p.symbol}/IDR)
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="text-sm text-[var(--text-secondary)]">Timeframe</label>
            <select
              className="mt-2 w-full rounded-lg bg-white/5 border border-white/10 px-3 py-2"
              value={timeframe}
              onChange={(e) => setTimeframe(e.target.value)}
              disabled={loading}
            >
              {TIMEFRAME_OPTIONS.map((tf) => (
                <option key={tf.value} value={tf.value}>
                  {tf.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="text-sm text-[var(--text-secondary)]">Periode (hari)</label>
            <input
              type="number"
              min={1}
              max={365}
              className="mt-2 w-full rounded-lg bg-white/5 border border-white/10 px-3 py-2"
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
              disabled={loading}
            />
          </div>

          <div>
            <label className="text-sm text-[var(--text-secondary)]">Strategy</label>
            <select
              className="mt-2 w-full rounded-lg bg-white/5 border border-white/10 px-3 py-2"
              value={strategy}
              onChange={(e) => setStrategy(e.target.value)}
              disabled={loading}
            >
              {STRATEGY_OPTIONS.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="text-sm text-[var(--text-secondary)]">Modal Awal (Rp)</label>
            <input
              type="number"
              min={100000}
              step={100000}
              className="mt-2 w-full rounded-lg bg-white/5 border border-white/10 px-3 py-2"
              value={initialCapital}
              onChange={(e) => setInitialCapital(Number(e.target.value))}
              disabled={loading}
            />
          </div>
        </div>

        <div className="mt-6">
          <p className="text-sm font-semibold">Gerbang entry (opsional, 0 = mati)</p>
          <div className="mt-3 grid gap-4 md:grid-cols-4">
            <div>
              <label className="text-sm text-[var(--text-secondary)]">ADX minimum</label>
              <input
                type="number"
                min={0}
                step={1}
                className="mt-2 w-full rounded-lg bg-white/5 border border-white/10 px-3 py-2"
                value={minAdx}
                onChange={(e) => setMinAdx(Number(e.target.value))}
                disabled={loading}
              />
            </div>
            <div>
              <label className="text-sm text-[var(--text-secondary)]">TP minimal (x biaya bolak-balik)</label>
              <input
                type="number"
                min={0}
                step={0.5}
                className="mt-2 w-full rounded-lg bg-white/5 border border-white/10 px-3 py-2"
                value={minMoveCostMultiple}
                onChange={(e) => setMinMoveCostMultiple(Number(e.target.value))}
                disabled={loading}
              />
            </div>
            <div>
              <label className="text-sm text-[var(--text-secondary)]">Maks lonjakan volatilitas (x rata-rata)</label>
              <input
                type="number"
                min={0}
                step={0.5}
                className="mt-2 w-full rounded-lg bg-white/5 border border-white/10 px-3 py-2"
                value={maxVolSpikeMultiple}
                onChange={(e) => setMaxVolSpikeMultiple(Number(e.target.value))}
                disabled={loading}
              />
            </div>
            <label className="mt-7 flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={requireEmaBullish}
                onChange={(e) => setRequireEmaBullish(e.target.checked)}
                disabled={loading}
              />
              EMA cepat &gt; lambat wajib
            </label>
          </div>
        </div>

        <button
          onClick={runBacktest}
          disabled={loading}
          className="mt-6 rounded-lg bg-sky-500 px-6 py-3 font-semibold text-white transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {loading ? "Menjalankan Backtest..." : "Run Backtest"}
        </button>

        {error && <p className="mt-4 text-sm text-red-400">{error}</p>}
      </div>

      {data &&
        data.coveredDays !== undefined &&
        data.requestedDays !== undefined &&
        data.coveredDays < data.requestedDays - 1 && (
          <div className="card border border-amber-400/40 text-sm text-amber-300">
            Data dibatasi 1000 candle: hanya {data.coveredDays} dari {data.requestedDays} hari yang diminta
            yang benar-benar diuji. Pakai timeframe lebih besar (mis. 4 Jam) untuk rentang lebih panjang.
          </div>
        )}

      {data?.benchmark && (
        <div className="card text-sm">
          Buy &amp; hold periode yang sama:{" "}
          <span className="font-bold">{data.benchmark.buyHoldReturnPercent}%</span> · Strategi:{" "}
          <span className="font-bold">{data.benchmark.strategyReturnPercent}%</span>
          {data.gateBlocks && Object.keys(data.gateBlocks).length > 0 && (
            <p className="mt-2 text-[var(--text-secondary)]">
              BUY diblok gerbang:{" "}
              {Object.entries(data.gateBlocks)
                .map(([k, v]) => `${GATE_LABELS[k] ?? k}: ${v}`)
                .join(" · ")}
            </p>
          )}
        </div>
      )}

      {/* Summary */}
      <div className="grid gap-6 md:grid-cols-4">
        <div className="card">
          <p className="text-sm text-[var(--text-secondary)]">Strategy</p>
          <h2 className="mt-2 text-lg font-bold">
            {report
              ? STRATEGY_OPTIONS.find((s) => s.value === report.strategy)
                  ?.label ?? report.strategy
              : "-"}
          </h2>
        </div>

        <div className="card">
          <p className="text-sm text-[var(--text-secondary)]">Testing Period</p>
          <h2 className="mt-2 text-lg font-bold">
            {data ? `${data.coveredDays ?? days} Hari` : "-"}
          </h2>
          {data?.firstCandleAt && data?.lastCandleAt && (
            <p className="mt-1 text-xs text-[var(--text-secondary)]">
              {formatDate(data.firstCandleAt)} - {formatDate(data.lastCandleAt)}
            </p>
          )}
        </div>

        <div className="card">
          <p className="text-sm text-[var(--text-secondary)]">Total Trades</p>
          <h2 className="mt-2 text-2xl font-bold">
            {report?.performance.totalTrades ?? 0}
          </h2>
        </div>

        <div className="card">
          <p className="text-sm text-[var(--text-secondary)]">Win Rate</p>
          <h2 className="mt-2 text-2xl font-bold text-emerald-400">
            {report?.performance.winRate ?? 0}%
          </h2>
        </div>
      </div>

      {/* Capital */}
      <div className="grid gap-6 md:grid-cols-3">
        <div className="card">
          <p className="text-sm text-[var(--text-secondary)]">Initial Capital</p>
          <h2 className="mt-2 text-xl font-bold">
            {formatIdr(report?.summary.initialCapital ?? initialCapital)}
          </h2>
        </div>

        <div className="card">
          <p className="text-sm text-[var(--text-secondary)]">Final Capital</p>
          <h2 className="mt-2 text-xl font-bold">
            {formatIdr(report?.summary.finalCapital ?? initialCapital)}
          </h2>
        </div>

        <div className="card">
          <p className="text-sm text-[var(--text-secondary)]">Net Profit</p>
          <h2
            className={`mt-2 text-xl font-bold ${
              (report?.summary.profitLoss ?? 0) >= 0
                ? "text-sky-400"
                : "text-red-400"
            }`}
          >
            {formatIdr(report?.summary.profitLoss ?? 0)}
          </h2>
        </div>
      </div>

      {/* Extra Metrics */}
      {report && (
        <div className="grid gap-6 md:grid-cols-4">
          <div className="card">
            <p className="text-sm text-[var(--text-secondary)]">Max Drawdown</p>
            <h2 className="mt-2 text-lg font-bold text-red-400">
              {report.risk.maxDrawdown}%
            </h2>
          </div>
          <div className="card">
            <p className="text-sm text-[var(--text-secondary)]">Profit Factor</p>
            <h2 className="mt-2 text-lg font-bold">
              {report.performance.profitFactor}
            </h2>
          </div>
          <div className="card">
            <p className="text-sm text-[var(--text-secondary)]">Sharpe Ratio</p>
            <h2 className="mt-2 text-lg font-bold">
              {report.risk.sharpeRatio}
            </h2>
          </div>
          <div className="card">
            <p className="text-sm text-[var(--text-secondary)]">Risk Level</p>
            <h2 className="mt-2 text-lg font-bold">{report.risk.riskLevel}</h2>
          </div>
        </div>
      )}

      {/* Results */}
      <div className="card">
        <h2 className="text-xl font-semibold">Backtest Results</h2>

        <div className="mt-6 overflow-x-auto">
          <table className="w-full">
            <thead className="border-b border-white/10">
              <tr>
                <th className="py-3 text-left">Date</th>
                <th className="text-left">Pair</th>
                <th className="text-left">Entry</th>
                <th className="text-left">Exit</th>
                <th className="text-left">Profit</th>
              </tr>
            </thead>
            <tbody>
              {!report || report.performance.totalTrades === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-[var(--text-muted)]">
                    {loading
                      ? "Menjalankan simulasi..."
                      : "Belum ada hasil backtest."}
                  </td>
                </tr>
              ) : (
                data?.trades?.map((trade) => (
                  <tr key={trade.id} className="border-b border-white/5">
                    <td className="py-3">{formatDate(trade.closedAt)}</td>
                    <td>{trade.pair.replace("_", "/").toUpperCase()}</td>
                    <td>{formatIdr(trade.entryPrice)}</td>
                    <td>{formatIdr(trade.exitPrice)}</td>
                    <td
                      className={
                        trade.profitLoss >= 0
                          ? "text-emerald-400"
                          : "text-red-400"
                      }
                    >
                      {formatIdr(trade.profitLoss)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Batch: strategi + gerbang yang sama di banyak pair sekaligus */}
      <div className="card">
        <h2 className="text-xl font-semibold">Uji Banyak Pair</h2>
        <p className="mt-2 text-sm text-[var(--text-secondary)]">
          Memakai timeframe, periode, strategi, dan gerbang di atas. Pisahkan pair dengan koma (maks 15).
          Bandingkan Return dengan Buy &amp; Hold per pair, bukan hanya angka rata-rata.
        </p>
        <input
          type="text"
          className="mt-4 w-full rounded-lg bg-white/5 border border-white/10 px-3 py-2"
          value={batchPairs}
          onChange={(e) => setBatchPairs(e.target.value)}
          disabled={batchLoading}
        />
        <button
          onClick={runBatch}
          disabled={batchLoading}
          className="mt-4 rounded-lg bg-emerald-500 px-6 py-3 font-semibold text-white transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {batchLoading ? "Menjalankan..." : "Run Batch"}
        </button>
        {batchError && <p className="mt-4 text-sm text-red-400">{batchError}</p>}
        {batchData?.note && <p className="mt-4 text-sm text-amber-400">{batchData.note}</p>}
        {batchData?.aggregate && (
          <p className="mt-4 text-sm">
            {batchData.aggregate.pairsTested} pair diuji · rata-rata return{" "}
            <span className="font-bold">{batchData.aggregate.avgReturnPercent}%</span> · win rate rata-rata{" "}
            {batchData.aggregate.avgWinRate}% · pair untung {batchData.aggregate.profitablePairs}/
            {batchData.aggregate.pairsTested}
          </p>
        )}
        {batchData && batchData.results.length > 0 && (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full">
              <thead className="border-b border-white/10">
                <tr>
                  <th className="py-3 text-left">Pair</th>
                  <th className="text-left">Return</th>
                  <th className="text-left">Buy &amp; Hold</th>
                  <th className="text-left">Win Rate</th>
                  <th className="text-left">Trades</th>
                  <th className="text-left">Max DD</th>
                  <th className="text-left">PF</th>
                </tr>
              </thead>
              <tbody>
                {batchData.results.map((r) => (
                  <tr key={r.pair} className="border-b border-white/5">
                    <td className="py-3">{r.pair.replace("_", "/").toUpperCase()}</td>
                    {r.status === "ERROR" ? (
                      <td colSpan={6} className="text-sm text-red-400">
                        {r.error}
                      </td>
                    ) : (
                      <>
                        <td className={(r.returnPercent ?? 0) >= 0 ? "text-emerald-400" : "text-red-400"}>
                          {r.returnPercent}%
                        </td>
                        <td>{r.buyHoldReturnPercent}%</td>
                        <td>{r.winRate}%</td>
                        <td>{r.totalTrades}</td>
                        <td className="text-red-400">{r.maxDrawdown}%</td>
                        <td>{r.profitFactor}</td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
