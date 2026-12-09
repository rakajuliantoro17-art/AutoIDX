/**
==========================================================
AURA Trade OS
Ops Agent -- analisis (MURNI, tanpa I/O)
==========================================================
Aturan deterministik yang menghasilkan laporan 4 peran dan usulan.
Dipisah dari I/O agar bisa diuji dan hasilnya selalu bisa dijelaskan.
==========================================================
*/

import { WATCHLIST_TARGET } from "./types";
import { analyzeOffice } from "./office";
import type { OpsAnalysis, OpsInput, RecommendationDraft, SectionReport } from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_SCORED_FOR_JUDGEMENT = 30;
const PERIOD_MS = 30 * DAY_MS;
/** Perkiraan biaya pulang-pergi (fee + slippage) agar angka tidak terlalu optimistis. */
const ROUND_TRIP_COST_PCT = 0.6;
const MIN_CLOSED_FOR_EXPANSION = 20;
/** CFO: usulan bila rugi kumulatif sudah sebesar fraksi ini dari batas canary. */
const CFO_LOSS_WARN_FRACTION = 0.7;
/** CFO: SELL dianggap "overshoot" bila rugi melewati SL sebanyak ini (poin persen). */
const CFO_SL_OVERSHOOT_PP = 1;
/** Batas SL keras engine (risk.ts MAX_STOP_LOSS_PERCENT). SL efektif = 1,5xATR dibatasi 0,5-8%, BUKAN settings.stopLossPercent. */
const ENGINE_SL_CAP_PERCENT = 8;
/** Pengamat exit (/api/cron/exit) aktif sejak 10 Nov 2026 08.37 WIB. SELL sebelum itu dinilai dengan jeda siklus 10 menit, jadi tidak lagi ditandai CFO sebagai overshoot. */
export const EXIT_WATCHER_START_MS = Date.UTC(2026, 10, 10, 1, 37, 0);
/** CTO: kuota baca Firestore Spark per hari dan interval cron scan yang diasumsikan. */
export const FIRESTORE_DAILY_READ_LIMIT = 50_000;
export const ASSUMED_SCAN_INTERVAL_MIN = 10;
const CTO_READ_WARN_FRACTION = 0.6;
/** CTO: heartbeat dianggap mati bila umurnya > kelipatan ini dari interval cron. */
const CTO_HEARTBEAT_DEAD_MULTIPLIER = 2.5;
const WIN_RATE_FOR_EXPANSION = 0.55;
const SOURCE_NAMES: Record<string, string> = {
  ml: "ML internal",
  "llm:openai": "ChatGPT",
  "llm:gemini": "Gemini",
  "llm:claude": "Claude",
  "llm:deepseek": "DeepSeek",
  "llm:consensus": "Konsensus AI",
};

const pct = (n: number) => `${(n * 100).toFixed(0)}%`;
const upper = (p: string) => p.replace("_", "/").toUpperCase();

/** Kunci minggu ISO, mis. 2026W41 (berdasarkan WIB). */
export function isoWeekKey(ms: number): string {
  const d = new Date(ms + 7 * 3600_000);
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((t.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${t.getUTCFullYear()}W${String(week).padStart(2, "0")}`;
}

/** Syarat bukti sebelum Agen boleh mengusulkan menaikkan Max Open Positions. */
export const MIN_SELLS_FOR_RAISE = 20;

/**
 * Ekspektasi positif: >= MIN_SELLS_FOR_RAISE SELL (30 hari, dengan pnlPercent di ctx) dan rata-rata
 * PnL bersih (setelah biaya bolak-balik) > 0. MURNI pengukuran.
 */
export function expectancyEvidence(
  trades: OpsInput["trades"],
  nowMs: number
): { n: number; avgNet: number | null; positive: boolean } {
  const net = trades
    .filter((t) => t.type === "SELL" && t.ts >= nowMs - PERIOD_MS && typeof t.ctx?.pnlPercent === "number")
    .map((t) => (t.ctx!.pnlPercent as number) - ROUND_TRIP_COST_PCT);
  if (net.length === 0) return { n: 0, avgNet: null, positive: false };
  const avgNet = net.reduce((a, b) => a + b, 0) / net.length;
  return { n: net.length, avgNet, positive: net.length >= MIN_SELLS_FOR_RAISE && avgNet > 0 };
}

/**
 * Ringkasan jalur exit (STOP_LOSS / TAKE_PROFIT / SIGNAL) dan strategi entry dari SELL yang
 * punya konteks (`ctx`). MURNI pengukuran: tidak mengubah keputusan trading. PnL bersih =
 * PnL% kotor dikurangi perkiraan biaya bolak-balik.
 */
export function summarizeExitPaths(trades: OpsInput["trades"], nowMs: number): string[] {
  const rows = trades.filter(
    (t) => t.type === "SELL" && t.ts >= nowMs - PERIOD_MS && t.ctx?.exitReason && typeof t.ctx.pnlPercent === "number"
  );
  if (rows.length === 0) return ["Jalur exit 30 hari: belum ada SELL dengan konteks exit."];
  const agg = (items: typeof rows) => {
    const net = items.map((t) => (t.ctx?.pnlPercent as number) - ROUND_TRIP_COST_PCT);
    const held = items.map((t) => t.ctx?.heldMinutes).filter((v): v is number => typeof v === "number");
    const avgNet = net.reduce((a, b) => a + b, 0) / net.length;
    const wins = net.filter((x) => x > 0).length;
    const avgHeldH = held.length ? held.reduce((a, b) => a + b, 0) / held.length / 60 : null;
    return { n: items.length, avgNet, winRate: wins / items.length, avgHeldH };
  };
  const lines: string[] = [`Jalur exit 30 hari (${rows.length} SELL dengan konteks, bersih setelah biaya ${ROUND_TRIP_COST_PCT}%):`];
  const byReason = new Map<string, typeof rows>();
  for (const t of rows) byReason.set(t.ctx!.exitReason as string, [...(byReason.get(t.ctx!.exitReason as string) ?? []), t]);
  for (const [reason, items] of Array.from(byReason.entries()).sort((a, b) => b[1].length - a[1].length)) {
    const a = agg(items);
    lines.push(`${reason}: ${a.n} trade, menang ${pct(a.winRate)}, rata-rata ${a.avgNet.toFixed(2)}%${a.avgHeldH !== null ? `, ditahan rata-rata ${a.avgHeldH.toFixed(1)} jam` : ""}.`);
  }
  const byStrat = new Map<string, typeof rows>();
  for (const t of rows) {
    const k = t.ctx?.entryStrategy;
    if (k) byStrat.set(k, [...(byStrat.get(k) ?? []), t]);
  }
  for (const [strat, items] of byStrat) {
    const a = agg(items);
    lines.push(`Strategi ${strat}: ${a.n} trade, menang ${pct(a.winRate)}, rata-rata ${a.avgNet.toFixed(2)}%.`);
  }
  return lines;
}

export function analyzeOps(input: OpsInput): OpsAnalysis {
  const recs: RecommendationDraft[] = [];
  const since = input.nowMs - DAY_MS;

  const logs24 = input.logs.filter((l) => l.ts >= since);
  const errors = logs24.filter((l) => l.type === "danger").length;
  const warnings = logs24.filter((l) => l.type === "warning").length;
  const blocked = logs24.filter((l) => l.message.includes("Batas posisi terbuka tercapai")).length;
  const trades24 = input.trades.filter((t) => t.ts >= since);
  const newestLog = input.logs.reduce((m, l) => Math.max(m, l.ts), 0);
  const lastLogAgeMinutes = newestLog ? Math.round((input.nowMs - newestLog) / 60000) : null;

  // ---------------- HRD: kinerja "tim AI" ----------------
  const hrd: string[] = [];
  const ranked = Object.entries(input.aiScores)
    .filter(([, s]) => s.scored >= MIN_SCORED_FOR_JUDGEMENT)
    .map(([k, s]) => ({ k, s, margin: s.accuracy - s.majorityBaselineAccuracy }))
    .sort((a, b) => b.margin - a.margin);

  if (Object.keys(input.aiScores).length === 0) {
    hrd.push("Belum ada data penilaian. Nyalakan flag aiShadowPrediction dan isi API key AI agar kinerja bisa dinilai.");
  } else {
    for (const [k, s] of Object.entries(input.aiScores)) {
      const name = SOURCE_NAMES[k] ?? k;
      if (s.scored < MIN_SCORED_FOR_JUDGEMENT) {
        hrd.push(`${name}: baru ${s.scored} prediksi ternilai (butuh ${MIN_SCORED_FOR_JUDGEMENT}) -- belum bisa dinilai.`);
      } else {
        hrd.push(`${name}: akurasi ${pct(s.accuracy)} vs baseline ${pct(s.majorityBaselineAccuracy)} (${s.scored} prediksi) -- ${s.verdict}.`);
      }
    }
    if (ranked.length > 0 && ranked[0].margin > 0) {
      hrd.push(`Paling unggul terhadap baseline: ${SOURCE_NAMES[ranked[0].k] ?? ranked[0].k}.`);
    } else if (ranked.length > 0) {
      hrd.push("Belum ada sumber yang mengalahkan baseline.");
    }
  }
  for (const r of ranked) {
    if (r.s.scored >= 50 && r.margin < -0.05 && r.k !== "llm:consensus") {
      recs.push({
        role: "HRD",
        key: `weak_${r.k}`,
        kind: "note",
        title: `${SOURCE_NAMES[r.k] ?? r.k} di bawah baseline`,
        detail: `Akurasi ${pct(r.s.accuracy)} lebih rendah dari baseline ${pct(r.s.majorityBaselineAccuracy)} pada ${r.s.scored} prediksi. Pertimbangkan menonaktifkan sumber ini (hapus API key di Vercel) untuk menghemat biaya. Keputusan ada pada Anda.`,
      });
    }
  }

  // ---------------- MANAJER: kesehatan operasional ----------------
  const mgr: string[] = [
    `24 jam terakhir: ${errors} error, ${warnings} peringatan, ${trades24.length} transaksi.`,
    `Posisi terbuka: ${input.positions.length} dari batas ${input.settings.maxOpenPositions}.`,
  ];
  if (blocked > 0) mgr.push(`BUY diblokir batas posisi ${blocked} kali.`);
  if (lastLogAgeMinutes !== null) mgr.push(`Log terakhir ${lastLogAgeMinutes} menit lalu.`);

  if (lastLogAgeMinutes === null || lastLogAgeMinutes > 360) {
    recs.push({
      role: "MANAJER",
      key: "no_recent_logs",
      kind: "note",
      title: "Bot tampak tidak aktif",
      detail: "Tidak ada log baru dalam 6 jam. Periksa jadwal cron (cron-job.org) dan status deployment Vercel.",
    });
  }
  if (errors >= 10) {
    recs.push({
      role: "MANAJER",
      key: "many_errors",
      kind: "note",
      title: `${errors} error dalam 24 jam`,
      detail: "Jumlah error tinggi. Periksa Activity Logs dan Vercel runtime logs sebelum menambah risiko.",
    });
  }
  const evidence = expectancyEvidence(input.trades, input.nowMs);
  if (blocked >= 5 && input.settings.maxOpenPositions < 3 && !evidence.positive) {
    recs.push({
      role: "MANAJER",
      key: "keep_max_positions",
      kind: "note",
      title: "Jangan naikkan Max Open Positions dulu",
      detail: `BUY diblokir batas posisi ${blocked} kali, tetapi ekspektasi belum terbukti positif (${evidence.n} SELL 30 hari${evidence.avgNet === null ? "" : `, rata-rata bersih ${evidence.avgNet.toFixed(2)}%`}; syarat minimal ${MIN_SELLS_FOR_RAISE} SELL dan rata-rata bersih > 0). Menambah posisi bersamaan hanya melipatgandakan rugi.`,
    });
  }
  if (blocked >= 5 && input.settings.maxOpenPositions < 3 && evidence.positive) {
    const next = input.settings.maxOpenPositions + 1;
    recs.push({
      role: "MANAJER",
      key: "raise_max_positions",
      kind: "setting",
      title: `Naikkan Max Open Positions ke ${next}`,
      detail: `BUY diblokir batas posisi ${blocked} kali dalam 24 jam. Menaikkan batas menambah peluang sekaligus eksposur; uji di mode paper dan pastikan portfolioExposureLimit menyala.`,
      patch: { maxOpenPositions: next },
    });
  }

  // ---------------- TRADER: posisi & sikap AI ----------------
  const trader: string[] = [];
  if (input.positions.length === 0) {
    trader.push("Tidak ada posisi terbuka.");
  }
  for (const p of input.positions) {
    let note = "";
    if (p.profitPercent <= -(input.settings.stopLossPercent * 0.8)) note = " -- mendekati stop-loss";
    else if (p.profitPercent >= input.settings.targetProfitPercent * 0.8) note = " -- mendekati target";
    trader.push(`${upper(p.pair)}: ${p.profitPercent.toFixed(2)}% (nilai Rp${Math.round(p.positionValue).toLocaleString("id-ID")})${note}.`);
  }
  const stance = new Map<string, string>();
  for (const l of [...input.logs].sort((a, b) => b.ts - a.ts)) {
    const m = l.message.match(/^\[AI Consensus ([A-Z0-9_]+)\] signal=([A-Z_]+), agreement=(\d+)%/);
    if (m && !stance.has(m[1])) stance.set(m[1], `${m[2]} (kesepakatan ${m[3]}%)`);
  }
  for (const [pair, s] of Array.from(stance.entries()).slice(0, 6)) {
    trader.push(`Konsensus AI ${pair.replace("_", "/")}: ${s}.`);
  }

  // Kinerja 30 hari (perkiraan): pasangkan BUY -> SELL berikutnya per pair+mode.
  const recent = input.trades.filter((t) => t.ts >= input.nowMs - PERIOD_MS).sort((a, b) => a.ts - b.ts);
  const entry = new Map<string, number>();
  const perPair = new Map<string, number[]>();
  const closedRaw: { pair: string; rawPct: number; sellTs: number }[] = [];
  for (const t of recent) {
    const k = `${t.pair}|${t.mode}`;
    if (t.type === "BUY") entry.set(k, t.price);
    else if (t.type === "SELL" && entry.has(k) && (entry.get(k) ?? 0) > 0) {
      const ret = (t.price / (entry.get(k) as number) - 1) * 100 - ROUND_TRIP_COST_PCT;
      perPair.set(t.pair, [...(perPair.get(t.pair) ?? []), ret]);
      closedRaw.push({ pair: t.pair, rawPct: (t.price / (entry.get(k) as number) - 1) * 100, sellTs: t.ts });
      entry.delete(k);
    }
  }
  const allClosed = Array.from(perPair.values()).flat();
  if (allClosed.length === 0) {
    trader.push("Kinerja 30 hari: belum ada trade yang selesai (BUY lalu SELL).");
  } else {
    const wins = allClosed.filter((x) => x > 0).length;
    const avg = allClosed.reduce((a, b) => a + b, 0) / allClosed.length;
    trader.push(`Kinerja 30 hari (perkiraan, setelah biaya ${ROUND_TRIP_COST_PCT}%): ${allClosed.length} trade selesai, menang ${pct(wins / allClosed.length)}, rata-rata ${avg.toFixed(2)}% per trade.`);
    const rows = Array.from(perPair.entries())
      .map(([p, arr]) => ({ p, n: arr.length, avg: arr.reduce((a, b) => a + b, 0) / arr.length }))
      .sort((a, b) => b.avg - a.avg);
    const best = rows.slice(0, 3).filter((r) => r.avg > 0);
    for (const r of best) trader.push(`Terbaik: ${upper(r.p)} ${r.avg.toFixed(2)}% (${r.n} trade).`);
    for (const r of rows.filter((r) => r.avg < 0 && !best.includes(r)).slice(-2)) trader.push(`Terlemah: ${upper(r.p)} ${r.avg.toFixed(2)}% (${r.n} trade).`);
    if (allClosed.length >= MIN_CLOSED_FOR_EXPANSION && wins / allClosed.length >= WIN_RATE_FOR_EXPANSION && avg > 0) {
      recs.push({
        role: "TRADER",
        key: "expand_watchlist",
        kind: "note",
        title: "Kinerja watchlist membaik -- pertimbangkan perluasan bertahap",
        detail: `${allClosed.length} trade selesai, menang ${pct(wins / allClosed.length)}, rata-rata ${avg.toFixed(2)}% setelah perkiraan biaya. Jika Anda setuju, perluas bertahap (mis. +5 pair per minggu) dengan mematikan flag watchlistOnly, dan pantau durasi siklus (batas cron 30 detik).`,
      });
    }
  }

  for (const line of summarizeExitPaths(input.trades, input.nowMs)) trader.push(line);

  // ---------------- PAIR: pair potensial ----------------
  const pair: string[] = [];
  const topQualified = input.scanner.top
    .filter((t) => input.scanner.qualifiedPairs.includes(t.pair))
    .sort((a, b) => b.opportunityScore - a.opportunityScore)
    .slice(0, 5);
  if (topQualified.length === 0) {
    pair.push("Belum ada pair yang lolos kriteria scanner pada siklus terakhir.");
  }
  for (const t of topQualified) {
    pair.push(`${upper(t.pair)}: skor ${t.opportunityScore.toFixed(0)}, RSI ${t.rsi14.toFixed(0)}, tren ${t.trend}, sinyal ${t.signalRecommendation}.`);
  }
  // Perluasan watchlist bertahap: usulan 1 pair per minggu (ISO-week) menuju target.
  pair.push(`Watchlist: ${input.watchlist.length}/${WATCHLIST_TARGET} pair (${input.watchlist.map(upper).join(", ")}).`);
  if (input.watchlist.length < WATCHLIST_TARGET) {
    const inList = new Set(input.watchlist.map((p) => p.toLowerCase()));
    // Keputusan pemilik 6 Nov: usulan penambahan HANYA untuk pair BULLISH.
    const outsideQualified = input.scanner.top.filter(
      (t) => !inList.has(t.pair.toLowerCase()) && input.scanner.qualifiedPairs.includes(t.pair)
    );
    const next = outsideQualified
      .filter((t) => t.trend === "BULLISH")
      .sort((a, b) => b.opportunityScore - a.opportunityScore)[0];
    if (!next && outsideQualified.length > 0) {
      pair.push(`Ada ${outsideQualified.length} kandidat lolos scanner di luar watchlist, tetapi tidak ada yang tren BULLISH; usulan penambahan ditahan.`);
    }
    if (next) {
      const week = isoWeekKey(input.nowMs);
      recs.push({
        role: "PAIR",
        key: `watchlist_add_${week}`,
        kind: "watchlist_add",
        title: `Tambah ${upper(next.pair)} ke watchlist (${input.watchlist.length + 1}/${WATCHLIST_TARGET})`,
        detail: `Kandidat BULLISH terbaik minggu ini di luar watchlist: skor ${next.opportunityScore.toFixed(0)}, RSI ${next.rsi14.toFixed(0)}, tren ${next.trend}. Satu pair per minggu menjaga durasi siklus dan risiko tetap terkendali; setujui hanya bila kinerja watchlist saat ini memuaskan.`,
        patch: { watchlistAdd: next.pair.toLowerCase() },
      });
    } else {
      pair.push("Belum ada kandidat baru di luar watchlist yang lolos scanner minggu ini.");
    }
  }

  // ---------------- CFO: keuangan & risiko ----------------
  const cfo: string[] = [];
  const exposure = input.positions.reduce((a, p) => a + (p.positionValue || 0), 0);
  cfo.push(`Eksposur posisi terbuka: Rp${Math.round(exposure).toLocaleString("id-ID")} (${input.positions.length} posisi).`);
  let cfoRec: RecommendationDraft | null = null;
  if (input.finance) {
    const f = input.finance;
    cfo.push(`PnL kumulatif canary (setelah perkiraan fee): Rp${Math.round(f.totalPnlIdr).toLocaleString("id-ID")}.`);
    if (f.maxLossIdr > 0) {
      const used = f.totalPnlIdr < 0 ? -f.totalPnlIdr / f.maxLossIdr : 0;
      cfo.push(`Pemakaian batas rugi: ${pct(used)} dari Rp${Math.round(f.maxLossIdr).toLocaleString("id-ID")}. Status canary: ${f.canaryStatus}.`);
      if (used >= CFO_LOSS_WARN_FRACTION) {
        cfoRec = {
          role: "CFO",
          key: "loss_limit_near",
          kind: "note",
          title: `Rugi kumulatif ${pct(used)} dari batas canary`,
          detail: `PnL Rp${Math.round(f.totalPnlIdr).toLocaleString("id-ID")} vs batas Rp${Math.round(f.maxLossIdr).toLocaleString("id-ID")}. Di batas 100% BUY otomatis diblokir (SELL tetap jalan). Pertimbangkan menahan penambahan risiko dan mengevaluasi pair yang rugi. Keputusan ada pada Anda.`,
        };
      }
    } else {
      cfo.push("Batas rugi kumulatif tidak diatur (BOT_CANARY_MAX_DAILY_LOSS_IDR=0).");
    }
  } else {
    cfo.push("Data PnL canary belum tersedia.");
  }
  const sl = ENGINE_SL_CAP_PERCENT;
  const overshootSince = input.cfoOvershootSinceMs ?? EXIT_WATCHER_START_MS;
  const overshoots = closedRaw.filter((c) => c.sellTs >= overshootSince && c.rawPct < -(sl + CFO_SL_OVERSHOOT_PP));
  if (overshoots.length > 0) {
    const worst = overshoots.reduce((m, c) => (c.rawPct < m.rawPct ? c : m));
    cfo.push(`SL overshoot (sejak pengamat exit aktif): ${overshoots.length} trade rugi melewati SL ${sl}% lebih dari ${CFO_SL_OVERSHOOT_PP} poin; terburuk ${upper(worst.pair)} ${worst.rawPct.toFixed(2)}%.`);
    if (!cfoRec) {
      cfoRec = {
        role: "CFO",
        key: "sl_overshoot",
        kind: "note",
        title: `SL meleset: ${upper(worst.pair)} ${worst.rawPct.toFixed(2)}% (batas ${sl}%)`,
        detail: `${overshoots.length} trade selesai rugi lebih dalam dari SL. Pengamat exit memeriksa tiap ~2 menit, jadi penyebab paling mungkin lonjakan harga atau selip market order, bukan bug SL -- bersifat dugaan. Kerugian nyata lebih besar dari yang direncanakan; pertimbangkan ukuran posisi lebih kecil pada pair yang volatil.`,
      };
    }
  }
  if (cfoRec) recs.push(cfoRec);

  // ---------------- CTO: infrastruktur ----------------
  const cto: string[] = [];
  let ctoRec: RecommendationDraft | null = null;
  const infra = input.infra;
  if (infra) {
    if (infra.heartbeatAgeMs === null) {
      cto.push("Heartbeat scan belum pernah tercatat.");
    } else {
      const ageMin = Math.round(infra.heartbeatAgeMs / 60000);
      const deadMin = ASSUMED_SCAN_INTERVAL_MIN * CTO_HEARTBEAT_DEAD_MULTIPLIER;
      const dead = infra.heartbeatAgeMs > deadMin * 60000;
      cto.push(`Scan terakhir ${ageMin} menit lalu (cron diasumsikan tiap ${ASSUMED_SCAN_INTERVAL_MIN} menit)${dead ? " -- CRON MATI?" : ""}.`);
      if (dead) {
        ctoRec = {
          role: "CTO",
          key: "cron_dead",
          kind: "note",
          title: `Cron scan tampak mati (${ageMin} menit tanpa siklus)`,
          detail: "Tanpa scan, SL/TP tidak dijalankan. Buka cron-job.org: pastikan job scan & reconcile Enabled dan tidak Failed, lalu cek Vercel runtime logs.",
        };
      }
    }
    if (infra.lastScanDurationMs !== null) cto.push(`Durasi scan terakhir ${(infra.lastScanDurationMs / 1000).toFixed(1)} dtk (batas fungsi 30 dtk).`);
    if (infra.lastScanReads !== null) {
      const perDay = infra.lastScanReads * Math.round((24 * 60) / ASSUMED_SCAN_INTERVAL_MIN);
      const frac = perDay / FIRESTORE_DAILY_READ_LIMIT;
      cto.push(`Baca Firestore: ${infra.lastScanReads}/siklus -> perkiraan ${perDay.toLocaleString("id-ID")}/hari dari scan saja (${pct(frac)} dari ${FIRESTORE_DAILY_READ_LIMIT.toLocaleString("id-ID")}; belum termasuk dashboard).`);
      if (frac >= CTO_READ_WARN_FRACTION && !ctoRec) {
        ctoRec = {
          role: "CTO",
          key: "reads_high",
          kind: "note",
          title: `Proyeksi baca Firestore ${pct(frac)} dari kuota harian`,
          detail: `Scan saja diperkirakan ${perDay.toLocaleString("id-ID")} baca/hari. Dashboard menambah di atasnya. Pertimbangkan memperlebar interval cron scan atau mengurangi pair; periksa angka pasti di Firebase Console > Usage.`,
        };
      }
    } else {
      cto.push("Jumlah baca per siklus belum tercatat (jalankan scan lagi setelah deploy).");
    }
  } else {
    cto.push("Data infrastruktur belum tersedia.");
  }
  if (input.finance && input.finance.totalOrders > 0) {
    const f = input.finance;
    cto.push(`Order canary: ${f.totalOrders} total, ${f.failedOrders} gagal; latensi rata-rata ${Math.round(f.avgLatencyMs)} ms, maks ${Math.round(f.maxLatencyMs)} ms.`);
  }
  if (ctoRec) recs.push(ctoRec);

  const office = analyzeOffice(input);
  recs.push(...office.recommendations);

  const sections: SectionReport[] = [
    { role: "HRD", title: "HRD -- kinerja tim AI", lines: hrd },
    { role: "MANAJER", title: "Manajer -- kesehatan operasional", lines: mgr },
    { role: "TRADER", title: "Trader -- posisi & sikap pasar", lines: trader },
    { role: "PAIR", title: "Analis Pair -- peluang", lines: pair },
    { role: "CFO", title: "CFO -- keuangan & risiko", lines: cfo },
    { role: "CTO", title: "CTO -- infrastruktur", lines: cto },
    ...office.sections,
  ];

  return {
    sections,
    recommendations: recs,
    stats: {
      errors24h: errors,
      warnings24h: warnings,
      trades24h: trades24.length,
      blockedByPositionLimit24h: blocked,
      lastLogAgeMinutes,
      openPositions: input.positions.length,
    },
  };
}
