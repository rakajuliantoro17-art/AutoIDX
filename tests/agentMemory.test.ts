import test from "node:test";
import assert from "node:assert/strict";
import { applyDecisionMemory, memorySummaryLine, type RecHistory } from "../src/services/agents/memory";
import type { RecommendationDraft } from "../src/services/agents/types";

const DAY = 86_400_000;
const NOW = 1_800_000_000_000;
const draft = (role: string, key: string): RecommendationDraft =>
  ({ role, key, kind: "note", title: "t", detail: "isi" }) as unknown as RecommendationDraft;
const hist = (role: string, key: string, status: RecHistory["status"], ageDays: number): RecHistory => ({
  role,
  key,
  status,
  createdAtMs: NOW - ageDays * DAY,
  decidedAtMs: status === "pending" ? undefined : NOW - ageDays * DAY,
});

test("tanpa riwayat: usulan dibuat apa adanya", () => {
  const r = applyDecisionMemory([draft("AUDITOR", "stuck_positions")], [], NOW);
  assert.equal(r.keep.length, 1);
  assert.equal(r.keep[0].detail, "isi");
  assert.equal(r.suppressed.length, 0);
});

test("usulan yang masih menunggu tidak dibuat ulang", () => {
  const r = applyDecisionMemory([draft("AUDITOR", "stuck_positions")], [hist("AUDITOR", "stuck_positions", "pending", 6)], NOW);
  assert.equal(r.keep.length, 0);
  assert.equal(r.suppressed[0].reason, "pending_exists");
});

test("ditolak: ditahan 14 hari, lalu muncul lagi dengan keterangan", () => {
  const within = applyDecisionMemory([draft("BIAYA", "wide_spread_pairs")], [hist("BIAYA", "wide_spread_pairs", "rejected", 10)], NOW);
  assert.equal(within.keep.length, 0);
  assert.equal(within.suppressed[0].reason, "cooldown_rejected");
  const after = applyDecisionMemory([draft("BIAYA", "wide_spread_pairs")], [hist("BIAYA", "wide_spread_pairs", "rejected", 15)], NOW);
  assert.equal(after.keep.length, 1);
  assert.ok(after.keep[0].detail.startsWith("Muncul lagi: usulan ini sebelumnya ditolak"));
  assert.ok(after.keep[0].detail.endsWith("isi"));
});

test("ditandai dibaca: ditahan 7 hari", () => {
  assert.equal(applyDecisionMemory([draft("PENELITI", "paper_fail")], [hist("PENELITI", "paper_fail", "approved", 5)], NOW).keep.length, 0);
  assert.equal(applyDecisionMemory([draft("PENELITI", "paper_fail")], [hist("PENELITI", "paper_fail", "approved", 8)], NOW).keep.length, 1);
});

test("aturan keselamatan hanya ditahan 3 hari meski ditolak", () => {
  const h = (age: number) => [hist("RISIKO", "max_open_policy", "rejected", age)];
  assert.equal(applyDecisionMemory([draft("RISIKO", "max_open_policy")], h(2), NOW).keep.length, 0);
  const again = applyDecisionMemory([draft("RISIKO", "max_open_policy")], h(4), NOW);
  assert.equal(again.keep.length, 1);
  assert.ok(again.keep[0].detail.includes("Muncul lagi"));
});

test("memori hanya menahan/menandai: tidak menambah usulan dan peran/kunci lain tidak terpengaruh", () => {
  const drafts = [draft("CFO", "a"), draft("CTO", "b")];
  const r = applyDecisionMemory(drafts, [hist("CFO", "a", "pending", 1)], NOW);
  assert.deepEqual(r.keep.map((x) => x.key), ["b"]);
  assert.ok(r.keep.length <= drafts.length);
});

test("ringkasan memori", () => {
  assert.equal(memorySummaryLine([]), null);
  const line = memorySummaryLine([
    { role: "A", key: "x", reason: "pending_exists" },
    { role: "B", key: "y", reason: "cooldown_rejected" },
  ]);
  assert.ok(line!.includes("2 usulan tidak dibuat ulang") && line!.includes("1 baru Anda tolak"));
});
