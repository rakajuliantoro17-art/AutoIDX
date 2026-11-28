import test from "node:test";
import assert from "node:assert/strict";
import { BacktestSimulator } from "../src/services/backtest/simulator";

function candles() {
  const c: any[] = [];
  let p = 100;
  for (let i = 0; i < 400; i++) {
    p = p * (1 + Math.sin(i / 9) * 0.02 + (((i * 7) % 5) - 2) * 0.003);
    c.push({ timestamp: 1_700_000_000_000 + i * 3_600_000, open: p, high: p * 1.01, low: p * 0.99, close: p, volume: 1000, pair: "eth_idr" });
  }
  return c;
}

test("profit per trade = bersih fee (jumlah = perubahan ekuitas) dan waktu = jam simulasi", () => {
  const cs = candles();
  const sim = new BacktestSimulator({
    pair: "eth_idr", timeframe: "1h", startTime: cs[0].timestamp, endTime: cs[cs.length - 1].timestamp,
    initialCapital: 1_000_000, feeRate: 0.003, slippage: 0.001, strategy: "AURA_TREND",
  });
  for (const x of cs) sim.processCandle(x);
  const r: any = sim.result();
  assert.ok(r.trades.length > 0);
  const sum = r.trades.reduce((a: number, t: any) => a + t.profitLoss, 0);
  assert.ok(Math.abs(sum - (r.portfolio.equity - 1_000_000)) < 1, "jumlah profit trade harus sama dengan net profit");
  for (const t of r.trades) {
    assert.ok(t.closedAt >= cs[0].timestamp && t.closedAt <= cs[cs.length - 1].timestamp);
    assert.ok(t.closedAt > t.openedAt);
  }
  assert.equal(new Set(r.trades.map((t: any) => t.id)).size, r.trades.length);
});
