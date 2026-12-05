/**
 * Reset akun Paper (saldo virtual, posisi Paper terbuka, statistik uji).
 * POST { "confirm": true }. Ditolak (409) bila mode bot sedang LIVE, supaya
 * state posisi live tidak ikut terhapus. Riwayat paper_trade_logs tidak dihapus
 * (statistik uji dihitung ulang dari nol lewat portfolio.stats).
 */
import type { NextApiRequest, NextApiResponse } from "next";
import { adminDb } from "@/services/firebase/admin";
import { verifyApiAuth } from "@/lib/auth/verifyApiAuth";
import { getBotControl } from "@/services/firebase/botControl";
import { updateBotState } from "@/services/firebase/botState";
import { BOT_CONFIG } from "@/config/bot";
import { emptyPaperStats } from "@/services/trading/paperFees";

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  if (!(await verifyApiAuth(req))) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  if (req.body?.confirm !== true) {
    return res.status(400).json({ error: "Kirim { confirm: true } untuk mereset akun Paper." });
  }

  try {
    const control = await getBotControl();
    if (control.mode === "live") {
      return res.status(409).json({
        error: "Mode bot sedang LIVE. Ubah ke Paper dulu sebelum mereset akun Paper.",
      });
    }

    const now = Date.now();
    const open = await adminDb.collection("paper_positions").where("inPosition", "==", true).get();
    const pairs: string[] = [];

    for (const doc of open.docs) {
      const pair = String(doc.data().pair ?? doc.id);
      pairs.push(pair);
      await doc.ref.set(
        {
          pair,
          inPosition: false,
          entryPrice: 0,
          coinAmount: 0,
          entryValue: 0,
          entryTime: 0,
          stopLossPrice: 0,
          takeProfitPrice: 0,
          updatedAt: now,
        },
        { merge: true }
      );
      await updateBotState({
        pair,
        status: "IDLE",
        inPosition: false,
        entryPrice: 0,
        coinAmount: 0,
        positionValue: 0,
        profitPercent: 0,
        stopLossPrice: 0,
        takeProfitPrice: 0,
        entryContext: null,
      });
    }

    const starting = BOT_CONFIG.startingBalance;
    await adminDb.doc("paper_portfolio/default").set({
      startingBalance: starting,
      availableBalance: starting,
      equityIdr: starting,
      updatedAt: now,
      stats: emptyPaperStats(now),
    });

    return res.status(200).json({ ok: true, clearedPairs: pairs, startingBalance: starting });
  } catch (error) {
    console.error("[PAPER RESET ERROR]", error);
    return res.status(500).json({ error: "Gagal mereset akun Paper" });
  }
}
