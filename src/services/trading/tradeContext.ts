/**
==========================================================
AURA Trade OS
Konteks trade untuk fase belajar (MURNI, tidak mengubah perilaku)
==========================================================
Mencatat KONDISI saat entry (ATR%, RSI, SL%, TP%) dan ALASAN + hasil saat
exit (STOP_LOSS / TAKE_PROFIT / SIGNAL, PnL% kotor, lama ditahan) agar pola
SL bisa dianalisis dengan data, bukan perkiraan. Tidak pernah melempar error.
==========================================================
*/

export interface EntryContext {
  atrPercent: number;
  slPercent: number;
  tpPercent: number;
  rsi: number;
  /** ADX saat entry (kekuatan tren); undefined bila tidak tersedia. */
  adx?: number;
  /** Nama strategi yang memicu BUY (mis. AURA_TREND, MOMENTUM). */
  strategy?: string;
  enteredAtMs: number;
}

export type ExitReason = "STOP_LOSS" | "TAKE_PROFIT" | "SIGNAL";

const num = (v: unknown): number | undefined => {
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};
const r2 = (n: number) => Number(n.toFixed(2));

export function buildEntryContext(i: {
  entryPrice: number;
  atr: number;
  rsi: number;
  slPercent: number;
  tpPercent: number;
  adx?: number;
  strategy?: string;
  nowMs: number;
}): EntryContext {
  const atrPct = i.entryPrice > 0 && Number.isFinite(i.atr) ? (i.atr / i.entryPrice) * 100 : 0;
  const ctx: EntryContext = {
    atrPercent: r2(atrPct),
    slPercent: r2(num(i.slPercent) ?? 0),
    tpPercent: r2(num(i.tpPercent) ?? 0),
    rsi: r2(num(i.rsi) ?? 0),
    enteredAtMs: i.nowMs,
  };
  // Field opsional hanya ditulis bila ada (Firestore menolak undefined).
  const adx = num(i.adx);
  if (adx !== undefined && i.adx !== null) ctx.adx = r2(adx);
  if (typeof i.strategy === "string" && i.strategy) ctx.strategy = i.strategy;
  return ctx;
}

/** Konteks yang disimpan di dokumen trade SELL (field `ctx`). Nilai datar (aman untuk Firestore). */
export function buildExitContext(i: {
  exitReason: ExitReason;
  entryPrice: number;
  exitPrice: number;
  entryContext?: Partial<EntryContext> | null;
  nowMs: number;
}): Record<string, number | string> {
  const out: Record<string, number | string> = { exitReason: i.exitReason };
  if (i.entryPrice > 0 && i.exitPrice > 0) out.pnlPercent = r2((i.exitPrice / i.entryPrice - 1) * 100);
  const e = i.entryContext;
  if (e) {
    for (const k of ["atrPercent", "slPercent", "tpPercent", "rsi", "adx"] as const) {
      const v = num(e[k]);
      if (v !== undefined) out[`entry_${k}`] = v;
    }
    if (typeof e.strategy === "string" && e.strategy) out.entry_strategy = e.strategy;
    const at = num(e.enteredAtMs);
    if (at && at > 0 && i.nowMs >= at) out.heldMinutes = Math.round((i.nowMs - at) / 60000);
  }
  return out;
}
