/**
 * Ringkasan spread/slippage dari order yang tercatat (trades.spread).
 * GET /api/analytics/spread?limit=200 (wajib login). Membaca maks `limit` dokumen terbaru
 * (default 200, maks 500) -- dipanggil sesuai permintaan (bukan polling) agar hemat kuota baca.
 */
import type { NextApiRequest, NextApiResponse } from "next";
import { adminDb } from "@/services/firebase/admin";
import { verifyApiAuth } from "@/lib/auth/verifyApiAuth";
import { summarizeSpreads, type SpreadRow } from "@/services/trading/spreadSnapshot";

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }
  if (!(await verifyApiAuth(req))) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const raw = Number(req.query.limit);
  const limit = Number.isFinite(raw) ? Math.min(500, Math.max(10, Math.floor(raw))) : 200;

  try {
    const snap = await adminDb.collection("trades").orderBy("timestamp", "desc").limit(limit).get();
    const rows: SpreadRow[] = snap.docs.map((d) => {
      const x = d.data() as { pair?: string; mode?: string; spread?: SpreadRow["spread"] };
      return { pair: String(x.pair ?? ""), mode: x.mode, spread: x.spread ?? null };
    });

    const live = summarizeSpreads(rows.filter((r) => r.mode === "live"));
    const paper = summarizeSpreads(rows.filter((r) => r.mode === "paper"));

    return res.status(200).json({
      scanned: rows.length,
      withSpread: rows.filter((r) => r.spread).length,
      live,
      paper,
    });
  } catch (error) {
    console.error("[SPREAD ANALYTICS ERROR]", error);
    return res.status(500).json({ error: "Gagal memuat ringkasan spread" });
  }
}
