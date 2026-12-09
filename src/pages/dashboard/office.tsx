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
} from "@/services/agents/officeScene";

const W = 320;
const H = 220;
const SCALE = 3;
const TURN_MS = 3200;

interface Pos {
  x: number;
  y: number;
}

/** Meja: 2 baris x 5. Kursi rapat: mengelilingi meja di bawah. */
const DESKS: Pos[] = OFFICE_ROLES.map((_, i) => ({ x: 24 + (i % 5) * 56, y: i < 5 ? 34 : 92 }));
const SEATS: Pos[] = OFFICE_ROLES.map((_, i) => ({ x: 70 + (i % 5) * 44, y: i < 5 ? 150 : 192 }));

function drawPerson(ctx: CanvasRenderingContext2D, x: number, y: number, color: string, mood: RoleStatus["mood"], t: number, talking: boolean) {
  const bob = talking ? Math.round(Math.sin(t / 120)) : mood === "alert" ? Math.round(Math.sin(t / 250)) : 0;
  const px = Math.round(x);
  const py = Math.round(y) + bob;
  ctx.fillStyle = "#1f2937"; // rambut
  ctx.fillRect(px + 2, py, 8, 3);
  ctx.fillStyle = "#f2c9a0"; // wajah
  ctx.fillRect(px + 2, py + 3, 8, 6);
  ctx.fillStyle = "#111827"; // mata
  ctx.fillRect(px + 4, py + 5, 1, 1);
  ctx.fillRect(px + 7, py + 5, 1, 1);
  ctx.fillStyle = color; // badan
  ctx.fillRect(px + 1, py + 9, 10, 8);
  ctx.fillStyle = "#374151"; // kaki
  ctx.fillRect(px + 2, py + 17, 3, 4);
  ctx.fillRect(px + 7, py + 17, 3, 4);
  if (mood === "alert") {
    ctx.fillStyle = "#dc2626";
    ctx.fillRect(px + 5, py - 9, 2, 5);
    ctx.fillRect(px + 5, py - 3, 2, 2);
  } else if (mood === "ok") {
    ctx.fillStyle = "#16a34a";
    ctx.fillRect(px + 5, py - 5, 3, 3);
  }
  if (talking) {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(px + 12, py - 8, 12, 7);
    ctx.fillStyle = "#111827";
    const dots = Math.floor(t / 300) % 3;
    for (let i = 0; i <= dots; i++) ctx.fillRect(px + 14 + i * 3, py - 5, 2, 2);
  }
}

function drawScene(ctx: CanvasRenderingContext2D, pos: Pos[], statuses: RoleStatus[], speaking: string | null, t: number) {
  ctx.fillStyle = "#e5e7eb";
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#cbd5e1";
  for (let y = 0; y < H; y += 20) for (let x = (y / 20) % 2 ? 0 : 20; x < W; x += 40) ctx.fillRect(x, y, 20, 20);
  ctx.fillStyle = "#475569"; // dinding atas
  ctx.fillRect(0, 0, W, 14);
  ctx.fillStyle = "#94a3b8";
  ctx.fillRect(0, 14, W, 2);
  ctx.fillStyle = "#1e293b";
  ctx.font = "7px monospace";
  ctx.fillText("AURA TRADE OS - KANTOR AI", 8, 10);

  // meja kerja
  DESKS.forEach((d, i) => {
    ctx.fillStyle = "#92400e";
    ctx.fillRect(d.x - 4, d.y + 22, 24, 8);
    ctx.fillStyle = "#1e293b"; // monitor
    ctx.fillRect(d.x + 3, d.y + 14, 10, 8);
    ctx.fillStyle = statuses[i]?.mood === "alert" ? "#fca5a5" : "#86efac";
    ctx.fillRect(d.x + 4, d.y + 15, 8, 6);
    ctx.fillStyle = "#0f172a";
    ctx.font = "6px monospace";
    ctx.fillText(OFFICE_ROLES[i].name.slice(0, 8), d.x - 4, d.y + 38);
  });
  // meja rapat
  ctx.fillStyle = "#7c2d12";
  ctx.fillRect(56, 172, 220, 12);
  ctx.fillStyle = "#9a3412";
  ctx.fillRect(56, 172, 220, 3);

  // orang (urut y agar tumpang tindih wajar)
  const order = OFFICE_ROLES.map((_, i) => i).sort((a, b) => pos[a].y - pos[b].y);
  for (const i of order) {
    drawPerson(ctx, pos[i].x, pos[i].y, OFFICE_ROLES[i].color, statuses[i]?.mood ?? "idle", t, speaking === OFFICE_ROLES[i].role);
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

  // animasi kanvas
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    ctx.imageSmoothingEnabled = false;
    const pos: Pos[] = DESKS.map((d) => ({ x: d.x, y: d.y }));
    let raf = 0;
    const loop = (t: number) => {
      const targets = meetingRef.current ? SEATS : DESKS;
      for (let i = 0; i < pos.length; i++) {
        pos[i].x += (targets[i].x - pos[i].x) * 0.06;
        pos[i].y += (targets[i].y - pos[i].y) * 0.06;
      }
      drawScene(ctx, pos, statusRef.current, speakerRef.current, t);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  const meetingRef = useRef(false);
  const statusRef = useRef<RoleStatus[]>([]);
  const speakerRef = useRef<string | null>(null);
  meetingRef.current = meeting;
  statusRef.current = statuses;
  speakerRef.current = speaker;

  const startMeeting = () => {
    setTurns(meetingScript(sections, recs, dateKey));
    setTurnIdx(0);
    setSelected(null);
  };
  const endMeeting = () => setTurnIdx(-1);

  const shown = meeting
    ? turns[turnIdx]
    : selected
      ? { role: selected, name: OFFICE_ROLES.find((r) => r.role === selected)?.name ?? selected, text: statuses.find((s) => s.role === selected)?.line ?? "" }
      : null;

  if (loading) return null;

  return (
    <DashboardLayout>
      <div className="mx-auto max-w-4xl space-y-4 p-4">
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

        <canvas
          ref={canvasRef}
          width={W}
          height={H}
          style={{ width: W * SCALE, maxWidth: "100%", imageRendering: "pixelated", border: "2px solid #334155", cursor: "pointer" }}
          onClick={(e) => {
            if (meeting) return;
            const rect = (e.target as HTMLCanvasElement).getBoundingClientRect();
            const cx = ((e.clientX - rect.left) / rect.width) * W;
            const cy = ((e.clientY - rect.top) / rect.height) * H;
            const i = DESKS.findIndex((d) => cx >= d.x - 4 && cx <= d.x + 20 && cy >= d.y - 2 && cy <= d.y + 40);
            setSelected(i >= 0 ? OFFICE_ROLES[i].role : null);
          }}
        />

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
