import test from "node:test";
import assert from "node:assert/strict";
import { evaluateBreakout, DEFAULT_BREAKOUT, type BreakoutCandle } from "../src/services/backtest/breakoutSignal";
import { resolveBacktestStrategy } from "../src/services/backtest/entryGates";

function base(n: number): BreakoutCandle[] {
  // tren naik halus -> EMA50 > EMA200, volume datar
  return Array.from({ length: n }, (_, i) => ({ high: 100 + i * 0.1 + 0.2, close: 100 + i * 0.1, volume: 100 }));
}

test("breakout: lolos bila tembus high N bar, volume 2.5x, ADX>=30, tren naik", () => {
  const c = base(260);
  c[c.length - 1] = { high: 500, close: 400, volume: 300 };
  assert.equal(evaluateBreakout(c, 35), true);
});

test("breakout: ditolak bila volume kurang, ADX rendah, atau tidak tembus", () => {
  const c = base(260);
  c[c.length - 1] = { high: 500, close: 400, volume: 200 };
  assert.equal(evaluateBreakout(c, 35), false);
  c[c.length - 1] = { high: 500, close: 400, volume: 300 };
  assert.equal(evaluateBreakout(c, 25), false);
  assert.equal(evaluateBreakout(c, undefined), false);
  c[c.length - 1] = { high: 100, close: 90, volume: 300 };
  assert.equal(evaluateBreakout(c, 35), false);
});

test("breakout: ditolak di tren turun (EMA50 <= EMA200) dan bila data kurang", () => {
  const down = Array.from({ length: 260 }, (_, i) => ({ high: 300 - i * 0.5 + 0.2, close: 300 - i * 0.5, volume: 100 }));
  down[259] = { high: 500, close: 400, volume: 300 };
  assert.equal(evaluateBreakout(down, 35), false);
  assert.equal(evaluateBreakout(base(100), 35), false);
});

test("AURA_BREAKOUT di-resolve ke AURA_TREND + konfigurasi breakout default (bukan strategi live)", () => {
  const r = resolveBacktestStrategy("AURA_BREAKOUT", undefined);
  assert.equal(r.strategy, "AURA_TREND");
  assert.deepEqual(r.breakout, DEFAULT_BREAKOUT);
});
