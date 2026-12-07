import test from "node:test";
import assert from "node:assert/strict";
import { parseDepthQuote, buildSpreadSnapshot, fetchBestBidAsk, summarizeSpreads } from "../src/services/trading/spreadSnapshot";

const close = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test("parseDepthQuote: best bid = harga beli tertinggi, best ask = harga jual terendah, urutan input tak berpengaruh", () => {
  const q = parseDepthQuote({ buy: [["900", "5"], ["903", "1"], ["899", "2"]], sell: [["906", "1"], ["904", "3"]] });
  assert.deepEqual(q, { bestBid: 903, bestAsk: 904 });
});

test("parseDepthQuote: data kosong, rusak, atau bersilang -> null", () => {
  assert.equal(parseDepthQuote(null), null);
  assert.equal(parseDepthQuote({ buy: [], sell: [["1", "1"]] }), null);
  assert.equal(parseDepthQuote({ buy: [["x", "1"]], sell: [["1", "1"]] }), null);
  assert.equal(parseDepthQuote({ buy: [["910", "1"]], sell: [["900", "1"]] }), null);
});

test("buildSpreadSnapshot: spread dan biaya vs mid untuk BUY/SELL", () => {
  const buy = buildSpreadSnapshot({ bestBid: 900, bestAsk: 910 }, "BUY", 910)!;
  close(buy.mid, 905);
  close(buy.spreadPercent, (10 / 905) * 100);
  close(buy.fillVsMidPercent, (910 / 905 - 1) * 100);
  const sell = buildSpreadSnapshot({ bestBid: 900, bestAsk: 910 }, "SELL", 900)!;
  close(sell.fillVsMidPercent, (1 - 900 / 905) * 100);
  assert.ok(buy.fillVsMidPercent > 0 && sell.fillVsMidPercent > 0);
  assert.equal(buildSpreadSnapshot(null, "BUY", 100), null);
  assert.equal(buildSpreadSnapshot({ bestBid: 1, bestAsk: 2 }, "BUY", 0), null);
});

test("fetchBestBidAsk: tidak pernah melempar (error jaringan, status non-OK, pair tak valid, JSON rusak)", async () => {
  const boom = (async () => { throw new Error("net"); }) as unknown as typeof fetch;
  assert.equal(await fetchBestBidAsk("doge_idr", 100, boom), null);
  const notOk = (async () => ({ ok: false, json: async () => ({}) })) as unknown as typeof fetch;
  assert.equal(await fetchBestBidAsk("doge_idr", 100, notOk), null);
  const badJson = (async () => ({ ok: true, json: async () => { throw new Error("bad"); } })) as unknown as typeof fetch;
  assert.equal(await fetchBestBidAsk("doge_idr", 100, badJson), null);
  assert.equal(await fetchBestBidAsk("../etc", 100, boom), null);
  const okFetch = (async () => ({ ok: true, json: async () => ({ buy: [["903", "1"]], sell: [["904", "1"]] }) })) as unknown as typeof fetch;
  assert.deepEqual(await fetchBestBidAsk("doge_idr", 100, okFetch), { bestBid: 903, bestAsk: 904 });
});

test("summarizeSpreads: rata-rata keseluruhan dan per pair; baris tanpa spread diabaikan", () => {
  const s = (side: "BUY" | "SELL", spreadPercent: number, fillVsMidPercent: number) => ({ side, spreadPercent, fillVsMidPercent });
  const r = summarizeSpreads([
    { pair: "doge_idr", spread: s("BUY", 0.2, 0.1) },
    { pair: "DOGE_IDR", spread: s("SELL", 0.4, 0.2) },
    { pair: "cst_idr", spread: s("BUY", 1.2, 0.6) },
    { pair: "cst_idr", spread: null },
    { pair: "x_idr" },
  ]);
  assert.equal(r.overall.n, 3);
  close(r.overall.avgSpreadPercent, 0.6);
  assert.equal(r.perPair["doge_idr"].n, 2);
  close(r.perPair["doge_idr"].avgBuyFillVsMidPercent ?? NaN, 0.1);
  close(r.perPair["doge_idr"].avgSellFillVsMidPercent ?? NaN, 0.2);
  assert.equal(r.perPair["cst_idr"].avgSellFillVsMidPercent, null);
});
