/**
 * Kantor AI -- 4 peran tambahan (murni, tanpa I/O, tanpa LLM).
 *
 *  RISIKO    Analis Risiko & Kepatuhan : batas dan aturan yang sudah diputuskan pemilik
 *  AUDITOR   Auditor                   : konsistensi data Paper/trades
 *  BIAYA     Analis Biaya & Likuiditas : spread dan selip dari trades.spread
 *  PENELITI  Peneliti Strategi         : bukti uji Paper vs kriteria kembali live
 *
 * Aturan: hanya usulan bertipe "note" (tidak pernah patch), maksimal 1 usulan per peran
 * per hari, tidak ada eksekusi/persetujuan otomatis. Peran RISIKO boleh muncul harian
 * (pelanggaran aturan keselamatan); tiga peran lain hanya membuat usulan pada hari Senin
 * (WIB) agar catatan kronis tidak berulang tiap hari -- temuannya tetap tampil di laporan.
 */

import { DEFAULT_PAPER_SLIPPAGE_PERCENT, PAPER_MIN_SELLS_FOR_VERDICT, paperVerdict } from "../trading/paperFees";
import type { OpsInput, RecommendationDraft, SectionReport } from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Keputusan pemilik: Max Open Position harus 1. */
export const POLICY_MAX_OPEN_POSITIONS = 1;
export const STUCK_POSITION_DAYS = 7;
export const WIDE_SPREAD_PERCENT = 0.5;
export const MIN_SPREAD_SAMPLES_PAIR = 3;
export const MIN_SPREAD_SAMPLES_OVERALL = 10;
/** Aturan henti dini: cukup sampel, tetapi win rate < 40% atau rata-rata net < -0,5% per trade. */
export const EARLY_STOP_MIN_SELLS = 10;
export const EARLY_STOP_WIN_RATE = 40;
export const EARLY_STOP_AVG_NET = -0.5;
/** Review paling awal: 31 Des 2026 00:00 WIB. Bukan pemicu otomatis. */
export const YEAR_END_REVIEW_MS = Date.UTC(2026, 11, 30, 17, 0, 0);
const REVIEW_WINDOW_MS = 7 * DAY_MS;

const upper = (p: string) => p.toUpperCase().replace("_", "/");
const f2 = (n: number) => n.toFixed(2);

/** Senin menurut WIB. */
export function isWeeklySlot(nowMs: number): boolean {
  return new Date(nowMs + 7 * 3600_000).getUTCDay() === 1;
}

function riskSection(input: OpsInput): { lines: string[]; recs: RecommendationDraft[] } {
  const o = input.office;
  const lines: string[] = [];
  const recs: RecommendationDraft[] = [];
  if (!o) return { lines: ["Data risiko belum tersedia."], recs };

  const mode = o.botMode.toLowerCase();
  lines.push(`Mode bot: ${mode}${o.emergencyStop ? " (EMERGENCY STOP aktif)" : ""}.`);
  lines.push(
    `Max Open Position: setting ${input.settings.maxOpenPositions}, batas env ${o.envMaxOpen ?? "tidak diketahui"}, kebijakan pemilik ${POLICY_MAX_OPEN_POSITIONS}.`
  );
  if (o.maxTradeAmountIdr !== null) {
    lines.push(`Batas nominal per order (env): Rp${Math.round(o.maxTradeAmountIdr).toLocaleString("id-ID")}.`);
  }
  const canary = input.finance?.canaryStatus;
  if (canary) lines.push(`Status canary: ${canary}.`);

  if (canary === "CRITICAL" && mode === "live" && !o.emergencyStop) {
    recs.push({
      role: "RISIKO",
      key: "canary_critical_live",
      kind: "note",
      title: "Canary CRITICAL tetapi mode masih live",
      detail:
        "Keputusan 4 Des: live ditahan sampai review akhir tahun. Bot masih berada di mode live dengan canary CRITICAL. Pertimbangkan beralih ke Paper atau mengaktifkan Emergency Stop. Keputusan ada pada Anda; agen tidak mengubah mode.",
    });
  } else if (input.settings.maxOpenPositions !== POLICY_MAX_OPEN_POSITIONS) {
    recs.push({
      role: "RISIKO",
      key: "max_open_policy",
      kind: "note",
      title: `Max Open Position ${input.settings.maxOpenPositions}, kebijakan ${POLICY_MAX_OPEN_POSITIONS}`,
      detail: `Setting saat ini ${input.settings.maxOpenPositions}, sedangkan keputusan pemilik adalah ${POLICY_MAX_OPEN_POSITIONS} sampai ada bukti ekspektasi positif. Periksa riwayat persetujuan usulan agen dan kembalikan di halaman Risk bila itu tidak disengaja.`,
    });
  }
  return { lines, recs };
}

interface Held {
  label: string;
  days: number;
}

function stuckPositions(input: OpsInput): Held[] {
  const o = input.office;
  const out = new Map<string, Held>();
  const limit = STUCK_POSITION_DAYS * DAY_MS;

  const latest = new Map<string, OpsInput["trades"][number]>();
  for (const t of input.trades) {
    const k = `${t.pair}|${t.mode}`;
    const prev = latest.get(k);
    if (!prev || t.ts > prev.ts) latest.set(k, t);
  }
  for (const t of latest.values()) {
    if (t.type === "BUY" && t.ts > 0 && input.nowMs - t.ts > limit) {
      out.set(`${t.pair}|${t.mode}`, { label: `${upper(t.pair)} (${t.mode})`, days: (input.nowMs - t.ts) / DAY_MS });
    }
  }
  for (const p of o?.paper?.openPositions ?? []) {
    if (p.entryTime > 0 && input.nowMs - p.entryTime > limit) {
      out.set(`${p.pair}|paper`, { label: `${upper(p.pair)} (paper)`, days: (input.nowMs - p.entryTime) / DAY_MS });
    }
  }
  return Array.from(out.values()).sort((a, b) => b.days - a.days);
}

function auditorSection(input: OpsInput): { lines: string[]; recs: RecommendationDraft[] } {
  const o = input.office;
  const lines: string[] = [];
  const recs: RecommendationDraft[] = [];
  const paper = o?.paper ?? null;
  const since = paper?.stats?.since ?? 0;
  let preReset: { pair: string; entryTime: number; entryValue: number }[] = [];
  if (!paper) {
    lines.push("Data Paper belum tersedia (portfolio Paper belum dibuat).");
  } else {
    lines.push(
      `Paper: saldo tersedia Rp${Math.round(paper.availableBalance).toLocaleString("id-ID")}, ekuitas Rp${Math.round(paper.equityIdr).toLocaleString("id-ID")}, ${paper.openPositions.length} posisi terbuka.`
    );
    lines.push(
      paper.stats
        ? `Periode uji Paper dimulai ${new Date(since + 7 * 3600_000).toISOString().slice(0, 16).replace("T", " ")} WIB, ${paper.stats.sells} SELL tercatat.`
        : "Statistik Paper belum ada (belum ada SELL sejak deploy/reset)."
    );
    preReset = since > 0 ? paper.openPositions.filter((p) => p.entryTime > 0 && p.entryTime < since) : [];
    if (preReset.length > 0) {
      lines.push(
        `${preReset.length} posisi Paper dibuka SEBELUM periode uji (${preReset.map((p) => upper(p.pair)).join(", ")}); hasilnya mencemari statistik.`
      );
    }
  }
  const stuck = stuckPositions(input);
  if (stuck.length === 0) {
    lines.push(`Tidak ada posisi tertahan lebih dari ${STUCK_POSITION_DAYS} hari.`);
  } else {
    for (const s of stuck.slice(0, 5)) lines.push(`Posisi tertahan ${Math.floor(s.days)} hari: ${s.label}.`);
  }

  if (preReset.length > 0) {
    recs.push({
      role: "AUDITOR",
      key: "paper_pre_reset_positions",
      kind: "note",
      title: "Posisi Paper lama mencemari periode uji",
      detail: `${preReset.map((p) => upper(p.pair)).join(", ")} dibuka sebelum periode uji dimulai. Tekan Reset Paper (mode Paper) agar hitungan 20 SELL bersih; ini membersihkan posisi terbuka dan statistik, log tetap disimpan.`,
    });
  } else if (stuck.length > 0) {
    recs.push({
      role: "AUDITOR",
      key: "stuck_positions",
      kind: "note",
      title: `${stuck.length} posisi tertahan > ${STUCK_POSITION_DAYS} hari`,
      detail: `${stuck.map((s) => `${s.label} ${Math.floor(s.days)} hari`).join("; ")}. Posisi lama tanpa exit biasanya pair stagnan (mis. stablecoin) yang menahan satu-satunya slot Max Open = 1 dan memblokir sinyal lain. Periksa apakah exit watcher berjalan; pertimbangkan Reset Paper untuk posisi Paper.`,
    });
  }
  return { lines, recs };
}

function costSection(input: OpsInput): { lines: string[]; recs: RecommendationDraft[] } {
  const o = input.office;
  const lines: string[] = ["Fee taker pulang-pergi sekitar 0,63% (beli 0,2111% + jual 0,4211%); maker sekitar 0,43%."];
  const recs: RecommendationDraft[] = [];
  const rows = (o?.spreads ?? []).filter((s) => Number.isFinite(s.spreadPercent));
  if (rows.length === 0) {
    lines.push("Belum ada data spread pada transaksi (n=0). Data terkumpul dari order setelah deploy pencatatan spread.");
    return { lines, recs };
  }

  const byPair = new Map<string, number[]>();
  for (const r of rows) byPair.set(r.pair.toLowerCase(), [...(byPair.get(r.pair.toLowerCase()) ?? []), r.spreadPercent]);
  const perPair = Array.from(byPair.entries())
    .map(([pair, xs]) => ({ pair, n: xs.length, avg: xs.reduce((a, b) => a + b, 0) / xs.length }))
    .sort((a, b) => b.avg - a.avg);
  const overallSpread = rows.reduce((a, r) => a + r.spreadPercent, 0) / rows.length;
  lines.push(`Spread rata-rata ${f2(overallSpread)}% dari ${rows.length} order.`);
  for (const p of perPair.slice(0, 3)) lines.push(`${upper(p.pair)}: spread ${f2(p.avg)}% (${p.n} order).`);

  const fills = rows.map((r) => r.fillVsMidPercent).filter((x): x is number => typeof x === "number" && Number.isFinite(x));
  const avgFill = fills.length ? fills.reduce((a, b) => a + b, 0) / fills.length : null;
  if (avgFill !== null) {
    lines.push(`Selisih harga isi vs harga tengah rata-rata ${f2(avgFill)}% per sisi (asumsi Paper ${DEFAULT_PAPER_SLIPPAGE_PERCENT}%).`);
  }

  const wide = perPair.filter((p) => p.n >= MIN_SPREAD_SAMPLES_PAIR && p.avg > WIDE_SPREAD_PERCENT);
  if (wide.length > 0) {
    recs.push({
      role: "BIAYA",
      key: "wide_spread_pairs",
      kind: "note",
      title: `${wide.length} pair berspread lebar (> ${WIDE_SPREAD_PERCENT}%)`,
      detail: `${wide.map((p) => `${upper(p.pair)} ${f2(p.avg)}% (${p.n} order)`).join("; ")}. Spread lebar menambah biaya di atas fee 0,63% pada setiap order market. Usulan: keluarkan dari watchlist atau jangan prioritaskan. Berdasarkan sampel kecil; keputusan ada pada Anda.`,
    });
  } else if (avgFill !== null && fills.length >= MIN_SPREAD_SAMPLES_OVERALL && avgFill > DEFAULT_PAPER_SLIPPAGE_PERCENT) {
    recs.push({
      role: "BIAYA",
      key: "slippage_understated",
      kind: "note",
      title: "Selip nyata lebih besar dari asumsi Paper",
      detail: `Rata-rata harga isi ${f2(avgFill)}% lebih buruk dari harga tengah per sisi (${fills.length} order), di atas asumsi Paper ${DEFAULT_PAPER_SLIPPAGE_PERCENT}%. Hasil Paper kemungkinan terlalu optimis; naikkan PAPER_SLIPPAGE_PERCENT di Vercel bila angka ini bertahan.`,
    });
  }
  return { lines, recs };
}

export interface ReviewItem {
  label: string;
  ok: boolean;
  note: string;
}

/** Daftar periksa kembali-live untuk review akhir tahun. Murni; keputusan tetap di pemilik. */
export function liveReturnChecklist(input: OpsInput): { items: ReviewItem[]; decision: "TETAP_TAHAN" | "LAYAK_DIPERTIMBANGKAN" } {
  const v = paperVerdict(input.office?.paper?.stats);
  const canary = input.finance?.canaryStatus ?? "tidak diketahui";
  const items: ReviewItem[] = [
    { label: `>= ${PAPER_MIN_SELLS_FOR_VERDICT} SELL Paper sejak reset`, ok: v.sells >= PAPER_MIN_SELLS_FOR_VERDICT, note: `${v.sells} SELL` },
    {
      label: "Rata-rata net Paper > 0 setelah fee dan slippage",
      ok: v.avgNetPercent !== null && v.avgNetPercent > 0 && v.sells >= PAPER_MIN_SELLS_FOR_VERDICT,
      note: v.avgNetPercent === null ? "belum ada data" : `${f2(v.avgNetPercent)}%`,
    },
    {
      label: "Max Open Position = 1",
      ok: input.settings.maxOpenPositions === POLICY_MAX_OPEN_POSITIONS,
      note: `setting ${input.settings.maxOpenPositions}`,
    },
    { label: "Canary tidak CRITICAL (atau pemilik memutuskan reset)", ok: canary !== "CRITICAL", note: String(canary) },
  ];
  return { items, decision: items.every((i) => i.ok) ? "LAYAK_DIPERTIMBANGKAN" : "TETAP_TAHAN" };
}

function researchSection(input: OpsInput): { lines: string[]; recs: RecommendationDraft[] } {
  const o = input.office;
  const lines: string[] = [];
  const recs: RecommendationDraft[] = [];
  if (!o) return { lines: ["Data uji belum tersedia."], recs };

  const v = paperVerdict(o.paper?.stats);
  lines.push(
    v.sells === 0
      ? `Paper: belum ada SELL (butuh ${PAPER_MIN_SELLS_FOR_VERDICT}).`
      : `Paper: ${v.sells} SELL, menang ${f2(v.winRate ?? 0)}%, rata-rata net ${f2(v.avgNetPercent ?? 0)}% per trade, status ${v.status}.`
  );
  if (v.sells < PAPER_MIN_SELLS_FOR_VERDICT) lines.push(`Kurang ${PAPER_MIN_SELLS_FOR_VERDICT - v.sells} SELL lagi sebelum penilaian sah.`);
  lines.push("Syarat kembali live: >= 20 SELL sejak Reset Paper, rata-rata net > 0 setelah fee dan slippage, Max Open = 1, dan persetujuan Anda.");

  const inReview = input.nowMs >= YEAR_END_REVIEW_MS && input.nowMs < YEAR_END_REVIEW_MS + REVIEW_WINDOW_MS;
  const earlyStop =
    v.sells >= EARLY_STOP_MIN_SELLS &&
    ((v.winRate ?? 100) < EARLY_STOP_WIN_RATE || (v.avgNetPercent ?? 0) < EARLY_STOP_AVG_NET);
  if (earlyStop) {
    lines.push(
      `Aturan henti dini terpenuhi: win rate < ${EARLY_STOP_WIN_RATE}% atau rata-rata net < ${EARLY_STOP_AVG_NET}% pada >= ${EARLY_STOP_MIN_SELLS} SELL.`
    );
  }
  if (input.nowMs < YEAR_END_REVIEW_MS) {
    lines.push(`Review akhir tahun: ${Math.ceil((YEAR_END_REVIEW_MS - input.nowMs) / DAY_MS)} hari lagi (paling awal, bukan pemicu otomatis).`);
  }

  const preview = input.nowMs >= YEAR_END_REVIEW_MS - REVIEW_WINDOW_MS && input.nowMs < YEAR_END_REVIEW_MS + REVIEW_WINDOW_MS;
  const check = liveReturnChecklist(input);
  if (preview) {
    for (const i of check.items) lines.push(`Daftar periksa live: [${i.ok ? "x" : " "}] ${i.label} (${i.note}).`);
    lines.push(`Keputusan sementara: ${check.decision === "TETAP_TAHAN" ? "TETAP TAHAN live" : "layak dipertimbangkan (tetap perlu persetujuan Anda)"}.`);
  }
  if (inReview) {
    recs.push({
      role: "PENELITI",
      key: "year_end_review",
      kind: "note",
      title: "Waktunya review akhir tahun",
      detail: `Status Paper: ${v.sells} SELL, ${v.status}${v.avgNetPercent === null ? "" : `, rata-rata net ${f2(v.avgNetPercent)}%`}. ${check.items.map((i) => `[${i.ok ? "x" : " "}] ${i.label} (${i.note})`).join("; ")}. Keputusan sementara: ${check.decision === "TETAP_TAHAN" ? "TETAP TAHAN live" : "layak dipertimbangkan"}. Tanggal ini adalah titik tinjau, bukan pemicu otomatis; kembali live butuh persetujuan Anda.`,
    });
  } else if (v.status === "LOLOS") {
    recs.push({
      role: "PENELITI",
      key: "paper_pass",
      kind: "note",
      title: "Paper memenuhi kriteria uji",
      detail: `${v.sells} SELL, rata-rata net ${f2(v.avgNetPercent ?? 0)}% setelah fee dan slippage. Ini baru syarat statistik; masih perlu review risiko, Max Open = 1, dan persetujuan Anda. Sampel kecil bisa kebetulan positif.`,
    });
  } else if (v.status === "BELUM_LOLOS") {
    recs.push({
      role: "PENELITI",
      key: "paper_fail",
      kind: "note",
      title: "Paper gagal kriteria: tetap tahan live",
      detail: `${v.sells} SELL, rata-rata net ${f2(v.avgNetPercent ?? 0)}% per trade (<= 0). Strategi saat ini tidak menghasilkan setelah biaya; jangan kembali live. Pertimbangkan mengganti strategi, bukan menaikkan nominal atau jumlah posisi.`,
    });
  } else if (earlyStop) {
    recs.push({
      role: "PENELITI",
      key: "early_stop",
      kind: "note",
      title: "Aturan henti dini terpenuhi",
      detail: `Baru ${v.sells} SELL, tetapi win rate ${f2(v.winRate ?? 0)}% dan rata-rata net ${f2(v.avgNetPercent ?? 0)}% sudah di bawah ambang (win rate < ${EARLY_STOP_WIN_RATE}% atau net < ${EARLY_STOP_AVG_NET}%). Sampel belum sah untuk vonis akhir, tetapi arah buruknya konsisten dengan riset backtest. Pertimbangkan menguji strategi lain lebih awal.`,
    });
  }
  return { lines, recs };
}

export function analyzeOffice(input: OpsInput): { sections: SectionReport[]; recommendations: RecommendationDraft[] } {
  const risk = riskSection(input);
  const auditor = auditorSection(input);
  const cost = costSection(input);
  const research = researchSection(input);

  const weekly = isWeeklySlot(input.nowMs);
  const inReview = input.nowMs >= YEAR_END_REVIEW_MS && input.nowMs < YEAR_END_REVIEW_MS + REVIEW_WINDOW_MS;
  const recommendations: RecommendationDraft[] = [
    ...risk.recs.slice(0, 1),
    ...(weekly ? auditor.recs.slice(0, 1) : []),
    ...(weekly ? cost.recs.slice(0, 1) : []),
    ...(weekly || inReview ? research.recs.slice(0, 1) : []),
  ];

  return {
    sections: [
      { role: "RISIKO", title: "Risiko & Kepatuhan -- batas dan aturan", lines: risk.lines },
      { role: "AUDITOR", title: "Auditor -- konsistensi data", lines: auditor.lines },
      { role: "BIAYA", title: "Biaya & Likuiditas -- spread dan fee", lines: cost.lines },
      { role: "PENELITI", title: "Peneliti Strategi -- bukti uji", lines: research.lines },
    ],
    recommendations,
  };
}
