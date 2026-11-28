/**
==========================================================
AURA Trade OS
Gerbang EMA bullish wajib (hanya strategi AURA_TREND)
==========================================================
Di AURA_TREND syarat "EMA cepat > EMA lambat" hanya berbobot 0,25 dari skor lolos 0,75,
jadi BUY tetap bisa terjadi saat EMA belum bullish. Simulasi 28 Nov 2026 (10 pair Binance,
4 jam, Jan 2025-Nov 2026, fee 0,63%): mewajibkan EMA bullish lebih baik dari AURA_TREND
biasa di 30 dari 40 pair-jendela dan di jendela terbaru rata-rata -1,9% vs -17,6%.
Belum terbukti mengalahkan entry acak -> default MATI, aktif lewat env
BOT_REQUIRE_EMA_BULLISH=true. Hanya memblokir BUY, tidak pernah SELL.
==========================================================
*/

export function resolveRequireEmaBullish(raw: string | undefined): boolean {
  if (raw === undefined) return false;
  const v = raw.trim().toLowerCase();
  return v === "true" || v === "1" || v === "yes" || v === "on";
}

export interface EmaGateCheck {
  ok: boolean;
  emaFast?: number;
  emaSlow?: number;
}

/**
 * ok=true bila gerbang mati, strategi bukan AURA_TREND, data EMA tidak tersedia
 * (tidak menebak), atau EMA cepat > EMA lambat.
 */
export function checkEmaBullishGate(
  enabled: boolean,
  strategy: string,
  features: { emaFast?: number; emaSlow?: number }
): EmaGateCheck {
  const { emaFast, emaSlow } = features;
  if (!enabled || strategy !== "AURA_TREND") return { ok: true, emaFast, emaSlow };
  if (
    typeof emaFast !== "number" || typeof emaSlow !== "number" ||
    !Number.isFinite(emaFast) || !Number.isFinite(emaSlow)
  ) {
    return { ok: true, emaFast, emaSlow };
  }
  return { ok: emaFast > emaSlow, emaFast, emaSlow };
}
