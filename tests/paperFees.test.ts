import test from "node:test";
import assert from "node:assert/strict";
import {
  paperBuyFeeRate, paperSellFeeRate, paperSlippageRate, paperFillPrice, computePaperRoundTrip,
  updatePaperStats, paperVerdict, emptyPaperStats, PAPER_MIN_SELLS_FOR_VERDICT,
} from "../src/services/trading/paperFees";

const close = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test("default fee beli 0,2111% / jual 0,4211% (resmi Indodax, taker) dan slippage 0,1%; env override valid, nilai tak valid diabaikan", () => {
  close(paperBuyFeeRate({} as NodeJS.ProcessEnv), 0.002111);
  close(paperSellFeeRate({} as NodeJS.ProcessEnv), 0.004211);
  close(paperSlippageRate({} as NodeJS.ProcessEnv), 0.001);
  close(paperBuyFeeRate({ PAPER_BUY_FEE_PERCENT: "0.1" } as unknown as NodeJS.ProcessEnv), 0.001);
  close(paperSellFeeRate({ PAPER_SELL_FEE_PERCENT: "abc" } as unknown as NodeJS.ProcessEnv), 0.004211);
  close(paperSellFeeRate({ PAPER_SELL_FEE_PERCENT: "-1" } as unknown as NodeJS.ProcessEnv), 0.004211);
  close(paperBuyFeeRate({ PAPER_BUY_FEE_PERCENT: "50" } as unknown as NodeJS.ProcessEnv), 0.002111);
});

test("harga isi: BUY lebih mahal, SELL lebih murah", () => {
  close(paperFillPrice("BUY", 100, 0.001), 100.1);
  close(paperFillPrice("SELL", 100, 0.001), 99.9);
});

test("round trip: harga naik 2,56% hanya untung ~1,94% setelah fee beli 0,20% + jual 0,42% (kasus AVAX di halaman Paper)", () => {
  const rt = computePaperRoundTrip(173937, 178382, 10000 / 173937, 0.002, 0.0042);
  close(rt.grossPnlIdr, 255.55, 0.5);
  close(rt.feeIdr, 10000 * 0.002 + 10000 * (178382 / 173937) * 0.0042, 0.5);
  assert.ok(rt.netPnlIdr < rt.grossPnlIdr);
  close(rt.netPercent, 2.556 - 0.2 - 0.4308, 0.01);
});

test("round trip impas harga = rugi sebesar fee pulang-pergi (0,62%)", () => {
  const rt = computePaperRoundTrip(100, 100, 1, 0.002, 0.0042);
  close(rt.netPnlIdr, -0.62);
  close(rt.netPercent, -0.62);
});

test("transaksi nyata 7 Des 2026: DOGE beli Rp9.978 fee Rp20, jual Rp36.818 fee Rp154", () => {
  close(20 / 9978 * 100, 0.2004, 0.001);
  close(154 / 36818 * 100, 0.4183, 0.001);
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

import { paperEta } from "../src/services/trading/paperFees";
test("paperEta: null bila data terlalu sedikit, perkiraan bila cukup", () => {
  const D = 86_400_000;
  const now = 100 * D;
  const st = (sells: number, daysAgo: number) => ({ since: now - daysAgo * D, sells, wins: 0, sumNetPercent: 0, sumNetIdr: 0 });
  assert.equal(paperEta(st(2, 5), now), null);
  assert.equal(paperEta(st(5, 0.5), now), null);
  const e = paperEta(st(5, 5), now)!; // 1 SELL/hari, sisa 15 hari
  assert.equal(Math.round(e.sellsPerDay * 10), 10);
  assert.equal(e.remaining, 15);
  assert.equal(Math.round((e.etaMs! - now) / D), 15);
  assert.equal(paperEta(st(20, 10), now)!.etaMs, null);
});
