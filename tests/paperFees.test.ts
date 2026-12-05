import test from "node:test";
import assert from "node:assert/strict";
import {
  paperFeeRate, paperSlippageRate, paperFillPrice, computePaperRoundTrip,
  updatePaperStats, paperVerdict, emptyPaperStats, PAPER_MIN_SELLS_FOR_VERDICT,
} from "../src/services/trading/paperFees";

const close = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test("default fee 0,315% dan slippage 0,1% per sisi; env override valid, nilai tak valid diabaikan", () => {
  close(paperFeeRate({} as NodeJS.ProcessEnv), 0.00315);
  close(paperSlippageRate({} as NodeJS.ProcessEnv), 0.001);
  close(paperFeeRate({ PAPER_FEE_PERCENT: "0.2" } as unknown as NodeJS.ProcessEnv), 0.002);
  close(paperFeeRate({ PAPER_FEE_PERCENT: "abc" } as unknown as NodeJS.ProcessEnv), 0.00315);
  close(paperFeeRate({ PAPER_FEE_PERCENT: "-1" } as unknown as NodeJS.ProcessEnv), 0.00315);
  close(paperFeeRate({ PAPER_FEE_PERCENT: "50" } as unknown as NodeJS.ProcessEnv), 0.00315);
});

test("harga isi: BUY lebih mahal, SELL lebih murah", () => {
  close(paperFillPrice("BUY", 100, 0.001), 100.1);
  close(paperFillPrice("SELL", 100, 0.001), 99.9);
});

test("round trip: harga naik 2,56% hanya untung ~1,93% setelah fee 0,315%/sisi (kasus AVAX di halaman Paper)", () => {
  const rt = computePaperRoundTrip(173937, 178382, 10000 / 173937, 0.00315);
  close(rt.grossPnlIdr, 255.55, 0.5);
  close(rt.feeIdr, 10000 * (1 + 178382 / 173937) * 0.00315, 0.5);
  assert.ok(rt.netPnlIdr < rt.grossPnlIdr);
  close(rt.netPercent, 2.556 - 0.6382, 0.01);
});

test("round trip impas harga = rugi sebesar fee pulang-pergi", () => {
  const rt = computePaperRoundTrip(100, 100, 1, 0.00315);
  close(rt.netPnlIdr, -0.63);
  close(rt.netPercent, -0.63);
});

test("stats dan verdict: < 20 SELL = belum cukup; >= 20 dengan rata-rata > 0 lolos; <= 0 belum lolos", () => {
  assert.equal(paperVerdict(undefined).status, "BELUM_CUKUP");
  let s = emptyPaperStats(1);
  for (let i = 0; i < PAPER_MIN_SELLS_FOR_VERDICT - 1; i++) s = updatePaperStats(s, 10, 1, 2);
  assert.equal(paperVerdict(s).status, "BELUM_CUKUP");
  s = updatePaperStats(s, 10, 1, 3);
  const v = paperVerdict(s);
  assert.equal(v.status, "LOLOS");
  assert.equal(v.winRate, 100);
  close(v.avgNetPercent ?? NaN, 1);
  assert.equal(s.since, 1);

  let neg = emptyPaperStats(1);
  for (let i = 0; i < 20; i++) neg = updatePaperStats(neg, i % 2 ? 5 : -5, i % 2 ? 0.5 : -0.5, 2);
  assert.equal(paperVerdict(neg).status, "BELUM_LOLOS");
  assert.equal(paperVerdict(neg).winRate, 50);
});
