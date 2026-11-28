import test from "node:test";
import assert from "node:assert/strict";
import { checkEmaBullishGate, resolveRequireEmaBullish } from "../src/services/trading/emaGate";

test("env: default mati, hanya nilai eksplisit yang menyalakan", () => {
  assert.equal(resolveRequireEmaBullish(undefined), false);
  assert.equal(resolveRequireEmaBullish(""), false);
  assert.equal(resolveRequireEmaBullish("false"), false);
  assert.equal(resolveRequireEmaBullish("TRUE"), true);
  assert.equal(resolveRequireEmaBullish(" 1 "), true);
});

test("gerbang mati atau bukan AURA_TREND: selalu lolos", () => {
  assert.equal(checkEmaBullishGate(false, "AURA_TREND", { emaFast: 1, emaSlow: 2 }).ok, true);
  assert.equal(checkEmaBullishGate(true, "MOMENTUM", { emaFast: 1, emaSlow: 2 }).ok, true);
  assert.equal(checkEmaBullishGate(true, "EMA_CROSSOVER", { emaFast: 1, emaSlow: 2 }).ok, true);
});

test("aktif di AURA_TREND: blok bila EMA cepat <= lambat, lolos bila lebih besar", () => {
  assert.equal(checkEmaBullishGate(true, "AURA_TREND", { emaFast: 9, emaSlow: 10 }).ok, false);
  assert.equal(checkEmaBullishGate(true, "AURA_TREND", { emaFast: 10, emaSlow: 10 }).ok, false);
  assert.equal(checkEmaBullishGate(true, "AURA_TREND", { emaFast: 11, emaSlow: 10 }).ok, true);
});

test("data EMA tidak tersedia/NaN tidak diblok", () => {
  assert.equal(checkEmaBullishGate(true, "AURA_TREND", {}).ok, true);
  assert.equal(checkEmaBullishGate(true, "AURA_TREND", { emaFast: NaN, emaSlow: 5 }).ok, true);
});
