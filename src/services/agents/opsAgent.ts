/**
==========================================================
AURA Trade OS
Ops Agent (server-only) -- pengumpul data, laporan, usulan
==========================================================
Dijalankan terjadwal (cron harian) di balik flag `opsAgent`.
Menulis HANYA ke koleksi:
- agent_reports/{YYYY-MM-DD} dan agent_reports/latest
- agent_recommendations/{id} (status awal "pending")
TIDAK mengubah setting, mode, order, atau kode. Narasi LLM bersifat
opsional (provider pertama yang punya API key); gagal -> ringkasan
deterministik tetap tersimpan.
==========================================================
*/

import { adminDb } from "@/services/firebase/admin";
import { getBotSettings } from "@/services/firebase/settingsService";
import { getBotControl } from "@/services/firebase/botControl";
import { getBotState, getOpenPositionPairs } from "@/services/firebase/botState";
import { getShadowSummaries } from "@/services/ml/shadow/shadowStore";
import openAIProvider from "@/services/intelligence/ai/providers/openai";
import geminiProvider from "@/services/intelligence/ai/providers/gemini";
import claudeProvider from "@/services/intelligence/ai/providers/claude";
import { TRADING_CONFIG } from "@/config/trading";
import { getCanarySnapshot } from "@/services/liveTrading/monitoring/canaryStore";
import { resolveMaxLossIdr } from "@/services/liveTrading/monitoring/canaryMetrics";
import { analyzeOps } from "./analysis";
import { buildBriefing } from "./briefing";
import { applyDecisionMemory, memorySummaryLine, type RecHistory } from "./memory";
import type { OpsAnalysis, OpsInput, Recommendation } from "./types";

export const REPORTS = "agent_reports";
export const RECOMMENDATIONS = "agent_recommendations";
const NARRATIVE_TIMEOUT_MS = 12_000;

function toMs(v: unknown): number {
  if (v && typeof v === "object" && "toMillis" in v && typeof (v as { toMillis: unknown }).toMillis === "function") {
    return (v as { toMillis: () => number }).toMillis();
  }
  return typeof v === "number" ? v : 0;
}

function dateKey(ms: number): string {
  // Tanggal WIB (UTC+7)
  return new Date(ms + 7 * 3600_000).toISOString().slice(0, 10);
}

function summarizeCtx(raw: unknown): OpsInput["trades"][number]["ctx"] {
  if (!raw || typeof raw !== "object") return undefined;
  const c = raw as Record<string, unknown>;
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  return {
    exitReason: typeof c.exitReason === "string" ? c.exitReason : undefined,
    pnlPercent: n(c.pnlPercent),
    heldMinutes: n(c.heldMinutes),
    entryStrategy: typeof c.entry_strategy === "string" ? c.entry_strategy : undefined,
    entryAdx: n(c.entry_adx),
  };
}

function summarizeSpread(raw: unknown): OpsInput["trades"][number]["spread"] {
  if (!raw || typeof raw !== "object") return undefined;
  const s = raw as Record<string, unknown>;
  if (typeof s.spreadPercent !== "number" || !Number.isFinite(s.spreadPercent)) return undefined;
  return {
    spreadPercent: s.spreadPercent,
    fillVsMidPercent: typeof s.fillVsMidPercent === "number" && Number.isFinite(s.fillVsMidPercent) ? s.fillVsMidPercent : undefined,
    side: typeof s.side === "string" ? s.side : undefined,
  };
}

function buildOfficeInput(
  control: { mode: string; emergencyStop?: boolean },
  trades: OpsInput["trades"],
  portfolioSnap: { exists: boolean; data: () => unknown } | null,
  posSnap: { docs: { data: () => unknown }[] } | null
): NonNullable<OpsInput["office"]> {
  const pf = portfolioSnap && portfolioSnap.exists ? (portfolioSnap.data() as Record<string, unknown>) : null;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const st = pf && pf.stats && typeof pf.stats === "object" ? (pf.stats as Record<string, unknown>) : null;
  const envMax = Number(process.env.BOT_MAX_OPEN_POSITION);
  const maxAmt = Number(process.env.BOT_MAX_TRADE_AMOUNT);
  return {
    botMode: String(control.mode),
    emergencyStop: !!control.emergencyStop,
    envMaxOpen: Number.isFinite(envMax) && process.env.BOT_MAX_OPEN_POSITION ? envMax : null,
    maxTradeAmountIdr: Number.isFinite(maxAmt) && process.env.BOT_MAX_TRADE_AMOUNT ? maxAmt : null,
    paper: pf
      ? {
          stats: st
            ? {
                since: num(st.since),
                sells: num(st.sells),
                wins: num(st.wins),
                sumNetPercent: num(st.sumNetPercent),
                sumNetIdr: num(st.sumNetIdr),
              }
            : null,
          availableBalance: num(pf.availableBalance),
          equityIdr: num(pf.equityIdr),
          openPositions: (posSnap?.docs ?? []).map((d) => {
            const p = d.data() as Record<string, unknown>;
            return { pair: String(p.pair ?? ""), entryTime: num(p.entryTime), entryValue: num(p.entryValue) };
          }),
        }
      : null,
    spreads: trades
      .filter((t) => t.spread)
      .map((t) => ({
        pair: t.pair,
        spreadPercent: t.spread!.spreadPercent,
        fillVsMidPercent: t.spread!.fillVsMidPercent,
        side: t.spread!.side,
      })),
  };
}

export async function collectOpsInput(nowMs = Date.now()): Promise<OpsInput> {
  const [logSnap, tradeSnap, settings, control, openPairs, shadow, scannerSnap, canary, hbSnap, paperPortfolioSnap, paperPosSnap] = await Promise.all([
    adminDb.collection("activity_logs").orderBy("timestamp", "desc").limit(500).get(),
    adminDb.collection("trades").orderBy("timestamp", "desc").limit(400).get(),
    getBotSettings(),
    getBotControl(),
    getOpenPositionPairs(),
    getShadowSummaries().catch(() => ({ ml: null, bySource: {}, updatedAtMs: null })),
    adminDb.collection("scannerResults").doc("latest").get(),
    getCanarySnapshot().catch(() => null),
    adminDb.collection("system_status").doc("cronHeartbeat").get().catch(() => null),
    // Kantor AI: 2 pembacaan tambahan per hari (portfolio + posisi Paper terbuka).
    adminDb.doc("paper_portfolio/default").get().catch(() => null),
    adminDb.collection("paper_positions").where("inPosition", "==", true).get().catch(() => null),
  ]);
  const hb = hbSnap && hbSnap.exists ? (hbSnap.data() as Record<string, unknown>) : null;
  const hbReads = hb && hb.lastReadCounts && typeof hb.lastReadCounts === "object"
    ? Object.values(hb.lastReadCounts as Record<string, unknown>).reduce<number>((a, v) => a + (Number(v) || 0), 0)
    : null;

  const positions = [];
  for (const pair of openPairs.slice(0, 20)) {
    const s = await getBotState(pair);
    // Field profitPercent/positionValue di bot_state tidak pernah diperbarui
    // (selalu 0), jadi dihitung dari data yang memang diperbarui tiap siklus:
    // entryPrice, currentPrice, coinAmount.
    const entryPrice = Number(s.entryPrice) || 0;
    const currentPrice = Number(s.currentPrice) || 0;
    const coinAmount = Number(s.coinAmount) || 0;
    positions.push({
      pair,
      profitPercent:
        entryPrice > 0 && currentPrice > 0
          ? ((currentPrice - entryPrice) / entryPrice) * 100
          : Number(s.profitPercent) || 0,
      entryPrice,
      currentPrice,
      positionValue:
        coinAmount > 0 && currentPrice > 0
          ? coinAmount * currentPrice
          : Number(s.positionValue) || 0,
    });
  }

  const sc = scannerSnap.exists ? scannerSnap.data() ?? {} : {};
  const aiScores = { ...shadow.bySource };
  if (shadow.ml && !aiScores.ml) aiScores.ml = shadow.ml;

  const trades: OpsInput["trades"] = tradeSnap.docs.map((d) => {
    const x = d.data();
    return {
      pair: String(x.pair ?? ""),
      type: String(x.type ?? ""),
      mode: String(x.mode ?? ""),
      price: Number(x.price) || 0,
      totalIdr: Number(x.totalIdr) || 0,
      ts: toMs(x.timestamp),
      ctx: summarizeCtx(x.ctx),
      spread: summarizeSpread(x.spread),
    };
  });

  return {
    nowMs,
    logs: logSnap.docs.map((d) => {
      const x = d.data();
      return { type: String(x.type ?? ""), message: String(x.message ?? ""), ts: toMs(x.timestamp) };
    }),
    trades,
    office: buildOfficeInput(control, trades, paperPortfolioSnap, paperPosSnap),
    positions,
    settings: {
      maxOpenPositions: settings.maxOpenPositions,
      stopLossPercent: settings.stopLossPercent,
      targetProfitPercent: settings.targetProfitPercent,
    },
    scanner: {
      qualifiedPairs: Array.isArray(sc.qualifiedPairs) ? sc.qualifiedPairs : [],
      top: Array.isArray(sc.topOpportunities) ? sc.topOpportunities : [],
    },
    priorityPairs: control.priorityPairs ?? [],
    watchlist:
      control.watchlist && control.watchlist.length > 0
        ? control.watchlist.map((p) => p.trim().toLowerCase())
        : TRADING_CONFIG.pairs,
    aiScores,
    finance: canary
      ? {
          totalPnlIdr: canary.totalPnl,
          maxLossIdr: resolveMaxLossIdr(process.env.BOT_CANARY_MAX_DAILY_LOSS_IDR),
          canaryStatus: canary.status,
          totalOrders: canary.totalOrders,
          failedOrders: canary.failedOrders,
          avgLatencyMs: canary.averageLatencyMs,
          maxLatencyMs: canary.maxLatencyMs,
        }
      : undefined,
    infra: {
      heartbeatAgeMs: hb && typeof hb.lastRunAt === "number" ? nowMs - hb.lastRunAt : null,
      lastScanDurationMs: hb && typeof hb.lastDurationMs === "number" ? hb.lastDurationMs : null,
      lastScanReads: hbReads,
    },
  };
}

function digest(a: OpsAnalysis): string {
  return a.sections.map((s) => `${s.title}\n${s.lines.map((l) => `- ${l}`).join("\n")}`).join("\n\n");
}

async function narrate(a: OpsAnalysis): Promise<{ text: string; provider: string } | null> {
  const candidates: { name: string; key: string | undefined; query: (p: string) => Promise<{ success: boolean; content: string | null }> }[] = [
    { name: "claude", key: process.env.CLAUDE_API_KEY ?? process.env.ANTHROPIC_API_KEY, query: (p) => claudeProvider.query(p) },
    { name: "gemini", key: process.env.GEMINI_API_KEY, query: (p) => geminiProvider.query(p) },
    { name: "openai", key: process.env.OPENAI_API_KEY, query: (p) => openAIProvider.query(p) },
  ];
  const c = candidates.find((x) => !!x.key);
  if (!c) return null;

  const prompt =
    "Anda manajer operasional bot trading kripto (paper/live) untuk pemiliknya. Berdasarkan data berikut, tulis ringkasan " +
    "eksekutif dalam bahasa Indonesia, maksimal 6 kalimat, tanpa markdown: kondisi umum, risiko utama, dan satu hal yang " +
    "perlu diperhatikan hari ini. Jangan memerintahkan membeli/menjual dan jangan menyarankan mengubah kode. Hanya gunakan data di bawah.\n\n" +
    digest(a);

  try {
    const res = await Promise.race([
      c.query(prompt),
      new Promise<null>((r) => setTimeout(() => r(null), NARRATIVE_TIMEOUT_MS)),
    ]);
    if (res && res.success && res.content) return { text: res.content.trim().slice(0, 1500), provider: c.name };
  } catch (error) {
    console.error("[OPS AGENT narrative]", error);
  }
  return null;
}

export interface OpsRunResult {
  dateKey: string;
  newRecommendations: number;
  narrativeProvider: string | null;
  stats: OpsAnalysis["stats"];
}

export async function runOpsAgent(nowMs = Date.now()): Promise<OpsRunResult> {
  const input = await collectOpsInput(nowMs);
  const analysis = analyzeOps(input);

  // Memori keputusan: 80 dokumen usulan terbaru (80 baca/hari). Gagal baca -> tanpa memori.
  let history: RecHistory[] = [];
  try {
    const snap = await adminDb.collection(RECOMMENDATIONS).orderBy("createdAtMs", "desc").limit(80).get();
    history = snap.docs.map((d) => {
      const x = d.data();
      return {
        role: String(x.role ?? ""),
        key: String(x.key ?? ""),
        status: x.status === "approved" || x.status === "rejected" ? x.status : "pending",
        createdAtMs: Number(x.createdAtMs) || 0,
        decidedAtMs: typeof x.decidedAtMs === "number" ? x.decidedAtMs : undefined,
      } as RecHistory;
    });
  } catch (error) {
    console.error("[OPS AGENT memory]", error);
  }
  const detected = analysis.recommendations;
  const memory = applyDecisionMemory(detected, history, nowMs);
  analysis.recommendations = memory.keep;
  const memLine = memorySummaryLine(memory.suppressed);
  // Rantai kerja: Manajer meringkas lintas peran (ditaruh di baris paling atas laporan Manajer).
  const brief = buildBriefing(detected, memory.keep, input.finance?.canaryStatus);
  const mgr = analysis.sections.find((sec) => sec.role === "MANAJER");
  if (mgr) mgr.lines = [...brief.lines, ...mgr.lines, ...(memLine ? [memLine] : [])];

  const narrative = await narrate(analysis);
  const key = dateKey(nowMs);

  const report = {
    dateKey: key,
    createdAtMs: nowMs,
    sections: analysis.sections,
    stats: analysis.stats,
    narrative: narrative?.text ?? null,
    narrativeProvider: narrative?.provider ?? null,
  };
  await adminDb.collection(REPORTS).doc(key).set(report);
  await adminDb.collection(REPORTS).doc("latest").set(report);

  let created = 0;
  for (const draft of analysis.recommendations) {
    const id = `${key}_${draft.role}_${draft.key}`.replace(/[^A-Za-z0-9_-]/g, "");
    const rec: Recommendation = { ...draft, id, status: "pending", createdAtMs: nowMs };
    // Buang field undefined (Firestore menolaknya).
    const clean = JSON.parse(JSON.stringify(rec));
    try {
      await adminDb.collection(RECOMMENDATIONS).doc(id).create(clean); // gagal bila sudah ada -> status lama tetap
      created++;
    } catch {
      /* sudah ada untuk hari ini */
    }
  }

  return { dateKey: key, newRecommendations: created, narrativeProvider: narrative?.provider ?? null, stats: analysis.stats };
}

export async function getLatestAgentView(): Promise<{
  report: unknown | null;
  recommendations: Recommendation[];
}> {
  const [rep, recs] = await Promise.all([
    adminDb.collection(REPORTS).doc("latest").get(),
    adminDb.collection(RECOMMENDATIONS).orderBy("createdAtMs", "desc").limit(30).get(),
  ]);
  return {
    report: rep.exists ? rep.data() : null,
    recommendations: recs.docs.map((d) => d.data() as Recommendation),
  };
}
