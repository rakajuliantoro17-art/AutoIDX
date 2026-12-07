/**
==========================================================
AURA Trade OS
Paper Trading Dashboard
Version : 0.0.3 Alpha
==========================================================
*/
"use client";

import { useEffect, useState } from "react";
import { useAuth } from "@/services/auth/AuthContext";
import { authedFetch } from "@/utils/authedFetch";
import { formatIDR, formatPercent, formatFullDateTime } from "@/utils";
import DashboardLayout from "@/layouts/DashboardLayout";
import StatusCard from "@/components/StatusCard";
import { setVisibleInterval } from "@/utils/visibleInterval";

interface PaperPosition {
  pair: string;
  entryPrice: number;
  coinAmount: number;
  entryValue: number;
  stopLossPrice: number;
  takeProfitPrice: number;
}

interface PaperTrade {
  id: string;
  pair: string;
  type: "BUY" | "SELL";
  price: number;
  idrValue: number;
  pnlIdr?: number;
  pnlPercent?: number;
  reason?: string;
  executedAt: number;
}

interface PaperTradingStatus {
  portfolio: {
    startingBalance: number;
    availableBalance: number;
    equityIdr: number;
  } | null;
  openPositions: PaperPosition[];
  trades: PaperTrade[];
  realizedPnl: number;
  verdict?: {
    sells: number;
    winRate: number | null;
    avgNetPercent: number | null;
    status: "BELUM_CUKUP" | "LOLOS" | "BELUM_LOLOS";
  };
  statsSince?: number | null;
  feeModel?: { buyFeePercent: number; sellFeePercent: number; slippagePercent: number; minSells: number };
}

export default function PaperTradingPage() {
  const { user } = useAuth();
  const [status, setStatus] = useState<PaperTradingStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function loadStatus() {
    try {
      const res = await authedFetch(user, "/api/paper-trading/status");
      if (!res.ok) throw new Error(`Status API failed: ${res.status}`);
      const json = await res.json();
      setStatus(json);
      setError(null);
    } catch (err) {
      console.error("[PaperTradingPage] Failed to load status:", err);
      setError("Gagal memuat status paper trading");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!user) return;
    loadStatus();
    const interval = setVisibleInterval(loadStatus, 30_000); // auto-refresh tiap 30 detik
    return () => interval();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  const [resetting, setResetting] = useState(false);

  async function resetPaper() {
    if (!window.confirm("Reset akun Paper ke saldo awal, tutup semua posisi Paper, dan mulai hitungan uji dari nol?")) return;
    setResetting(true);
    try {
      const res = await authedFetch(user, "/api/paper-trading/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: true }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error ?? `Reset gagal: ${res.status}`);
      await loadStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal mereset akun Paper");
    } finally {
      setResetting(false);
    }
  }

  const verdict = status?.verdict;
  const verdictText =
    !verdict || verdict.status === "BELUM_CUKUP"
      ? `Belum cukup data (${verdict?.sells ?? 0}/${status?.feeModel?.minSells ?? 20} SELL)`
      : verdict.status === "LOLOS"
        ? "Lolos syarat: rata-rata net > 0 setelah fee"
        : "Belum lolos: rata-rata net <= 0 setelah fee";

  const portfolio = status?.portfolio;
  const pnlPercent = portfolio
    ? ((portfolio.equityIdr - portfolio.startingBalance) / portfolio.startingBalance) * 100
    : 0;

  return (
    <DashboardLayout>
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold">Paper Trading</h1>
          <p className="text-xs text-[var(--text-secondary)] mt-1">Simulasi trading dengan saldo virtual</p>
        </div>

        {error && (
          <div className="text-xs text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-md px-3 py-2">
            {error}
          </div>
        )}

        {/* Metrics */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
          <StatusCard
            title="Saldo Virtual"
            value={loading || !portfolio ? "..." : formatIDR(portfolio.availableBalance)}
            subtext="Available balance"
            loading={loading}
          />
          <StatusCard
            title="Total Equity"
            value={loading || !portfolio ? "..." : formatIDR(portfolio.equityIdr)}
            subtext="Saldo + posisi terbuka"
            loading={loading}
          />
          <StatusCard
            title="P&L Keseluruhan"
            value={loading || !portfolio ? "..." : formatPercent(pnlPercent)}
            subtext={`vs modal awal ${portfolio ? formatIDR(portfolio.startingBalance) : "-"}`}
            loading={loading}
          />
          <StatusCard
            title="Posisi Terbuka"
            value={loading ? "..." : String(status?.openPositions.length ?? 0)}
            subtext="Pair aktif"
            loading={loading}
          />
        </div>

        {/* Hasil uji (net setelah fee + slippage) */}
        <div className="card">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-xl font-semibold">Hasil Uji (net setelah fee)</h2>
              <p className="text-xs text-[var(--text-secondary)] mt-1">
                Syarat kembali ke live: minimal {status?.feeModel?.minSells ?? 20} SELL dan rata-rata net per trade &gt; 0.
                Fee beli {status?.feeModel?.buyFeePercent ?? 0.2111}% / jual {status?.feeModel?.sellFeePercent ?? 0.4211}% + slippage {status?.feeModel?.slippagePercent ?? 0.1}% per sisi.
                {status?.statsSince ? ` Dihitung sejak ${formatFullDateTime(new Date(status.statsSince).toISOString())}.` : ""}
              </p>
            </div>
            <button
              type="button"
              onClick={resetPaper}
              disabled={resetting}
              className="text-xs px-3 py-2 rounded-md border border-white/20 hover:bg-white/10 disabled:opacity-50"
            >
              {resetting ? "Mereset..." : "Reset Paper"}
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-5 mt-4">
            <StatusCard title="Jumlah SELL" value={loading ? "..." : String(verdict?.sells ?? 0)} subtext={verdictText} loading={loading} />
            <StatusCard
              title="Win Rate"
              value={loading || verdict?.winRate == null ? "-" : `${verdict.winRate.toFixed(1)}%`}
              subtext="SELL dengan net > 0"
              loading={loading}
            />
            <StatusCard
              title="Rata-rata Net / Trade"
              value={loading || verdict?.avgNetPercent == null ? "-" : formatPercent(verdict.avgNetPercent)}
              subtext="Setelah fee dan slippage"
              loading={loading}
            />
          </div>
        </div>

        {/* Open Positions */}
        <div className="card">
          <h2 className="text-xl font-semibold mb-5">Posisi Aktif</h2>
          {loading ? (
            <p className="text-[var(--text-secondary)] text-sm">Memuat...</p>
          ) : !status?.openPositions.length ? (
            <p className="text-[var(--text-muted)] text-sm">Tidak ada posisi terbuka saat ini.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-[var(--text-secondary)] border-b border-white/10">
                    <th className="pb-2">Pair</th>
                    <th className="pb-2">Entry Price</th>
                    <th className="pb-2">Nilai</th>
                    <th className="pb-2 text-red-400">Stop Loss</th>
                    <th className="pb-2 text-emerald-400">Take Profit</th>
                  </tr>
                </thead>
                <tbody>
                  {status.openPositions.map((pos) => (
                    <tr key={pos.pair} className="border-b border-white/5">
                      <td className="py-2 font-medium">{pos.pair.toUpperCase()}</td>
                      <td className="py-2">{formatIDR(pos.entryPrice)}</td>
                      <td className="py-2">{formatIDR(pos.entryValue)}</td>
                      <td className="py-2 text-red-400">{formatIDR(pos.stopLossPrice)}</td>
                      <td className="py-2 text-emerald-400">{formatIDR(pos.takeProfitPrice)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Trade History */}
        <div className="card">
          <h2 className="text-xl font-semibold mb-5">Histori Transaksi Terbaru</h2>
          {loading ? (
            <p className="text-[var(--text-secondary)] text-sm">Memuat...</p>
          ) : !status?.trades.length ? (
            <p className="text-[var(--text-muted)] text-sm">Belum ada transaksi.</p>
          ) : (
            <div className="space-y-2">
              {status.trades.map((trade) => (
                <div
                  key={trade.id}
                  className="flex items-center justify-between bg-white/5 rounded-md px-4 py-3 text-sm"
                >
                  <div>
                    <p className="font-medium">
                      <span className={trade.type === "BUY" ? "text-sky-400" : "text-orange-400"}>
                        {trade.type}
                      </span>{" "}
                      {trade.pair.toUpperCase()}
                    </p>
                    <p className="text-[var(--text-muted)] text-xs mt-1">
                      {formatFullDateTime(new Date(trade.executedAt).toISOString())} ·{" "}
                      {formatIDR(trade.price)}
                      {trade.reason && ` · ${trade.reason}`}
                    </p>
                  </div>
                  {trade.pnlIdr !== undefined && (
                    <div className={`text-right font-medium ${trade.pnlIdr >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                      <p>
                        {trade.pnlIdr >= 0 ? "+" : ""}{formatIDR(trade.pnlIdr)}
                      </p>
                      <p className="text-xs">
                        {trade.pnlPercent !== undefined ? formatPercent(trade.pnlPercent) : "-"}
                      </p>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </DashboardLayout>
  );
}
