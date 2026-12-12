import test from "node:test";
import assert from "node:assert/strict";
import { buildBriefing } from "../src/services/agents/briefing";
import type { RecommendationDraft } from "../src/services/agents/types";

const d = (role: string, key: string, title = key): RecommendationDraft => ({ role, key, kind: "note", title, detail: "x" }) as unknown as RecommendationDraft;

test("tanpa usulan: ringkasan menyatakan tidak ada keputusan", () => {
  const b = buildBriefing([], []);
  assert.equal(b.critical, 0);
  assert.ok(b.lines[0].includes("tidak ada yang perlu keputusan"));
});

test("kritis di atas, keputusan diurutkan menurut prioritas peran dan dibatasi 3 baris", () => {
  const keep = [d("PAIR", "a"), d("PENELITI", "b"), d("RISIKO", "max_open_policy"), d("AUDITOR", "c"), d("BIAYA", "e")];
  const b = buildBriefing(keep, keep);
  assert.equal(b.critical, 1);
  assert.equal(b.needDecision, 4);
  assert.ok(b.lines[1].startsWith("[KRITIS] RISIKO"));
  const dec = b.lines.filter((l) => l.startsWith("[KEPUTUSAN]"));
  assert.deepEqual(dec.map((l) => l.split(" ")[1]), ["AUDITOR:", "PENELITI:", "BIAYA:"]);
  assert.ok(b.lines.some((l) => l.includes("dan 1 usulan lain")));
});

test("hubungan lintas peran memakai temuan sebelum memori, bukan hanya yang dibuat", () => {
  const all = [d("PENELITI", "paper_fail")];
  const b = buildBriefing(all, [], "CRITICAL");
  assert.ok(b.lines.some((l) => l.includes("tahan live")));
  assert.ok(b.lines[0].includes("tidak ada yang perlu keputusan"));
});

test("posisi tertahan: hubungan Max Open hanya bila Risiko tidak sudah menandai pelanggaran", () => {
  assert.ok(buildBriefing([d("AUDITOR", "stuck_positions")], []).lines.some((l) => l.includes("memblokir")));
  assert.ok(!buildBriefing([d("AUDITOR", "stuck_positions"), d("RISIKO", "max_open_policy")], []).lines.some((l) => l.includes("memblokir")));
});

test("Paper tercemar + vonis Peneliti dihubungkan", () => {
  const b = buildBriefing([d("AUDITOR", "paper_pre_reset_positions"), d("PENELITI", "early_stop")], []);
  assert.ok(b.lines.some((l) => l.includes("reset dulu")));
});
