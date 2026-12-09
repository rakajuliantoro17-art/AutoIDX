/**
 * Kantor AI pixel -- logika murni (tanpa I/O, tanpa LLM).
 * Status dan isi "rapat" diturunkan dari laporan dan usulan agen yang SUDAH ada;
 * tidak ada dialog karangan dan tidak ada pembacaan Firestore tambahan.
 */

export interface SceneSection {
  role: string;
  title: string;
  lines: string[];
}
export interface SceneRec {
  role: string;
  title: string;
  status: "pending" | "approved" | "rejected";
}

export interface OfficeRole {
  role: string;
  name: string;
  color: string;
}

/** Urutan duduk: baris atas lalu baris bawah. */
export const OFFICE_ROLES: OfficeRole[] = [
  { role: "MANAJER", name: "Manajer", color: "#3b82f6" },
  { role: "CFO", name: "CFO", color: "#10b981" },
  { role: "CTO", name: "CTO", color: "#8b5cf6" },
  { role: "TRADER", name: "Trader", color: "#f59e0b" },
  { role: "PAIR", name: "Analis Pair", color: "#06b6d4" },
  { role: "RISIKO", name: "Risiko", color: "#ef4444" },
  { role: "AUDITOR", name: "Auditor", color: "#64748b" },
  { role: "BIAYA", name: "Biaya", color: "#ec4899" },
  { role: "PENELITI", name: "Peneliti", color: "#84cc16" },
  { role: "HRD", name: "HRD", color: "#f97316" },
];

export type RoleMood = "alert" | "ok" | "idle";

export interface RoleStatus {
  role: string;
  mood: RoleMood;
  /** Satu kalimat dari data nyata: judul usulan menunggu, atau baris pertama laporan. */
  line: string;
}

const MAX_LINE = 120;
const clip = (s: string) => (s.length > MAX_LINE ? `${s.slice(0, MAX_LINE - 1)}…` : s);

export function roleStatuses(sections: SceneSection[], recs: SceneRec[]): RoleStatus[] {
  return OFFICE_ROLES.map(({ role }) => {
    const pending = recs.find((r) => r.role === role && r.status === "pending");
    if (pending) return { role, mood: "alert" as const, line: clip(`Usulan: ${pending.title}`) };
    const sec = sections.find((s) => s.role === role);
    const first = sec?.lines.find((l) => l.trim().length > 0);
    if (first) return { role, mood: "ok" as const, line: clip(first) };
    return { role, mood: "idle" as const, line: "Belum ada laporan hari ini." };
  });
}

export interface MeetingTurn {
  role: string;
  name: string;
  text: string;
}

/** Skrip rapat: Manajer membuka, tiap peran melapor, Manajer menutup. Murni dari data. */
export function meetingScript(sections: SceneSection[], recs: SceneRec[], dateKey: string | null): MeetingTurn[] {
  const statuses = roleStatuses(sections, recs);
  const pendingCount = recs.filter((r) => r.status === "pending").length;
  const alerts = statuses.filter((s) => s.mood === "alert").length;
  const nameOf = (role: string) => OFFICE_ROLES.find((r) => r.role === role)?.name ?? role;

  const turns: MeetingTurn[] = [
    {
      role: "MANAJER",
      name: nameOf("MANAJER"),
      text: `Rapat harian${dateKey ? ` ${dateKey}` : ""}: ${pendingCount} usulan menunggu keputusan pemilik. Silakan melapor satu per satu.`,
    },
  ];
  for (const s of statuses) turns.push({ role: s.role, name: nameOf(s.role), text: s.line });
  turns.push({
    role: "MANAJER",
    name: nameOf("MANAJER"),
    text:
      alerts > 0
        ? `${alerts} peran punya usulan. Semua hanya usulan; keputusan dan eksekusi tetap di tangan pemilik.`
        : "Tidak ada usulan baru. Rapat selesai.",
  });
  return turns;
}

/** Aktivitas yang tampil di kantor, diturunkan dari peran dan status (bukan karangan). */
export type Activity = "reading" | "typing" | "charting" | "analyzing" | "terminal" | "coffee";

export function roleActivity(role: string, mood: RoleMood): Activity {
  if (mood === "alert") return "reading";
  if (mood === "idle") return "coffee";
  if (role === "TRADER" || role === "PAIR") return "charting";
  if (role === "CFO" || role === "BIAYA") return "analyzing";
  if (role === "CTO" || role === "AUDITOR") return "terminal";
  return "typing";
}

export const ACTIVITY_LABEL: Record<Activity, string> = {
  reading: "meninjau usulan",
  typing: "menulis laporan",
  charting: "memantau chart",
  analyzing: "menghitung angka",
  terminal: "cek log sistem",
  coffee: "istirahat kopi",
};
