import test from "node:test";
import assert from "node:assert/strict";
import { evaluateEntryGates, candleRangePercent } from "../src/services/backtest/entryGates";

const base = { adx: 30, takeProfitPercent: 4, roundTripCostPercent: 0.8, lastRangePercent: 1, prevRangePercents: [1, 1, 1, 1, 1, 1] };

test("tanpa config semua lolos", () => {
  assert.equal(evaluateEntryGates(undefined, { ...base, adx: 1 }).ok, true);
  assert.equal(evaluateEntryGates({}, { ...base, adx: 1 }).ok, true);
});

test("ADX rendah diblok sideways; ADX tak tersedia lolos", () => {
  assert.deepEqual(evaluateEntryGates({ minAdx: 20 }, { ...base, adx: 15 }), { ok: false, reason: "SIDEWAYS" });
  assert.equal(evaluateEntryGates({ minAdx: 20 }, { ...base, adx: 20 }).ok, true);
  assert.equal(evaluateEntryGates({ minAdx: 20 }, { ...base, adx: undefined }).ok, true);
});

test("TP kurang dari kelipatan biaya diblok", () => {
  assert.deepEqual(evaluateEntryGates({ minMoveCostMultiple: 3 }, { ...base, takeProfitPercent: 2 }), { ok: false, reason: "MOVE_TOO_SMALL" });
  assert.equal(evaluateEntryGates({ minMoveCostMultiple: 3 }, { ...base, takeProfitPercent: 2.5 }).ok, true);
});

test("lonjakan volatilitas diblok; riwayat <5 tidak menebak", () => {
  assert.deepEqual(evaluateEntryGates({ maxVolSpikeMultiple: 2 }, { ...base, lastRangePercent: 2.5 }), { ok: false, reason: "VOL_SPIKE" });
  assert.equal(evaluateEntryGates({ maxVolSpikeMultiple: 2 }, { ...base, lastRangePercent: 1.9 }).ok, true);
  assert.equal(evaluateEntryGates({ maxVolSpikeMultiple: 2 }, { ...base, lastRangePercent: 9, prevRangePercents: [1, 1] }).ok, true);
});

test("candleRangePercent", () => {
  assert.equal(candleRangePercent({ high: 102, low: 98, close: 100 }), 4);
  assert.equal(candleRangePercent({ high: 1, low: 1, close: 0 }), 0);
});

test("EMA bullish wajib: diblok bila cepat <= lambat; data kosong tidak menebak", () => {
  assert.deepEqual(evaluateEntryGates({ requireEmaBullish: true }, { ...base, emaFast: 9, emaSlow: 10 }), { ok: false, reason: "EMA_NOT_BULLISH" });
  assert.equal(evaluateEntryGates({ requireEmaBullish: true }, { ...base, emaFast: 11, emaSlow: 10 }).ok, true);
  assert.equal(evaluateEntryGates({ requireEmaBullish: true }, base).ok, true);
});

import { resolveBacktestStrategy, parseEntryGates, QUALITY_PRESET } from "../src/services/backtest/entryGates";

test("AURA_QUALITY = AURA_TREND + preset; gerbang manual menimpa; strategi lain tak berubah", () => {
  assert.deepEqual(resolveBacktestStrategy("AURA_QUALITY", undefined), { strategy: "AURA_TREND", entryGates: QUALITY_PRESET });
  assert.equal(resolveBacktestStrategy("AURA_QUALITY", { minAdx: 35 }).entryGates?.minAdx, 35);
  assert.equal(resolveBacktestStrategy("AURA_QUALITY", { minAdx: undefined }).entryGates?.minAdx, undefined);
  assert.equal(resolveBacktestStrategy("AURA_QUALITY", undefined).entryGates?.requireEmaBullish, true);
  assert.deepEqual(resolveBacktestStrategy("MOMENTUM", undefined), { strategy: "MOMENTUM", entryGates: undefined });
});

test("parseEntryGates menolak nilai tak valid", () => {
  assert.equal(parseEntryGates(null), undefined);
  assert.deepEqual(parseEntryGates({ minAdx: -3, minMoveCostMultiple: "x", maxVolSpikeMultiple: 2, requireEmaBullish: "true" }), { minAdx: undefined, minMoveCostMultiple: undefined, maxVolSpikeMultiple: 2, requireEmaBullish: undefined });
});
