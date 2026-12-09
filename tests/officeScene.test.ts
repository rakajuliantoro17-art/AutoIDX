import test from "node:test";
import assert from "node:assert/strict";
import { meetingScript, roleStatuses, OFFICE_ROLES } from "../src/services/agents/officeScene";

const sections = [
  { role: "CFO", title: "CFO", lines: ["Canary CRITICAL."] },
  { role: "RISIKO", title: "R", lines: ["Mode bot: paper."] },
];
const recs = [{ role: "RISIKO", title: "Max Open 3", status: "pending" as const }];

test("10 peran duduk di kantor", () => {
  assert.equal(OFFICE_ROLES.length, 10);
  assert.equal(new Set(OFFICE_ROLES.map((r) => r.role)).size, 10);
});

test("status: usulan menunggu -> alert; ada laporan -> ok; kosong -> idle", () => {
  const st = Object.fromEntries(roleStatuses(sections, recs).map((s) => [s.role, s]));
  assert.equal(st.RISIKO.mood, "alert");
  assert.ok(st.RISIKO.line.startsWith("Usulan: Max Open 3"));
  assert.equal(st.CFO.mood, "ok");
  assert.equal(st.CFO.line, "Canary CRITICAL.");
  assert.equal(st.AUDITOR.mood, "idle");
});

test("usulan yang sudah diputuskan tidak membuat alert", () => {
  const st = roleStatuses(sections, [{ role: "RISIKO", title: "x", status: "approved" }]).find((s) => s.role === "RISIKO");
  assert.equal(st?.mood, "ok");
});

test("skrip rapat: dibuka dan ditutup Manajer, 10 laporan, teks hanya dari data", () => {
  const t = meetingScript(sections, recs, "2026-12-09");
  assert.equal(t.length, 12);
  assert.equal(t[0].role, "MANAJER");
  assert.equal(t[t.length - 1].role, "MANAJER");
  assert.ok(t[0].text.includes("1 usulan"));
  assert.ok(t[t.length - 1].text.includes("1 peran punya usulan"));
});

import { roleActivity } from "../src/services/agents/officeScene";
test("aktivitas mengikuti status dan peran", () => {
  assert.equal(roleActivity("TRADER", "alert"), "reading");
  assert.equal(roleActivity("TRADER", "ok"), "charting");
  assert.equal(roleActivity("CFO", "ok"), "analyzing");
  assert.equal(roleActivity("CTO", "ok"), "terminal");
  assert.equal(roleActivity("HRD", "ok"), "typing");
  assert.equal(roleActivity("HRD", "idle"), "coffee");
});
