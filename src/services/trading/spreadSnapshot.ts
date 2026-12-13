/**
 * Pencatatan spread saat order (HANYA observasi, tidak mengubah keputusan/eksekusi trading).
 * Tujuan: mengukur berapa yang hilang ke spread/slippage pada order market, untuk memutuskan
 * pair mana yang terlalu mahal dan apakah limit order layak dibangun.
 * Semua fungsi gagal-diam (null) -- kegagalan pencatatan TIDAK boleh mengganggu order.
 */

export interface BestQuote {
  bestBid: number;
  bestAsk: number;
}

export interface SpreadSnapshot {
  bestBid: number;
  bestAsk: number;
  mid: number;
  /** (ask - bid) / mid x 100 */
  spreadPercent: number;
  /** Harga isi yang dibandingkan (BUY: harga beli efektif, SELL: harga jual efektif). */
  fillPrice: number;
  /** Biaya vs harga tengah dalam persen; positif = lebih buruk dari mid (BUY di atas mid, SELL di bawah mid). */
  fillVsMidPercent: number;
  side: "BUY" | "SELL";
}

const PAIR_PATTERN = /^[a-z0-9]{2,12}_[a-z]{2,6}$/;

/** Format depth publik Indodax: { buy: [[harga, jumlah], ...], sell: [[harga, jumlah], ...] }. */
export function parseDepthQuote(data: unknown): BestQuote | null {
  if (!data || typeof data !== "object") return null;
  const d = data as { buy?: unknown; sell?: unknown };
  const prices = (levels: unknown): number[] =>
    Array.isArray(levels)
      ? levels
          .map((l) => (Array.isArray(l) ? Number(l[0]) : NaN))
          .filter((p) => Number.isFinite(p) && p > 0)
      : [];
  const bids = prices(d.buy);
  const asks = prices(d.sell);
  if (!bids.length || !asks.length) return null;
  const bestBid = Math.max(...bids);
  const bestAsk = Math.min(...asks);
  if (!(bestAsk >= bestBid)) return null; // book bersilang/aneh -> abaikan
  return { bestBid, bestAsk };
}

export function buildSpreadSnapshot(
  quote: BestQuote | null,
  side: "BUY" | "SELL",
  fillPrice: number
): SpreadSnapshot | null {
  if (!quote || !(fillPrice > 0)) return null;
  const mid = (quote.bestBid + quote.bestAsk) / 2;
  if (!(mid > 0)) return null;
  const fillVsMidPercent = side === "BUY" ? (fillPrice / mid - 1) * 100 : (1 - fillPrice / mid) * 100;
  return {
    bestBid: quote.bestBid,
    bestAsk: quote.bestAsk,
    mid,
    spreadPercent: ((quote.bestAsk - quote.bestBid) / mid) * 100,
    fillPrice,
    fillVsMidPercent,
    side,
  };
}

/**
 * Depth publik Indodax mengembalikan seluruh buku order (bisa besar). 1,5 dtk terbukti terlalu
 * pendek: 0 dari 200 order punya data spread (13 Des 2026). Halaman depth memakai 8 dtk.
 */
export const DEPTH_TIMEOUT_MS = 6000;

/** Ambil best bid/ask publik. TIDAK pernah melempar error; null bila gagal/timeout. */
export async function fetchBestBidAsk(
  pair: string,
  timeoutMs = DEPTH_TIMEOUT_MS,
  fetchImpl: typeof fetch = fetch
): Promise<BestQuote | null> {
  try {
    const p = pair.toLowerCase();
    if (!PAIR_PATTERN.test(p)) return null;
    const res = await fetchImpl(`https://indodax.com/api/${p}/depth`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      console.warn("[SPREAD] depth HTTP", res.status, p);
      return null;
    }
    const quote = parseDepthQuote(await res.json());
    if (!quote) console.warn("[SPREAD] depth tidak terbaca", p);
    return quote;
  } catch (error) {
    console.warn("[SPREAD] depth gagal", pair, error instanceof Error ? error.message : error);
    return null;
  }
}

export interface SpreadRow {
  pair: string;
  mode?: string;
  spread?: Partial<SpreadSnapshot> | null;
}

export interface SpreadGroupSummary {
  n: number;
  avgSpreadPercent: number;
  avgBuyFillVsMidPercent: number | null;
  avgSellFillVsMidPercent: number | null;
}

function avg(xs: number[]): number | null {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

function summarizeGroup(rows: SpreadRow[]): SpreadGroupSummary {
  const sp = rows.map((r) => r.spread!.spreadPercent).filter((x): x is number => Number.isFinite(x));
  const fv = (side: "BUY" | "SELL") =>
    rows
      .filter((r) => r.spread!.side === side)
      .map((r) => r.spread!.fillVsMidPercent)
      .filter((x): x is number => typeof x === "number" && Number.isFinite(x));
  return {
    n: rows.length,
    avgSpreadPercent: avg(sp) ?? 0,
    avgBuyFillVsMidPercent: avg(fv("BUY")),
    avgSellFillVsMidPercent: avg(fv("SELL")),
  };
}

/** Ringkasan keseluruhan dan per pair (hanya baris yang punya `spread`). */
export function summarizeSpreads(rows: SpreadRow[]): {
  overall: SpreadGroupSummary;
  perPair: Record<string, SpreadGroupSummary>;
} {
  const usable = rows.filter(
    (r) => r.spread && typeof r.spread.spreadPercent === "number" && Number.isFinite(r.spread.spreadPercent)
  );
  const byPair = new Map<string, SpreadRow[]>();
  for (const r of usable) {
    const k = r.pair.toLowerCase();
    byPair.set(k, [...(byPair.get(k) ?? []), r]);
  }
  const perPair: Record<string, SpreadGroupSummary> = {};
  for (const [k, v] of byPair) perPair[k] = summarizeGroup(v);
  return { overall: summarizeGroup(usable), perPair };
}
