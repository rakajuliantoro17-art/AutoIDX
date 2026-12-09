/**
 * Biaya simulasi Paper Trading (murni, tanpa I/O).
 *
 * Sebelumnya Paper TIDAK memotong fee/slippage sehingga P&L tampak lebih baik dari
 * kenyataan. Fee resmi Indodax (halaman Biaya Trading, IDR Market PRO, dikirim pemilik 7 Des 2026), taker:
 *   beli  0,2111% (service 0,2% + biaya bursa 0,0111%, pajak 0%)
 *   jual  0,4211% (service 0,2% + pajak 0,21% + biaya bursa 0,0111%)
 * Maker: beli 0,1111%, jual 0,3211%. Transaksi nyata DOGE cocok (beli Rp20 ~0,20%, jual Rp154 ~0,418%).
 * Pulang-pergi taker ~0,632%. Bisa diubah lewat env PAPER_BUY_FEE_PERCENT / PAPER_SELL_FEE_PERCENT /
 * PAPER_SLIPPAGE_PERCENT (persen per sisi). Slippage 0,1% per sisi adalah ASUMSI, bukan pengukuran.
 */

export const DEFAULT_PAPER_BUY_FEE_PERCENT = 0.2111;
export const DEFAULT_PAPER_SELL_FEE_PERCENT = 0.4211;
export const DEFAULT_PAPER_SLIPPAGE_PERCENT = 0.1;
/** Jumlah SELL minimum sebelum hasil Paper dianggap cukup untuk menilai strategi. */
export const PAPER_MIN_SELLS_FOR_VERDICT = 20;

function percentFromEnv(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 && n <= 5 ? n : fallback;
}

export function paperBuyFeeRate(env: NodeJS.ProcessEnv = process.env): number {
  return percentFromEnv(env.PAPER_BUY_FEE_PERCENT, DEFAULT_PAPER_BUY_FEE_PERCENT) / 100;
}

export function paperSellFeeRate(env: NodeJS.ProcessEnv = process.env): number {
  return percentFromEnv(env.PAPER_SELL_FEE_PERCENT, DEFAULT_PAPER_SELL_FEE_PERCENT) / 100;
}

export function paperSlippageRate(env: NodeJS.ProcessEnv = process.env): number {
  return percentFromEnv(env.PAPER_SLIPPAGE_PERCENT, DEFAULT_PAPER_SLIPPAGE_PERCENT) / 100;
}

/** Harga isi simulasi: BUY lebih mahal, SELL lebih murah dari harga pasar. */
export function paperFillPrice(side: "BUY" | "SELL", marketPrice: number, slippageRate: number): number {
  return side === "BUY" ? marketPrice * (1 + slippageRate) : marketPrice * (1 - slippageRate);
}

export interface PaperRoundTrip {
  grossPnlIdr: number;
  feeIdr: number;
  netPnlIdr: number;
  /** Net terhadap nilai beli (entryPrice x amount), dalam persen. */
  netPercent: number;
}

export function computePaperRoundTrip(
  entryPrice: number,
  exitPrice: number,
  amount: number,
  buyFeeRate: number,
  sellFeeRate: number
): PaperRoundTrip {
  const entryValue = entryPrice * amount;
  const grossPnlIdr = (exitPrice - entryPrice) * amount;
  const feeIdr = entryPrice * amount * buyFeeRate + exitPrice * amount * sellFeeRate;
  const netPnlIdr = grossPnlIdr - feeIdr;
  return {
    grossPnlIdr,
    feeIdr,
    netPnlIdr,
    netPercent: entryValue > 0 ? (netPnlIdr / entryValue) * 100 : 0,
  };
}

export interface PaperStats {
  /** Epoch ms awal periode uji (saat reset). */
  since: number;
  sells: number;
  wins: number;
  sumNetPercent: number;
  sumNetIdr: number;
}

export function emptyPaperStats(now: number): PaperStats {
  return { since: now, sells: 0, wins: 0, sumNetPercent: 0, sumNetIdr: 0 };
}

export function updatePaperStats(
  prev: PaperStats | undefined,
  netPnlIdr: number,
  netPercent: number,
  now: number
): PaperStats {
  const p = prev ?? emptyPaperStats(now);
  return {
    since: p.since,
    sells: p.sells + 1,
    wins: p.wins + (netPnlIdr > 0 ? 1 : 0),
    sumNetPercent: p.sumNetPercent + netPercent,
    sumNetIdr: p.sumNetIdr + netPnlIdr,
  };
}

export interface PaperVerdict {
  sells: number;
  winRate: number | null;
  avgNetPercent: number | null;
  status: "BELUM_CUKUP" | "LOLOS" | "BELUM_LOLOS";
}

/** Lolos hanya bila >= 20 SELL dan rata-rata net per trade > 0 setelah fee dan slippage. */
export function paperVerdict(stats: PaperStats | undefined | null): PaperVerdict {
  if (!stats || stats.sells <= 0) {
    return { sells: 0, winRate: null, avgNetPercent: null, status: "BELUM_CUKUP" };
  }
  const winRate = (stats.wins / stats.sells) * 100;
  const avgNetPercent = stats.sumNetPercent / stats.sells;
  const status =
    stats.sells < PAPER_MIN_SELLS_FOR_VERDICT ? "BELUM_CUKUP" : avgNetPercent > 0 ? "LOLOS" : "BELUM_LOLOS";
  return { sells: stats.sells, winRate, avgNetPercent, status };
}

export interface PaperEta {
  /** SELL per hari sejak periode uji dimulai. */
  sellsPerDay: number;
  remaining: number;
  /** Perkiraan epoch ms tercapainya PAPER_MIN_SELLS_FOR_VERDICT; null bila sudah tercapai. */
  etaMs: number | null;
}

/**
 * Perkiraan kasar kapan 20 SELL tercapai dari laju sejauh ini. Null bila data terlalu
 * sedikit (periode < 24 jam atau < 3 SELL): laju dari sampel sekecil itu menyesatkan.
 */
export function paperEta(stats: PaperStats | undefined | null, nowMs: number): PaperEta | null {
  if (!stats || !stats.since || stats.sells < 3) return null;
  const days = (nowMs - stats.since) / 86_400_000;
  if (days < 1) return null;
  const sellsPerDay = stats.sells / days;
  const remaining = Math.max(0, PAPER_MIN_SELLS_FOR_VERDICT - stats.sells);
  if (remaining === 0) return { sellsPerDay, remaining, etaMs: null };
  return { sellsPerDay, remaining, etaMs: nowMs + (remaining / sellsPerDay) * 86_400_000 };
}
