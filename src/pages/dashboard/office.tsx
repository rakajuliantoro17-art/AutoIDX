/*
==========================================================
AURA Trade OS
Kantor AI (pixel art)
==========================================================
Visualisasi 10 peran agen sebagai kantor. Murni tampilan: status dan isi
rapat berasal dari laporan/usulan agen yang sudah ada (/api/agent/report),
tanpa dialog karangan dan tanpa aksi apa pun terhadap bot.
==========================================================
*/

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import DashboardLayout from "@/layouts/DashboardLayout";
import { useAuth } from "@/services/auth/AuthContext";
import {
  OFFICE_ROLES,
  meetingScript,
  roleStatuses,
  type MeetingTurn,
  type RoleStatus,
  type SceneRec,
  type SceneSection,
  roleActivity,
  ACTIVITY_LABEL,
  type Activity,
} from "@/services/agents/officeScene";

const W = 400;
const H = 240;
const TURN_MS = 3200;

interface Pos {
  x: number;
  y: number;
}

/** Meja: 2 baris x 5. Kursi rapat: baris atas dan bawah meja rapat. */
const DESKS: Pos[] = OFFICE_ROLES.map((_, i) => ({ x: 14 + (i % 5) * 76, y: i < 5 ? 32 : 100 }));
const SEATS: Pos[] = OFFICE_ROLES.map((_, i) => ({ x: 44 + (i % 5) * 64, y: i < 5 ? 160 : 198 }));

const rect = (c: CanvasRenderingContext2D, color: string, x: number, y: number, w: number, h: number) => {
  c.fillStyle = color;
  c.fillRect(Math.round(x), Math.round(y), w, h);
};

/** Isi layar monitor menurut aktivitas. (mx,my) = pojok kiri-atas layar 16x10. */
function drawScreen(c: CanvasRenderingContext2D, mx: number, my: number, act: Activity, color: string, t: number, seed: number) {
  if (act === "charting") {
    rect(c, "#0b1220", mx, my, 16, 10);
    for (let i = 0; i < 5; i++) {
      const v = Math.sin(t / 500 + i * 1.3 + seed) ;
      const h = 3 + Math.round((v + 1) * 2);
      rect(c, v > 0 ? "#22c55e" : "#ef4444", mx + 1 + i * 3, my + 9 - h, 2, h);
    }
  } else if (act === "analyzing") {
    rect(c, "#0b1220", mx, my, 16, 10);
    for (let i = 0; i < 4; i++) {
      const h = 2 + Math.round(((Math.sin(t / 700 + i + seed) + 1) / 2) * 6);
      rect(c, "#34d399", mx + 2 + i * 3, my + 9 - h, 2, h);
    }
  } else if (act === "terminal") {
    rect(c, "#021a0a", mx, my, 16, 10);
    const off = Math.floor(t / 260) + seed;
    for (let r = 0; r < 4; r++) rect(c, "#4ade80", mx + 1, my + 1 + r * 2 + (off % 2 === 0 ? 0 : 0), 3 + (((off + r * 7) * 5) % 10), 1);
    if (Math.floor(t / 400) % 2 === 0) rect(c, "#bbf7d0", mx + 1, my + 8, 2, 1);
  } else if (act === "reading") {
    rect(c, "#fef3c7", mx, my, 16, 10);
    if (Math.floor(t / 350) % 2 === 0) rect(c, "#dc2626", mx + 7, my + 2, 2, 5);
    rect(c, "#dc2626", mx + 7, my + 8, 2, 1);
  } else if (act === "coffee") {
    rect(c, "#1e293b", mx, my, 16, 10);
    rect(c, "#475569", mx + 5, my + 4, 6, 1);
  } else {
    rect(c, "#f8fafc", mx, my, 16, 10);
    const off = Math.floor(t / 300) + seed;
    for (let r = 0; r < 4; r++) rect(c, color, mx + 1, my + 1 + r * 2, 3 + (((off + r * 3) * 7) % 11), 1);
  }
}

function drawDesk(c: CanvasRenderingContext2D, d: Pos, act: Activity, color: string, t: number, seed: number) {
  rect(c, "#92400e", d.x, d.y + 22, 46, 12); // meja
  rect(c, "#b45309", d.x, d.y + 22, 46, 2);
  rect(c, "#475569", d.x + 31, d.y + 18, 4, 4); // kaki monitor
  rect(c, "#1e293b", d.x + 24, d.y + 7, 20, 13); // bingkai
  drawScreen(c, d.x + 26, d.y + 9, act, color, t, seed);
  rect(c, "#cbd5e1", d.x + 6, d.y + 25, 16, 3); // keyboard
  if (act === "typing" || act === "charting" || act === "analyzing" || act === "terminal") {
    const k = Math.floor(t / 110 + seed) % 7;
    rect(c, "#64748b", d.x + 7 + k * 2, d.y + 25, 2, 1);
  }
  if (act === "coffee") {
    rect(c, "#f8fafc", d.x + 36, d.y + 18, 5, 5); // cangkir
    rect(c, "#78350f", d.x + 37, d.y + 18, 3, 1);
    const s = Math.floor(t / 300) % 3;
    rect(c, "#e2e8f0", d.x + 37 + (s === 1 ? 1 : 0), d.y + 14 - s, 1, 2);
  }
  if (act === "reading") rect(c, "#fffbeb", d.x + 33, d.y + 25, 9, 6); // kertas di meja
}

function drawPerson(c: CanvasRenderingContext2D, p: Pos, color: string, mood: RoleStatus["mood"], act: Activity, t: number, talking: boolean, atDesk: boolean, seed: number) {
  const bob = talking ? Math.round(Math.sin(t / 110)) : act === "coffee" ? 0 : Math.round(Math.sin(t / 700 + seed));
  const x = Math.round(p.x);
  const y = Math.round(p.y) + bob;
  rect(c, "#1f2937", x + 2, y, 10, 4); // rambut
  rect(c, "#f2c9a0", x + 3, y + 4, 8, 7); // wajah
  const blink = Math.floor((t + seed * 700) / 2400) % 4 === 0 && (t % 2400) < 140;
  rect(c, "#111827", x + 5, y + 7, 1, blink ? 0 : 1);
  rect(c, "#111827", x + 8, y + 7, 1, blink ? 0 : 1);
  rect(c, color, x + 1, y + 11, 12, 10); // badan
  rect(c, "#ffffff", x + 6, y + 11, 2, 3); // kerah
  const armUp = act === "reading" && atDesk;
  const typing = atDesk && (act === "typing" || act === "charting" || act === "analyzing" || act === "terminal");
  const k = Math.floor(t / 110 + seed) % 2;
  if (armUp) {
    rect(c, color, x - 1, y + 8, 2, 8);
    rect(c, "#fffbeb", x - 3, y + 3, 7, 8); // kertas dipegang
    rect(c, "#94a3b8", x - 2, y + 5, 5, 1);
    rect(c, "#94a3b8", x - 2, y + 7, 5, 1);
    rect(c, color, x + 12, y + 14, 2, 7);
  } else if (typing) {
    rect(c, color, x - 1, y + 14, 2, 8 + (k ? 1 : 0));
    rect(c, color, x + 12, y + 14, 2, 8 + (k ? 0 : 1));
    rect(c, "#f2c9a0", x - 1, y + 22 + (k ? 1 : 0), 2, 1);
    rect(c, "#f2c9a0", x + 12, y + 22 + (k ? 0 : 1), 2, 1);
  } else {
    rect(c, color, x - 1, y + 12, 2, 8);
    rect(c, color, x + 12, y + 12, 2, 8);
  }
  if (!atDesk) {
    rect(c, "#374151", x + 3, y + 21, 3, 4);
    rect(c, "#374151", x + 8, y + 21, 3, 4);
  }
  if (mood === "alert") {
    if (Math.floor(t / 400) % 2 === 0) {
      rect(c, "#dc2626", x + 6, y - 11, 2, 6);
      rect(c, "#dc2626", x + 6, y - 4, 2, 2);
    }
  } else if (mood === "ok") {
    rect(c, "#16a34a", x + 5, y - 5, 4, 3);
  }
  if (talking) {
    rect(c, "#ffffff", x + 14, y - 10, 16, 9);
    rect(c, "#111827", x + 14, y - 10, 16, 1);
    rect(c, "#111827", x + 14, y - 2, 16, 1);
    const dots = Math.floor(t / 260) % 3;
    for (let i = 0; i <= dots; i++) rect(c, "#111827", x + 17 + i * 4, y - 6, 2, 2);
  }
}

interface SceneState {
  pos: Pos[];
  statuses: RoleStatus[];
  speaking: string | null;
  meeting: boolean;
  pending: number;
}

function drawScene(c: CanvasRenderingContext2D, st: SceneState, t: number) {
  rect(c, "#e5e7eb", 0, 0, W, H);
  for (let y = 18; y < H; y += 16) for (let x = ((y - 18) / 16) % 2 ? 0 : 16; x < W; x += 32) rect(c, "#d5dbe4", x, y, 16, 16);

  // dinding, jendela, jam, papan tulis
  rect(c, "#475569", 0, 0, W, 18);
  rect(c, "#94a3b8", 0, 18, W, 2);
  rect(c, "#7dd3fc", 300, 3, 40, 11);
  rect(c, "#e0f2fe", 300 + ((Math.floor(t / 90) % 40) < 20 ? 4 : 18), 5, 10, 3);
  rect(c, "#1e293b", 370, 2, 16, 14);
  rect(c, "#f8fafc", 371, 3, 14, 12);
  const ang = (t / 1000) * Math.PI * 2 / 60;
  rect(c, "#111827", 378 + Math.round(Math.sin(ang) * 4), 9 - Math.round(Math.cos(ang) * 4), 1, 1);
  rect(c, "#111827", 378, 9, 1, 1);
  rect(c, "#f8fafc", 150, 2, 110, 14);
  rect(c, "#0f172a", 150, 2, 110, 1);
  c.fillStyle = st.pending > 0 ? "#dc2626" : "#15803d";
  c.font = "8px monospace";
  c.fillText(st.pending > 0 ? `USULAN MENUNGGU: ${st.pending}` : "TIDAK ADA USULAN BARU", 156, 12);
  c.fillStyle = "#e2e8f0";
  c.fillText("AURA TRADE OS", 6, 12);

  // tanaman dan dispenser
  rect(c, "#166534", 388, 200, 8, 14);
  rect(c, "#22c55e", 386, 196, 12, 8);
  rect(c, "#92400e", 387, 214, 10, 8);
  rect(c, "#bae6fd", 8, 206, 10, 16);
  rect(c, "#64748b", 6, 222, 14, 4);

  // meja kerja (di belakang orang)
  DESKS.forEach((d, i) => {
    const mood = st.statuses[i]?.mood ?? "idle";
    const act = st.meeting ? "typing" : roleActivity(OFFICE_ROLES[i].role, mood);
    drawDesk(c, d, st.meeting ? "coffee" : act, OFFICE_ROLES[i].color, t, i * 3 + 1);
    c.fillStyle = "#0f172a";
    c.font = "7px monospace";
    c.fillText(OFFICE_ROLES[i].name.slice(0, 11), d.x, d.y + 44);
    if (!st.meeting) {
      c.fillStyle = "#475569";
      c.fillText(ACTIVITY_LABEL[act], d.x, d.y + 52);
    }
  });

  // meja rapat
  rect(c, "#7c2d12", 28, 172, 340, 16);
  rect(c, "#9a3412", 28, 172, 340, 4);
  for (let i = 0; i < 5; i++) rect(c, "#fffbeb", 52 + i * 64, 176, 8, 5);

  const order = OFFICE_ROLES.map((_, i) => i).sort((a, b) => st.pos[a].y - st.pos[b].y);
  for (const i of order) {
    const mood = st.statuses[i]?.mood ?? "idle";
    const act = roleActivity(OFFICE_ROLES[i].role, mood);
    const atDesk = !st.meeting && Math.abs(st.pos[i].x - DESKS[i].x) < 2 && Math.abs(st.pos[i].y - DESKS[i].y) < 2;
    const seat = { x: st.pos[i].x + (atDesk ? 6 : 0), y: st.pos[i].y };
    drawPerson(c, seat, OFFICE_ROLES[i].color, mood, st.meeting ? "typing" : act, t, st.speaking === OFFICE_ROLES[i].role, atDesk, i);
  }
}

export default function OfficePage() {
  const { user, loading } = useAuth();
  const [sections, setSections] = useState<SceneSection[]>([]);
  const [recs, setRecs] = useState<SceneRec[]>([]);
  const [dateKey, setDateKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [turns, setTurns] = useState<MeetingTurn[]>([]);
  const [turnIdx, setTurnIdx] = useState(-1);
  const [selected, setSelected] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);

  const meeting = turnIdx >= 0 && turnIdx < turns.length;
  const statuses = roleStatuses(sections, recs);
  const speaker = meeting ? turns[turnIdx].role : null;

  const load = useCallback(async () => {
    if (!user) return;
    try {
      const token = await user.getIdToken();
      const r = await fetch("/api/agent/report", { headers: { Authorization: `Bearer ${token}` } });
      if (!r.ok) throw new Error("Gagal memuat laporan agen");
      const j = await r.json();
      setSections(j.report?.sections ?? []);
      setDateKey(j.report?.dateKey ?? null);
      setRecs((j.recommendations ?? []).map((x: SceneRec) => ({ role: x.role, title: x.title, status: x.status })));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error");
    }
  }, [user]);

  useEffect(() => {
    load();
  }, [load]);

  // jalannya rapat: giliran bicara maju tiap TURN_MS
  useEffect(() => {
    if (!meeting) return;
    const id = setTimeout(() => setTurnIdx((i) => i + 1), TURN_MS);
    return () => clearTimeout(id);
  }, [meeting, turnIdx]);

  // animasi kanvas: ukuran mengikuti lebar kontainer (skala bilangan bulat agar piksel tetap tajam)
  useEffect(() => {
    const canvas = canvasRef.current;
    const box = boxRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !box || !ctx) return;
    const fit = () => {
      const k = Math.max(1, Math.min(4, Math.floor(box.clientWidth / W)));
      const dpr = Math.max(1, Math.round(window.devicePixelRatio || 1));
      canvas.width = W * k * dpr;
      canvas.height = H * k * dpr;
      canvas.style.width = `${W * k}px`;
      canvas.style.height = `${H * k}px`;
      ctx.setTransform(k * dpr, 0, 0, k * dpr, 0, 0);
      ctx.imageSmoothingEnabled = false;
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(box);
    const pos: Pos[] = DESKS.map((d) => ({ x: d.x, y: d.y }));
    let raf = 0;
    const loop = (t: number) => {
      const targets = liveRef.current.meeting ? SEATS : DESKS;
      for (let i = 0; i < pos.length; i++) {
        pos[i].x += (targets[i].x - pos[i].x) * 0.07;
        pos[i].y += (targets[i].y - pos[i].y) * 0.07;
        if (Math.abs(targets[i].x - pos[i].x) < 0.4) pos[i].x = targets[i].x;
        if (Math.abs(targets[i].y - pos[i].y) < 0.4) pos[i].y = targets[i].y;
      }
      drawScene(ctx, { pos, ...liveRef.current }, t);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);

  const liveRef = useRef<{ statuses: RoleStatus[]; speaking: string | null; meeting: boolean; pending: number }>({
    statuses: [],
    speaking: null,
    meeting: false,
    pending: 0,
  });
  liveRef.current = { statuses, speaking: speaker, meeting, pending: recs.filter((r) => r.status === "pending").length };

  const startMeeting = () => {
    setTurns(meetingScript(sections, recs, dateKey));
    setTurnIdx(0);
    setSelected(null);
  };
  const endMeeting = () => setTurnIdx(-1);

  const shown = meeting
    ? turns[turnIdx]
    : selected
      ? { role: selected, name: OFFICE_ROLES.find((r) => r.role === selected)?.name ?? selected, text: `(${ACTIVITY_LABEL[roleActivity(selected, statuses.find((s) => s.role === selected)?.mood ?? "idle")]}) ${statuses.find((s) => s.role === selected)?.line ?? ""}` }
      : null;

  if (loading) return null;

  return (
    <DashboardLayout>
      <div className="mx-auto max-w-6xl space-y-4 p-4">
        <div className="flex items-center justify-between">
          <h1 className="text-xl font-semibold">Kantor AI</h1>
          <Link href="/dashboard/agent" className="text-sm underline">
            Laporan &amp; usulan
          </Link>
        </div>
        <p className="text-sm text-gray-500">
          Tampilan saja. Status karyawan dan isi rapat diambil dari laporan agen harian
          {dateKey ? ` (${dateKey})` : ""}; agen tidak mengubah setting, mode, atau order.
        </p>
        {error && <p className="text-sm text-red-600">{error}</p>}

        <div ref={boxRef} className="w-full">
          <canvas
            ref={canvasRef}
            style={{ imageRendering: "pixelated", border: "2px solid #334155", cursor: "pointer", display: "block", margin: "0 auto" }}
            onClick={(e) => {
              if (meeting) return;
              const rect = (e.target as HTMLCanvasElement).getBoundingClientRect();
              const cx = ((e.clientX - rect.left) / rect.width) * W;
              const cy = ((e.clientY - rect.top) / rect.height) * H;
              const i = DESKS.findIndex((d) => cx >= d.x - 4 && cx <= d.x + 48 && cy >= d.y - 6 && cy <= d.y + 56);
              setSelected(i >= 0 ? OFFICE_ROLES[i].role : null);
            }}
          />
        </div>

        <div className="flex gap-2">
          {!meeting ? (
            <button onClick={startMeeting} className="rounded bg-slate-800 px-3 py-1.5 text-sm text-white" disabled={sections.length === 0}>
              Mulai rapat harian
            </button>
          ) : (
            <button onClick={endMeeting} className="rounded border px-3 py-1.5 text-sm">
              Akhiri rapat ({turnIdx + 1}/{turns.length})
            </button>
          )}
          <button onClick={load} className="rounded border px-3 py-1.5 text-sm">
            Muat ulang
          </button>
        </div>

        <div className="min-h-[64px] rounded border bg-white p-3 text-sm dark:bg-slate-900">
          {shown ? (
            <>
              <span className="font-semibold">{shown.name}:</span> {shown.text}
            </>
          ) : (
            <span className="text-gray-500">
              {sections.length === 0 ? "Belum ada laporan agen. Jalankan agen di halaman Laporan." : "Klik meja untuk melihat status, atau mulai rapat harian."}
            </span>
          )}
        </div>
        <p className="text-xs text-gray-500">Tanda seru merah = ada usulan menunggu keputusan Anda. Titik hijau = tidak ada usulan baru.</p>
      </div>
    </DashboardLayout>
  );
}
