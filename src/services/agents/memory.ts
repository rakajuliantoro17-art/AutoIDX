/**
 * Memori keputusan agen (murni, tanpa I/O, tanpa LLM).
 *
 * Agen dijalankan sekali sehari dan tidak mengingat apa pun. Modul ini memberi mereka
 * "ingatan" dari usulan yang sudah tersimpan di Firestore:
 *  - usulan yang masih menunggu tidak dibuat ulang (tidak menumpuk);
 *  - usulan yang ditolak ditahan 14 hari, yang sudah ditandai dibaca/disetujui 7 hari;
 *  - aturan keselamatan (CRITICAL_KEYS) hanya ditahan 3 hari, dan saat muncul lagi
 *    diberi keterangan bahwa sebelumnya sudah diputuskan, supaya jelas ini berulang.
 * Memori hanya MENAHAN atau MENANDAI usulan; tidak pernah menambah, mengubah isi
 * patch, atau menyetujui apa pun.
 */

import type { RecommendationDraft, RecommendationStatus } from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;

export const REJECTED_COOLDOWN_DAYS = 14;
export const HANDLED_COOLDOWN_DAYS = 7;
export const CRITICAL_COOLDOWN_DAYS = 3;
/** Pelanggaran aturan keselamatan: tetap muncul kembali lebih cepat. */
export const CRITICAL_KEYS = new Set(["canary_critical_live", "max_open_policy"]);

export interface RecHistory {
  role: string;
  key: string;
  status: RecommendationStatus;
  createdAtMs: number;
  decidedAtMs?: number;
}

export type SuppressReason = "pending_exists" | "cooldown_rejected" | "cooldown_handled";

export interface Suppressed {
  role: string;
  key: string;
  reason: SuppressReason;
}

const dayStr = (ms: number) => new Date(ms + 7 * 3600_000).toISOString().slice(0, 10);

export function applyDecisionMemory(
  drafts: RecommendationDraft[],
  history: RecHistory[],
  nowMs: number
): { keep: RecommendationDraft[]; suppressed: Suppressed[] } {
  const byKey = new Map<string, RecHistory[]>();
  for (const h of history) {
    const k = `${h.role}|${h.key}`;
    byKey.set(k, [...(byKey.get(k) ?? []), h]);
  }

  const keep: RecommendationDraft[] = [];
  const suppressed: Suppressed[] = [];

  for (const d of drafts) {
    const past = (byKey.get(`${d.role}|${d.key}`) ?? []).slice().sort((a, b) => b.createdAtMs - a.createdAtMs);
    if (past.length === 0) {
      keep.push(d);
      continue;
    }
    if (past.some((h) => h.status === "pending")) {
      suppressed.push({ role: d.role, key: d.key, reason: "pending_exists" });
      continue;
    }
    const last = past[0];
    const decidedAt = last.decidedAtMs ?? last.createdAtMs;
    const critical = CRITICAL_KEYS.has(d.key);
    const cooldownDays = critical
      ? CRITICAL_COOLDOWN_DAYS
      : last.status === "rejected"
        ? REJECTED_COOLDOWN_DAYS
        : HANDLED_COOLDOWN_DAYS;
    if (nowMs - decidedAt < cooldownDays * DAY_MS) {
      suppressed.push({
        role: d.role,
        key: d.key,
        reason: last.status === "rejected" ? "cooldown_rejected" : "cooldown_handled",
      });
      continue;
    }
    const verb = last.status === "rejected" ? "ditolak" : "ditandai dibaca/disetujui";
    keep.push({
      ...d,
      detail: `Muncul lagi: usulan ini sebelumnya ${verb} pada ${dayStr(decidedAt)} (${past.length}x sebelumnya), tetapi kondisinya masih ada. ${d.detail}`,
    });
  }
  return { keep, suppressed };
}

export function memorySummaryLine(suppressed: Suppressed[]): string | null {
  if (suppressed.length === 0) return null;
  const n = (r: SuppressReason) => suppressed.filter((s) => s.reason === r).length;
  const parts = [
    n("pending_exists") ? `${n("pending_exists")} sudah menunggu keputusan` : "",
    n("cooldown_rejected") ? `${n("cooldown_rejected")} baru Anda tolak` : "",
    n("cooldown_handled") ? `${n("cooldown_handled")} baru Anda tandai dibaca` : "",
  ].filter(Boolean);
  return `Memori keputusan: ${suppressed.length} usulan tidak dibuat ulang (${parts.join(", ")}).`;
}
