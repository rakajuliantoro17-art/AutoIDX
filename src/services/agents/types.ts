/**
==========================================================
AURA Trade OS
Ops Agent -- tipe
==========================================================
Agen operasional hanya MENGAMATI dan MENGUSULKAN. Tidak pernah
mengubah setting, mode, atau order sendiri; semua usulan berstatus
"pending" sampai pemilik (BOT_OWNER_UID) menyetujui.
==========================================================
*/

export type AgentRole =
  | "HRD"
  | "MANAJER"
  | "TRADER"
  | "PAIR"
  | "CFO"
  | "CTO"
  // Kantor AI (peran tambahan; lihat office.ts)
  | "RISIKO"
  | "AUDITOR"
  | "BIAYA"
  | "PENELITI";

export type RecommendationKind = "setting" | "priority_pairs" | "watchlist_add" | "note";

/** Target jumlah pair watchlist (rencana pemilik: +1 pair per periode hingga 25, target Juli 2027). */
export const WATCHLIST_TARGET = 25;

export type RecommendationStatus = "pending" | "approved" | "rejected";

/** Setting yang boleh diusulkan agen (whitelist). */
export const AGENT_SETTABLE_KEYS = [
  "maxOpenPositions",
  "stopLossPercent",
  "targetProfitPercent",
] as const;
export type AgentSettableKey = (typeof AGENT_SETTABLE_KEYS)[number];

export interface RecommendationDraft {
  role: AgentRole;
  /** Kunci unik per aturan (untuk id deterministik per hari). */
  key: string;
  kind: RecommendationKind;
  title: string;
  detail: string;
  patch?: Partial<Record<AgentSettableKey, number>> & { priorityPairs?: string[]; watchlistAdd?: string };
}

export interface Recommendation extends RecommendationDraft {
  id: string;
  status: RecommendationStatus;
  createdAtMs: number;
  decidedBy?: string;
  decidedAtMs?: number;
}

export interface SectionReport {
  role: AgentRole;
  title: string;
  lines: string[];
}

export interface OpsInput {
  nowMs: number;
  logs: { type: string; message: string; ts: number }[];
  trades: {
    pair: string;
    type: string;
    mode: string;
    price: number;
    totalIdr: number;
    ts: number;
    /** Konteks exit (hanya SELL): alasan, PnL% kotor, lama ditahan, strategi/ADX saat entry. */
    ctx?: { exitReason?: string; pnlPercent?: number; heldMinutes?: number; entryStrategy?: string; entryAdx?: number };
    /** Snapshot spread saat order (bila tercatat). */
    spread?: { spreadPercent: number; fillVsMidPercent?: number; side?: string };
  }[];
  positions: {
    pair: string;
    profitPercent: number;
    entryPrice: number;
    currentPrice: number;
    positionValue: number;
  }[];
  settings: {
    maxOpenPositions: number;
    stopLossPercent: number;
    targetProfitPercent: number;
  };
  scanner: {
    qualifiedPairs: string[];
    top: {
      pair: string;
      opportunityScore: number;
      rsi14: number;
      trend: string;
      volIdr: number;
      signalRecommendation: string;
    }[];
  };
  priorityPairs: string[];
  /** Watchlist efektif saat ini. */
  watchlist: string[];
  aiScores: Record<
    string,
    { scored: number; accuracy: number; majorityBaselineAccuracy: number; verdict: string }
  >;
  /** Data keuangan canary (CFO). Opsional: tanpa ini bagian CFO menampilkan "data belum tersedia". */
  finance?: {
    totalPnlIdr: number;
    /** Batas rugi kumulatif (Rp). 0 = tidak dipakai. */
    maxLossIdr: number;
    canaryStatus: string;
    totalOrders: number;
    failedOrders: number;
    avgLatencyMs: number;
    maxLatencyMs: number;
  };
  /** Hanya SELL dengan ts >= nilai ini yang dihitung sebagai SL overshoot (default: awal pengamat exit). */
  cfoOvershootSinceMs?: number;
  /** Data infrastruktur (CTO). Opsional. */
  infra?: {
    /** Umur heartbeat scan (ms); null bila belum pernah ada. */
    heartbeatAgeMs: number | null;
    lastScanDurationMs: number | null;
    /** Total baca Firestore pada siklus scan terakhir; null bila belum tercatat. */
    lastScanReads: number | null;
  };
  /** Data Kantor AI (Risiko, Auditor, Biaya, Peneliti). Opsional. */
  office?: OfficeInput;
}

export interface OfficeInput {
  botMode: string;
  emergencyStop: boolean;
  /** Batas Max Open dari env/RISK_CONFIG; null bila tidak diketahui. */
  envMaxOpen: number | null;
  maxTradeAmountIdr: number | null;
  paper: {
    stats: { since: number; sells: number; wins: number; sumNetPercent: number; sumNetIdr: number } | null;
    availableBalance: number;
    equityIdr: number;
    openPositions: { pair: string; entryTime: number; entryValue: number }[];
  } | null;
  /** Spread per order dari koleksi trades (tanpa pembacaan tambahan). */
  spreads: { pair: string; spreadPercent: number; fillVsMidPercent?: number; side?: string }[];
}

export interface OpsAnalysis {
  sections: SectionReport[];
  recommendations: RecommendationDraft[];
  stats: {
    errors24h: number;
    warnings24h: number;
    trades24h: number;
    blockedByPositionLimit24h: number;
    lastLogAgeMinutes: number | null;
    openPositions: number;
  };
}
