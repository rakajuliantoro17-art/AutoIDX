import test from "node:test";
import assert from "node:assert/strict";
import { analyzeOps } from "../src/services/agents/analysis";
import { analyzeOffice, isWeeklySlot, YEAR_END_REVIEW_MS } from "../src/services/agents/office";
import type { OpsInput } from "../src/services/agents/types";

const MONDAY = Date.UTC(2026, 11, 7, 3, 0, 0); // Senin 7 Des 2026 10:00 WIB
const WEDNESDAY = Date.UTC(2026, 11, 9, 3, 0, 0);
const DAY = 86_400_000;

const base = (over: Partial<OpsInput> = {}, now = MONDAY): OpsInput =>
  ({
    nowMs: now,
    logs: [],
    trades: [],
    positions: [],
    settings: { maxOpenPositions: 1, stopLossPercent: 2, targetProfitPercent: 4 },
    scanner: { qualifiedPairs: [], top: [] },
    priorityPairs: [],
    watchlist: ["btc_idr"],
    aiScores: {},
    office: { botMode: "paper", emergencyStop: false, envMaxOpen: 1, maxTradeAmountIdr: 15000, paper: null, spreads: [] },
    ...over,
  }) as unknown as OpsInput;

const roles = (r: { recommendations: { role: string }[] }) => r.recommendations.map((x) => x.role);

test("analyzeOps menghasilkan 10 bagian laporan", () => {
  const r = analyzeOps(base());
  assert.deepEqual(
    r.sections.map((s) => s.role),
    ["HRD", "MANAJER", "TRADER", "PAIR", "CFO", "CTO", "RISIKO", "AUDITOR", "BIAYA", "PENELITI"]
  );
});

test("RISIKO: Max Open != 1 menghasilkan catatan harian (bukan patch)", () => {
  const input = base({ settings: { maxOpenPositions: 3, stopLossPercent: 2, targetProfitPercent: 4 } }, WEDNESDAY);
  const r = analyzeOffice(input);
  const rec = r.recommendations.find((x) => x.key === "max_open_policy");
  assert.ok(rec && rec.kind === "note" && rec.patch === undefined);
});

test("RISIKO: canary CRITICAL di mode live -> catatan; di paper -> tidak", () => {
  const fin = { totalPnlIdr: -2365, maxLossIdr: 1500, canaryStatus: "CRITICAL", totalOrders: 38, failedOrders: 0, avgLatencyMs: 1, maxLatencyMs: 2 };
  const live = base({ finance: fin, office: { ...base().office!, botMode: "live" } });
  assert.ok(analyzeOffice(live).recommendations.some((x) => x.key === "canary_critical_live"));
  const paper = base({ finance: fin });
  assert.ok(!analyzeOffice(paper).recommendations.some((x) => x.key === "canary_critical_live"));
});

test("peran non-risiko hanya membuat usulan pada hari Senin WIB", () => {
  assert.equal(isWeeklySlot(MONDAY), true);
  assert.equal(isWeeklySlot(WEDNESDAY), false);
  const stuck = base({
    trades: [{ pair: "usdc_idr", type: "BUY", mode: "paper", price: 1, totalIdr: 1, ts: MONDAY - 10 * DAY }],
  });
  assert.ok(roles(analyzeOffice(stuck)).includes("AUDITOR"));
  assert.ok(!roles(analyzeOffice({ ...stuck, nowMs: WEDNESDAY })).includes("AUDITOR"));
});

test("AUDITOR: posisi Paper dibuka sebelum periode uji dilaporkan", () => {
  const input = base({
    office: {
      ...base().office!,
      paper: {
        stats: { since: MONDAY - DAY, sells: 0, wins: 0, sumNetPercent: 0, sumNetIdr: 0 },
        availableBalance: 1,
        equityIdr: 1,
        openPositions: [{ pair: "usdt_idr", entryTime: MONDAY - 5 * DAY, entryValue: 1 }],
      },
    },
  });
  assert.ok(analyzeOffice(input).recommendations.some((x) => x.key === "paper_pre_reset_positions"));
});

test("BIAYA: pair berspread lebar (n>=3) diusulkan; sampel kecil tidak", () => {
  const sp = (pair: string, n: number, v: number) => Array.from({ length: n }, () => ({ pair, spreadPercent: v }));
  const wide = base({ office: { ...base().office!, spreads: [...sp("doge_idr", 3, 0.9), ...sp("btc_idr", 5, 0.1)] } });
  const rec = analyzeOffice(wide).recommendations.find((x) => x.key === "wide_spread_pairs");
  assert.ok(rec && rec.detail.includes("DOGE/IDR") && !rec.detail.includes("BTC/IDR"));
  const small = base({ office: { ...base().office!, spreads: sp("doge_idr", 2, 0.9) } });
  assert.ok(!analyzeOffice(small).recommendations.some((x) => x.key === "wide_spread_pairs"));
});

test("PENELITI: LOLOS, BELUM_LOLOS, henti dini, dan review akhir tahun", () => {
  const withStats = (sells: number, wins: number, sumNetPercent: number, now = MONDAY) =>
    base(
      {
        office: {
          ...base().office!,
          paper: { stats: { since: 1, sells, wins, sumNetPercent, sumNetIdr: 0 }, availableBalance: 1, equityIdr: 1, openPositions: [] },
        },
      },
      now
    );
  const key = (i: OpsInput) => analyzeOffice(i).recommendations.find((x) => x.role === "PENELITI")?.key;
  assert.equal(key(withStats(20, 14, 10)), "paper_pass");
  assert.equal(key(withStats(20, 10, -5)), "paper_fail");
  assert.equal(key(withStats(7, 2, -14)), undefined); // < 10 SELL: belum cukup untuk henti dini
  assert.equal(key(withStats(10, 3, -10)), "early_stop");
  assert.equal(key(withStats(5, 1, -2, YEAR_END_REVIEW_MS + DAY)), "year_end_review");
});

test("semua usulan Kantor AI bertipe note tanpa patch dan maksimal 1 per peran", () => {
  const r = analyzeOffice(
    base({
      settings: { maxOpenPositions: 3, stopLossPercent: 2, targetProfitPercent: 4 },
      trades: [{ pair: "usdc_idr", type: "BUY", mode: "paper", price: 1, totalIdr: 1, ts: MONDAY - 10 * DAY }],
    })
  );
  for (const x of r.recommendations) assert.ok(x.kind === "note" && x.patch === undefined);
  const count = new Map<string, number>();
  for (const x of r.recommendations) count.set(x.role, (count.get(x.role) ?? 0) + 1);
  for (const n of count.values()) assert.equal(n, 1);
});

import { liveReturnChecklist } from "../src/services/agents/office";
test("daftar periksa live: TETAP_TAHAN bila ada syarat gagal; LAYAK hanya bila semua terpenuhi", () => {
  const withPaper = (sells: number, sumNetPercent: number, canaryStatus = "OK", maxOpen = 1) =>
    base({
      settings: { maxOpenPositions: maxOpen, stopLossPercent: 2, targetProfitPercent: 4 },
      finance: { totalPnlIdr: 0, maxLossIdr: 1500, canaryStatus, totalOrders: 1, failedOrders: 0, avgLatencyMs: 1, maxLatencyMs: 1 },
      office: {
        ...base().office!,
        paper: { stats: { since: 1, sells, wins: 0, sumNetPercent, sumNetIdr: 0 }, availableBalance: 1, equityIdr: 1, openPositions: [] },
      },
    } as Partial<OpsInput>);
  assert.equal(liveReturnChecklist(withPaper(20, 10)).decision, "LAYAK_DIPERTIMBANGKAN");
  assert.equal(liveReturnChecklist(withPaper(20, -10)).decision, "TETAP_TAHAN");
  assert.equal(liveReturnChecklist(withPaper(12, 10)).decision, "TETAP_TAHAN");
  assert.equal(liveReturnChecklist(withPaper(20, 10, "CRITICAL")).decision, "TETAP_TAHAN");
  assert.equal(liveReturnChecklist(withPaper(20, 10, "OK", 3)).decision, "TETAP_TAHAN");
});
