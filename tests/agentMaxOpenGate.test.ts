import test from "node:test";
import assert from "node:assert/strict";
import { analyzeOps, expectancyEvidence, MIN_SELLS_FOR_RAISE } from "../src/services/agents/analysis";
import type { OpsInput } from "../src/services/agents/types";

const NOW = Date.UTC(2026, 11, 7, 3, 0, 0);
const HOUR = 3600_000;

const blockedLogs = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    ts: NOW - (i + 1) * HOUR, level: "warning", source: "RISK",
    message: "Batas posisi terbuka tercapai (1/1) — BUY X diblokir.",
  }));

const sell = (i: number, pnlPercent: number) => ({
  ts: NOW - (i + 1) * HOUR, type: "SELL", pair: "btc_idr", price: 1, amount: 1,
  ctx: { pnlPercent, exitReason: "TAKE_PROFIT" },
});

const input = (sells: ReturnType<typeof sell>[], maxOpen = 1): OpsInput =>
  ({
    nowMs: NOW,
    logs: blockedLogs(6),
    trades: sells,
    positions: [],
    settings: { maxOpenPositions: maxOpen, stopLossPercent: 2, targetProfitPercent: 4 },
    scanner: { qualifiedPairs: [], top: [] },
    priorityPairs: [],
    watchlist: ["btc_idr"],
    aiScores: {},
  }) as unknown as OpsInput;

const rec = (r: ReturnType<typeof analyzeOps>, key: string) => r.recommendations.find((x) => x.key === key);

test("tanpa bukti ekspektasi positif Agen TIDAK mengusulkan menaikkan Max Open Positions (hanya catatan)", () => {
  const r = analyzeOps(input(Array.from({ length: 25 }, (_, i) => sell(i, 0.3)))); // gross 0,3% - biaya 0,6% = negatif
  assert.equal(rec(r, "raise_max_positions"), undefined);
  const note = rec(r, "keep_max_positions");
  assert.ok(note && note.kind === "note" && note.patch === undefined);
});

test("kurang dari 20 SELL: belum cukup bukti walau rata-rata positif", () => {
  const ev = expectancyEvidence(Array.from({ length: MIN_SELLS_FOR_RAISE - 1 }, (_, i) => sell(i, 3)) as never, NOW);
  assert.equal(ev.positive, false);
  assert.equal(rec(analyzeOps(input(Array.from({ length: 5 }, (_, i) => sell(i, 3)))), "raise_max_positions"), undefined);
});

test(">= 20 SELL dengan rata-rata bersih > 0: usulan kenaikan boleh muncul (tetap perlu persetujuan pemilik)", () => {
  const r = analyzeOps(input(Array.from({ length: 20 }, (_, i) => sell(i, 2))));
  const up = rec(r, "raise_max_positions");
  assert.ok(up && up.kind === "setting");
  assert.deepEqual(up.patch, { maxOpenPositions: 2 });
  assert.equal(rec(r, "keep_max_positions"), undefined);
});
