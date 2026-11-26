import test from "node:test";
import assert from "node:assert/strict";
import { analyzeOps } from "../src/services/agents/analysis";
import type { OpsInput } from "../src/services/agents/types";

const NOW = Date.UTC(2026, 10, 7, 3, 0, 0);
const base = (over: Partial<OpsInput> = {}): OpsInput => ({
  nowMs: NOW,
  logs: [],
  trades: [],
  positions: [],
  settings: { maxOpenPositions: 3, stopLossPercent: 8, targetProfitPercent: 3 },
  scanner: { qualifiedPairs: [], top: [] },
  priorityPairs: [],
  watchlist: ["btc_idr"],
  aiScores: {},
  ...over,
});
const fin = (totalPnlIdr: number, maxLossIdr = 3000) => ({
  totalPnlIdr, maxLossIdr, canaryStatus: "HEALTHY", totalOrders: 10, failedOrders: 0, avgLatencyMs: 4200, maxLatencyMs: 6000,
});
const roleRecs = (r: ReturnType<typeof analyzeOps>, role: string) => r.recommendations.filter((x) => x.role === role);

test("laporan memuat bagian CFO dan CTO", () => {
  const r = analyzeOps(base());
  const roles = r.sections.map((s) => s.role);
  assert.ok(roles.includes("CFO") && roles.includes("CTO"));
});

test("CFO: rugi >=70% batas -> satu usulan note, tidak mengubah setting", () => {
  const r = analyzeOps(base({ finance: fin(-2200) }));
  const c = roleRecs(r, "CFO");
  assert.equal(c.length, 1);
  assert.equal(c[0].kind, "note");
  assert.equal(c[0].patch, undefined);
  assert.match(r.sections.find((s) => s.role === "CFO")!.lines.join(" "), /73%/);
});

test("CFO: rugi kecil -> tanpa usulan", () => {
  assert.equal(roleRecs(analyzeOps(base({ finance: fin(-500) })), "CFO").length, 0);
});

test("CFO: SL overshoot terdeteksi (UAI -9,35% vs SL 8%)", () => {
  const trades = [
    { pair: "uai_idr", type: "BUY", mode: "live", price: 1.828, totalIdr: 15000, ts: NOW - 7200_000 },
    { pair: "uai_idr", type: "SELL", mode: "live", price: 1.657, totalIdr: 13600, ts: NOW - 3600_000 },
  ];
  const r = analyzeOps(base({ trades, finance: fin(0), cfoOvershootSinceMs: 0 }));
  const c = roleRecs(r, "CFO");
  assert.equal(c.length, 1);
  assert.equal(c[0].key, "sl_overshoot");
  assert.match(r.sections.find((s) => s.role === "CFO")!.lines.join(" "), /UAI\/IDR -9\.35%/);
});

test("CFO: maksimal satu usulan per hari walau dua kondisi terpenuhi", () => {
  const trades = [
    { pair: "uai_idr", type: "BUY", mode: "live", price: 1.828, totalIdr: 15000, ts: NOW - 7200_000 },
    { pair: "uai_idr", type: "SELL", mode: "live", price: 1.657, totalIdr: 13600, ts: NOW - 3600_000 },
  ];
  assert.equal(roleRecs(analyzeOps(base({ trades, finance: fin(-2900), cfoOvershootSinceMs: 0 })), "CFO").length, 1);
});

test("CTO: heartbeat > 25 menit -> usulan cron mati", () => {
  const r = analyzeOps(base({ infra: { heartbeatAgeMs: 40 * 60_000, lastScanDurationMs: 9000, lastScanReads: 100 } }));
  const c = roleRecs(r, "CTO");
  assert.equal(c.length, 1);
  assert.equal(c[0].key, "cron_dead");
});

test("CTO: heartbeat 10 menit (cron normal) -> tidak ada alarm palsu", () => {
  const r = analyzeOps(base({ infra: { heartbeatAgeMs: 10 * 60_000, lastScanDurationMs: 9000, lastScanReads: 100 } }));
  assert.equal(roleRecs(r, "CTO").length, 0);
});

test("CTO: proyeksi baca >=60% kuota -> usulan reads_high", () => {
  // 144 siklus/hari x 250 = 36.000 = 72%
  const r = analyzeOps(base({ infra: { heartbeatAgeMs: 60_000, lastScanDurationMs: 9000, lastScanReads: 250 } }));
  const c = roleRecs(r, "CTO");
  assert.equal(c.length, 1);
  assert.equal(c[0].key, "reads_high");
});

test("tanpa data finance/infra: tidak error, ada catatan", () => {
  const r = analyzeOps(base());
  assert.match(r.sections.find((s) => s.role === "CFO")!.lines.join(" "), /belum tersedia/);
  assert.match(r.sections.find((s) => s.role === "CTO")!.lines.join(" "), /belum tersedia/);
  assert.equal(roleRecs(r, "CFO").length + roleRecs(r, "CTO").length, 0);
});

import { buildNotifications, exitContextText } from "../src/services/notifications/feed";
test("notifikasi SELL memuat alasan exit dari ctx; tanpa ctx tetap seperti semula", () => {
  const mk = (ctx?: Record<string, unknown>) => buildNotifications({
    trades: [
      { id: "b", pair: "btc_idr", type: "BUY", mode: "live", price: 1374196511, totalIdr: 15000, ts: 1 },
      { id: "s", pair: "btc_idr", type: "SELL", mode: "live", price: 1360238751, totalIdr: 15000, ts: 2, ctx },
    ], audits: [], emergencyLogs: [], pendingRecs: [],
  }).find((n) => n.id === "t_s")!;
  assert.match(mk().title, /Rugi -1\.02% BTC\/IDR/);
  assert.doesNotMatch(mk().detail, /Alasan/);
  const d = mk({ exitReason: "STOP_LOSS", heldMinutes: 300, pnlPercent: -0.61, entry_slPercent: 1, entry_tpPercent: 2 }).detail;
  assert.match(d, /Alasan: kena Stop Loss, ditahan 5 jam, harga saat pemicu -0\.61%, SL 1% \/ TP 2% saat entry\./);
  assert.equal(exitContextText(undefined), "");
});

test("CFO: overshoot sebelum pengamat exit aktif (default) tidak lagi ditandai", () => {
  const trades = [
    { pair: "uai_idr", type: "BUY", mode: "live", price: 1.828, totalIdr: 15000, ts: NOW - 7200_000 },
    { pair: "uai_idr", type: "SELL", mode: "live", price: 1.657, totalIdr: 13600, ts: NOW - 3600_000 },
  ];
  assert.equal(roleRecs(analyzeOps(base({ trades, finance: fin(0) })), "CFO").length, 0);
});

import { summarizeExitPaths } from "../src/services/agents/analysis";

test("Ringkasan jalur exit: kelompok per alasan + strategi, bersih setelah biaya", () => {
  const mk = (exitReason: string, pnl: number, held: number, strat?: string) => ({
    pair: "eth_idr", type: "SELL", mode: "live", price: 1, totalIdr: 15000, ts: NOW - 1000,
    ctx: { exitReason, pnlPercent: pnl, heldMinutes: held, entryStrategy: strat },
  });
  const lines = summarizeExitPaths(
    [mk("STOP_LOSS", -2.2, 180, "AURA_TREND"), mk("SIGNAL", -0.8, 420, "AURA_TREND"), mk("SIGNAL", 1.2, 300, "MOMENTUM")],
    NOW
  );
  const text = lines.join("\n");
  assert.match(text, /3 SELL dengan konteks/);
  assert.match(text, /SIGNAL: 2 trade, menang 50%, rata-rata -0\.40%, ditahan rata-rata 6\.0 jam/);
  assert.match(text, /STOP_LOSS: 1 trade, menang 0%, rata-rata -2\.80%/);
  assert.match(text, /Strategi AURA_TREND: 2 trade/);
});

test("Ringkasan jalur exit: tanpa konteks -> pesan kosong, SELL lama diabaikan", () => {
  assert.match(summarizeExitPaths([], NOW)[0], /belum ada SELL/);
  const old = { pair: "a_idr", type: "SELL", mode: "live", price: 1, totalIdr: 1, ts: NOW - 40 * 86400_000, ctx: { exitReason: "STOP_LOSS", pnlPercent: -2 } };
  assert.match(summarizeExitPaths([old], NOW)[0], /belum ada SELL/);
});
