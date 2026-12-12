/**
 * Rantai kerja: ringkasan lintas peran oleh Manajer (murni, tanpa I/O, tanpa LLM).
 *
 * Menyusun satu daftar prioritas dari usulan semua peran dan menghubungkan temuan antar
 * peran dengan aturan tetap. Hanya merangkum dan mengurutkan; tidak membuat atau
 * mengubah usulan dan tidak mengeksekusi apa pun.
 */

import { CRITICAL_KEYS } from "./memory";
import type { RecommendationDraft } from "./types";

/** Urutan perhatian: keselamatan dan integritas data dulu, lalu bukti, lalu optimasi. */
export const ROLE_PRIORITY = ["RISIKO", "AUDITOR", "CFO", "CTO", "PENELITI", "BIAYA", "TRADER", "PAIR", "MANAJER", "HRD"];
const rank = (role: string) => {
  const i = ROLE_PRIORITY.indexOf(role);
  return i === -1 ? ROLE_PRIORITY.length : i;
};
const MAX_DECISION_LINES = 3;

export interface BriefingResult {
  lines: string[];
  critical: number;
  needDecision: number;
}

const has = (recs: RecommendationDraft[], role: string, ...keys: string[]) =>
  recs.some((r) => r.role === role && keys.includes(r.key));

/**
 * @param all   semua usulan yang terdeteksi hari ini (sebelum memori), untuk kondisi lintas peran
 * @param keep  usulan yang benar-benar dibuat (setelah memori), untuk jumlah keputusan
 */
export function buildBriefing(all: RecommendationDraft[], keep: RecommendationDraft[], canaryStatus?: string): BriefingResult {
  const critical = keep.filter((r) => CRITICAL_KEYS.has(r.key)).sort((a, b) => rank(a.role) - rank(b.role));
  const decisions = keep
    .filter((r) => !CRITICAL_KEYS.has(r.key))
    .sort((a, b) => rank(a.role) - rank(b.role));

  const lines: string[] = [];
  if (critical.length === 0 && decisions.length === 0) {
    lines.push("Ringkasan lintas peran: tidak ada yang perlu keputusan Anda hari ini.");
  } else {
    lines.push(`Ringkasan lintas peran: ${critical.length} kritis, ${decisions.length} perlu keputusan.`);
  }
  for (const r of critical) lines.push(`[KRITIS] ${r.role}: ${r.title}`);
  for (const r of decisions.slice(0, MAX_DECISION_LINES)) lines.push(`[KEPUTUSAN] ${r.role}: ${r.title}`);
  if (decisions.length > MAX_DECISION_LINES) lines.push(`... dan ${decisions.length - MAX_DECISION_LINES} usulan lain di halaman Laporan.`);

  // Hubungan antar peran (aturan tetap).
  const evidenceBad = has(all, "PENELITI", "paper_fail", "early_stop");
  if (has(all, "AUDITOR", "stuck_positions") && !has(all, "RISIKO", "max_open_policy")) {
    lines.push("Hubungan: Auditor menemukan posisi tertahan; dengan Max Open = 1, satu posisi mandek memblokir semua sinyal baru.");
  }
  if (evidenceBad && (canaryStatus === "CRITICAL" || has(all, "RISIKO", "canary_critical_live"))) {
    lines.push("Hubungan: bukti Paper buruk dan canary CRITICAL sama-sama menunjuk satu arah: tahan live, jangan naikkan nominal atau posisi.");
  }
  if (has(all, "BIAYA", "slippage_understated") && !has(all, "PENELITI", "paper_pass")) {
    lines.push("Hubungan: selip nyata melebihi asumsi Paper, jadi hasil Paper kemungkinan terlalu optimis; baca angka Paper dengan hati-hati.");
  }
  if (has(all, "AUDITOR", "paper_pre_reset_positions") && has(all, "PENELITI", "paper_pass", "paper_fail", "early_stop")) {
    lines.push("Hubungan: statistik Paper tercemar posisi lama (Auditor); reset dulu sebelum mempercayai vonis Peneliti.");
  }
  return { lines, critical: critical.length, needDecision: decisions.length };
}
