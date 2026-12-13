Claude Development Guide
Project: AURA Trade OS
Version: 0.2.0 Alpha
Terakhir diaudit: sesi integrasi strategi orphan + AI advisory + audit keamanan (lihat "Session Log 4" di paling bawah dokumen)
⚠️ CATATAN STRUKTUR DOKUMEN INI (penting, baca sebelum scroll)
Dokumen ini punya dua narasi sesi lama yang tumpang tindih (bekas beberapa akun Claude/ChatGPT paralel menulis ke file yang sama tanpa koordinasi) -- bagian yang lebih AWAL di dokumen ini kadang berisi klaim yang sudah DIKOREKSI oleh bagian yang lebih AKHIR pada topik yang sama (contoh nyata: soal penyimpanan API key Indodax -- bagian awal bilang "belum diperbaiki (plaintext)", bagian lebih akhir mengoreksi jadi "sudah diperbaiki (AES-256-GCM + firestore.rules)" -- sudah diverifikasi ulang ke kode sesi ini, klaim yang BENAR adalah yang sudah diperbaiki).
Aturan baca: kalau ada dua klaim yang bertentangan soal topik yang sama, percaya yang posisinya lebih akhir di dokumen, DAN tetap verifikasi ke kode -- jangan berhenti di salah satu klaim tanpa cek. Bagian "✅ STATUS TERVERIFIKASI" tepat di bawah ini adalah yang paling baru dan sudah diverifikasi ulang paling menyeluruh (npm install penuh + tsc bersih + baca kode langsung), tapi tetap bisa basi kalau ada sesi lain setelah ini yang belum tercatat.
🔴 PERINGATAN KEAMANAN — SEMPAT ADA KEY MENTAH DI DOKUMEN INI
`ACCOUNT_ENCRYPTION_KEY` sempat tertulis dalam bentuk mentah (plaintext hex) di dokumen ini, kemungkinan ter-commit ke repo. Key ini dipakai untuk mendekripsi API key/secret Indodax ASLI milik semua user yang tersimpan di Firestore (`users/{uid}/indodaxAccounts`, lihat `services/security/encryption.ts`). Sudah di-redact di versi ini, TAPI:
Kalau key itu belum pernah diganti sejak ditulis di dokumen ini -- anggap sudah bocor. Generate `ACCOUNT_ENCRYPTION_KEY` baru sekarang, update di Vercel env var.
Semua user yang sudah pernah input API key/secret Indodax lewat dashboard perlu input ulang setelah key diganti -- data lama terenkripsi key lama, tidak bisa didekripsi key baru.
Kalau key lama itu pernah dipakai untuk kredensial Indodax asli (bukan cuma testing) -- revoke & regenerate API key-nya juga langsung di Indodax, jangan cuma ganti encryption key.
Jangan pernah tulis nilai secret/key asli di dokumen ini lagi, sekalipun untuk memudahkan sesi berikutnya -- tulis instruksi "generate baru, simpan di Vercel", bukan nilainya.
✅ STATUS TERVERIFIKASI (per audit sesi ini -- dicek langsung ke kode + tsc bersih + npm install penuh, bukan klaim tanpa verifikasi)
Build/tipe: `npm install` penuh + `./node_modules/.bin/tsc --noEmit` (versi proyek 5.5.3 -- BUKAN `npx tsc`, yang di sesi ini sempat resolve ke versi lain dan gagal diam-diam di level config tanpa memeriksa satu file pun) -> 0 error TypeScript di seluruh proyek. `npm run build` (Next.js) BELUM dijalankan sesi ini -- minta build log Vercel terbaru sebelum klaim "siap deploy".
Jalur trading UTAMA yang aktif (cron -> engine), diverifikasi baris demi baris sesi ini:
```
scheduler/cron.ts
  -> bangun IndicatorFeatureVector (dari @/services/indicators -- RSI/EMA/MACD/ATR/ADX/Stochastic/Bollinger, dihitung dari candle asli via indodax/candles.ts)
  -> TradingEngine.run({pair, price, features})   [src/services/trading/engine.ts]
      -> strategyManager.evaluate(features, position)   -- SUMBER SINYAL UTAMA, mode BALANCED -> strategi AURA_TREND
      -> [KHUSUS BUY] Sanity Check 1: tolak HANYA kalau EMA_CROSSOVER *dan* MOMENTUM kompak bilang SELL (longgar, bukan AND-gate ketat)
      -> [KHUSUS BUY, kalau check 1 lolos] Sanity Check 2: MomentumRule+VolatilityRule -> ScoreEngine, tolak HANYA kalau SELL atau HOLD dgn confidence<30
      -> [KHUSUS BUY, kalau check 1&2 lolos] AI advisory (OpenAI/Gemini/Claude/DeepSeek, auto-detect provider dari API key yg ada di env) -- HANYA dicatat ke log, TIDAK memblokir eksekusi
      -> risk gate (emergency stop dual-source, max open position, max daily loss, cooldown, max exposure)
      -> PaperTradingService / LiveTradingService (dual-gate: bot_control.mode==="live" DAN env BOT_LIVE_CONFIRM==="true")
```
`DecisionEngine` (`trading/decision.ts`, AND-gate kaku EMA+RSI, penyebab awal sinyal macet di HOLD) SUDAH TIDAK dipakai di jalur ini -- cuma tipe `DecisionResult`-nya yang dipinjam sebagai bentuk internal adapter. Klaim versi lama dokumen ini di bawah yang bilang "jalur live pakai DecisionEngine sederhana" sudah basi, jangan dipercaya.
🟡 Jalur trading LAIN yang terpisah & BELUM diverifikasi sesi ini (berpotensi konflik, jangan asumsikan orphan/aktif tanpa cek dulu):
`src/services/trading/strategy.ts` -- masih memanggil `DecisionEngine.evaluate()` langsung. Belum dicek siapa pemanggilnya / apakah aktif.
`src/api/bot/execute.ts` (`executeBot()`) + `src/services/execution/executionEngine.ts` -- jalur eksekusi terpisah sepenuhnya dari `cron.ts`->`engine.ts` di atas. Belum diverifikasi apakah dipanggil API route aktif manapun.
🟡 Duplikasi konfigurasi bot yang BELUM diselesaikan (bug nyata, bukan cuma soal kerapian):
Dua sumber "pengaturan bot" hidup berdampingan, TIDAK saling sinkron:
`bot_control` (Firestore `main`, via `botControl.ts`) + `BOT_CONFIG`/`RISK_CONFIG` (env var) -- ini yang dibaca `trading/engine.ts` untuk mode paper/live, emergency stop, trade amount, semua risk-gate.
`bot_settings` (Firestore `default`, via `settingsService.ts`, tipe `BotSettings`) -- ini yang diedit lewat dashboard `/settings/bot` & `/settings/risk` (slider Trade Amount, dll).
Titik temu keduanya berbahaya: `trading/paper.ts` (`buy()`) fallback ke `getBotSettings().tradeAmountIdr` kalau caller tidak kirim `tradeAmountIdr` eksplisit -- dan `engine.ts` memang tidak mengirimnya. Akibatnya: risk-gate di `engine.ts` memvalidasi pakai `BOT_CONFIG.defaultTradeAmount` (env var statis), tapi paper-trading benar-benar mengeksekusi pakai nominal dari `BotSettings.tradeAmountIdr` (Firestore, bisa diubah user lewat slider dashboard) -- dua angka yang bisa berbeda. Kalau user menaikkan slider melebihi `BOT_CONFIG.maxTradeAmount`, risk-gate tetap menghitung pakai angka lama yang sudah tervalidasi, padahal eksekusi nyata pakai angka baru yang belum tentu lolos kalau divalidasi ulang. Belum diperbaiki sesi ini. Mode live (`live.ts`) tidak kena masalah ini -- fallback-nya ke `BOT_CONFIG.defaultTradeAmount` juga, konsisten dengan `engine.ts`.
Status orphan/aktif modul-modul besar (diverifikasi ulang sesi ini):
Modul	Status
`services/strategy/core/*` + `strategies/{auraTrend,emaCrossover,momentum}.ts` + `manager.ts`	✅ AKTIF -- sumber sinyal utama
`services/strategy/rules/{momentumRule,volatilityRule}.ts` + `scoring/scoreEngine.ts`	✅ AKTIF SEBAGIAN -- dipakai Sanity Check 2
`services/strategy/rules/{trendRule,volumeRule}.ts` (butuh SMA/OBV)	❌ TIDAK dipakai -- kontrak input `engine.ts` sekarang cuma `features` ringkas, bukan candle penuh
`services/strategy/scoring/confidence.ts` + `signals/*.ts`	❌ Orphan -- tidak dipanggil dari jalur yang dipakai
`services/indicator/` (singular)	❌ Orphan lagi -- sempat diperluas (+SMA,+OBV) untuk pendekatan gerbang berlapis yang akhirnya tidak dipakai di arsitektur final. Aman dihapus.
`services/intelligence/ai/{orchestrator.ts,analyzer.ts}`	❌ Tidak dipakai jalur trading. `orchestrator.ts` ada bug lama (hardcode `signal:"HOLD"`, buang `response.content`) -- TIDAK diperbaiki, sengaja dibiarkan; jalur baru dibuat terpisah (lihat baris berikut). `analyzer.ts` BUKAN AI (scorer manual berbasis indikator), independen.
`services/intelligence/ai/{prompt.ts,context/marketContext.ts,providers/*.ts}` + `responseParser.ts` (baru)	✅ AKTIF -- dipakai AI advisory di `engine.ts` (non-blocking)
`services/validation/`	❌ Orphan total
`services/security/encryption.ts` + `firestore.rules` (root)	✅ AKTIF -- kredensial Indodax terenkripsi AES-256-GCM, lihat bagian keamanan di bawah untuk detail
`services/paperTrading/`	🟡 Masih ADA, belum dihapus -- dokumen versi lama di bawah pernah menyimpulkan "final, aman dihapus", belum diverifikasi ulang sesi ini apakah kesimpulan itu masih berlaku setelah semua perubahan `engine.ts`/`paper.ts` sesi ini
Cara Pakai Dokumen Ini (untuk Claude sesi/akun lain)
Project ini dikerjakan lintas beberapa akun Claude berbeda + ChatGPT, secara paralel, oleh satu orang (Raka) yang bekerja hanya lewat GitHub browser UI + Vercel dashboard (tidak ada terminal/git lokal).
Aturan wajib sebelum menyentuh kode apapun di sini:
Jangan percaya dokumen manapun (termasuk file ini) tanpa verifikasi langsung ke kode. Riwayat project ini penuh dokumen progress yang mengklaim status lebih maju dari kenyataan.
Selalu minta build log Vercel terbaru di awal sesi, atau clone repo dan jalankan `npm run build` sendiri untuk tahu persis di mana build berhenti.
Cek dulu apakah sebuah engine/service/type sudah ada sebelum membuat yang baru — project ini sudah berkali-kali punya implementasi paralel untuk konsep yang sama (lihat tabel "Known Duplication").
Ikuti seluruh "Development Principles" di bawah — ini bukan saran, ini sudah terbukti mencegah kelas bug yang sama berulang.
Project Overview
AURA Trade OS adalah platform trading cryptocurrency berbasis TypeScript untuk exchange Indodax.
Tujuan utama: Realtime Market Engine, Technical Indicator Engine, Strategy Engine, Backtesting, Paper Trading, Live Trading, AI Assisted Trading, Dashboard Monitoring.
Target deployment: GitHub → Vercel, database Firebase.
Technology Stack
Frontend: Next.js (App Router, kanonik), React, TypeScript, Tailwind CSS
Backend: Vercel Functions
Database: Firebase Firestore
Realtime: Indodax WebSocket
AI: OpenAI, Claude/Anthropic, Gemini (REST fetch langsung), DeepSeek
Project Architecture (alur data yang seharusnya)
Development Principles
TypeScript First
Jangan JavaScript. Typing jelas. Hindari `any` kecuali benar-benar perlu.
Modular Architecture
Satu folder satu tanggung jawab. Jangan campur logika antar modul.
Single Responsibility
Satu file satu tanggung jawab (`orderExecutor.ts` hanya kirim order, bukan juga hitung indikator).
Shared Types — PALING SERING DILANGGAR
Interface bersama WAJIB di `types.ts` folder tersebut. Kalau tipe (mis. `OrderSide`, `StrategyDecision`, `TradeAction`) sudah ada di `types.ts`, file lain WAJIB `import type` dari sana, bukan menulis ulang union type/interface yang sama.
Ini sudah menyebabkan build gagal berkali-kali karena TypeScript menganggap dua definisi bernama sama sebagai tipe berbeda saat barrel-export bersamaan. Contoh nyata yang baru saja diperbaiki: `StrategyDecision` didefinisikan ulang di `strategy/core/strategyEngine.ts` (tanpa field `riskLevel`) terpisah dari versi kanonik di `strategy/types.ts` — 5 file harus diperbaiki untuk menyatukannya kembali.
Sebelum redefine type/interface: cek dulu `types.ts`, `models/`, `core/` folder terkait — apakah sudah ada versi lain dengan nama sama.
Barrel Export
Setiap module utama wajib punya `index.ts` sejak folder dibuat, bukan belakangan. Folder tanpa `index.ts` yang di-`export *` dari barrel atas akan gagal build ("Cannot find module").
Configuration
Jangan hardcode API Key/Secret/Trading Pair/Confidence/Fee/Position Size. Selalu lewat config atau Environment Variables.
Environment Variables
Seluruh secret HANYA di Vercel Project Settings. Jangan buat file `.env`/`.env.local`/`.env.example` — pernah dua kali menyebabkan kebocoran kredensial live (Indodax API key/secret, Firebase Admin private key) karena ter-commit ke repo publik.
Referensi nama variabel (dokumentasi murni, tanpa nilai asli): `docs/environment-variables.md`
Catatan penting: nama variabel secret Indodax yang BENAR adalah `INDODAX_SECRET_KEY` — bukan `INDODAX_SECRET`. Sempat ada mismatch antara `src/lib/validators/env.ts` (baca `INDODAX_SECRET`) dan `src/services/liveTrading/exchange/indodaxClient.ts` (baca `INDODAX_SECRET_KEY`, yang benar-benar dipakai). Sudah diperbaiki — kalau Vercel kamu masih pakai nama lama, ganti.
GitHub Actions (`ci.yml`, `deploy.yml`) TIDAK otomatis mewarisi Environment Variables dari Vercel. Kalau ada workflow yang jalankan `npm run build`/`type-check` sendiri, env vars yang dibutuhkan (terutama `NEXT_PUBLIC_FIREBASE_*`) harus di-set terpisah sebagai GitHub Secrets.
Logging & Error Handling
Jangan `console.log()` untuk production — pakai Logger Service proyek. Semua async function pakai try/catch atau Result Object, jangan biarkan Promise gagal tanpa penanganan.
Import Rules
`import type { X } from "../types"` untuk tipe.
`export { default as X } from "./y"` HANYA re-export, TIDAK membuat binding lokal — kalau nama itu juga dipakai di file yang sama, harus di-`import` biasa terpisah.
Type assertion (`as X`) tidak boleh memulai baris baru setelah chained method call, karena Automatic Semicolon Insertion memutus expression jadi syntax error. Taruh `as X` di baris yang sama.
Naming Convention
Class `PascalCase` · Function `camelCase` · Constant `UPPER_CASE` · File `camelCase.ts`
Nama file harus persis, tanpa spasi nyempil. File seperti `" index.ts"` (ada spasi tak kasat mata) gagal di-resolve module bundler meski terlihat identik di GitHub UI. (Kasus nyata: `services/exchange/adapters/ index.ts` — sudah diperbaiki jadi `index.ts`.)
Trading Principles
Jangan pernah melewati Risk Layer.
Order tidak boleh dieksekusi apabila: confidence di bawah minimum · exposure melebihi batas · position limit terlampaui · saldo tidak cukup · health monitor critical.
Live Trading Safety — WAJIB DIBACA SEBELUM SENTUH KODE EKSEKUSI
Ada tiga jalur eksekusi order paralel di codebase ini (hasil kerja beberapa tool AI berbeda tanpa koordinasi):
`services/exchange/adapters/indodax.ts` — `placeOrder()` sudah dikunci: menolak eksekusi kecuali `TRADING_CONFIG.mode === "live"`.
`services/execution/adapters/indodaxAdapter.ts` — delegasi ke nomor 1.
services/liveTrading/exchange/orderExecutor.ts — client HTTP terpisah sendiri (indodaxClient.ts, langsung ke https://indodax.com/tapi). Sudah ada pengaman mode paper/live, terverifikasi memblokir sebelum request asli terkirim.
⚠️ KOREKSI (audit terbaru): klaim sebelumnya bahwa services/exchange/adapters/indodax.ts → placeOrder() "sudah dikunci" adalah salah. Verifikasi langsung ke kode menunjukkan IndodaxAdapter di services/exchange/adapters/indodax.ts hanya berisi initialize(), start(), stop(), health() — semuanya cuma pakai publicClient (market data publik). Tidak ada implementasi placeOrder, getBalance, atau method private lainnya sama sekali — jadi bukan "dikunci aman", tapi memang belum ditulis. RequestSigner (HMAC-SHA512) yang disebut "siap pakai" juga belum ada di repo.
Status saat ini (per audit terakhir): bot berjalan mode paper trading, API key production belum diisi. Kedua jalur di atas yang aktif (1 dan 3) sudah punya pengaman. Belum ada logic position-sizing yang menghitung dari saldo/exposure asli — `execution/engine.ts` masih punya `quantity: 0` dengan TODO(SAFETY) di jalur ketiga yang belum tersambung.
Sebelum mengklaim "live trading siap" ke user: telusuri end-to-end sendiri, jangan percaya klaim dokumen atau status build-passing saja.
Keamanan — Item Terbuka Prioritas Tinggi
`src/components/IndodaxAccountManager.tsx` + `src/services/firebase/indodaxAccounts.ts` (fitur multi-akun: user login → input API key/secret Indodax sendiri) menyimpan API key & secret KE FIRESTORE DALAM BENTUK POLOS (plaintext), langsung dari client-side Firestore SDK di browser. Tidak ada enkripsi AES-256-GCM (padahal itu rencana awal). Tidak ada file `firestore.rules` di repo — aturan keamanan Firestore (kalau ada) hanya ada di Firebase Console, tidak ter-review di git.
Belum diperbaiki. Rencana perbaikan: pindahkan alur ke API route server-side (`/api/accounts/indodax`) yang enkripsi dengan master key dari `process.env` sebelum simpan ke Firestore — client tidak pernah kirim key mentah langsung ke Firestore. Plus tulis `firestore.rules` yang benar (`allow read, write: if request.auth.uid == uid;`).
Kalau API key asli sudah pernah dicoba lewat form ini (bukan cuma testing kosong), perlakukan seperti insiden `.env.local` sebelumnya — revoke & regenerate dari Indodax.
Known Duplication — Perlu Keputusan Konsolidasi
Konsep	Implementasi paralel	Status
Exchange API client	`services/indodax/` (lama, stub) vs `services/exchange/` (scaffolding luas, 44+ file)	`IndodaxAdapter` private ops (`placeOrder`, `getBalance`) sudah terisi (bukan lagi `AdapterNotImplementedError` seperti versi lama)
Trading execution	`services/trading/` (aktif, Firebase) vs `services/paperTrading/` (in-memory, TIDAK persisten lintas cold-start) vs `services/liveTrading/` (scaffolding lengkap 15 file/6400 baris, aman tapi belum tersambung ke cron/dispatcher manapun)	Ketiganya hidup berdampingan, belum ada keputusan mana kanonik
Strategy execution	`services/strategy/core/strategyEngine.ts` + `strategies/*.ts` (auraTrend, emaCrossover, momentum) — ini yang tersambung ke `execution/engine.ts`, jalur nyata	vs `services/strategy/rules/*.ts` (momentumRule, trendRule, volatilityRule, volumeRule) + `StrategyContext` — orphan total, tidak dipanggil dari manapun, mirip pola lapisan AI/ML
AI/ML layer	`services/ml/` + `services/intelligence/` (~10.000 baris, 63 file)	Orphan total — nol import dari luar foldernya sendiri. `ModelTrainer.train()` cuma `sleep(300ms)` + fake success. Tidak ada library ML di `package.json`.
Dashboard pages	`src/pages/dashboard/*` (Pages Router — `index.tsx`, `settings.tsx` pakai `IndodaxAccountManager`, lebih matang) vs `src/app/dashboard/{portfolio,scanner,settings}.tsx` (App Router draft, cuma widget statis)	Draft App Router sudah diarsipkan ke `_legacy-pages-reference/app-dashboard-draft/` supaya tidak bentrok build. Belum diporting dengan benar — App Router harus tetap kanonik, tapi kontennya perlu diambil dari versi Pages Router yang lebih lengkap. Sidebar link ke `/dashboard/portfolio` dll saat ini akan 404.
Portfolio service	`services/portfolio/` sempat diarsipkan sebagai non-kanonik, lalu aktif lagi (regresi dari tool AI lain)	`portfolioRegistry` sudah diperbaiki (kurang named export)
Sebelum membuat engine/adapter/service baru untuk konsep yang sudah ada implementasinya (aktif maupun scaffolding), WAJIB cek dulu — kalau ragu, tanya pemilik project sebelum menambah cabang baru.
Code Quality Rules
Jangan ubah API publik tanpa alasan.
Jangan buat duplicate class/interface/folder/engine kalau sudah ada.
Setiap folder baru di `services/*/` wajib langsung punya `index.ts` barrel saat dibuat.
Sebelum redefine type/interface: cek dulu `types.ts`, `models/`, `core/` folder terkait.
Build Requirements
Perubahan dianggap selesai apabila:
TypeScript compile tanpa error
Next.js build berhasil
Tidak menambah circular dependency
Tidak membuat dead code baru
Perubahan benar-benar ter-commit ke branch `main` — verifikasi lewat commit history sebelum melaporkan hasil build (karena workflow ini browser-only, gampang lupa satu file belum di-apply)
AI Assistant Guidelines
Ikuti struktur proyek yang sudah ada. Gunakan modul yang tersedia sebelum membuat modul baru.
Kalau perlu refactor besar, jelaskan alasan dan dampaknya SEBELUM mengubah struktur — jangan langsung eksekusi keputusan arsitektur besar secara sepihak.
Sebelum menulis ulang (regenerate) file dari nol, cek riwayat/versi sebelumnya — regenerasi tanpa referensi berisiko mengembalikan bug yang sudah pernah diperbaiki.
Jangan asumsikan angka/formula untuk logic yang menyangkut uang (position sizing, risk limit) — cari config yang sudah ada atau tanya pemilik project.
Kalau menemukan isu keamanan (kredensial plaintext, key ter-commit, dst): laporkan dulu ke user secara eksplisit sebelum lanjut kerja lain, jangan diam-diam ditambal atau diabaikan.
Session Log
(Ringkas, bukan pengganti commit history. Update di akhir tiap sesi build-fix besar.)
Sesi build-fix marathon (v0.1.0 Alpha, "Phase 17" audit):
Ditemukan: lapisan `services/intelligence/` + `services/ml/` (~10rb baris) orphan total, banyak tipe (`AIRequest`, `FeatureVector`, `MarketContext`, `MarketMomentum`, `FusionDecision`) tidak pernah didefinisikan sama sekali di `types.ts` masing-masing — sudah dilengkapi.
`services/liveTrading/` (jalur eksekusi order ketiga) diverifikasi: sudah ada pengaman mode paper/live, aman. Bug tipe minor (`symbol`/`side` hilang di return object, `orderId` nullable) sudah diperbaiki.
`services/market/`: pola bug berulang — order book level (`{price, quantity}`) salah diasumsikan sebagai tuple `[price, volume]` di banyak file (`orderBookAggregator`, `liquidityFilter`, `spreadFilter`, `orderBookSnapshot`). Semua sudah diperbaiki. `Ticker` field name mismatch (`ticker.last`→`lastPrice`, `.open`→`openPrice`, dst) juga diperbaiki.
`services/strategy/`: ditemukan dua sistem strategi paralel dengan kontrak berbeda — (a) `core/strategyEngine.ts` family (dipakai nyata, tersambung ke `execution/engine.ts`) dan (b) `types.ts`+`rules/*.ts` family via `StrategyContext` (orphan total). `StrategyDecision`/`TradeAction` yang didefinisikan ulang di (a) sudah disatukan ke versi kanonik `types.ts`, 5 file disesuaikan. Lapisan (b) — `rules/*.ts` — belum selesai diperbaiki, masih ada type error (`RuleResult` belum didefinisikan di `types.ts`), tapi karena orphan total, tidak mendesak.
File dashboard App Router yang 404 (`portfolio`, `scanner`, `settings` — salah nama, seharusnya `page.tsx` di dalam folder) diarsipkan ke `_legacy-pages-reference/app-dashboard-draft/`. Belum dibuat ulang dengan benar dari versi Pages Router yang lebih lengkap.
Env var mismatch `INDODAX_SECRET` vs `INDODAX_SECRET_KEY` diperbaiki di `src/lib/validators/env.ts`.
Temuan keamanan belum diperbaiki: `IndodaxAccountManager` simpan API key/secret plaintext ke Firestore, tidak ada `firestore.rules` di repo. Lihat bagian "Keamanan" di atas.
`docs/environment-variables.md` dibuat (dokumentasi nama variabel, bukan file `.env`).
Status build saat log ini ditulis: BELUM 100% bersih. Error terakhir: `src/services/strategy/rules/momentumRule.ts:11` — `RuleResult` belum ada di `strategy/types.ts` (bagian dari sistem strategi orphan (b) di atas, lihat "Known Duplication").
Next step: lengkapi `RuleResult` + sisa tipe di `strategy/rules/*.ts` (orphan, aman diperbaiki cepat), lanjut sampai `npm run build` 100% bersih, baru commit per-file via GitHub browser.
Update — file-by-file delivery selesai diterapkan (23 file + 1 arsip 3-file):
`docs/claude.md`, `docs/environment-variables.md`, `src/lib/validators/env.ts`, arsip 3 file dashboard App Router (`portfolio.tsx`/`scanner.tsx`/`settings.tsx` → `_legacy-pages-reference/app-dashboard-draft/`), `services/portfolio/registry.ts`, `services/paperTrading/simulator.ts`, `services/market/aggregators/tradeAggregator.ts`, `services/market/aggregators/orderBookAggregator.ts`, `services/market/feeds/tickerFeed.ts`, `services/market/filters/liquidityFilter.ts`, `services/market/filters/spreadFilter.ts`, `services/market/snapshots/orderBookSnapshot.ts`, `services/market/snapshots/tickerSnapshot.ts`, `services/market/index.ts`, `services/strategy/core/strategyEngine.ts`, `services/strategy/index.ts`, `services/strategy/manager.ts`, `services/strategy/registry.ts`, `services/intelligence/types.ts`, `services/intelligence/ai/explanation.ts`, `services/liveTrading/exchange/orderExecutor.ts`, `services/liveTrading/execution/fillHandler.ts`, `services/indicators/index.ts`.
Sudah dicek, TIDAK perlu diubah (sudah sama dengan versi terbaru di repo, kemungkinan diperbaiki di sesi lain): `services/backtest/execution/orderSimulator.ts`, `services/liveTrading/engine.ts`, `services/liveTrading/types.ts`, `.gitignore`.
Status build masih sama seperti di atas — BELUM 100% bersih. 23 file di atas menyelesaikan seluruh lapisan `intelligence/`, `market/`, `liveTrading/` (bug type-level), dan sebagian besar `strategy/` (family yang aktif/nyata). Sisa satu-satunya blocker yang diketahui: `strategy/rules/*.ts` (family kedua, orphan total — lihat "Known Duplication"). Belum dikerjakan di sesi ini karena orientasi kerja berubah ke pengiriman file-per-file di tengah proses.
Cara pakai workflow sekarang (mulai sesi ini): perubahan dikirim satu file per pesan chat (bukan zip), lalu diterapkan manual satu-satu lewat GitHub browser oleh Raka. Kalau sesi Claude lain melanjutkan: cek dulu file mana di atas yang sudah live di repo (tanya user, jangan asumsi) sebelum lanjut kerja supaya tidak duplikat usaha.
Known Duplication — Keputusan Konsolidasi
(Diputuskan pada audit menyeluruh — arah project: fokus Indodax, multi-exchange ditunda/belum diputuskan)
Exchange API Client: `services/exchange/` vs `services/indodax/`
Keputusan: `services/exchange/` jadi kanonik.
Alasan:
Struktur lebih matang — pemisahan public/private API, error handling class-based (`ExchangeError`, `AuthenticationError`, dll), `RequestSigner` (HMAC-SHA512) siap pakai untuk private API asli nanti.
Sudah tersambung ke `services/execution/` (adapter pattern `IExchangeAdapter`).
Status migrasi:
`services/indodax/` tetap dipakai untuk sementara oleh Market Scanner (jangan diutak-atik, itu yang live sekarang).
Migrasi bertahap: pindahkan scanner dari `services/indodax/{ticker,market,candles,orderbook}` ke `services/exchange/adapters/indodax` punya public services, BARU HAPUS `services/indodax/` setelah scanner terverifikasi jalan pakai `exchange/`.
`services/indodax/client.ts`, `trades.ts`, `auth.ts`, `private.ts` (stub kosong) — TIDAK perlu diisi, karena private API akan diimplementasikan di `services/exchange/adapters/indodax.ts` + `services/exchange/private/*`, bukan di sini.
Trading Execution: `services/trading/` vs `services/paperTrading/` vs `services/liveTrading/`
Keputusan: `services/trading/` jadi kanonik.
Alasan:
Satu-satunya yang live — terhubung Firebase (`botState`, `logs`), dipanggil cron (`/api/cron/scan`), sudah diverifikasi jalan di production.
Status modul lain:
`services/paperTrading/` — DIHAPUS. Selain duplikat, state-nya in-memory (`Map`/variable JS biasa) yang secara fundamental tidak bisa dipakai di Vercel serverless (hilang tiap cold start). Paper trading yang benar sudah ditangani `services/trading/paper.ts` (`PaperTradingService`, Firebase-backed).
`services/liveTrading/` — DIPERTAHANKAN, tidak dihapus. Ini scaffolding untuk orchestrator live trading berkelanjutan, secara eksplisit menunggu "Strategy Engine Phase 14". Jangan diaktifkan/disambungkan sampai fase itu benar-benar tiba.
Execution Layer: `services/execution/engine.ts` vs `services/execution/executionEngine.ts`
Keputusan: digabung jadi satu file, basis dari `executionEngine.ts`.
Alasan: keduanya saling melengkapi, bukan murni duplikat.
`engine.ts` — kuat di position sizing (`StrategyDecision` + harga pasar → `ExecutionRequest`, pakai `TRADING_CONFIG.defaultTradeAmount`/`maxTradeAmount`/`order.minimumAmount`).
`executionEngine.ts` (v0.2.0, lebih baru) — kuat di validasi (`minimumConfidence` bisa dikonfigurasi, cek `quantity <= 0`, latency measurement asli pakai `performance.now()`).
Rencana konsolidasi:
`executionEngine.ts` jadi file yang dipertahankan.
Tambahkan method baru (mis. `executeDecision(decision, price, context)`) yang berisi logic position-sizing dari `engine.ts`, lalu delegasikan ke `execute()` yang sudah ada di `executionEngine.ts` untuk validasi + eksekusi.
Hapus `engine.ts` setelah `executeDecision()` terverifikasi menggantikan seluruh pemakaiannya.
Catatan proses konsolidasi
Migrasi di atas dikerjakan bertahap per sesi, bukan sekaligus — supaya risiko terhadap fitur yang sudah live (login, dashboard, cron, scanner) tetap terkendali. Urutan disarankan: mulai dari #3 (lingkup paling kecil, risiko paling rendah), lalu #2 (hapus `paperTrading/`, aman karena belum dipakai apapun), terakhir #1 (paling besar dampaknya, karena scanner yang live perlu dipindah hati-hati).
⚠️ REVISI: `services/paperTrading/`
Rekomendasi sebelumnya ("hapus paperTrading/, redundan") DITARIK/BATAL.
Ternyata folder ini jauh lebih lengkap dari yang diperkirakan (types.ts, index.ts,
orders.ts, tracker.ts, simulator.ts) dan kemungkinan besar TERHUBUNG ke:
src/pages/dashboard/paper-trading.tsx (halaman live)
src/pages/api/paper-trading/status.ts (API live)
src/services/firebase/paperTradingStore.ts (kemungkinan Firestore-backed, BUKAN in-memory)
JANGAN hapus folder ini sampai investigasi lengkap selesai — cek apakah
paperTradingStore.ts benar-benar persisten ke Firestore, dan apakah ini
sebenarnya sistem paper-trading yang aktif dipakai (terpisah dari
services/trading/paper.ts). Kemungkinan kesimpulan "trading/ jadi kanonik"
sebelumnya perlu ditinjau ulang.
Session Log — Build Stabilization & Architecture Audit
(Ringkasan kerja dari sesi debugging panjang. Baca ini dulu sebelum melanjutkan
supaya tidak mengulang investigasi atau kesalahan yang sudah pernah terjadi.)
Ringkasan apa yang sudah dikerjakan
Build & Deployment:
Puluhan bug TypeScript diperbaiki secara berurutan sampai `next build` lolos bersih di Vercel (barrel export yang hilang/salah, duplikasi tipe seperti `ExchangeHealth`/`StrategyAction`/`OHLC`, import path salah, syntax error `<` hilang saat copy-paste, dll)
`cron-scan.yml` diperbaiki (URL rusak `https://https://...`)
Masalah billing GitHub Actions diselesaikan
Firebase Auth, dashboard, Firestore data flow — terverifikasi live dan berfungsi
Exchange Layer (`services/exchange/`):
Sistem adapter (`IExchangeAdapter`, `BaseExchangeAdapter`) dilengkapi dengan method operasional (`getAccount`, `getBalance`, `placeOrder`, dll) — sengaja melempar `AdapterNotImplementedError` yang jelas untuk method yang belum diimplementasikan (BUKAN implementasi palsu)
Barrel `index.ts` untuk `adapters/`, `models/`, `errors/`, `utils/` dibuat lengkap
`services/execution/adapters/indodaxAdapter.ts` disambungkan ke `ExchangeManager`, termasuk mapping `OrderStatus` → `ExecutionStatus`
Execution Layer:
`execution/engine.ts` dan `execution/executionEngine.ts` sudah digabung jadi satu (`executionEngine.ts` v0.3.0) — method `executeDecision()` (position sizing dari `TRADING_CONFIG`) + `execute()` (validasi confidence/quantity + logging via `executionLogger`)
`execution/engine.ts` sudah dihapus
Strategy Engine — Review Mendalam (`services/strategy/`):
3 strategi (`auraTrend`, `emaCrossover`, `momentum`) di-review formula & bobotnya secara matematis:
`auraTrend`: paling matang — filter pasar → exit priority → entry (efektif butuh 4/5 indikator) → validasi skor independen kedua (`strategyScore`)
`momentum`: secara tidak sengaja jadi "unanimous gate" (butuh 3/3 indikator setuju, bukan voting mayoritas seperti niat desainnya)
`emaCrossover`: paling berisiko whipsaw (1 kondisi tunggal, rawan tergerus fee di pasar sideways)
Bug terbuka yang PENTING dan BELUM diperbaiki: ketiga strategi tidak memeriksa posisi aktual sebelum mengeluarkan sinyal SELL — bisa SELL walau belum pernah BUY. `StrategyContext.position` sudah ada di `types.ts` tapi tidak pernah dialirkan ke `execute()` (signature-nya cuma terima `features`, tidak terima context/posisi).
Indicators (`services/indicators/`):
Barrel `index.ts` dilengkapi export MACD/ATR/ADX/Stochastic (sebelumnya cuma EMA/SMA/RSI/Bollinger)
Konflik `interface OHLC` (didefinisikan identik di `atr.ts`, `adx.ts`, `stochastic.ts`) diselesaikan — `atr.ts` jadi sumber tunggal, `adx.ts`/`stochastic.ts` import dari situ
Duplikasi ditemukan (belum dibereskan): `ema.ts` vs `movingAverage.ts` (sama persis), `bollinger.ts` vs `bollingerBands.ts` (beda file, fungsi nama sama `calculateBollingerBands`)
Formula MACD, ATR, ADX, Stochastic sudah diverifikasi benar secara matematis (standar textbook)
App Router Layout:
Ditemukan: `src/app/layout.tsx` (root App Router) punya header/footer custom sendiri, TIDAK pakai `layouts/Header.tsx`/`Footer.tsx`, dan awalnya tidak ada sidebar sama sekali
Fix: `SidebarAppRouter.tsx` (pakai `usePathname` dari `next/navigation`, bukan `next/router`) dibuat dan disambungkan LANGSUNG ke `app/layout.tsx` (bukan wrap per-halaman, supaya tidak dobel header/footer)
Belum selesai: penyamaan visual antara desain header Pages Router vs App Router (beda desain, disengaja ditunda)
⚠️ Investigasi terbuka — JANGAN diasumsikan selesai
`services/paperTrading/` vs `services/trading/paper.ts`: Rekomendasi awal sesi ini ("hapus `paperTrading/`, redundan & in-memory") SALAH/DITARIK. Setelah dicek lebih lanjut, `services/paperTrading/` ternyata punya struktur lengkap (`types.ts`, `index.ts`, `orders.ts`, `tracker.ts`, `simulator.ts`) dan kemungkinan besar terhubung ke:
`src/pages/dashboard/paper-trading.tsx` (halaman live, ada di menu sidebar)
`src/pages/api/paper-trading/status.ts` (API endpoint)
`src/services/firebase/paperTradingStore.ts` (kemungkinan Firestore-backed — BUKAN in-memory seperti yang diasumsikan dari `engine.ts` versi lama)
Yang perlu dilakukan sebelum ambil keputusan apapun soal folder ini:
Baca isi `paperTradingStore.ts`, `paper-trading.tsx`, `index.ts`, `status.ts`
Pastikan apakah ini sistem paper trading yang AKTIF dipakai user (terpisah dari `trading/paper.ts`), atau memang legacy yang sudah digantikan
BARU putuskan konsolidasi — jangan hapus dulu sebelum ini jelas
Roadmap menuju Real Trading
Tahap	Status
1	Gabungkan `execution/engine.ts` + `executionEngine.ts`	✅ Selesai
2	Investigasi & putuskan `paperTrading/` vs `trading/paper.ts`	🔄 Sedang berjalan
3	Implementasi private API Indodax asli (HMAC, `getBalance`, `placeOrder`, dll di `IndodaxAdapter`)	⏳ Belum — paling kritis, menyangkut API key & uang asli
4	Perbaiki position-awareness di `auraTrend`/`emaCrossover`/`momentum`	⏳ Belum
5	Pastikan `RISK_CONFIG` (stop loss, max exposure, max daily loss, emergency stop) benar-benar divalidasi di jalur eksekusi	⏳ Belum — saat ini belum ada validasi risk config di `ExecutionEngine`/`TradingEngine`
6	Testing menyeluruh mode PAPER dengan strategi live beberapa hari/minggu	⏳ Belum
7	Aktifkan `BOT_MODE=live` dengan nominal kecil	⏳ Belum
Cara pakai log ini untuk sesi Claude berikutnya
Sebelum menyarankan perubahan besar, baca dulu seluruh bagian ini + "Known Duplication" di atas. Jangan re-investigasi dari nol hal yang statusnya sudah "Selesai" di atas, dan jangan berasumsi soal `paperTrading/` sebelum item investigasi terbuka itu dijawab tuntas.
Update — sesi lanjutan (v0.1.2 Alpha): RiskManager wiring, regresi static-route, fitur Trade Amount slider
RiskManager tersambung ke jalur live (`services/trading/engine.ts` v0.0.7):
Sebelumnya `RiskManager`/`RISK_CONFIG` sudah lengkap (stop loss, take profit, max exposure, dst) tapi nol referensi dari `trading/engine.ts` — DecisionEngine murni EMA/RSI, tidak sadar harga SL/TP sama sekali. Sekarang: setiap siklus, kalau posisi terbuka, `riskManager.evaluate({buyPrice, currentPrice, inPosition})` dicek LEBIH DULU, sebelum tanya `DecisionEngine`. Kalau `shouldStopLoss`/`shouldTakeProfit` true → paksa SELL, DecisionEngine di-skip. Field baru `riskTriggered: boolean` ditambahkan ke `TradingEngineResult` + log, supaya kelihatan di histori mana SELL karena strategi vs karena kena SL/TP.
Bug lama regresi lagi — sudah diperbaiki ulang: `/api/bot`, `/api/health`, `/api/settings` (App Router wrapper di `src/app/api/*/route.ts`) sempat kembali ke bug lama (di-cache statis, handler benar-benar tereksekusi saat `next build` karena wrapper tidak punya `export const dynamic = "force-dynamic"` sendiri — re-export saja tidak membawa config itu). Kemungkinan wrapper ini sempat ditulis ulang oleh sesi lain tanpa tahu soal fix sebelumnya. Kalau nemu wrapper App Router baru yang cuma `import {GET} from ...; export {GET};` tanpa `export const dynamic`/`runtime` di atasnya — itu bug ini lagi, langsung tambahkan 2 baris itu.
Fitur baru: Trade Amount bisa diatur lewat slider di `/settings/risk` (Rp10.500–Rp25.000), tersimpan Firestore, real-time tanpa redeploy:
File baru `services/firebase/settingsService.ts` — `getBotSettings()`/`updateBotSettings()`, collection `bot_settings/default`, pola sama seperti `botState.ts` (Admin SDK, bukan Client SDK).
`api/settings/service.ts` — `getSettings()` sekarang benar-benar baca Firestore (sebelumnya cuma `return DEFAULT_SETTINGS` statis, stub v0.0.1). Ditambah `saveSettings(partial)`.
`api/settings/route.ts` + wrapper `app/api/settings/route.ts` — ditambah handler `PUT`.
`services/trading/paper.ts` — `buy()` sekarang ambil `tradeAmountIdr` dari `getBotSettings()`, bukan `BOT_CONFIG.defaultTradeAmount` (env var) lagi. Catatan: `stopLossPrice`/`takeProfitPrice` di sync ke `paperTradingStore` masih pakai `BOT_CONFIG.stopLoss`/`.targetProfit` (env var) — belum ikut dipindah ke settings dinamis, di luar scope perubahan ini.
`pages/settings/risk.tsx` — slider interaktif untuk `tradeAmountIdr`. Stop Loss/Take Profit/Max Position di halaman yang sama masih read-only (sumbernya `RISK_CONFIG` env var, belum ada UI untuk itu).
Belum dikerjakan / catatan terbuka:
`RiskManager.validateTradeAmount(amount)` di `services/trading/risk.ts` kemungkinan bug lama: membandingkan `amount` (nominal trade, IDR) dengan `RISK_CONFIG.maxOpenPosition` (jumlah posisi maksimal) — dua satuan berbeda, method ini kemungkinan tidak pernah dipanggil di jalur manapun (perlu diverifikasi) jadi belum terasa dampaknya. Belum diperbaiki, sengaja tidak disentuh karena di luar scope task saat ditemukan — tanya pemilik project sebelum ubah formula.
Stop Loss / Take Profit / Max Position belum bisa diatur dari UI (masih env var only) — kalau mau dibuatkan slider serupa, tinggal ikuti pola `tradeAmountIdr` di atas.
Update — sesi audit Settings API + awal implementasi Indodax Private API
Bug build diperbaiki: `src/api/settings/route.ts` self-import.
File ini mengimpor `GET`/`PUT` dari dirinya sendiri lalu mendefinisikan ulang keduanya di bawahnya — `PUT redefined`. Fix: hapus 2 baris self-import (`import { GET, PUT } from "@/api/settings/route"; export { GET, PUT };`), sisakan definisi asli yang manggil `getSettings()`/`saveSettings()`.
Bug terkait ditemukan sekaligus: wrapper `src/app/api/settings/route.ts` cuma re-export `GET`, tidak `PUT`.
Kalau tidak diperbaiki bareng, slider Trade Amount tetap gagal simpan (404/405) walau build sudah lolos, karena App Router tidak tahu route ini punya handler `PUT`. Fix: tambahkan `PUT` ke import & export di wrapper.
Audit `IndodaxAdapter` / private API Indodax — task paling kritis, BELUM dikerjakan:
Verifikasi langsung ke kode (lihat koreksi di "Live Trading Safety" di atas) — private API Indodax (HMAC signing, `getBalance`, `placeOrder`, `getOrder`, `cancelOrder`) belum ada implementasinya sama sekali di `IndodaxAdapter`. Yang sudah dikonfirmasi ADA dan siap dipakai sebagai fondasi:
`services/exchange/adapters/base.ts` — `IExchangeAdapter` interface lengkap (semua method operasional sudah punya signature) + `BaseExchangeAdapter` dengan default `AdapterNotImplementedError` per method (pola: jangan pura-pura berhasil).
Models lengkap: `models/account.ts` (`ExchangeAccount`), `models/balance.ts` (`Balance`, `AccountBalance`), `models/order.ts` (`Order`, `OrderStatus`), `models/trade.ts` (`Trade`).
Errors: `errors/ExchangeError.ts` (base, punya `recoverable`/`severity`/`timestamp`/`toJSON()`), `errors/AuthenticationError.ts` (extends `ExchangeError`), `errors/NetworkError.ts`, `errors/RateLimitError.ts` (dipakai `public/client.ts`).
`services/exchange/public/client.ts` — pola HTTP client (`PublicClient` base class + `IndodaxPublicClient`), base URL `https://indodax.com`, GET dengan `AbortController`/timeout, error mapping ke `RateLimitError`/`NetworkError`. Private client (`services/exchange/private/`, belum ada) sebaiknya ikuti pola/gaya yang sama.
`config/trading.ts` — `TRADING_CONFIG` (mode paper/live, pair, trade amount, order config, fee) sudah ada, baca dari env var `BOT_*`.
`RequestSigner` (HMAC-SHA512) — TIDAK ada di repo, meski klaim sebelumnya bilang "siap pakai". Harus dibuat dari nol. Referensi resmi: Indodax Trade API — endpoint `POST https://indodax.com/tapi`, header `Key` (API key) + `Sign` (HMAC-SHA512 dari `totalParams` = query string + request body, pakai secret key), plus parameter `timestamp`/`recvWindow` (atau `nonce` versi lama, integer selalu naik).
Keputusan arsitektur TERBUKA — belum diputuskan, jangan asumsikan:
Kredensial Indodax (API key + secret) akan diinput per-user lewat dashboard, dan satu user bisa punya multi-akun Indodax. Ini tidak cocok dengan pola `IndodaxAdapter` saat ini yang diekspor sebagai singleton (`export default indodaxAdapter`, satu instance global) dan `IExchangeAdapter` interface yang method-nya (`getBalance()`, `placeOrder(order)`, dll) tidak menerima parameter kredensial sama sekali.
Dua opsi yang diidentifikasi (belum dipilih):
Opsi A — Adapter per-akun: `IndodaxAdapter` terima `{apiKey, secretKey}` di constructor, instance baru dibuat per-akun saat butuh operasi private. Singleton lama tetap untuk publik/health-check saja.
Opsi B — Kredensial per-panggilan: ubah signature `IExchangeAdapter` supaya tiap method terima parameter kredensial, instance tetap satu. Dampak lebih luas karena `services/execution/adapters/indodaxAdapter.ts` sudah delegasi ke adapter ini.
JANGAN mulai menulis `RequestSigner`/private client/`IndodaxAdapter` real sebelum keputusan A/B ini diambil oleh pemilik project — menyangkut struktur data kredensial per-user yang akan dipakai di banyak file turunan.
Keamanan — eskalasi prioritas:
Isu lama (`IndodaxAccountManager` simpan API key/secret plaintext ke Firestore, tanpa `firestore.rules`) yang sebelumnya "belum mendesak karena belum tersambung ke eksekusi asli" sekarang jadi prioritas tinggi — begitu `IndodaxAdapter` bisa `placeOrder`/`getBalance` pakai kredensial dari Firestore, plaintext storage ini jadi jalur pencurian API key trading/withdraw milik semua user. Rekomendasi: kerjakan enkripsi server-side (lihat bagian "Keamanan" di atas) bersamaan atau sebelum private API ini live, bukan sesudahnya.
Untuk BOT_OWNER_UID, cara dapatnya: buka Firebase Console → Authentication → Users, cari akun kamu (yang dipakai login ke dashboard AutoIDX), copy kolom User UID-nya.
Untuk ACCOUNT_ENCRYPTION_KEY, saya generate sekarang biar tinggal pakai:
Ini key-nya (32 byte, format hex):
[REDACTED -- key ini SUDAH BOCOR, WAJIB di-rotate, lihat peringatan keamanan di atas dokumen]
Key final (sudah saya verifikasi persis 64 karakter):
[REDACTED -- key ini SUDAH BOCOR, WAJIB di-rotate, lihat peringatan keamanan di atas dokumen]
Langkah selanjutnya:
Di Vercel, set env var ACCOUNT_ENCRYPTION_KEY = key di atas
Set env var BOT_OWNER_UID = User UID kamu dari Firebase Console → Authentication
Redeploy (otomatis kalau kamu commit sesuatu, atau trigger manual redeploy di Vercel)
Baru buka /dashboard/settings, masukkan API Key & Secret Key Indodax kamu lewat form "Akun Trade API Indodax"
Setelah itu tersimpan (statusnya "Aktif"), bot masih tetap paper trading sampai kamu secara eksplisit set BOT_MODE=live dan BOT_LIVE_CONFIRM=true barengan di Vercel — jangan lupa itu langkah terakhir sebelum benar-benar pakai uang asli.
Simpan key enkripsi itu baik-baik (misal di password manager) — kalau hilang, semua API key/secret yang sudah tersimpan di Firestore tidak akan bisa didekripsi lagi.
Update — BUILD 100% BERSIH TERCAPAI (lanjutan sesi di atas)
`npm run build` sudah lolos total (TypeScript compile + type-check + static generation semua route), terverifikasi di container Claude maupun konfirmasi Raka di Vercel. Ini pencapaian penting: v0.0.1 Alpha yang stabil sudah tercapai.
Pekerjaan tambahan sesi ini (setelah build pertama kali hijau)
Menuju live trading — atas permintaan eksplisit Raka ("target kita menuju live trading beneran"):
Position-awareness di strategi aktif (`core/strategyEngine.ts` family) — sebelumnya `auraTrend.ts`/`emaCrossover.ts`/`momentum.ts` bisa return `SELL` tanpa tahu apakah sedang punya posisi. Sekarang parameter `position:"NONE"|"LONG"` mengalir dari `strategy/engine.ts` → `manager.ts` → `core/strategyEngine.ts` → tiap strategi, default `"NONE"` (fail-safe: kalau lupa diisi, otomatis tidak akan SELL). 6 file diperbaiki: `core/strategyEngine.ts`, `manager.ts`, `engine.ts`, `auraTrend.ts`, `emaCrossover.ts`, `momentum.ts`.
Keputusan arsitektur eksekusi: direkomendasikan `services/trading/` sebagai basis kanonik (bukan `execution/` atau `liveTrading/` yang scaffolding besar tapi belum tersambung apa-apa) — karena `services/trading/` satu-satunya yang sudah terbukti jalan end-to-end (Firebase-connected, position-aware via `decision.ts`).
Validasi RISK_CONFIG sebelum eksekusi (sebelumnya nol validasi sama sekali di `services/trading/engine.ts`) — dikerjakan kolaboratif dengan sesi Claude lain secara paralel:
`emergencyStop` — kill switch, dicek paling prioritas
Stop-loss/take-profit paksa, terpisah dari sinyal strategi (`RiskManager.evaluate()` di `trading/risk.ts`, sekarang benar-benar dipanggil dari `engine.ts`)
Batas rugi harian (`maxDailyLossPercent`) via `firebase/riskState.ts` (file baru)
Cooldown antar trade
Max exposure per trade
Live trading dua-gerbang: `TRADING_CONFIG.mode === "live"` DAN `process.env.BOT_LIVE_CONFIRM === "true"` — sengaja dua syarat terpisah supaya tidak ada yang "kepencet" masuk mode live tanpa sadar.
Bug diperbaiki di `trading/risk.ts`: `validateTradeAmount()` sebelumnya salah bandingkan `amount` dengan `RISK_CONFIG.maxOpenPosition` (itu jumlah posisi, bukan nominal) — seharusnya `BOT_CONFIG.maxTradeAmount`.
`BOT_CONFIG.startingBalance` ditambahkan (belum ada sebelumnya, dibutuhkan untuk hitung persentase exposure/rugi harian).
Masih ada gap: `RISK_CONFIG.maxOpenPosition` (batas jumlah posisi terbuka lintas SEMUA pair) — infrastrukturnya sudah dibuat (`getOpenPositionsCount()` di `botState.ts`) tapi belum dipanggil dari `engine.ts`. Perlu ditambahkan sebelum benar-benar live.
Live order execution asli (`services/trading/live.ts`, file baru) + `IndodaxClient.getInfo()`/`trade()` (method baru di `liveTrading/exchange/indodaxClient.ts`) — order asli lewat private Trade API Indodax, market order only. Catatan dari pembuatnya: response SELL dari Indodax belum ada contoh resmi di dokumentasi (cuma BUY), jadi field-nya diasumsikan simetris dengan fallback ke harga referensi kalau field tidak ditemukan — wajib dicek manual di `activity_logs` setelah transaksi live pertama untuk konfirmasi field response yang benar.
🔴 Bug serius ditemukan & diperbaiki — Client SDK vs Admin SDK di server:
`firebase/riskState.ts` (baru dibuat) dan `firebase/botState.ts` (sudah lama ada, dipakai di MANA-MANA untuk tracking posisi) keduanya sempat pakai Client SDK Firestore (`firebase/firestore`) padahal dipanggil dari server (cron `/api/cron/scan.ts`). Di server, `request.auth` selalu `null`, jadi kalau Firestore Security Rules mensyaratkan auth, read/write gagal diam-diam — masuk `catch`, balik ke nilai default, terlihat jalan tapi sebenarnya tidak pernah benar-benar baca/tulis data asli. Ini sama persis pola yang sudah pernah diperbaiki di `paperTradingStore.ts` sebelumnya, tapi luput di 2 file ini.
Sudah diperbaiki — keduanya sekarang pakai Admin SDK (`adminDb` dari `@/services/firebase/admin`), dikonfirmasi aman karena dicek dulu: tidak ada komponen client (`.tsx`) yang mengimpor kedua file ini, semua pemakainya di `services/trading/*` (server-only).
Perhatian untuk sesi berikutnya kalau bikin file firebase baru: Admin SDK sintaksnya beda dari Client SDK —
`snapshot.exists` (properti) bukan `snapshot.exists()` (fungsi)
`FieldValue.serverTimestamp()` dari `firebase-admin/firestore`, bukan `serverTimestamp()` dari `firebase/firestore`
Kalau file baru akan dipanggil dari API route/cron (server), defaultnya pakai Admin SDK kecuali ada alasan kuat pakai Client SDK (misal benar-benar dipanggil dari komponen client/browser).
Status menuju live trading (per akhir sesi ini)
✅ Build bersih, position-awareness diperbaiki, validasi risk terpasang (kecuali maxOpenPosition), live execution path ada, bug Client/Admin SDK diperbaiki.
❌ Belum: `maxOpenPosition` belum disambungkan ke `engine.ts`. Belum ada uji coba end-to-end nyata (paper→live pertama kali). `firestore.rules` belum di-review (item lama, masih terbuka). Field response SELL Indodax di `live.ts` masih asumsi, belum terverifikasi dengan transaksi asli.
Sebelum benar-benar aktifkan `BOT_LIVE_CONFIRM=true` di Vercel: selesaikan dulu `maxOpenPosition`, dan sangat disarankan jalankan minimal satu siklus BUY+SELL manual di livetrading dengan nominal sekecil mungkin untuk verifikasi field response SELL yang sebenarnya dari Indodax.
Session Log 2 — Live Trading Wiring & Firestore Settings
(Lanjutan dari "Session Log" di atas. Baca dulu sebelum melanjutkan.)
Resolusi investigasi terbuka sebelumnya
`services/paperTrading/` vs `services/trading/paper.ts`: Investigasi ini akhirnya TIDAK dituntaskan sampai kesimpulan akhir (sesi terinterupsi oleh temuan live-trading yang lebih mendesak). Statusnya TETAP "jangan diasumsikan selesai" — kedua sistem masih ada, belum dipastikan mana yang aktif dipakai. Lanjutkan investigasi ini di sesi berikutnya sebelum mengambil keputusan konsolidasi.
Temuan besar: Live Trading sudah diimplementasikan (real money)
Ditemukan bahwa sistem live trading sudah dibangun (oleh sesi Claude lain) jauh lebih lengkap dari perkiraan:
Arsitektur kredensial:
API Key/Secret Indodax disimpan terenkripsi (AES-256-GCM) di Firestore, per-user (`users/{uid}/indodaxAccounts`), lewat `src/pages/api/settings/indodax-accounts.ts` (server-side, wajib Firebase ID Token). Bisa lebih dari 1 akun, salah satu ditandai `isActive`.
`src/services/firebase/indodaxAccountsAdmin.ts` — `getActiveIndodaxAccount()` ambil & dekripsi akun aktif milik `BOT_OWNER_UID` (env var, uid pemilik bot).
`src/services/liveTrading/exchange/indodaxClient.ts` — `IndodaxClient` class, constructor terima `{apiKey, secretKey}` eksplisit (BUKAN baca env var sendiri lagi). HMAC-SHA512, `Key`/`Sign` header, `timestamp`+`recvWindow` — sudah diverifikasi SESUAI dokumentasi resmi Indodax.
`src/services/trading/live.ts` — `LiveTradingService`, method `getClient()` ambil akun aktif dulu baru bikin `IndodaxClient`. `buy()` cek saldo asli via `getInfo()` sebelum order, `sell()` butuh `amount` (coin quantity) eksplisit dari posisi tercatat.
Firestore Bot Settings (sumber kebenaran konfigurasi, BUKAN env var):
`src/api/settings/types.ts` — `BotSettings { version, mode: "paper"|"live", enabled, tradeAmountIdr, targetProfitPercent, stopLossPercent, maxOpenPositions, scanIntervalMinutes, pairs: string[] }`
`src/services/firebase/settingsService.ts` — `getBotSettings()` / `updateBotSettings()`, collection `bot_settings/default`.
Diedit dari halaman Settings dashboard, tanpa perlu redeploy.
Format `pairs` di Firestore TANPA underscore (`"btcidr"`), beda dari format internal sistem lain (`"btc_idr"`) — WAJIB dinormalisasi lewat `PairValidator.normalize()` sebelum dipakai ke scanner/candles/dst.
Perbaikan yang sudah diterapkan sesi ini
`indodaxClient.ts` — fix syntax error `Promise<>` yang hilang tanda `<` (sempat 2x kejadian di file berbeda, pola sama seperti bug copy-paste sebelumnya).
`riskState.ts` — pindah dari Client SDK ke Admin SDK (bug sama seperti yang pernah diperbaiki di `botState.ts`: Client SDK di server selalu di-block Firestore Security Rules diam-diam, `maxDailyLossPercent` sebelumnya TIDAK PERNAH benar-benar tervalidasi).
`engine.ts` (v0.1.1) — konsolidasi besar:
Ambil `getBotSettings()` SEKALI di awal `run()`, dipakai konsisten untuk validasi risk-gate maupun eksekusi (`tradeAmountIdr` dioper eksplisit ke `paper.ts`/`live.ts`, bukan masing-masing fetch sendiri secara terpisah yang berisiko tidak sinkron).
`allowAutoTrade` → `settings.enabled` (Firestore), `maxOpenPosition` dikembalikan setelah sempat hilang di versi sebelumnya.
Emergency stop (`RISK_CONFIG.emergencyStop`, env var) HANYA blokir BUY baru — SELL (termasuk stop-loss/take-profit paksa) TIDAK PERNAH diblokir, supaya bot selalu bisa melindungi modal.
`maxExposurePercent` & `maxDailyLossPercent` sekarang pakai saldo ASLI Indodax (lewat `getActiveIndodaxAccount()` + `IndodaxClient.getInfo()`) saat mode live — sebelumnya salah pakai saldo paper trading bahkan saat live (bug serius, sudah diperbaiki).
Dual-gate live mode DIPERTAHANKAN: `settings.mode === "live"` (Firestore, editable UI) DAN `BOT_LIVE_CONFIRM === "true"` (env var, butuh redeploy) — supaya live trading TIDAK PERNAH aktif hanya karena seseorang mengubah sesuatu di dashboard.
`paper.ts` & `live.ts` — `buy()` terima `tradeAmountIdr` eksplisit opsional dari caller; kalau diisi, dipakai apa adanya (tidak fetch ulang settings sendiri) — menghilangkan celah "validasi cek angka A, eksekusi pakai angka B".
`scheduler/cron.ts` (v0.1.0) — daftar pair sekarang dari `BotSettings.pairs` (Firestore, editable dari Settings UI), BUKAN lagi env var statis. Dinormalisasi lewat `PairValidator.normalize()`.
Modul baru yang ditemukan & diperbaiki (barrel export hilang / duplikasi tipe / field salah — pola yang sama berulang seperti sesi sebelumnya):
`services/diagnostics/` — `DiagnosticsReport` field flat, bukan nested `.analysis`.
`services/observability/` — barrel hilang export untuk 3 file yang belum diimplementasikan (`logging.ts`, `metrics.ts`, `telemetry.ts` — sengaja di-skip, belum dibuat).
`services/pipeline/` — `PipelineContext` duplikat (`pipelineStage.ts` vs `pipelineContext.ts`, digabung jadi satu sumber), `PipelineBuilder.build()` lupa isi field wajib `id`/`version`, `pipelineManager.ts` belum ada (di-skip di barrel).
Status keamanan SAAT INI
`BOT_LIVE_CONFIRM=false` di Vercel (sengaja dimatikan sampai semua fix di atas ter-commit & diverifikasi build sukses).
Kode live trading belum pernah sukses ter-deploy sampai sesi ini (selalu ada build error yang menghalangi) — jadi belum ada order asli yang pernah tereksekusi.
JANGAN aktifkan `BOT_LIVE_CONFIRM=true` sampai: (a) build sukses total, (b) sudah dites di mode paper beberapa siklus dengan log yang masuk akal, (c) investigasi `paperTrading/` vs `trading/paper.ts` yang masih tertunda sudah dituntaskan.
Roadmap update
Tahap	Status
Konsolidasi execution/engine.ts + executionEngine.ts	✅ Selesai
Investigasi paperTrading/ vs trading/paper.ts	🔄 Masih tertunda (JANGAN diasumsikan selesai)
Live trading Indodax (HMAC, kredensial per-akun, dll)	✅ Kodenya sudah ada & diperbaiki, BELUM pernah dites nyata (BOT_LIVE_CONFIRM masih false)
RISK_CONFIG validasi di jalur eksekusi	✅ Lengkap (emergencyStop, allowAutoTrade/enabled, cooldown, maxOpenPosition, maxTradeAmount, maxExposurePercent, maxDailyLossPercent — semua tersambung & pakai saldo asli saat live)
Position-awareness strategi (auraTrend dkk)	⏳ Belum — CATATAN: strategi ini kemungkinan besar TIDAK dipakai jalur live sekarang (jalur live pakai `DecisionEngine` sederhana di `services/trading/decision.ts`, isinya belum pernah direview)
Testing menyeluruh mode PAPER	⏳ Belum dimulai serius
Aktifkan BOT_MODE=live nominal kecil	⏳ Belum — tunggu semua di atas tuntas
Multi-pair
Sudah didukung penuh via `BotSettings.pairs` (Firestore, edit dari Settings UI, contoh saat ini: `btcidr`, `ethidr`, `solidr`). Rencana lanjutan: fetch daftar SEMUA pair IDR yang tersedia di Indodax (`/api/pairs`, endpoint publik) supaya opsi di UI Settings otomatis lengkap & selalu update — belum dikerjakan.
✅ RESOLVED: `services/paperTrading/` vs `services/trading/paper.ts`
Keputusan final: `services/trading/paper.ts` adalah sistem aktif. `services/paperTrading/` ORPHAN, aman dihapus.
Bukti konklusif:
Halaman live `/dashboard/paper-trading` (`src/pages/dashboard/paper-trading.tsx`) fetch dari `/api/paper-trading/status`.
`src/pages/api/paper-trading/status.ts` baca langsung dari koleksi Firestore `paper_portfolio/default`, `paper_positions`, `paper_trade_logs`.
Ketiga nama koleksi itu PERSIS sama dengan yang ditulis `paperTradingStore.ts` (`savePaperPortfolio`, `savePaperPosition`, `logPaperTrade`) — yang dipakai `services/trading/paper.ts`.
Search menyeluruh: TIDAK ADA file di luar folder `services/paperTrading/` yang mengimpornya (`account.ts`, `engine.ts`, `index.ts`, `orders.ts`, `simulator.ts`, `tracker.ts`, `types.ts` — semua orphan).
Tindakan: folder `src/services/paperTrading/` boleh dihapus kapan saja. Bukan lagi item "jangan diasumsikan selesai" — sudah final.
Claude Development Guide
Project: AURA Trade OS
Version: 0.1.2 Alpha
Terakhir diaudit: sesi build-fix marathon (lihat "Session Log" di bawah)
Cara Pakai Dokumen Ini (untuk Claude sesi/akun lain)
Project ini dikerjakan lintas beberapa akun Claude berbeda + ChatGPT, secara paralel, oleh satu orang (Raka) yang bekerja hanya lewat GitHub browser UI + Vercel dashboard (tidak ada terminal/git lokal).
Aturan wajib sebelum menyentuh kode apapun di sini:
Jangan percaya dokumen manapun (termasuk file ini) tanpa verifikasi langsung ke kode. Riwayat project ini penuh dokumen progress yang mengklaim status lebih maju dari kenyataan.
Selalu minta build log Vercel terbaru di awal sesi, atau clone repo dan jalankan `npm run build` sendiri untuk tahu persis di mana build berhenti.
Cek dulu apakah sebuah engine/service/type sudah ada sebelum membuat yang baru — project ini sudah berkali-kali punya implementasi paralel untuk konsep yang sama (lihat tabel "Known Duplication").
Ikuti seluruh "Development Principles" di bawah — ini bukan saran, ini sudah terbukti mencegah kelas bug yang sama berulang.
Project Overview
AURA Trade OS adalah platform trading cryptocurrency berbasis TypeScript untuk exchange Indodax.
Tujuan utama: Realtime Market Engine, Technical Indicator Engine, Strategy Engine, Backtesting, Paper Trading, Live Trading, AI Assisted Trading, Dashboard Monitoring.
Target deployment: GitHub → Vercel, database Firebase.
Technology Stack
Frontend: Next.js (App Router, kanonik), React, TypeScript, Tailwind CSS
Backend: Vercel Functions
Database: Firebase Firestore
Realtime: Indodax WebSocket
AI: OpenAI, Claude/Anthropic, Gemini (REST fetch langsung), DeepSeek
Project Architecture (alur data yang seharusnya)
Development Principles
TypeScript First
Jangan JavaScript. Typing jelas. Hindari `any` kecuali benar-benar perlu.
Modular Architecture
Satu folder satu tanggung jawab. Jangan campur logika antar modul.
Single Responsibility
Satu file satu tanggung jawab (`orderExecutor.ts` hanya kirim order, bukan juga hitung indikator).
Shared Types — PALING SERING DILANGGAR
Interface bersama WAJIB di `types.ts` folder tersebut. Kalau tipe (mis. `OrderSide`, `StrategyDecision`, `TradeAction`) sudah ada di `types.ts`, file lain WAJIB `import type` dari sana, bukan menulis ulang union type/interface yang sama.
Ini sudah menyebabkan build gagal berkali-kali karena TypeScript menganggap dua definisi bernama sama sebagai tipe berbeda saat barrel-export bersamaan. Contoh nyata yang baru saja diperbaiki: `StrategyDecision` didefinisikan ulang di `strategy/core/strategyEngine.ts` (tanpa field `riskLevel`) terpisah dari versi kanonik di `strategy/types.ts` — 5 file harus diperbaiki untuk menyatukannya kembali.
Sebelum redefine type/interface: cek dulu `types.ts`, `models/`, `core/` folder terkait — apakah sudah ada versi lain dengan nama sama.
Barrel Export
Setiap module utama wajib punya `index.ts` sejak folder dibuat, bukan belakangan. Folder tanpa `index.ts` yang di-`export *` dari barrel atas akan gagal build ("Cannot find module").
Configuration
Jangan hardcode API Key/Secret/Trading Pair/Confidence/Fee/Position Size. Selalu lewat config atau Environment Variables.
Environment Variables
Seluruh secret HANYA di Vercel Project Settings. Jangan buat file `.env`/`.env.local`/`.env.example` — pernah dua kali menyebabkan kebocoran kredensial live (Indodax API key/secret, Firebase Admin private key) karena ter-commit ke repo publik.
Referensi nama variabel (dokumentasi murni, tanpa nilai asli): `docs/environment-variables.md`
Catatan penting: nama variabel secret Indodax yang BENAR adalah `INDODAX_SECRET_KEY` — bukan `INDODAX_SECRET`. Sempat ada mismatch antara `src/lib/validators/env.ts` (baca `INDODAX_SECRET`) dan `src/services/liveTrading/exchange/indodaxClient.ts` (baca `INDODAX_SECRET_KEY`, yang benar-benar dipakai). Sudah diperbaiki — kalau Vercel kamu masih pakai nama lama, ganti.
GitHub Actions (`ci.yml`, `deploy.yml`) TIDAK otomatis mewarisi Environment Variables dari Vercel. Kalau ada workflow yang jalankan `npm run build`/`type-check` sendiri, env vars yang dibutuhkan (terutama `NEXT_PUBLIC_FIREBASE_*`) harus di-set terpisah sebagai GitHub Secrets.
Logging & Error Handling
Jangan `console.log()` untuk production — pakai Logger Service proyek. Semua async function pakai try/catch atau Result Object, jangan biarkan Promise gagal tanpa penanganan.
Import Rules
`import type { X } from "../types"` untuk tipe.
`export { default as X } from "./y"` HANYA re-export, TIDAK membuat binding lokal — kalau nama itu juga dipakai di file yang sama, harus di-`import` biasa terpisah.
Type assertion (`as X`) tidak boleh memulai baris baru setelah chained method call, karena Automatic Semicolon Insertion memutus expression jadi syntax error. Taruh `as X` di baris yang sama.
Naming Convention
Class `PascalCase` · Function `camelCase` · Constant `UPPER_CASE` · File `camelCase.ts`
Nama file harus persis, tanpa spasi nyempil. File seperti `" index.ts"` (ada spasi tak kasat mata) gagal di-resolve module bundler meski terlihat identik di GitHub UI. (Kasus nyata: `services/exchange/adapters/ index.ts` — sudah diperbaiki jadi `index.ts`.)
Trading Principles
Jangan pernah melewati Risk Layer.
Order tidak boleh dieksekusi apabila: confidence di bawah minimum · exposure melebihi batas · position limit terlampaui · saldo tidak cukup · health monitor critical.
Live Trading Safety — WAJIB DIBACA SEBELUM SENTUH KODE EKSEKUSI
Ada tiga jalur eksekusi order paralel di codebase ini (hasil kerja beberapa tool AI berbeda tanpa koordinasi):
`services/exchange/adapters/indodax.ts` — `placeOrder()` sudah dikunci: menolak eksekusi kecuali `TRADING_CONFIG.mode === "live"`.
`services/execution/adapters/indodaxAdapter.ts` — delegasi ke nomor 1.
services/liveTrading/exchange/orderExecutor.ts — client HTTP terpisah sendiri (indodaxClient.ts, langsung ke https://indodax.com/tapi). Sudah ada pengaman mode paper/live, terverifikasi memblokir sebelum request asli terkirim.
⚠️ KOREKSI (audit terbaru): klaim sebelumnya bahwa services/exchange/adapters/indodax.ts → placeOrder() "sudah dikunci" adalah salah. Verifikasi langsung ke kode menunjukkan IndodaxAdapter di services/exchange/adapters/indodax.ts hanya berisi initialize(), start(), stop(), health() — semuanya cuma pakai publicClient (market data publik). Tidak ada implementasi placeOrder, getBalance, atau method private lainnya sama sekali — jadi bukan "dikunci aman", tapi memang belum ditulis. RequestSigner (HMAC-SHA512) yang disebut "siap pakai" juga belum ada di repo.
Status saat ini (per audit terakhir): bot berjalan mode paper trading, API key production belum diisi. Kedua jalur di atas yang aktif (1 dan 3) sudah punya pengaman. Belum ada logic position-sizing yang menghitung dari saldo/exposure asli — `execution/engine.ts` masih punya `quantity: 0` dengan TODO(SAFETY) di jalur ketiga yang belum tersambung.
Sebelum mengklaim "live trading siap" ke user: telusuri end-to-end sendiri, jangan percaya klaim dokumen atau status build-passing saja.
Keamanan — Item Terbuka Prioritas Tinggi
STATUS (audit ulang, verifikasi langsung ke kode — bukan cuma baca komentar): sudah diperbaiki, tapi dokumen ini sempat basi dan masih bilang "belum diperbaiki" padahal kodenya sudah pindah alur sejak beberapa sesi lalu. Kalau ragu, selalu cek langsung ke file-file berikut, jangan percaya ringkasan ini begitu saja:
`src/components/IndodaxAccountManager.tsx` — form client HANYA memanggil `/api/settings/indodax-accounts` dengan Firebase ID Token, tidak pernah menulis ke Firestore langsung.
`src/pages/api/settings/indodax-accounts.ts` — verifikasi ID token via `adminAuth.verifyIdToken`, enkripsi `apiKey`/`secretKey` dengan `services/security/encryption.ts` (AES-256-GCM, key dari `ACCOUNT_ENCRYPTION_KEY`) SEBELUM simpan lewat Admin SDK. Endpoint GET cuma balikin versi masked (`apiKeyMasked`), tidak pernah kirim key utuh balik ke client.
`src/services/firebase/indodaxAccountsAdmin.ts` — satu-satunya jalur dekripsi, server-only, dipakai `services/trading/live.ts` saat live trading jalan.
`firestore.rules` (root repo) — baru ditambahkan, sebelumnya tidak ada file ini sama sekali di repo (aturan Firestore Console tidak ter-review di git). Sekarang deny-by-default: `users/{uid}/indodaxAccounts/*` ditutup total dari client (termasuk pemiliknya sendiri) karena satu-satunya jalur sah adalah API route di atas. Perlu di-paste manual ke Firebase Console → Firestore → Rules → Publish — file di repo tidak otomatis ter-deploy.
File client lama `src/services/firebase/indodaxAccounts.ts` (yang dulu nulis plaintext) sudah dihapus — dikonfirmasi dulu nol importer sebelum dihapus.
Bug terkait ditemukan & diperbaiki saat audit ini: `src/services/scheduler/heartbeat.ts` masih pakai Client SDK (`firebase/firestore`) padahal dipanggil dari server (`liveTrading/engine`, `automation/*`) — pola sama persis dengan bug `botState.ts`/`paperTradingStore.ts` yang sudah pernah diperbaiki. Kalau tidak dibetulkan, begitu `firestore.rules` di atas di-publish, heartbeat akan gagal diam-diam (`request.auth` selalu null di context server). Sudah dipindah ke Admin SDK.
Kalau API key Indodax asli sudah pernah dicoba lewat form ini SEBELUM perbaikan alur di atas (bukan cuma testing kosong), tetap perlakukan seperti insiden `.env.local` sebelumnya — revoke & regenerate dari Indodax, karena tidak ada cara memastikan riwayat plaintext lama benar-benar bersih dari log/backup.
Yang masih perlu diputuskan pemilik project (belum saya sentuh, di luar scope audit keamanan ini):
`firestore.rules` di atas menutup total akses client ke semua koleksi selain `users/{uid}`. Kalau ada halaman dashboard yang ternyata butuh baca Firestore langsung dari browser (belum ditemukan saat audit — semua pemakai `adminDb` service ada di `pages/api/*`), rules ini akan mem-block-nya dan perlu pengecualian eksplisit.
Belum ada rate limit / batas jumlah akun per user di endpoint POST `/api/settings/indodax-accounts`.
Known Duplication — Perlu Keputusan Konsolidasi
Konsep	Implementasi paralel	Status
Exchange API client	`services/indodax/` (lama, stub) vs `services/exchange/` (scaffolding luas, 44+ file)	`IndodaxAdapter` private ops (`placeOrder`, `getBalance`) sudah terisi (bukan lagi `AdapterNotImplementedError` seperti versi lama)
Trading execution	`services/trading/` (aktif, Firebase) vs `services/paperTrading/` (in-memory, TIDAK persisten lintas cold-start) vs `services/liveTrading/` (scaffolding lengkap 15 file/6400 baris, aman tapi belum tersambung ke cron/dispatcher manapun)	Ketiganya hidup berdampingan, belum ada keputusan mana kanonik
Strategy execution	`services/strategy/core/strategyEngine.ts` + `strategies/*.ts` (auraTrend, emaCrossover, momentum) — ini yang tersambung ke `execution/engine.ts`, jalur nyata	vs `services/strategy/rules/*.ts` (momentumRule, trendRule, volatilityRule, volumeRule) + `StrategyContext` — orphan total, tidak dipanggil dari manapun, mirip pola lapisan AI/ML
AI/ML layer	`services/ml/` + `services/intelligence/` (~10.000 baris, 63 file)	Orphan total — nol import dari luar foldernya sendiri. `ModelTrainer.train()` cuma `sleep(300ms)` + fake success. Tidak ada library ML di `package.json`.
Dashboard pages	`src/pages/dashboard/*` (Pages Router — `index.tsx`, `settings.tsx` pakai `IndodaxAccountManager`, lebih matang) vs `src/app/dashboard/{portfolio,scanner,settings}.tsx` (App Router draft, cuma widget statis)	Draft App Router sudah diarsipkan ke `_legacy-pages-reference/app-dashboard-draft/` supaya tidak bentrok build. Belum diporting dengan benar — App Router harus tetap kanonik, tapi kontennya perlu diambil dari versi Pages Router yang lebih lengkap. Sidebar link ke `/dashboard/portfolio` dll saat ini akan 404.
Portfolio service	`services/portfolio/` sempat diarsipkan sebagai non-kanonik, lalu aktif lagi (regresi dari tool AI lain)	`portfolioRegistry` sudah diperbaiki (kurang named export)
Sebelum membuat engine/adapter/service baru untuk konsep yang sudah ada implementasinya (aktif maupun scaffolding), WAJIB cek dulu — kalau ragu, tanya pemilik project sebelum menambah cabang baru.
Code Quality Rules
Jangan ubah API publik tanpa alasan.
Jangan buat duplicate class/interface/folder/engine kalau sudah ada.
Setiap folder baru di `services/*/` wajib langsung punya `index.ts` barrel saat dibuat.
Sebelum redefine type/interface: cek dulu `types.ts`, `models/`, `core/` folder terkait.
Build Requirements
Perubahan dianggap selesai apabila:
TypeScript compile tanpa error
Next.js build berhasil
Tidak menambah circular dependency
Tidak membuat dead code baru
Perubahan benar-benar ter-commit ke branch `main` — verifikasi lewat commit history sebelum melaporkan hasil build (karena workflow ini browser-only, gampang lupa satu file belum di-apply)
AI Assistant Guidelines
Ikuti struktur proyek yang sudah ada. Gunakan modul yang tersedia sebelum membuat modul baru.
Kalau perlu refactor besar, jelaskan alasan dan dampaknya SEBELUM mengubah struktur — jangan langsung eksekusi keputusan arsitektur besar secara sepihak.
Sebelum menulis ulang (regenerate) file dari nol, cek riwayat/versi sebelumnya — regenerasi tanpa referensi berisiko mengembalikan bug yang sudah pernah diperbaiki.
Jangan asumsikan angka/formula untuk logic yang menyangkut uang (position sizing, risk limit) — cari config yang sudah ada atau tanya pemilik project.
Kalau menemukan isu keamanan (kredensial plaintext, key ter-commit, dst): laporkan dulu ke user secara eksplisit sebelum lanjut kerja lain, jangan diam-diam ditambal atau diabaikan.
Session Log
(Ringkas, bukan pengganti commit history. Update di akhir tiap sesi build-fix besar.)
Sesi build-fix marathon (v0.1.0 Alpha, "Phase 17" audit):
Ditemukan: lapisan `services/intelligence/` + `services/ml/` (~10rb baris) orphan total, banyak tipe (`AIRequest`, `FeatureVector`, `MarketContext`, `MarketMomentum`, `FusionDecision`) tidak pernah didefinisikan sama sekali di `types.ts` masing-masing — sudah dilengkapi.
`services/liveTrading/` (jalur eksekusi order ketiga) diverifikasi: sudah ada pengaman mode paper/live, aman. Bug tipe minor (`symbol`/`side` hilang di return object, `orderId` nullable) sudah diperbaiki.
`services/market/`: pola bug berulang — order book level (`{price, quantity}`) salah diasumsikan sebagai tuple `[price, volume]` di banyak file (`orderBookAggregator`, `liquidityFilter`, `spreadFilter`, `orderBookSnapshot`). Semua sudah diperbaiki. `Ticker` field name mismatch (`ticker.last`→`lastPrice`, `.open`→`openPrice`, dst) juga diperbaiki.
`services/strategy/`: ditemukan dua sistem strategi paralel dengan kontrak berbeda — (a) `core/strategyEngine.ts` family (dipakai nyata, tersambung ke `execution/engine.ts`) dan (b) `types.ts`+`rules/*.ts` family via `StrategyContext` (orphan total). `StrategyDecision`/`TradeAction` yang didefinisikan ulang di (a) sudah disatukan ke versi kanonik `types.ts`, 5 file disesuaikan. Lapisan (b) — `rules/*.ts` — belum selesai diperbaiki, masih ada type error (`RuleResult` belum didefinisikan di `types.ts`), tapi karena orphan total, tidak mendesak.
File dashboard App Router yang 404 (`portfolio`, `scanner`, `settings` — salah nama, seharusnya `page.tsx` di dalam folder) diarsipkan ke `_legacy-pages-reference/app-dashboard-draft/`. Belum dibuat ulang dengan benar dari versi Pages Router yang lebih lengkap.
Env var mismatch `INDODAX_SECRET` vs `INDODAX_SECRET_KEY` diperbaiki di `src/lib/validators/env.ts`.
Temuan keamanan belum diperbaiki: `IndodaxAccountManager` simpan API key/secret plaintext ke Firestore, tidak ada `firestore.rules` di repo. Lihat bagian "Keamanan" di atas.
`docs/environment-variables.md` dibuat (dokumentasi nama variabel, bukan file `.env`).
Status build saat log ini ditulis: BELUM 100% bersih. Error terakhir: `src/services/strategy/rules/momentumRule.ts:11` — `RuleResult` belum ada di `strategy/types.ts` (bagian dari sistem strategi orphan (b) di atas, lihat "Known Duplication").
Next step: lengkapi `RuleResult` + sisa tipe di `strategy/rules/*.ts` (orphan, aman diperbaiki cepat), lanjut sampai `npm run build` 100% bersih, baru commit per-file via GitHub browser.
Update — file-by-file delivery selesai diterapkan (23 file + 1 arsip 3-file):
`docs/claude.md`, `docs/environment-variables.md`, `src/lib/validators/env.ts`, arsip 3 file dashboard App Router (`portfolio.tsx`/`scanner.tsx`/`settings.tsx` → `_legacy-pages-reference/app-dashboard-draft/`), `services/portfolio/registry.ts`, `services/paperTrading/simulator.ts`, `services/market/aggregators/tradeAggregator.ts`, `services/market/aggregators/orderBookAggregator.ts`, `services/market/feeds/tickerFeed.ts`, `services/market/filters/liquidityFilter.ts`, `services/market/filters/spreadFilter.ts`, `services/market/snapshots/orderBookSnapshot.ts`, `services/market/snapshots/tickerSnapshot.ts`, `services/market/index.ts`, `services/strategy/core/strategyEngine.ts`, `services/strategy/index.ts`, `services/strategy/manager.ts`, `services/strategy/registry.ts`, `services/intelligence/types.ts`, `services/intelligence/ai/explanation.ts`, `services/liveTrading/exchange/orderExecutor.ts`, `services/liveTrading/execution/fillHandler.ts`, `services/indicators/index.ts`.
Sudah dicek, TIDAK perlu diubah (sudah sama dengan versi terbaru di repo, kemungkinan diperbaiki di sesi lain): `services/backtest/execution/orderSimulator.ts`, `services/liveTrading/engine.ts`, `services/liveTrading/types.ts`, `.gitignore`.
Status build masih sama seperti di atas — BELUM 100% bersih. 23 file di atas menyelesaikan seluruh lapisan `intelligence/`, `market/`, `liveTrading/` (bug type-level), dan sebagian besar `strategy/` (family yang aktif/nyata). Sisa satu-satunya blocker yang diketahui: `strategy/rules/*.ts` (family kedua, orphan total — lihat "Known Duplication"). Belum dikerjakan di sesi ini karena orientasi kerja berubah ke pengiriman file-per-file di tengah proses.
Cara pakai workflow sekarang (mulai sesi ini): perubahan dikirim satu file per pesan chat (bukan zip), lalu diterapkan manual satu-satu lewat GitHub browser oleh Raka. Kalau sesi Claude lain melanjutkan: cek dulu file mana di atas yang sudah live di repo (tanya user, jangan asumsi) sebelum lanjut kerja supaya tidak duplikat usaha.
Known Duplication — Keputusan Konsolidasi
(Diputuskan pada audit menyeluruh — arah project: fokus Indodax, multi-exchange ditunda/belum diputuskan)
Exchange API Client: `services/exchange/` vs `services/indodax/`
Keputusan: `services/exchange/` jadi kanonik.
Alasan:
Struktur lebih matang — pemisahan public/private API, error handling class-based (`ExchangeError`, `AuthenticationError`, dll), `RequestSigner` (HMAC-SHA512) siap pakai untuk private API asli nanti.
Sudah tersambung ke `services/execution/` (adapter pattern `IExchangeAdapter`).
Status migrasi:
`services/indodax/` tetap dipakai untuk sementara oleh Market Scanner (jangan diutak-atik, itu yang live sekarang).
Migrasi bertahap: pindahkan scanner dari `services/indodax/{ticker,market,candles,orderbook}` ke `services/exchange/adapters/indodax` punya public services, BARU HAPUS `services/indodax/` setelah scanner terverifikasi jalan pakai `exchange/`.
`services/indodax/client.ts`, `trades.ts`, `auth.ts`, `private.ts` (stub kosong) — TIDAK perlu diisi, karena private API akan diimplementasikan di `services/exchange/adapters/indodax.ts` + `services/exchange/private/*`, bukan di sini.
Trading Execution: `services/trading/` vs `services/paperTrading/` vs `services/liveTrading/`
Keputusan: `services/trading/` jadi kanonik.
Alasan:
Satu-satunya yang live — terhubung Firebase (`botState`, `logs`), dipanggil cron (`/api/cron/scan`), sudah diverifikasi jalan di production.
Status modul lain:
`services/paperTrading/` — DIHAPUS. Selain duplikat, state-nya in-memory (`Map`/variable JS biasa) yang secara fundamental tidak bisa dipakai di Vercel serverless (hilang tiap cold start). Paper trading yang benar sudah ditangani `services/trading/paper.ts` (`PaperTradingService`, Firebase-backed).
`services/liveTrading/` — DIPERTAHANKAN, tidak dihapus. Ini scaffolding untuk orchestrator live trading berkelanjutan, secara eksplisit menunggu "Strategy Engine Phase 14". Jangan diaktifkan/disambungkan sampai fase itu benar-benar tiba.
Execution Layer: `services/execution/engine.ts` vs `services/execution/executionEngine.ts`
Keputusan: digabung jadi satu file, basis dari `executionEngine.ts`.
Alasan: keduanya saling melengkapi, bukan murni duplikat.
`engine.ts` — kuat di position sizing (`StrategyDecision` + harga pasar → `ExecutionRequest`, pakai `TRADING_CONFIG.defaultTradeAmount`/`maxTradeAmount`/`order.minimumAmount`).
`executionEngine.ts` (v0.2.0, lebih baru) — kuat di validasi (`minimumConfidence` bisa dikonfigurasi, cek `quantity <= 0`, latency measurement asli pakai `performance.now()`).
Rencana konsolidasi:
`executionEngine.ts` jadi file yang dipertahankan.
Tambahkan method baru (mis. `executeDecision(decision, price, context)`) yang berisi logic position-sizing dari `engine.ts`, lalu delegasikan ke `execute()` yang sudah ada di `executionEngine.ts` untuk validasi + eksekusi.
Hapus `engine.ts` setelah `executeDecision()` terverifikasi menggantikan seluruh pemakaiannya.
Catatan proses konsolidasi
Migrasi di atas dikerjakan bertahap per sesi, bukan sekaligus — supaya risiko terhadap fitur yang sudah live (login, dashboard, cron, scanner) tetap terkendali. Urutan disarankan: mulai dari #3 (lingkup paling kecil, risiko paling rendah), lalu #2 (hapus `paperTrading/`, aman karena belum dipakai apapun), terakhir #1 (paling besar dampaknya, karena scanner yang live perlu dipindah hati-hati).
⚠️ REVISI: `services/paperTrading/`
Rekomendasi sebelumnya ("hapus paperTrading/, redundan") DITARIK/BATAL.
Ternyata folder ini jauh lebih lengkap dari yang diperkirakan (types.ts, index.ts,
orders.ts, tracker.ts, simulator.ts) dan kemungkinan besar TERHUBUNG ke:
src/pages/dashboard/paper-trading.tsx (halaman live)
src/pages/api/paper-trading/status.ts (API live)
src/services/firebase/paperTradingStore.ts (kemungkinan Firestore-backed, BUKAN in-memory)
JANGAN hapus folder ini sampai investigasi lengkap selesai — cek apakah
paperTradingStore.ts benar-benar persisten ke Firestore, dan apakah ini
sebenarnya sistem paper-trading yang aktif dipakai (terpisah dari
services/trading/paper.ts). Kemungkinan kesimpulan "trading/ jadi kanonik"
sebelumnya perlu ditinjau ulang.
Session Log — Build Stabilization & Architecture Audit
(Ringkasan kerja dari sesi debugging panjang. Baca ini dulu sebelum melanjutkan
supaya tidak mengulang investigasi atau kesalahan yang sudah pernah terjadi.)
Ringkasan apa yang sudah dikerjakan
Build & Deployment:
Puluhan bug TypeScript diperbaiki secara berurutan sampai `next build` lolos bersih di Vercel (barrel export yang hilang/salah, duplikasi tipe seperti `ExchangeHealth`/`StrategyAction`/`OHLC`, import path salah, syntax error `<` hilang saat copy-paste, dll)
`cron-scan.yml` diperbaiki (URL rusak `https://https://...`)
Masalah billing GitHub Actions diselesaikan
Firebase Auth, dashboard, Firestore data flow — terverifikasi live dan berfungsi
Exchange Layer (`services/exchange/`):
Sistem adapter (`IExchangeAdapter`, `BaseExchangeAdapter`) dilengkapi dengan method operasional (`getAccount`, `getBalance`, `placeOrder`, dll) — sengaja melempar `AdapterNotImplementedError` yang jelas untuk method yang belum diimplementasikan (BUKAN implementasi palsu)
Barrel `index.ts` untuk `adapters/`, `models/`, `errors/`, `utils/` dibuat lengkap
`services/execution/adapters/indodaxAdapter.ts` disambungkan ke `ExchangeManager`, termasuk mapping `OrderStatus` → `ExecutionStatus`
Execution Layer:
`execution/engine.ts` dan `execution/executionEngine.ts` sudah digabung jadi satu (`executionEngine.ts` v0.3.0) — method `executeDecision()` (position sizing dari `TRADING_CONFIG`) + `execute()` (validasi confidence/quantity + logging via `executionLogger`)
`execution/engine.ts` sudah dihapus
Strategy Engine — Review Mendalam (`services/strategy/`):
3 strategi (`auraTrend`, `emaCrossover`, `momentum`) di-review formula & bobotnya secara matematis:
`auraTrend`: paling matang — filter pasar → exit priority → entry (efektif butuh 4/5 indikator) → validasi skor independen kedua (`strategyScore`)
`momentum`: secara tidak sengaja jadi "unanimous gate" (butuh 3/3 indikator setuju, bukan voting mayoritas seperti niat desainnya)
`emaCrossover`: paling berisiko whipsaw (1 kondisi tunggal, rawan tergerus fee di pasar sideways)
Bug terbuka yang PENTING dan BELUM diperbaiki: ketiga strategi tidak memeriksa posisi aktual sebelum mengeluarkan sinyal SELL — bisa SELL walau belum pernah BUY. `StrategyContext.position` sudah ada di `types.ts` tapi tidak pernah dialirkan ke `execute()` (signature-nya cuma terima `features`, tidak terima context/posisi).
Indicators (`services/indicators/`):
Barrel `index.ts` dilengkapi export MACD/ATR/ADX/Stochastic (sebelumnya cuma EMA/SMA/RSI/Bollinger)
Konflik `interface OHLC` (didefinisikan identik di `atr.ts`, `adx.ts`, `stochastic.ts`) diselesaikan — `atr.ts` jadi sumber tunggal, `adx.ts`/`stochastic.ts` import dari situ
Duplikasi ditemukan (belum dibereskan): `ema.ts` vs `movingAverage.ts` (sama persis), `bollinger.ts` vs `bollingerBands.ts` (beda file, fungsi nama sama `calculateBollingerBands`)
Formula MACD, ATR, ADX, Stochastic sudah diverifikasi benar secara matematis (standar textbook)
App Router Layout:
Ditemukan: `src/app/layout.tsx` (root App Router) punya header/footer custom sendiri, TIDAK pakai `layouts/Header.tsx`/`Footer.tsx`, dan awalnya tidak ada sidebar sama sekali
Fix: `SidebarAppRouter.tsx` (pakai `usePathname` dari `next/navigation`, bukan `next/router`) dibuat dan disambungkan LANGSUNG ke `app/layout.tsx` (bukan wrap per-halaman, supaya tidak dobel header/footer)
Belum selesai: penyamaan visual antara desain header Pages Router vs App Router (beda desain, disengaja ditunda)
⚠️ Investigasi terbuka — JANGAN diasumsikan selesai
`services/paperTrading/` vs `services/trading/paper.ts`: Rekomendasi awal sesi ini ("hapus `paperTrading/`, redundan & in-memory") SALAH/DITARIK. Setelah dicek lebih lanjut, `services/paperTrading/` ternyata punya struktur lengkap (`types.ts`, `index.ts`, `orders.ts`, `tracker.ts`, `simulator.ts`) dan kemungkinan besar terhubung ke:
`src/pages/dashboard/paper-trading.tsx` (halaman live, ada di menu sidebar)
`src/pages/api/paper-trading/status.ts` (API endpoint)
`src/services/firebase/paperTradingStore.ts` (kemungkinan Firestore-backed — BUKAN in-memory seperti yang diasumsikan dari `engine.ts` versi lama)
Yang perlu dilakukan sebelum ambil keputusan apapun soal folder ini:
Baca isi `paperTradingStore.ts`, `paper-trading.tsx`, `index.ts`, `status.ts`
Pastikan apakah ini sistem paper trading yang AKTIF dipakai user (terpisah dari `trading/paper.ts`), atau memang legacy yang sudah digantikan
BARU putuskan konsolidasi — jangan hapus dulu sebelum ini jelas
Roadmap menuju Real Trading
Tahap	Status
1	Gabungkan `execution/engine.ts` + `executionEngine.ts`	✅ Selesai
2	Investigasi & putuskan `paperTrading/` vs `trading/paper.ts`	🔄 Sedang berjalan
3	Implementasi private API Indodax asli (HMAC, `getBalance`, `placeOrder`, dll di `IndodaxAdapter`)	⏳ Belum — paling kritis, menyangkut API key & uang asli
4	Perbaiki position-awareness di `auraTrend`/`emaCrossover`/`momentum`	⏳ Belum
5	Pastikan `RISK_CONFIG` (stop loss, max exposure, max daily loss, emergency stop) benar-benar divalidasi di jalur eksekusi	⏳ Belum — saat ini belum ada validasi risk config di `ExecutionEngine`/`TradingEngine`
6	Testing menyeluruh mode PAPER dengan strategi live beberapa hari/minggu	⏳ Belum
7	Aktifkan `BOT_MODE=live` dengan nominal kecil	⏳ Belum
Cara pakai log ini untuk sesi Claude berikutnya
Sebelum menyarankan perubahan besar, baca dulu seluruh bagian ini + "Known Duplication" di atas. Jangan re-investigasi dari nol hal yang statusnya sudah "Selesai" di atas, dan jangan berasumsi soal `paperTrading/` sebelum item investigasi terbuka itu dijawab tuntas.
Update — sesi lanjutan (v0.1.2 Alpha): RiskManager wiring, regresi static-route, fitur Trade Amount slider
RiskManager tersambung ke jalur live (`services/trading/engine.ts` v0.0.7):
Sebelumnya `RiskManager`/`RISK_CONFIG` sudah lengkap (stop loss, take profit, max exposure, dst) tapi nol referensi dari `trading/engine.ts` — DecisionEngine murni EMA/RSI, tidak sadar harga SL/TP sama sekali. Sekarang: setiap siklus, kalau posisi terbuka, `riskManager.evaluate({buyPrice, currentPrice, inPosition})` dicek LEBIH DULU, sebelum tanya `DecisionEngine`. Kalau `shouldStopLoss`/`shouldTakeProfit` true → paksa SELL, DecisionEngine di-skip. Field baru `riskTriggered: boolean` ditambahkan ke `TradingEngineResult` + log, supaya kelihatan di histori mana SELL karena strategi vs karena kena SL/TP.
Bug lama regresi lagi — sudah diperbaiki ulang: `/api/bot`, `/api/health`, `/api/settings` (App Router wrapper di `src/app/api/*/route.ts`) sempat kembali ke bug lama (di-cache statis, handler benar-benar tereksekusi saat `next build` karena wrapper tidak punya `export const dynamic = "force-dynamic"` sendiri — re-export saja tidak membawa config itu). Kemungkinan wrapper ini sempat ditulis ulang oleh sesi lain tanpa tahu soal fix sebelumnya. Kalau nemu wrapper App Router baru yang cuma `import {GET} from ...; export {GET};` tanpa `export const dynamic`/`runtime` di atasnya — itu bug ini lagi, langsung tambahkan 2 baris itu.
Fitur baru: Trade Amount bisa diatur lewat slider di `/settings/risk` (Rp10.500–Rp25.000), tersimpan Firestore, real-time tanpa redeploy:
File baru `services/firebase/settingsService.ts` — `getBotSettings()`/`updateBotSettings()`, collection `bot_settings/default`, pola sama seperti `botState.ts` (Admin SDK, bukan Client SDK).
`api/settings/service.ts` — `getSettings()` sekarang benar-benar baca Firestore (sebelumnya cuma `return DEFAULT_SETTINGS` statis, stub v0.0.1). Ditambah `saveSettings(partial)`.
`api/settings/route.ts` + wrapper `app/api/settings/route.ts` — ditambah handler `PUT`.
`services/trading/paper.ts` — `buy()` sekarang ambil `tradeAmountIdr` dari `getBotSettings()`, bukan `BOT_CONFIG.defaultTradeAmount` (env var) lagi. Catatan: `stopLossPrice`/`takeProfitPrice` di sync ke `paperTradingStore` masih pakai `BOT_CONFIG.stopLoss`/`.targetProfit` (env var) — belum ikut dipindah ke settings dinamis, di luar scope perubahan ini.
`pages/settings/risk.tsx` — slider interaktif untuk `tradeAmountIdr`. Stop Loss/Take Profit/Max Position di halaman yang sama masih read-only (sumbernya `RISK_CONFIG` env var, belum ada UI untuk itu).
Belum dikerjakan / catatan terbuka:
`RiskManager.validateTradeAmount(amount)` di `services/trading/risk.ts` kemungkinan bug lama: membandingkan `amount` (nominal trade, IDR) dengan `RISK_CONFIG.maxOpenPosition` (jumlah posisi maksimal) — dua satuan berbeda, method ini kemungkinan tidak pernah dipanggil di jalur manapun (perlu diverifikasi) jadi belum terasa dampaknya. Belum diperbaiki, sengaja tidak disentuh karena di luar scope task saat ditemukan — tanya pemilik project sebelum ubah formula.
Stop Loss / Take Profit / Max Position belum bisa diatur dari UI (masih env var only) — kalau mau dibuatkan slider serupa, tinggal ikuti pola `tradeAmountIdr` di atas.
Update — sesi audit Settings API + awal implementasi Indodax Private API
Bug build diperbaiki: `src/api/settings/route.ts` self-import.
File ini mengimpor `GET`/`PUT` dari dirinya sendiri lalu mendefinisikan ulang keduanya di bawahnya — `PUT redefined`. Fix: hapus 2 baris self-import (`import { GET, PUT } from "@/api/settings/route"; export { GET, PUT };`), sisakan definisi asli yang manggil `getSettings()`/`saveSettings()`.
Bug terkait ditemukan sekaligus: wrapper `src/app/api/settings/route.ts` cuma re-export `GET`, tidak `PUT`.
Kalau tidak diperbaiki bareng, slider Trade Amount tetap gagal simpan (404/405) walau build sudah lolos, karena App Router tidak tahu route ini punya handler `PUT`. Fix: tambahkan `PUT` ke import & export di wrapper.
Audit `IndodaxAdapter` / private API Indodax — task paling kritis, BELUM dikerjakan:
Verifikasi langsung ke kode (lihat koreksi di "Live Trading Safety" di atas) — private API Indodax (HMAC signing, `getBalance`, `placeOrder`, `getOrder`, `cancelOrder`) belum ada implementasinya sama sekali di `IndodaxAdapter`. Yang sudah dikonfirmasi ADA dan siap dipakai sebagai fondasi:
`services/exchange/adapters/base.ts` — `IExchangeAdapter` interface lengkap (semua method operasional sudah punya signature) + `BaseExchangeAdapter` dengan default `AdapterNotImplementedError` per method (pola: jangan pura-pura berhasil).
Models lengkap: `models/account.ts` (`ExchangeAccount`), `models/balance.ts` (`Balance`, `AccountBalance`), `models/order.ts` (`Order`, `OrderStatus`), `models/trade.ts` (`Trade`).
Errors: `errors/ExchangeError.ts` (base, punya `recoverable`/`severity`/`timestamp`/`toJSON()`), `errors/AuthenticationError.ts` (extends `ExchangeError`), `errors/NetworkError.ts`, `errors/RateLimitError.ts` (dipakai `public/client.ts`).
`services/exchange/public/client.ts` — pola HTTP client (`PublicClient` base class + `IndodaxPublicClient`), base URL `https://indodax.com`, GET dengan `AbortController`/timeout, error mapping ke `RateLimitError`/`NetworkError`. Private client (`services/exchange/private/`, belum ada) sebaiknya ikuti pola/gaya yang sama.
`config/trading.ts` — `TRADING_CONFIG` (mode paper/live, pair, trade amount, order config, fee) sudah ada, baca dari env var `BOT_*`.
`RequestSigner` (HMAC-SHA512) — TIDAK ada di repo, meski klaim sebelumnya bilang "siap pakai". Harus dibuat dari nol. Referensi resmi: Indodax Trade API — endpoint `POST https://indodax.com/tapi`, header `Key` (API key) + `Sign` (HMAC-SHA512 dari `totalParams` = query string + request body, pakai secret key), plus parameter `timestamp`/`recvWindow` (atau `nonce` versi lama, integer selalu naik).
Keputusan arsitektur TERBUKA — belum diputuskan, jangan asumsikan:
Kredensial Indodax (API key + secret) akan diinput per-user lewat dashboard, dan satu user bisa punya multi-akun Indodax. Ini tidak cocok dengan pola `IndodaxAdapter` saat ini yang diekspor sebagai singleton (`export default indodaxAdapter`, satu instance global) dan `IExchangeAdapter` interface yang method-nya (`getBalance()`, `placeOrder(order)`, dll) tidak menerima parameter kredensial sama sekali.
Dua opsi yang diidentifikasi (belum dipilih):
Opsi A — Adapter per-akun: `IndodaxAdapter` terima `{apiKey, secretKey}` di constructor, instance baru dibuat per-akun saat butuh operasi private. Singleton lama tetap untuk publik/health-check saja.
Opsi B — Kredensial per-panggilan: ubah signature `IExchangeAdapter` supaya tiap method terima parameter kredensial, instance tetap satu. Dampak lebih luas karena `services/execution/adapters/indodaxAdapter.ts` sudah delegasi ke adapter ini.
JANGAN mulai menulis `RequestSigner`/private client/`IndodaxAdapter` real sebelum keputusan A/B ini diambil oleh pemilik project — menyangkut struktur data kredensial per-user yang akan dipakai di banyak file turunan.
Keamanan — eskalasi prioritas:
Isu lama (`IndodaxAccountManager` simpan API key/secret plaintext ke Firestore, tanpa `firestore.rules`) yang sebelumnya "belum mendesak karena belum tersambung ke eksekusi asli" sekarang jadi prioritas tinggi — begitu `IndodaxAdapter` bisa `placeOrder`/`getBalance` pakai kredensial dari Firestore, plaintext storage ini jadi jalur pencurian API key trading/withdraw milik semua user. Rekomendasi: kerjakan enkripsi server-side (lihat bagian "Keamanan" di atas) bersamaan atau sebelum private API ini live, bukan sesudahnya.
Untuk BOT_OWNER_UID, cara dapatnya: buka Firebase Console → Authentication → Users, cari akun kamu (yang dipakai login ke dashboard AutoIDX), copy kolom User UID-nya.
Untuk ACCOUNT_ENCRYPTION_KEY, saya generate sekarang biar tinggal pakai:
Ini key-nya (32 byte, format hex):
[REDACTED -- key ini SUDAH BOCOR, WAJIB di-rotate, lihat peringatan keamanan di atas dokumen]
Key final (sudah saya verifikasi persis 64 karakter):
[REDACTED -- key ini SUDAH BOCOR, WAJIB di-rotate, lihat peringatan keamanan di atas dokumen]
Langkah selanjutnya:
Di Vercel, set env var ACCOUNT_ENCRYPTION_KEY = key di atas
Set env var BOT_OWNER_UID = User UID kamu dari Firebase Console → Authentication
Redeploy (otomatis kalau kamu commit sesuatu, atau trigger manual redeploy di Vercel)
Baru buka /dashboard/settings, masukkan API Key & Secret Key Indodax kamu lewat form "Akun Trade API Indodax"
Setelah itu tersimpan (statusnya "Aktif"), bot masih tetap paper trading sampai kamu secara eksplisit set BOT_MODE=live dan BOT_LIVE_CONFIRM=true barengan di Vercel — jangan lupa itu langkah terakhir sebelum benar-benar pakai uang asli.
Simpan key enkripsi itu baik-baik (misal di password manager) — kalau hilang, semua API key/secret yang sudah tersimpan di Firestore tidak akan bisa didekripsi lagi.
Update — BUILD 100% BERSIH TERCAPAI (lanjutan sesi di atas)
`npm run build` sudah lolos total (TypeScript compile + type-check + static generation semua route), terverifikasi di container Claude maupun konfirmasi Raka di Vercel. Ini pencapaian penting: v0.0.1 Alpha yang stabil sudah tercapai.
Pekerjaan tambahan sesi ini (setelah build pertama kali hijau)
Menuju live trading — atas permintaan eksplisit Raka ("target kita menuju live trading beneran"):
Position-awareness di strategi aktif (`core/strategyEngine.ts` family) — sebelumnya `auraTrend.ts`/`emaCrossover.ts`/`momentum.ts` bisa return `SELL` tanpa tahu apakah sedang punya posisi. Sekarang parameter `position:"NONE"|"LONG"` mengalir dari `strategy/engine.ts` → `manager.ts` → `core/strategyEngine.ts` → tiap strategi, default `"NONE"` (fail-safe: kalau lupa diisi, otomatis tidak akan SELL). 6 file diperbaiki: `core/strategyEngine.ts`, `manager.ts`, `engine.ts`, `auraTrend.ts`, `emaCrossover.ts`, `momentum.ts`.
Keputusan arsitektur eksekusi: direkomendasikan `services/trading/` sebagai basis kanonik (bukan `execution/` atau `liveTrading/` yang scaffolding besar tapi belum tersambung apa-apa) — karena `services/trading/` satu-satunya yang sudah terbukti jalan end-to-end (Firebase-connected, position-aware via `decision.ts`).
Validasi RISK_CONFIG sebelum eksekusi (sebelumnya nol validasi sama sekali di `services/trading/engine.ts`) — dikerjakan kolaboratif dengan sesi Claude lain secara paralel:
`emergencyStop` — kill switch, dicek paling prioritas
Stop-loss/take-profit paksa, terpisah dari sinyal strategi (`RiskManager.evaluate()` di `trading/risk.ts`, sekarang benar-benar dipanggil dari `engine.ts`)
Batas rugi harian (`maxDailyLossPercent`) via `firebase/riskState.ts` (file baru)
Cooldown antar trade
Max exposure per trade
Live trading dua-gerbang: `TRADING_CONFIG.mode === "live"` DAN `process.env.BOT_LIVE_CONFIRM === "true"` — sengaja dua syarat terpisah supaya tidak ada yang "kepencet" masuk mode live tanpa sadar.
Bug diperbaiki di `trading/risk.ts`: `validateTradeAmount()` sebelumnya salah bandingkan `amount` dengan `RISK_CONFIG.maxOpenPosition` (itu jumlah posisi, bukan nominal) — seharusnya `BOT_CONFIG.maxTradeAmount`.
`BOT_CONFIG.startingBalance` ditambahkan (belum ada sebelumnya, dibutuhkan untuk hitung persentase exposure/rugi harian).
Masih ada gap: `RISK_CONFIG.maxOpenPosition` (batas jumlah posisi terbuka lintas SEMUA pair) — infrastrukturnya sudah dibuat (`getOpenPositionsCount()` di `botState.ts`) tapi belum dipanggil dari `engine.ts`. Perlu ditambahkan sebelum benar-benar live.
Live order execution asli (`services/trading/live.ts`, file baru) + `IndodaxClient.getInfo()`/`trade()` (method baru di `liveTrading/exchange/indodaxClient.ts`) — order asli lewat private Trade API Indodax, market order only. Catatan dari pembuatnya: response SELL dari Indodax belum ada contoh resmi di dokumentasi (cuma BUY), jadi field-nya diasumsikan simetris dengan fallback ke harga referensi kalau field tidak ditemukan — wajib dicek manual di `activity_logs` setelah transaksi live pertama untuk konfirmasi field response yang benar.
🔴 Bug serius ditemukan & diperbaiki — Client SDK vs Admin SDK di server:
`firebase/riskState.ts` (baru dibuat) dan `firebase/botState.ts` (sudah lama ada, dipakai di MANA-MANA untuk tracking posisi) keduanya sempat pakai Client SDK Firestore (`firebase/firestore`) padahal dipanggil dari server (cron `/api/cron/scan.ts`). Di server, `request.auth` selalu `null`, jadi kalau Firestore Security Rules mensyaratkan auth, read/write gagal diam-diam — masuk `catch`, balik ke nilai default, terlihat jalan tapi sebenarnya tidak pernah benar-benar baca/tulis data asli. Ini sama persis pola yang sudah pernah diperbaiki di `paperTradingStore.ts` sebelumnya, tapi luput di 2 file ini.
Sudah diperbaiki — keduanya sekarang pakai Admin SDK (`adminDb` dari `@/services/firebase/admin`), dikonfirmasi aman karena dicek dulu: tidak ada komponen client (`.tsx`) yang mengimpor kedua file ini, semua pemakainya di `services/trading/*` (server-only).
Perhatian untuk sesi berikutnya kalau bikin file firebase baru: Admin SDK sintaksnya beda dari Client SDK —
`snapshot.exists` (properti) bukan `snapshot.exists()` (fungsi)
`FieldValue.serverTimestamp()` dari `firebase-admin/firestore`, bukan `serverTimestamp()` dari `firebase/firestore`
Kalau file baru akan dipanggil dari API route/cron (server), defaultnya pakai Admin SDK kecuali ada alasan kuat pakai Client SDK (misal benar-benar dipanggil dari komponen client/browser).
Status menuju live trading (per akhir sesi ini)
✅ Build bersih, position-awareness diperbaiki, validasi risk terpasang (kecuali maxOpenPosition), live execution path ada, bug Client/Admin SDK diperbaiki.
❌ Belum: `maxOpenPosition` belum disambungkan ke `engine.ts`. Belum ada uji coba end-to-end nyata (paper→live pertama kali). `firestore.rules` belum di-review (item lama, masih terbuka). Field response SELL Indodax di `live.ts` masih asumsi, belum terverifikasi dengan transaksi asli.
Sebelum benar-benar aktifkan `BOT_LIVE_CONFIRM=true` di Vercel: selesaikan dulu `maxOpenPosition`, dan sangat disarankan jalankan minimal satu siklus BUY+SELL manual di livetrading dengan nominal sekecil mungkin untuk verifikasi field response SELL yang sebenarnya dari Indodax.
Session Log 2 — Live Trading Wiring & Firestore Settings
(Lanjutan dari "Session Log" di atas. Baca dulu sebelum melanjutkan.)
Resolusi investigasi terbuka sebelumnya
`services/paperTrading/` vs `services/trading/paper.ts`: Investigasi ini akhirnya TIDAK dituntaskan sampai kesimpulan akhir (sesi terinterupsi oleh temuan live-trading yang lebih mendesak). Statusnya TETAP "jangan diasumsikan selesai" — kedua sistem masih ada, belum dipastikan mana yang aktif dipakai. Lanjutkan investigasi ini di sesi berikutnya sebelum mengambil keputusan konsolidasi.
Temuan besar: Live Trading sudah diimplementasikan (real money)
Ditemukan bahwa sistem live trading sudah dibangun (oleh sesi Claude lain) jauh lebih lengkap dari perkiraan:
Arsitektur kredensial:
API Key/Secret Indodax disimpan terenkripsi (AES-256-GCM) di Firestore, per-user (`users/{uid}/indodaxAccounts`), lewat `src/pages/api/settings/indodax-accounts.ts` (server-side, wajib Firebase ID Token). Bisa lebih dari 1 akun, salah satu ditandai `isActive`.
`src/services/firebase/indodaxAccountsAdmin.ts` — `getActiveIndodaxAccount()` ambil & dekripsi akun aktif milik `BOT_OWNER_UID` (env var, uid pemilik bot).
`src/services/liveTrading/exchange/indodaxClient.ts` — `IndodaxClient` class, constructor terima `{apiKey, secretKey}` eksplisit (BUKAN baca env var sendiri lagi). HMAC-SHA512, `Key`/`Sign` header, `timestamp`+`recvWindow` — sudah diverifikasi SESUAI dokumentasi resmi Indodax.
`src/services/trading/live.ts` — `LiveTradingService`, method `getClient()` ambil akun aktif dulu baru bikin `IndodaxClient`. `buy()` cek saldo asli via `getInfo()` sebelum order, `sell()` butuh `amount` (coin quantity) eksplisit dari posisi tercatat.
Firestore Bot Settings (sumber kebenaran konfigurasi, BUKAN env var):
`src/api/settings/types.ts` — `BotSettings { version, mode: "paper"|"live", enabled, tradeAmountIdr, targetProfitPercent, stopLossPercent, maxOpenPositions, scanIntervalMinutes, pairs: string[] }`
`src/services/firebase/settingsService.ts` — `getBotSettings()` / `updateBotSettings()`, collection `bot_settings/default`.
Diedit dari halaman Settings dashboard, tanpa perlu redeploy.
Format `pairs` di Firestore TANPA underscore (`"btcidr"`), beda dari format internal sistem lain (`"btc_idr"`) — WAJIB dinormalisasi lewat `PairValidator.normalize()` sebelum dipakai ke scanner/candles/dst.
Perbaikan yang sudah diterapkan sesi ini
`indodaxClient.ts` — fix syntax error `Promise<>` yang hilang tanda `<` (sempat 2x kejadian di file berbeda, pola sama seperti bug copy-paste sebelumnya).
`riskState.ts` — pindah dari Client SDK ke Admin SDK (bug sama seperti yang pernah diperbaiki di `botState.ts`: Client SDK di server selalu di-block Firestore Security Rules diam-diam, `maxDailyLossPercent` sebelumnya TIDAK PERNAH benar-benar tervalidasi).
`engine.ts` (v0.1.1) — konsolidasi besar:
Ambil `getBotSettings()` SEKALI di awal `run()`, dipakai konsisten untuk validasi risk-gate maupun eksekusi (`tradeAmountIdr` dioper eksplisit ke `paper.ts`/`live.ts`, bukan masing-masing fetch sendiri secara terpisah yang berisiko tidak sinkron).
`allowAutoTrade` → `settings.enabled` (Firestore), `maxOpenPosition` dikembalikan setelah sempat hilang di versi sebelumnya.
Emergency stop (`RISK_CONFIG.emergencyStop`, env var) HANYA blokir BUY baru — SELL (termasuk stop-loss/take-profit paksa) TIDAK PERNAH diblokir, supaya bot selalu bisa melindungi modal.
`maxExposurePercent` & `maxDailyLossPercent` sekarang pakai saldo ASLI Indodax (lewat `getActiveIndodaxAccount()` + `IndodaxClient.getInfo()`) saat mode live — sebelumnya salah pakai saldo paper trading bahkan saat live (bug serius, sudah diperbaiki).
Dual-gate live mode DIPERTAHANKAN: `settings.mode === "live"` (Firestore, editable UI) DAN `BOT_LIVE_CONFIRM === "true"` (env var, butuh redeploy) — supaya live trading TIDAK PERNAH aktif hanya karena seseorang mengubah sesuatu di dashboard.
`paper.ts` & `live.ts` — `buy()` terima `tradeAmountIdr` eksplisit opsional dari caller; kalau diisi, dipakai apa adanya (tidak fetch ulang settings sendiri) — menghilangkan celah "validasi cek angka A, eksekusi pakai angka B".
`scheduler/cron.ts` (v0.1.0) — daftar pair sekarang dari `BotSettings.pairs` (Firestore, editable dari Settings UI), BUKAN lagi env var statis. Dinormalisasi lewat `PairValidator.normalize()`.
Modul baru yang ditemukan & diperbaiki (barrel export hilang / duplikasi tipe / field salah — pola yang sama berulang seperti sesi sebelumnya):
`services/diagnostics/` — `DiagnosticsReport` field flat, bukan nested `.analysis`.
`services/observability/` — barrel hilang export untuk 3 file yang belum diimplementasikan (`logging.ts`, `metrics.ts`, `telemetry.ts` — sengaja di-skip, belum dibuat).
`services/pipeline/` — `PipelineContext` duplikat (`pipelineStage.ts` vs `pipelineContext.ts`, digabung jadi satu sumber), `PipelineBuilder.build()` lupa isi field wajib `id`/`version`, `pipelineManager.ts` belum ada (di-skip di barrel).
Status keamanan SAAT INI
`BOT_LIVE_CONFIRM=false` di Vercel (sengaja dimatikan sampai semua fix di atas ter-commit & diverifikasi build sukses).
Kode live trading belum pernah sukses ter-deploy sampai sesi ini (selalu ada build error yang menghalangi) — jadi belum ada order asli yang pernah tereksekusi.
JANGAN aktifkan `BOT_LIVE_CONFIRM=true` sampai: (a) build sukses total, (b) sudah dites di mode paper beberapa siklus dengan log yang masuk akal, (c) investigasi `paperTrading/` vs `trading/paper.ts` yang masih tertunda sudah dituntaskan.
Roadmap update
Tahap	Status
Konsolidasi execution/engine.ts + executionEngine.ts	✅ Selesai
Investigasi paperTrading/ vs trading/paper.ts	🔄 Masih tertunda (JANGAN diasumsikan selesai)
Live trading Indodax (HMAC, kredensial per-akun, dll)	✅ Kodenya sudah ada & diperbaiki, BELUM pernah dites nyata (BOT_LIVE_CONFIRM masih false)
RISK_CONFIG validasi di jalur eksekusi	✅ Lengkap (emergencyStop, allowAutoTrade/enabled, cooldown, maxOpenPosition, maxTradeAmount, maxExposurePercent, maxDailyLossPercent — semua tersambung & pakai saldo asli saat live)
Position-awareness strategi (auraTrend dkk)	⏳ Belum — CATATAN: strategi ini kemungkinan besar TIDAK dipakai jalur live sekarang (jalur live pakai `DecisionEngine` sederhana di `services/trading/decision.ts`, isinya belum pernah direview)
Testing menyeluruh mode PAPER	⏳ Belum dimulai serius
Aktifkan BOT_MODE=live nominal kecil	⏳ Belum — tunggu semua di atas tuntas
Multi-pair
Sudah didukung penuh via `BotSettings.pairs` (Firestore, edit dari Settings UI, contoh saat ini: `btcidr`, `ethidr`, `solidr`). Rencana lanjutan: fetch daftar SEMUA pair IDR yang tersedia di Indodax (`/api/pairs`, endpoint publik) supaya opsi di UI Settings otomatis lengkap & selalu update — belum dikerjakan.
✅ RESOLVED: `services/paperTrading/` vs `services/trading/paper.ts`
Keputusan final: `services/trading/paper.ts` adalah sistem aktif. `services/paperTrading/` ORPHAN, aman dihapus.
Bukti konklusif:
Halaman live `/dashboard/paper-trading` (`src/pages/dashboard/paper-trading.tsx`) fetch dari `/api/paper-trading/status`.
`src/pages/api/paper-trading/status.ts` baca langsung dari koleksi Firestore `paper_portfolio/default`, `paper_positions`, `paper_trade_logs`.
Ketiga nama koleksi itu PERSIS sama dengan yang ditulis `paperTradingStore.ts` (`savePaperPortfolio`, `savePaperPosition`, `logPaperTrade`) — yang dipakai `services/trading/paper.ts`.
Search menyeluruh: TIDAK ADA file di luar folder `services/paperTrading/` yang mengimpornya (`account.ts`, `engine.ts`, `index.ts`, `orders.ts`, `simulator.ts`, `tracker.ts`, `types.ts` — semua orphan).
Tindakan: folder `src/services/paperTrading/` boleh dihapus kapan saja. Bukan lagi item "jangan diasumsikan selesai" — sudah final.
Session Log 4 — Integrasi Strategi Orphan, AI Advisory, Redaksi Keamanan
(Lanjutan sesi trading engine. Baca "✅ STATUS TERVERIFIKASI" di paling atas dokumen dulu -- itu ringkasan dari sesi ini, sudah diverifikasi ulang ke kode. Bagian ini cuma kronologi/detail tambahan.)
Yang dikerjakan sesi ini
Root cause "sinyal statis HOLD" diselesaikan -- `TradingEngine.run()` sebelumnya pakai `DecisionEngine.evaluate()` (AND-gate kaku: BUY hanya kalau EMA cross DAN RSI<=35 sekaligus, selain itu selalu HOLD). Diganti sumber sinyal utamanya jadi `strategyManager.evaluate()` (strategi AURA_TREND, rule-based berbobot, banyak indikator).
Sempat dibangun pendekatan "gerbang berlapis" (Gerbang 2/3/4) yang menumpuk `strategyManager.compare()` + `ScoreEngine` (Momentum/Trend/Volatility/Volume rules) + AI sebagai AND-gate wajib berurutan di atas `DecisionEngine`. Pendekatan ini DIBATALKAN oleh pemilik project sendiri (lewat file `engine.ts` yang di-paste ulang ke chat) karena membuat BUY makin jarang muncul -- bertentangan dengan tujuan awal.
Arsitektur final yang dipakai sekarang: `strategyManager` sebagai sumber sinyal utama + 2 sanity-check LONGGAR (bukan AND-gate ketat -- lihat detail di "✅ STATUS TERVERIFIKASI" di atas) + AI advisory non-blocking. Filosofi: cukup jaring pengaman terhadap kontradiksi kuat, jangan mewajibkan semua sistem setuju.
`services/indicator/` (singular) sempat diperluas (+SMA, +OBV, di `types.ts`/`registry.ts`/`manager.ts`) untuk mendukung `TrendRule`/`VolumeRule` di pendekatan gerbang berlapis yang akhirnya dibatalkan (poin 2). Perluasan ini TIDAK dihapus lagi (tidak mengganggu, aman dibiarkan orphan) tapi TIDAK dipakai arsitektur final.
AI advisory dibangun dari nol -- `services/intelligence/ai/orchestrator.ts` ternyata py bug lama: memanggil API LLM sungguhan tapi HASIL BALASANNYA DIBUANG (hardcode `signal:"HOLD"`, komentar sendiri bilang "Phase 6 -- sementara HOLD, nanti Analyzer ubah content jadi BUY/HOLD/SELL"). `ai/analyzer.ts` yang disebut di komentar itu ternyata BUKAN AI sama sekali (scorer manual berbasis indikator, tidak pernah baca `response.content`). Kedua potongan itu TIDAK PERNAH benar-benar tersambung. Dibuat modul baru `services/intelligence/ai/responseParser.ts` (parse JSON balasan LLM -> `AIAnalysis` terstruktur, fail-safe return `null` kalau parsing gagal) sebagai jalur terpisah, TANPA mengubah `orchestrator.ts`/`analyzer.ts` lama. Dipanggil sebagai advisory-only (logged, non-blocking) di `engine.ts` lewat `logAIAdvisory()`, auto-detect provider (OpenAI/Gemini/Claude/DeepSeek) dari env var yang tersedia.
`cron.ts` disesuaikan -- sekarang membangun `IndicatorFeatureVector` lengkap (RSI/EMA/MACD/ATR/ADX/Stochastic/Bollinger) dari `@/services/indicators` (plural) memakai candle asli, sesuai kontrak `TradingEngineInput.features` yang baru.
Ditemukan bug proses sendiri, sudah diperbaiki: sempat pakai `npx tsc` untuk verifikasi sepanjang sesi, yang diam-diam gagal total di error konfigurasi (`TS5101`, `baseUrl` deprecated) TANPA memeriksa satu file pun -- semua klaim "tsc bersih" sebelum titik ini di sesi ini TIDAK VALID. Diperbaiki dengan `npm install` penuh + pakai `./node_modules/.bin/tsc` (versi proyek yang benar). Setelah itu baru dapat sinyal valid: 1 error nyata (mismatch kontrak `cron.ts` vs `engine.ts` baru), sudah diperbaiki, sekarang 0 error.
Audit `docs/claude.md` ini sendiri -- ditemukan dua `ACCOUNT_ENCRYPTION_KEY` mentah tertulis di dokumen (kemungkinan ter-commit), sudah di-redact. Ditemukan juga bahwa dokumen ini py dua narasi historis tumpang tindih (bagian awal vs akhir dokumen bicara topik sama dengan kesimpulan BERBEDA, kadang bertentangan) -- diverifikasi ke kode langsung: klaim yang BENAR untuk isu plaintext API key Indodax adalah sudah diperbaiki (AES-256-GCM + `firestore.rules` ada & terverifikasi di kode), bukan klaim "belum diperbaiki" di bagian awal dokumen.
Yang BELUM dikerjakan / perlu diverifikasi sesi berikutnya
Duplikasi `bot_control`/`BOT_CONFIG` vs `bot_settings`/`BotSettings` -- lihat detail lengkap di "✅ STATUS TERVERIFIKASI" di atas. Trade amount dari slider dashboard bisa berbeda dari yang divalidasi risk-gate saat paper trading. Belum diputuskan mana yang jadi sumber tunggal.
`src/services/trading/strategy.ts` (masih panggil `DecisionEngine.evaluate()`) dan `src/api/bot/execute.ts` + `execution/executionEngine.ts` -- dua jalur trading terpisah yang belum diverifikasi apakah aktif dipanggil dari mana pun. Jangan asumsikan orphan ATAU aktif tanpa cek dulu siapa pemanggilnya.
`services/paperTrading/` -- kesimpulan lama "final, aman dihapus" belum diverifikasi ulang setelah semua perubahan `engine.ts`/`paper.ts` sesi ini.
`npm run build` (Next.js) belum dijalankan sesi ini, cuma `tsc --noEmit`. Minta build log Vercel terbaru sebelum deploy.
`ACCOUNT_ENCRYPTION_KEY` yang bocor -- lihat peringatan keamanan di paling atas dokumen, WAJIB di-rotate kalau belum.
Threshold sanity-check (kontradiksi kuat 2/2 strategi lain, confidence<30 di ScoreEngine) belum pernah diuji di paper trading nyata -- pantau log `[Sanity Check 1/2 ...]` beberapa siklus sebelum percaya kalibrasinya sudah pas.
Session Log 5 — Canary Metrics untuk Live Trading Skala Kecil (via clone GitHub langsung)
(Sesi ini pertama kali kerja lewat `git clone` langsung dari repo publik, bukan zip upload manual dari user - jadi verifikasi `tsc`/`npm run build` di sesi ini valid terhadap kode ASLI, bukan sandbox yang mungkin sudah divergen. Rekomendasi: kalau memungkinkan, sesi Claude berikutnya juga clone langsung dari `https://github.com/rakajuliantoro17-art/AutoIDX` alih-alih terima zip dari user, supaya tidak ada lagi masalah "versi saya beda dari punya kamu" seperti beberapa sesi sebelumnya.)
Yang dikerjakan
Tujuan user: live trading dengan limit kecil untuk testing. Ditemukan `services/liveTrading/monitoring/canaryMetrics.ts` (class `CanaryMetrics` - hitung error rate/win rate/drawdown/latency, status HEALTHY/WARNING/CRITICAL) sudah ditulis dengan baik tapi orphan total, in-memory only (state hilang tiap invocation serverless baru).
`services/liveTrading/monitoring/canaryStore.ts` (baru) - persist order canary ke Firestore (`canary_metrics/live`, Admin SDK, pola sama `riskState.ts`/`modelStore.ts`). Pelajaran dari sesi ML sebelumnya diterapkan: `getCanarySnapshot()` membungkus tiap `metrics.recordOrder()` dalam try/catch sendiri-sendiri (defense in depth) - karena `CanaryMetrics.recordOrder()` melempar error untuk `amount<=0`, satu record rusak tidak boleh bikin seluruh snapshot gagal dihitung selamanya.
`services/trading/live.ts` disambungkan - `buy()`/`sell()` di-restructure jadi wrapper (logika asli dipindah ke `buyInternal()`/`sellInternal()`, TIDAK diubah) yang mencatat tiap eksekusi (sukses/gagal + latency) ke canary lewat `recordCanarySafe()` (best-effort, try/catch, TIDAK PERNAH menggagalkan trade asli kalau pencatatan metrik gagal). `buy()` sekarang cek `getCanarySnapshot().status` DULU - kalau `CRITICAL`, BUY live baru diblokir otomatis SEBELUM order dikirim ke Indodax. `sell()` SENGAJA tidak ada pengecekan ini, konsisten dengan prinsip Emergency Stop yang sudah ada di `engine.ts` ("blokir BUY baru saja, jangan pernah blokir SELL").
`src/pages/api/canary/status.ts` (baru) - GET snapshot (auth `verifyIdToken`, pola sama `bot/state.ts`), POST `{reset:true}` untuk mulai periode baru.
`src/pages/dashboard/canary-monitor.tsx` (baru) + link sidebar - halaman terpisah (bukan taruh di `dashboard/index.tsx` yang lagi mungkin aktif diedit sesi lain) supaya user bisa lihat status canary tanpa buka DevTools.
Yang BELUM dikerjakan / catatan jujur
PnL/equity real-time TIDAK mengalir ke canary. `live.ts` tidak tahu entry price (itu di-track `engine.ts` via `state.entryPrice`), jadi `recordCanaryOrder()` dari `live.ts` cuma isi `status`/`latencyMs`, TIDAK isi `pnl`. Akibatnya `drawdown`/`totalPnl`/`winRate` di snapshot canary saat ini SELALU 0 sampai ada yang menyambungkan realized PnL dari `engine.ts` (`recordRealizedPnl(pnlIdr)` di case SELL) ke `canaryStore`. Sengaja tidak disentuh sesi ini untuk menghindari collision di `engine.ts` yang aktif dikerjakan banyak sesi - kalau mau lengkap, tambahkan SATU baris best-effort setelah `recordRealizedPnl(pnlIdr)` yang panggil canary equity update.
Ambang batas default `CanaryMetricsConfig` (maxErrorRate 5%, maxDrawdown 3%, maxLoss 0 - artinya rugi bersih SEDIKIT SAJA langsung CRITICAL) dipakai apa adanya dari kode yang sudah ada, TIDAK diubah/ditebak sesi ini. `maxLoss:0` sangat ketat (cocok untuk fase awal testing tapi user perlu tahu ini akan halt di kerugian pertama begitu PnL tersambung - lihat poin di atas). Belum didiskusikan dengan user apakah ini nilai yang diinginkan.
Belum pernah dicoba dengan live trading sungguhan (belum ada order live yang tereksekusi untuk diuji) - baru lolos `tsc --noEmit` + `npm run build` penuh terhadap kode asli via clone.
Audit repo ini juga menemukan dokumen `docs/claude.md` ini sendiri sudah 1174 baris dengan beberapa duplikasi historis (bagian sama muncul >1x karena pola append changelog) - belum dirapikan, di luar scope sesi ini.
Session Log 6 — Live Trading Config (Fase Canary) Diaktifkan
Lanjutan langsung Session Log 5 (Canary Metrics). Ditemukan `services/liveTrading/risk/liveTradingConfig.ts` - orphan, didesain khusus untuk "live trading skala kecil untuk testing" (persis tujuan user): `canaryOnly`, `maxTradeAmount` (default Rp25.000), `maxOpenOrders` (default 1), `maxConsecutiveFailures` (default 3).
Bug ditemukan SEBELUM disambungkan (untung belum sempat dipakai): file aslinya baca env var `BOT_MAX_TRADE_AMOUNT` dan `BOT_MAX_DAILY_LOSS` - DUA nama ini SUDAH dipakai untuk hal lain dengan arti/satuan berbeda (`config/bot.ts` BOT_CONFIG.maxTradeAmount default 50rb; BOT_CONFIG.maxDailyLoss & RISK_CONFIG.maxDailyLossPercent keduanya PERSENTASE, sedangkan file ini bacanya sebagai RUPIAH ABSOLUT). Kalau disambung apa adanya, orang yang set `BOT_MAX_DAILY_LOSS=5` (maksud "5%") akan diam-diam ditafsirkan jadi "batas rugi Rp5" oleh config canary ini. Semua env var yang berpotensi bentrok sudah diganti prefix `BOT_CANARY_*` (lihat `docs/environment-variables.md`, bagian baru "Live Trading Fase Canary").
Yang disambungkan
`trading/live.ts` `buy()` sekarang cek (berurutan, semua fail-closed):
`BOT_CANARY_ENABLED === "true"` - gerbang TAMBAHAN, default FALSE (terpisah dari BOT_MODE/BOT_LIVE_CONFIRM yang sudah ada).
Kalau `canaryOnly` aktif (default true): nominal trade dibatasi `maxTradeAmount`.
`maxOpenOrders` (pakai `getOpenPositionsCount()` yang sudah ada di botState.ts).
`maxConsecutiveFailures` - dihitung dari `canaryStore.getRecentCanaryOrders()` (fungsi baru, expose order mentah karena `CanaryMetricsSnapshot` cuma simpan agregat).
Status Canary CRITICAL (dari Session Log 5).
PENTING - dampak ke deployment yang sudah jalan
`BOT_CANARY_ENABLED` default FALSE. Begitu 3 file sesi ini di-deploy, SEMUA BUY live akan mulai ditolak sampai user set env var ini `"true"` di Vercel. Ini disengaja (fail-closed, konsisten filosofi dua-gerbang yang sudah ada), TAPI user harus diberi tahu eksplisit sebelum deploy - jangan biarkan mereka kaget kenapa bot berhenti BUY.
Belum ditegakkan / catatan jujur
`requireReconciliation` disimpan di config tapi TIDAK ditegakkan kode manapun - butuh bandingkan posisi tercatat vs saldo/posisi asli Indodax, belum ada.
`maxDailyLossIdr` (canary) juga belum ditegakkan di `live.ts` - RISK_CONFIG.maxDailyLossPercent (existing, di engine.ts) sudah menutupi kasus serupa dengan basis persentase, jadi belum genting, tapi kalau mau presisi sesuai desain asli file ini, perlu ditambahkan.
Diverifikasi via clone langsung (`git clone https://github.com/rakajuliantoro17-art/AutoIDX.git`) - `tsc --noEmit` + `npm run build` PENUH sukses terhadap kode asli, semua route (termasuk `/dashboard/canary-monitor`, `/api/canary/status`, `/api/ml/*`) ter-generate benar.
Session Log 8 — Rate Limiter Diaktifkan (Firestore-backed)
`services/security/rateLimiter.ts` (class `RateLimiter`) sebelumnya orphan total, in-memory (Map biasa) - percuma di serverless Vercel karena tiap invocation baru = memory kosong lagi.
Yang dikerjakan
`services/security/rateLimitStore.ts` (baru) - versi Firestore-backed (transaction untuk atomicity), fixed-window counter per key. Fail-open dengan sengaja kalau Firestore error (rate limit cuma defense-in-depth, bukan kontrol keamanan utama - itu tugas `verifyApiAuth`). Tidak mengubah/menghapus `rateLimiter.ts` yang lama (masih ada, masih orphan, biarkan seandainya ada yang mau pola in-memory untuk kasus lain).
`pages/api/ml/train.ts` - dibatasi 5x/10 menit per user (`ml_train:${uid}`). Training = beberapa request Indodax + tulis Firestore + gradient descent asli, bukan operasi ringan.
`pages/api/canary/status.ts` - reset (aksi destruktif, hapus riwayat canary) dibatasi 3x/jam per user (`canary_reset:${uid}`).
`firestore.rules` TIDAK perlu diubah - koleksi baru `rate_limits` sudah otomatis tertutup dari client lewat rule `{document=**}: deny` yang sudah ada.
Catatan jujur
Belum disambungkan ke endpoint lain yang berpotensi disalahgunakan (`indodax-accounts` POST, `bot/control`) - baru 2 endpoint paling jelas butuh (training mahal, reset destruktif). Bisa diperluas kalau ada indikasi penyalahgunaan nyata.
Diverifikasi via clone langsung, `tsc --noEmit` + `npm run build` PENUH sukses, 0 error.
Catatan retroaktif — dokumentasi yang bolong dari sesi sebelumnya (ditemukan lewat diff kode langsung, BUKAN dari log manapun, jadi mohon verifikasi ulang detailnya kalau relevan): `services/resilience/circuitBreaker.ts` disambungkan ke `scanner/index.ts` (satu instance per siklus `scanMarket()`, fail-fast kalau Indodax down total di tengah scan). `services/resilience/retryExecutor.ts` disambungkan ke `services/indodax/api.js` - HANYA endpoint publik (ticker/depth/trades/pairs), sengaja TIDAK dipasang di private/trade karena risiko retry order yang sebenarnya sudah sukses. `services/analytics/riskAnalytics.ts` diaktifkan lewat endpoint baru `pages/api/analytics/risk.ts` + `dashboard/analytics.tsx` ditulis ulang total (versi lama statis hardcode, tidak pernah berubah apapun kondisinya) + link Sidebar baru "Risk Analytics". `services/health/checks/exchangeHealth.ts` yang tadinya `TODO` stub sekarang benar-benar ping Indodax lewat `indodaxClient.ping()`. `services/health/readiness.ts` diperbaiki - `schedulerHealth.isHealthy()` sebelumnya dipanggil di luar `Promise.all()` (sekuensial, bukan bug fatal tapi tidak konsisten), sekarang ikut di-parallel-kan.
Session Log 9 — Live Order Lock (Idempotency Guard) Disambungkan
File `services/firebase/liveOrderLock.ts` sudah ada dari sesi sebelumnya (well-designed: Firestore transaction, status PENDING/COMPLETED/FAILED/UNCERTAIN, window 60 detik) TAPI belum pernah dipanggil dari manapun - ditemukan lewat grep menyeluruh, bukan diklaim dari log manapun.
Yang disambungkan
`buyInternal()` DAN `sellInternal()` di `trading/live.ts` (sebelumnya cuma disebut untuk BUY di komentar file lock itu sendiri - SELL disambungkan juga sesi ini karena risiko duplikat sama nyatanya, bisa oversell posisi kalau cron overlap):
`acquireLiveOrderLock(pair, side)` dipanggil SETELAH validasi pre-flight (BUY: setelah cek saldo; SELL: setelah amount divalidasi) tapi SEBELUM `client.trade()` - kalau ada lock PENDING lain untuk pair+side yang sama, order tidak dikirim sama sekali ke Indodax.
Pola `lockResolved` (boolean flag + try/finally) dipakai supaya jalur UNCERTAIN (exception network dari Indodax, order BISA JADI tetap tereksekusi) menahan lock lewat `markLiveOrderUncertain()` alih-alih ikut ter-release oleh finally block seperti jalur gagal biasa (CERTAIN).
Jalur sukses melepas lock (`releaseLiveOrderLock(..., true)`) SEGERA setelah `client.trade()` berhasil, SEBELUM `recordTrade()`/`recordLog()` post-processing - supaya kegagalan Firestore di pencatatan (bukan soal duplikat order) tidak menahan lock tanpa perlu.
Belum ditegakkan / catatan jujur
Order yang ter-mark UNCERTAIN akan memblokir SEMUA order pair+side yang sama tanpa batas waktu sampai di-resolve manual lewat `resolveLiveOrderLock()` - BELUM ada UI/endpoint untuk operator melakukan ini, saat ini hanya bisa lewat panggilan fungsi langsung/Firestore console. Kalau order live pertama kebetulan UNCERTAIN, bot akan diam tidak BUY/SELL pair itu lagi sampai user sadar dan resolve manual - PERLU diberi tahu ke user, dan idealnya dibuatkan tombol resolve di dashboard sebelum benar-benar live nominal besar.
BELUM diverifikasi via `tsc --noEmit`/`npm run build` sungguhan - sesi ini dikerjakan di sandbox tanpa akses internet/`node_modules`, jadi TIDAK bisa clone atau install dependency. Verifikasi HANYA lewat baca ulang manual + cek brace/paren seimbang. WAJIB jalankan build asli (clone repo atau lihat log Vercel) sebelum menganggap ini aman di-deploy.
Belum pernah dicoba dengan live trading sungguhan.
Session Log 10 — ML Advisory Disambungkan ke Live Trading (Advisory-Only)
(Sesi ini dikerjakan dari zip upload user, BUKAN clone langsung -- sama seperti Session Log 4 dan sebelumnya, verifikasi tsc/build TIDAK bisa dijalankan, lihat "Yang BELUM dikerjakan" di bawah. Ikuti rekomendasi Session Log 5: sesi berikutnya sebaiknya clone langsung dari GitHub kalau memungkinkan.)
Konteks: user eksplisit minta "integrasi file orphan agar optimal auto live trading". Diverifikasi dulu ke kode (bukan percaya klaim orphan lama di dokumen ini) -- ditemukan beberapa status orphan di dokumen SUDAH BASI (services/validation/, services/strategy/rules/{momentumRule,volatilityRule}, sebagian services/intelligence/ai/* ternyata SUDAH disambungkan sesi-sesi sebelumnya tanpa tercatat di sini). Yang benar-benar masih orphan dari live path: services/ml/* (predictor.ts sudah bukan placeholder, trainer.ts sudah bukan fake sleep(), disambungkan ke /api/ml/train dan /api/ml/predict -- TAPI hasilnya tidak pernah dibaca engine.ts), trendRule/volumeRule, ai/orchestrator.ts+analyzer.ts (sengaja ditinggalkan, lihat catatan lama), dan api/bot/execute.ts (jalur eksekusi terpisah dari cron, belum diaudit sesi ini -- BELUM diverifikasi aktif/tidak).
Scope yang dikonfirmasi user sebelum eksekusi: HANYA sambungkan prediksi ML, sebagai ADVISORY-ONLY (dicatat log, tidak pernah memblokir/mengubah keputusan) -- persis pola AI Advisory (OpenAI/Gemini/Claude/DeepSeek) yang sudah ada. TIDAK diminta jadi sanity-check/gate. trendRule/volumeRule dan audit api/bot/execute.ts SENGAJA tidak disentuh sesi ini (user pilih fokus ML saja).
Yang dikerjakan
`services/indicators/index.ts` -- `IndicatorFeatureVector` ditambah 2 field OPSIONAL (`plusDI?`, `minusDI?`). Non-breaking (optional, semua consumer lama tetap valid). Alasan: model ML dilatih pakai plusDI/minusDI (lihat services/ml/dataset/collector.ts) tapi feature vector jalur live sebelumnya membuang field ini walau calculateADX() sudah menghitungnya.
`services/scheduler/cron.ts` -- 2 baris ditambahkan (`plusDI: adxResult.plusDI, minusDI: adxResult.minusDI`) di konstruksi `features`. TIDAK ada fetch/hitung ulang candle tambahan -- adxResult sudah dihitung baris sebelumnya, cuma sebelumnya dibuang.
`services/intelligence/ml/mlAdvisor.ts` (BARU) -- adapter tipis, pola PERSIS SAMA seperti decisionExplainer.ts (observability-only, fail-safe total, kalau dihapus tidak ada perilaku trading yang berubah). `getMLAdvisory(pair, features)` -> mapping IndicatorFeatureVector ke Record<string,number> dengan key PERSIS SAMA seperti dataset/collector.ts (price, rsi14, emaFast, emaSlow, emaSpreadPct, macd, macdSignal, macdHistogram, adx, plusDI, minusDI, stochK, stochD, volume) -> panggil modelPredictor.predict() -> format satu baris log, atau return null kalau gagal (paling umum: belum ada model terlatih -- ini kondisi NORMAL, bukan bug). TIDAK ada folder index.ts barrel (sengaja konsisten dengan services/intelligence/ai/ yang juga tidak punya barrel, diimpor by path langsung).
`services/trading/engine.ts` -- 2 perubahan kecil di `logAIAdvisory()` (pola sama seperti integrasi decisionExplainer.ts sebelumnya): 1 baris import baru (`mlAdvisor`), 1 blok try/catch baru di AWAL fungsi (SEBELUM early-return `availableCandidates.length===0` -- sengaja diletakkan sebelum situ karena ML advisory tidak butuh env key LLM apapun, harus tetap jalan walau tidak ada API key OpenAI/Gemini/dst). Log ditulis lewat `recordLog("BOT","info", ...)` yang sudah ada, tidak ada helper baru.
Yang BELUM dikerjakan / catatan jujur
BELUM diverifikasi via `tsc --noEmit`/`npm run build` sungguhan -- sandbox sesi ini tanpa akses internet/`node_modules`. Verifikasi HANYA baca ulang manual + cek brace/paren seimbang (dikonfirmasi imbalance 1 paren di engine.ts adalah PRE-EXISTING di file asli sebelum sesi ini, bukan dari perubahan sesi ini -- dicek dengan diff terhadap zip asli). WAJIB jalankan build asli (clone repo atau minta log Vercel) sebelum deploy.
Belum ada model ML yang terlatih di production (asumsi) -- kalau `POST /api/ml/train` belum pernah dijalankan sukses, `getMLAdvisory()` akan selalu return null (fail-safe), log "[ML Advisory ...]" tidak akan muncul sampai training pertama dilakukan lewat dashboard/API.
Belum ada indikator UI di dashboard yang menunjukkan status ML advisory (kapan terakhir prediksi, berapa confidence rata-rata, dst) -- saat ini cuma muncul di Activity Log seperti AI Advisory lainnya.
trendRule/volumeRule (orphan) dan audit api/bot/execute.ts (jalur eksekusi ganda, status aktif/tidak belum jelas) SENGAJA tidak disentuh sesi ini -- di luar scope yang dikonfirmasi user. Lihat "Audit Detail" di atas untuk detail masing-masing kalau mau dilanjutkan sesi berikutnya.
Peringatan keamanan `ACCOUNT_ENCRYPTION_KEY` yang bocor (lihat paling atas dokumen ini) -- BELUM dikonfirmasi user sudah di-rotate atau belum saat sesi ini dimulai. Sesi berikutnya WAJIB tanya ulang kalau belum ada jawaban eksplisit.
Session Log 11 — Audit api/bot/execute.ts + Perbaikan Keamanan Kritis (Endpoint Trading Tanpa Auth)
(Lanjutan Session Log 10, item yang sengaja di-defer. User minta "lanjut" tanpa spesifikasi lebih lanjut -- diprioritaskan audit ini dulu dari 2 opsi tersisa (trendRule/volumeRule vs audit execute.ts) karena berkaitan langsung dengan keamanan uang, sesuai aturan wajib dokumen ini: "Kalau menemukan isu keamanan: laporkan dulu ke user secara eksplisit sebelum lanjut kerja lain".)
Temuan
`src/api/bot/execute.ts` TERNYATA BUKAN jalur eksekusi paralel yang berbahaya seperti dikhawatirkan Session Log 4/9 -- sudah memanggil `executeCron()` (pipeline yang SAMA persis dipakai cron terjadwal), bukan logika terpisah. Ini kabar baik, klaim lama "belum diverifikasi apakah aktif" di dokumen ini SEKARANG terjawab: aktif, dan sudah delegasi ke jalur kanonik.
TAPI ditemukan bug keamanan serius yang belum pernah tercatat di manapun: `api/bot/route.ts` (dipanggil publik lewat `/api/bot`, App Router GET handler) TIDAK PUNYA autentikasi sama sekali, DAN tidak memakai `cronLock` yang sudah ada. Dibandingkan `/api/cron/scan.ts` yang sudah benar (cek `CRON_SECRET` Bearer token + `acquireCronLock()`), `/api/bot` API benar-benar terbuka ke publik.
Dampak: (1) siapapun yang tahu URL bisa memicu siklus trading (bisa BUY/SELL sungguhan kalau `BOT_MODE=live`) kapan saja tanpa login. (2) Kalau tertembak bersamaan dengan cron terjadwal, `executeCron()` bisa jalan 2x paralel tanpa proteksi -- race condition di Firestore (baca posisi/saldo stale), berpotensi double BUY/SELL.
Dicek juga: tidak ada pemanggil dari frontend (`grep` menyeluruh ke semua `.tsx`) -- endpoint ini genuinely tidak dipakai UI manapun saat ini, tapi tetap reachable publik karena route App Router aktif (`export const dynamic = "force-dynamic"`).
Yang diperbaiki
`src/api/bot/route.ts` (v0.0.2) -- ditambah 2 lapis proteksi, pola PERSIS SAMA seperti `/api/cron/scan.ts`:
Auth: header `Authorization: Bearer <CRON_SECRET>` wajib cocok (reuse env var `CRON_SECRET` yang sudah ada, BUKAN secret baru -- endpoint ini secara fungsi trigger manual untuk pipeline yang sama dengan cron, bukan API end-user).
Lock: `acquireCronLock()` dipanggil sebelum `executeBot()`, `release()` di `finally` -- kalau lock sedang dipegang siklus lain, request di-skip aman (response 200, `{skipped:true}`), BUKAN dijalankan dobel.
`docs/environment-variables.md` -- baris `CRON_SECRET` diperbarui, sekarang dicocokkan di 2 tempat.
Keputusan TERBUKA -- belum diputuskan, jangan asumsikan
Karena endpoint ini sekarang butuh `CRON_SECRET` (server-side secret), TIDAK BISA dipanggil langsung dari client browser (kalau mau tombol "Run Now" di dashboard, JANGAN expose `CRON_SECRET` ke client -- butuh API route perantara yang auth-nya `verifyApiAuth`/Firebase ID Token, lalu route itu yang menyimpan `CRON_SECRET` server-side dan memanggil `/api/bot` secara internal, ATAU ganti langsung auth `/api/bot` ke `verifyApiAuth`). Belum dikerjakan sesi ini karena tidak ada permintaan UI eksplisit untuk fitur ini -- tanya user dulu kalau mau dibuatkan.
Yang BELUM dikerjakan / catatan jujur
BELUM diverifikasi `tsc`/`npm run build` sungguhan -- sandbox sesi ini masih tanpa akses internet, sama seperti Session Log 10. Verifikasi manual: brace/paren seimbang, signature `successResponse`/`errorResponse` dicocokkan ke `response.ts` langsung.
`trendRule`/`volumeRule` (orphan strategy rules) BELUM dikerjakan -- masih di antrian kalau user mau lanjutkan.
Belum dicek apakah ada endpoint App Router lain dengan pola serupa (dynamic route publik tanpa auth) -- audit ini hanya fokus ke `/api/bot` sesuai scope temuan. Kalau mau menyeluruh, perlu audit semua `app/api/*/route.ts` satu-satu.
Session Log 12 — Audit Sinkronisasi Sesi Paralel + Cleanup Dead Code (Session Log 11 DIGANTIKAN)
User meng-update repo lewat sesi Claude lain secara paralel setelah Session Log 11 (CanaryGate) dikirim tapi SEBELUM di-commit user. Audit diff penuh (bukan asumsi) menemukan sesi lain membangun solusi requireReconciliation yang BERBEDA dan SUDAH DI-COMMIT ke live.ts: `assertReconciliationFresh()` + `services/firebase/reconciliationStatus.ts` (koleksi Firestore `system_status/reconciliation`) -- BUKAN `CanaryGate`/`canaryContextBuilder.ts` dari Session Log 11.
Keputusan
Solusi sesi lain DIPERTAHANKAN (lebih scoped, tidak menyeret seluruh cluster canary/ Phase 38 yang punya masalah in-memory state di CanaryManager/CanaryGuard seperti dicatat Session Log 11). Session Log 11 secara EFEKTIF DIGANTIKAN, BUKAN digabung -- CanaryGate/canaryConfig/canaryContext dkk KEMBALI 100% orphan (tidak ada regresi, cuma tidak jadi dipakai).
File YANG DIHAPUS sesi ini (dead code peninggalan Session Log 11, sudah tidak direferensikan apapun -- diverifikasi lewat grep menyeluruh sebelum hapus): `services/firebase/reconciliationState.ts` (duplikat `reconciliationStatus.ts` sesi lain, field/collection berbeda, TIDAK dipanggil `reconcile.ts` versi terbaru), `services/liveTrading/canary/canaryContextBuilder.ts` (dependen ke CanaryGate yang tidak lagi dipakai).
Temuan lain dari sesi paralel itu (BUKAN dikerjakan sesi ini, cuma diverifikasi tidak ada konflik/dangling import lewat audit diff penuh + cek eksistensi semua file yang di-import baru): `uncertainOrderReconciler.ts` (auto-resolve/escalate lock UNCERTAIN dari liveOrderLock.ts berdasar riwayat trade asli Indodax -- MENUTUP celah yang dicatat jujur di Session Log 9 "belum ada cara resolve UNCERTAIN selain manual Firestore console"), `cronHeartbeat.ts` (deteksi kalau trigger cron eksternal berhenti menembak), `IndodaxClient.tradeHistory()`/`openOrders()` (endpoint privat baru), position sizing berbasis risk (`BOT_SIZING_MODE=RISK_BASED`, default off/FIXED), trend+volume advisor & ML advisor (observability-only, tidak memblokir BUY/SELL), auth+lock ditambahkan ke `api/bot/route.ts` (SEBELUMNYA endpoint trigger trading live TANPA auth sama sekali -- perbaikan keamanan penting), advanced portfolio metrics (profit factor/expectancy/drawdown).
Belum ditegakkan / catatan jujur
Env var reconciliation freshness BERNAMA `BOT_CANARY_RECONCILIATION_MAX_AGE_MINUTES` (menit, default 15) di solusi sesi lain -- BUKAN `BOT_CANARY_MAX_RECONCILIATION_AGE_MS` (milidetik) yang sempat didaftarkan Session Log 11. `docs/environment-variables.md` SUDAH diperbarui sesi ini: 3 env var CanaryGate yang tidak lagi berpengaruh (`BOT_CANARY_MAX_ORDERS_PER_DAY` dkk) TIDAK PERNAH sempat masuk ke file ini (user belum commit versi Session Log 11), jadi tidak perlu dibersihkan -- baris `BOT_CANARY_REQUIRE_RECONCILIATION` diperbarui mencerminkan mekanisme asli (`assertReconciliationFresh`), dan `BOT_CANARY_RECONCILIATION_MAX_AGE_MINUTES`/`BOT_SIZING_MODE`/`BOT_RISK_PERCENT_PER_TRADE` (sebelumnya tidak terdaftar sama sekali) ditambahkan.
BELUM diverifikasi via build asli sama sekali sesi ini (audit read-only + hapus 2 file, tidak ada kode baru ditulis) -- TAPI perubahan sesi lain (yang jauh lebih besar) juga belum dikonfirmasi status build-nya di sisi Claude manapun. WAJIB cek log Vercel/jalankan build asli sebelum menganggap state ini aman di-deploy.
Session Log 13 — Reconciliation ML+TrendVolume Advisory ke Base Session Log 12, Integrasi lib/error/*, Cleanup Legacy Trading Layer
Dikerjakan dari zip upload user (bukan clone langsung), setelah user meng-upload repo terbaru yang sudah mencakup Session Log 12 (sesi Claude lain: reconciliation → assertReconciliationFresh, uncertainOrderReconciler, cronHeartbeat, RISK_BASED sizing, dll). Session Log 10/11 (ML Advisory, Trend+Volume Advisory, auth+lock api/bot/route.ts) TIDAK ada lagi di trading/engine.ts & scheduler/cron.ts versi ini -- kemungkinan overwrite antar sesi paralel. Diverifikasi lewat grep (bukan asumsi), lalu di-reapply di atas base v Session Log 12 tanpa mengubah/menghapus perubahan sesi lain:
`services/trading/engine.ts`: tambah import Candle/getTrendVolumeAdvisory/mlAdvisor, field opsional `candles?: Candle[]` di TradingEngineInput, 2 blok try/catch (Trend+Volume + ML Advisory) di awal logAIAdvisory(), parameter `candles` diteruskan ke pemanggilan logAIAdvisory(). TradingError (fitur Session Log 12 lain, klasifikasi error EXPOSURE_LIMIT/INSUFFICIENT_FUNDS) TIDAK disentuh.
`services/scheduler/cron.ts`: tambah `plusDI`/`minusDI` ke object `features` (dari adxResult yang sudah dihitung, tanpa fetch ulang) dan `candles` ke pemanggilan `TradingEngine.run()`.
Integrasi lib/error/* (AppError.ts, ApiError.ts, Logger.ts, Response.ts) -- sebelumnya 100% orphan (Response.ts/Logger.ts nol importer; AppError.ts/ApiError.ts cuma dipakai lib/validators/* yang JUGA orphan, tidak reachable dari live path manapun). SENGAJA TIDAK migrasi massal ke seluruh API routes (risiko tabrakan sesi paralel + scope besar) -- integrasi dibatasi ke 3 file yang dikuasai penuh sesi ini:
`api/bot/route.ts`: `./response.ts` (successResponse/errorResponse lokal) diganti ResponseHelper + ApiError dari @/lib/error, perilaku JSON identik. `./response.ts` TIDAK dihapus, cuma tidak dipakai lagi di sini.
`services/intelligence/ml/mlAdvisor.ts` & `services/strategy/trendVolumeAdvisor.ts`: `console.error` diganti `logger.error()` (lib/error/Logger.ts) dengan context terstruktur, error dibungkus `AppError.ai()`/`AppError.trading()` dulu sebelum di-log (code AI_SERVICE_ERROR/TRADING_ENGINE_ERROR). Semua tetap fail-safe total -- tidak pernah dilempar ke atas, tidak mempengaruhi keputusan BUY/SELL/HOLD.
Status akhir ke-4 file: SEMUA sekarang reachable dari live path (bukan orphan lagi). lib/validators/* sendiri MASIH orphan (belum disambungkan ke validasi input API manapun -- di luar scope sesi ini, akan mengubah perilaku live trading kalau dipasang di paper.ts/live.ts, sengaja tidak dieksekusi sepihak).
CLEANUP -- DIHAPUS atas persetujuan eksplisit user: `services/trading/{executor,history,index,portfolio,position,strategy}.ts` (6 file). Diverifikasi lewat grep relative-path-aware menyeluruh: SEMUA cuma direferensikan lewat `services/trading/index.ts` (barrel), yang sendiri NOL importer di seluruh codebase (bukan cuma live path -- backtest juga tidak memakainya, sempat salah kira reachable karena grep longgar match ke `services/portfolio/position.ts`/`services/exchange/models/position.ts` yang BEDA file, sudah dikoreksi). Cluster ini adalah lapisan trading service LAMA dibangun di atas `DecisionEngine` (services/trading/decision.ts) -- class `DecisionEngine.evaluate()` TIDAK pernah dipanggil di live path manapun (cuma disebut di 1 komentar string, ai-calibration-api.ts), kemungkinan besar ini SISTEM LAMA yang digantikan strategyManager/AURA_TREND (histori "BUY nyaris tidak pernah muncul" karena gerbang berlapis, lihat catatan lama di atas). `services/trading/decision.ts` SENDIRI TIDAK dihapus -- type `DecisionResult`-nya masih dipakai `engine.ts` (`mapStrategyResultToDecision()`), cuma class `DecisionEngine`-nya yang genuinely dead.
User EKSPLISIT memilih hapus (bukan simpan-tandai-legacy) dengan alasan: kalau suatu saat dibutuhkan sesuai arah pengembangan berikutnya, bisa dibangun ulang sesuai kebutuhan saat itu -- bukan dipertahankan sebagai referensi kode lama yang mungkin sudah tidak relevan.
Yang BELUM dikerjakan / catatan jujur
BELUM di-`tsc`/build sungguhan (sandbox tanpa internet, konsisten seluruh sesi sebelumnya).
Penghapusan 6 file dieksekusi USER SENDIRI lewat GitHub browser UI (bukan lewat sandbox ini) -- sesi berikutnya WAJIB verifikasi lewat grep bahwa memang sudah terhapus & tidak ada dangling import baru sebelum asumsi bersih.
Peringatan `ACCOUNT_ENCRYPTION_KEY` yang bocor (dari awal chat sesi-sesi sebelumnya) MASIH belum pernah dikonfirmasi user sudah di-rotate atau belum.
Session Log 14 — Audit `services/logger/` Stack Kedua (logger.ts/consoleLogger.ts/fileLogger.ts/remoteLogger.ts/logRotation.ts)
User minta lanjutkan integrasi 5 file ini. Dibaca isi asli tiap file (bukan asumsi dari nama), lalu dijalankan BFS reachability analysis penuh dari seluruh entry point Next.js (`src/app/**/page.tsx`, `layout.tsx`, `route.ts`, `src/pages/**`) terhadap 1037 file TS/TSX di repo.
Temuan
`services/logger/index.ts` (+ `formatter.ts`, `types.ts`) TERKONFIRMASI AKTIF — logger produksi asli (console + Firestore via `recordLog()`), di-import ~85 file lintas domain (jobs, cache, middleware, security, analytics, bootstrap, recovery, dll).
5 file yang diminta user (`logger.ts`, `consoleLogger.ts`, `fileLogger.ts`, `remoteLogger.ts`, `logRotation.ts`) SEMUA orphan — nol reachability dari entry point manapun. Pola sama persis dengan `services/liveTrading/` (Phase 38): stack lama yang sudah digantikan `index.ts`, bukan fitur "belum sempat disambungkan".
`logger.ts` — facade class yang menggabungkan `consoleLogger`+`fileLogger`, nol importer di luar dirinya sendiri.
`consoleLogger.ts` — hanya dipakai internal oleh `logger.ts`/`fileLogger.ts`/`remoteLogger.ts`. Referensi di `serviceRegistry.ts` cuma komentar `/* Future: consoleLogger */`, bukan import nyata.
`fileLogger.ts` — pakai `fs.appendFileSync`/`fs.writeFileSync` ke direktori lokal. SECARA ARSITEKTUR TIDAK KOMPATIBEL dengan Vercel serverless (filesystem ephemeral, tidak persisten antar invocation) — bukan cuma orphan, kalau diaktifkan pun akan gagal/percuma di production.
`remoteLogger.ts` — pola adapter (`setAdapter()`) tapi TIDAK ADA satupun adapter yang pernah diimplementasikan. Nol pemanggilan `fetch`/`http` di seluruh file — stub kosong secara fungsional.
`logRotation.ts` — satu-satunya yang benar-benar dipanggil di dalam kode (`maintenance/cleanup.ts` → `logRotation.rotate()`), TAPI seluruh rantai pemanggilnya (`cleanupJob.ts`, `autoRecovery.ts`, `watchdog.ts`, sampai ke `bootstrap/serviceRegistry.ts`/`core/kernel.ts`) juga 100% orphan dari entry point. Juga pakai `fs.*` ke folder `logs/` lokal — masalah serverless yang sama seperti `fileLogger.ts`.
Keputusan user (eksplisit)
"Pertahankan dulu, siapa tahu masa depan kita butuhkan" — BERBEDA dari keputusan Session Log 13 (hapus `services/trading/{executor,history,...}`). File-file ini TIDAK dihapus, TIDAK diintegrasikan sesi ini. Ditandai jelas sebagai dead/orphan code yang sengaja dipertahankan sebagai referensi masa depan.
Yang BELUM dikerjakan / catatan jujur
BELUM di-`tsc`/build — sesi ini read-only (audit only, tidak ada kode diubah).
Kalau suatu saat file-file ini benar-benar mau diaktifkan: `fileLogger.ts` dan `logRotation.ts` WAJIB ditulis ulang dulu (target Firestore atau layanan log eksternal, BUKAN filesystem lokal) sebelum bisa dipakai di Vercel — jangan asumsikan bisa langsung disambungkan apa adanya.
Peringatan `ACCOUNT_ENCRYPTION_KEY` yang bocor MASIH belum dikonfirmasi user sudah di-rotate atau belum (dari sesi-sesi sebelumnya).
Session Log 15 — Perkuat Validasi `api/backtest/run.ts` + Wire `lib/validators/env.ts` (Read-Only, Bukan Live Order)
Lanjutan Session Log 14. User minta lanjutkan 5 file `lib/validators/*` yang sempat direkomendasikan diintegrasikan. Setelah dicek satu-satu ke endpoint aktif, ternyata TIDAK ADA 5 titik integrasi yang genuinely aman/bernilai (order.ts/pair.ts/trade.ts/scanner.ts/portfolio.ts/strategy.ts/trading.ts/config.ts/api.ts semua sudah ditolak dengan alasan tertulis di validate.ts, atau endpoint tujuannya ternyata read-only tanpa input klien). Dilaporkan jujur ke user, ditawarkan 2 kerjaan nyata sebagai gantinya, disetujui user.
Temuan penting sebelum eksekusi
Ditemukan `services/backtest/run.ts` (v0.1.1) -- draft duplikat PERSIS `pages/api/backtest/run.ts` (v0.1.0) plus 1 perbaikan (validasi `strategy` terhadap VALID_STRATEGIES), tapi diletakkan di lokasi yang BUKAN Next.js API route (services/, bukan pages/api/ atau app/api/) -- nol importer, TIDAK PERNAH benar-benar diterapkan ke endpoint aktif. Kemungkinan besar sisa sesi lain yang lupa memindahkan/menerapkan hasil editnya.
Yang dikerjakan
`src/pages/api/backtest/run.ts` (v0.1.0 -> v0.1.2): ditambah validasi input menyeluruh SEBELUM dipakai, semua pakai primitives yang SUDAH reachable (bukan file orphan baru):
`pair` -- `validateTradingPair()` dari `lib/validators/market.ts` (format-only regex, BUKAN whitelist -- konsisten pola yang sudah dipakai `api/settings/validate.ts`, tidak bentrok scanner all-pair).
`strategy` -- diterapkan fix dari draft `services/backtest/run.ts` (VALID_STRATEGIES: AURA_TREND/EMA_CROSSOVER/MOMENTUM).
`days`/`initialCapital`/`feeRate`/`slippage` -- `NumberValidator.positive()`/`.between()` dari `lib/validators/number.ts`. Sebelumnya `Number(days)` yang NaN (body kosong/rusak) mengalir diam-diam ke `Math.max/Math.min` jadi `limit` NaN tanpa error jelas ke `getCandles()`.
Validation errors dikembalikan sebagai 400 dengan pesan jelas (bukan 500 generic).
`services/backtest/run.ts` (draft yang sudah diterapkan) DIHAPUS -- dikonfirmasi nol importer sebelum hapus.
Ini SEMUA backtest (simulasi historis, paper) -- TIDAK menyentuh jalur eksekusi order live (`live.ts`/`liveOrderValidator.ts`) sama sekali.
`src/pages/api/settings/config.ts`: ditambah field `envStatus: {ok, message}` di response. Memanggil `EnvValidator.validate()` (`lib/validators/env.ts`, sebelumnya 100% orphan) TAPI dibungkus try/catch supaya TIDAK PERNAH melempar/mem-block response endpoint ini -- env yang tidak lengkap cuma jadi info tambahan (potensi banner peringatan di dashboard), bukan syarat endpoint bisa dipakai. Endpoint ini sudah di belakang Firebase ID Token (bukan publik) jadi aman menampilkan nama var yang hilang (bukan nilai/secret). SENGAJA TIDAK di-wire ke endpoint publik `health/status.ts` -- endpoint itu eksplisit menyatakan "tidak ada data sensitif di-expose", nama env var yang hilang berpotensi jadi info recon buat siapa pun tanpa login.
Dikonfirmasi lewat BFS reachability analysis ulang (Python, bukan asumsi): `lib/validators/env.ts`, `market.ts`, `number.ts` sekarang REACHABLE dari entry point Next.js.
Yang BELUM dikerjakan / catatan jujur
BELUM di-`tsc`/`npm run build` sungguhan -- sandbox sesi ini (upload zip, bukan clone git, tanpa akses internet). Verifikasi manual: brace/paren balance dicek terpisah untuk kedua file yang diubah (hasil seimbang).
9 file `lib/validators/*` sisanya (api/config/order/pair/portfolio/scanner/strategy/timeframe/trade) TETAP orphan sesuai keputusan Session Log 14 -- alasan penolakan masing-masing sudah tercatat di komentar `api/settings/validate.ts` & `docs/Orphanintegrationroadmap.md`, TIDAK diulang di sini.
Peringatan `ACCOUNT_ENCRYPTION_KEY` yang bocor MASIH belum dikonfirmasi user sudah di-rotate atau belum.
Session Log 16 — Konfirmasi Pra-Deploy (User)
User mengkonfirmasi 2 hal yang sebelumnya berstatus "belum diverifikasi" di catatan sesi-sesi lalu:
`npm run build`/`tsc --noEmit` SUDAH dijalankan user sendiri (lokal/CI, di luar sandbox ini) untuk perubahan Session Log 15 (`api/backtest/run.ts` v0.1.2, `api/settings/config.ts` envStatus) -- hasil 0 error, aman.
`ACCOUNT_ENCRYPTION_KEY` yang sempat bocor (dicatat sejak sesi lama, berulang kali muncul sebagai item terbuka) SUDAH DI-ROTATE user. Peringatan berulang ini SEKARANG SELESAI -- sesi berikutnya TIDAK PERLU menanyakan ulang, kecuali ada indikasi baru kunci itu bocor lagi.
Status: repo dianggap user siap deploy.
Session Log 17 — Wiring FeatureVectorizer + FeatureScaler ke trainer.ts/predictor.ts (via upload zip, akun Claude berbeda)
Lanjutan pekerjaan sesi lain (akun Claude berbeda, dikerjakan langsung di GitHub) yang sempat menyebut "5 dari 6 file selesai, `encoder.ts` butuh keputusan produk" tapi chat-nya terpotong sebelum pertanyaannya sendiri tersampaikan. User upload zip project ke sesi ini untuk lanjut -- setelah dicek ke kode (bukan percaya ringkasan chat), zip yang diupload ternyata masih versi SEBELUM perubahan vectorizer/scaler diterapkan (`trainer.ts`/`predictor.ts` masih z-score inline manual, `vectorizer.ts`/`scaler.ts` masih orphan). Kemungkinan besar sesi lain itu commit ke GitHub tapi zip diambil sebelum sempat sinkron -- dilaporkan jujur ke user, dikonfirmasi lanjut kerjakan ulang di sesi ini.
Keputusan encoder.ts (diminta rekomendasi user)
Direkomendasikan TETAP ORPHAN sesi ini, BUKAN dipaksa dipakai. Dicek `dataset/collector.ts` -- seluruh 13 fitur yang dihasilkan (price/rsi14/emaFast/emaSlow/emaSpreadPct/macd/macdSignal/macdHistogram/adx/plusDI/minusDI/stochK/stochD/volume) 100% numerik, `FeatureRecord.values` di `types.ts` juga `Record<string,number>` murni -- TIDAK ADA sumber fitur kategorikal/string di jalur data nyata manapun untuk `encoder.ts` (LABEL/ONE_HOT/BOOLEAN) mengolah apapun. Mengaktifkannya sekarang berarti mengarang fitur kategorikal baru (kandidat paling jelas: label AI-advisory dari `services/intelligence/ai/` sebagai input tambahan ML) -- itu keputusan produk lebih besar dengan risiko serius (feedback loop AI->ML->AI kalau tidak hati-hati) yang layak sesi audit terpisah, bukan diselipkan di tugas scaler ini. Status `encoder.ts`: orphan disengaja, sama pola-nya dengan beberapa cluster lain di "Known Duplication".
Yang dikerjakan (3 file)
`services/ml/models/trainer.ts` (0.2.0 -> 0.3.0): matrix fitur mentah dibangun lewat `FeatureVectorizer.build()` (sebelumnya orphan) alih-alih `featureOrder.map()` manual -- urutan/nilai IDENTIK, cuma dipindah ke primitive yang sudah ada. Normalisasi sekarang lewat `FeatureScaler.scale()` (sebelumnya orphan) per kolom fitur, bercabang lewat `TrainingConfig.scalingMethod` baru (opsional, default `"STANDARD"` -- hasil numerik untuk STANDARD IDENTIK dengan z-score manual versi lama, diverifikasi baca formula-nya sama persis). `"MIN_MAX"` didukung penuh. `"ROBUST"` DITOLAK eksplisit dengan error jelas (bukan diam-diam salah hasil) -- `TrainedModelWeights` belum menyimpan median/IQR per fitur yang dibutuhkan predictor.ts untuk inverse-transform yang benar saat inference, ditambahkan nanti kalau ada use-case konkret. `TrainedModelWeights` ditambah field `scalingMethod` (wajib diisi, bukan optional -- training baru SELALU set eksplisit) + `featureMin`/`featureMax` (selalu dihitung & disimpan, murah, dipakai predictor.ts hanya kalau scalingMethod=MIN_MAX).
`services/ml/models/predictor.ts` (0.2.0 -> 0.3.0): cabang inverse-transform sesuai `weights.scalingMethod`. Model LAMA di Firestore (dilatih sebelum field ini ada) tidak akan punya field ini sama sekali -> `?? "STANDARD"` di predictor, rumus IDENTIK dengan satu-satunya yang pernah ada, jadi model lama tetap valid dipakai tanpa retrain paksa.
`pages/api/ml/train.ts`: terima `scalingMethod` opsional di body (whitelist ketat "STANDARD"/"MIN_MAX"/"ROBUST", selain itu diabaikan jadi undefined -> default trainer), diteruskan ke `modelTrainer.train()`, dan diekspos balik di response JSON (`scalingMethod: trainingResult.modelWeights.scalingMethod`) supaya kelihatan di dashboard/log training. `storage/modelStore.ts` TIDAK perlu diubah -- `serializeWeights`/`deserializeWeights` sudah pakai `...weights` spread generik, field baru otomatis ikut tersimpan/terbaca.
Verifikasi
`tsc --noEmit` isolated (tsconfig sementara, path alias `@/*` di-resolve manual) khusus 6 file yang disentuh + `types.ts` + `modelStore.ts` -- 0 error di semuanya. Error yang muncul di luar itu (`firebase-admin/*`, `next`, `process`) murni karena `node_modules` tidak terpasang di sandbox upload-zip ini (bukan clone git+install), BUKAN regresi dari perubahan sesi ini -- sama seperti catatan jujur Session Log 15. `npm run build` sungguhan BELUM dijalankan sesi ini, perlu dikonfirmasi user (pola sama seperti Session Log 15 -> 16).
Yang BELUM dikerjakan / catatan jujur
Belum ada training run sungguhan yang menguji `scalingMethod="MIN_MAX"` end-to-end lewat `/api/ml/train` asli (hanya diverifikasi lewat pembacaan kode + type-check, dataset Indodax historis tidak bisa ditarik dari sandbox ini -- tidak ada akses jaringan).
`ROBUST` scaling MASIH belum bisa dipakai training (lihat alasan di atas) -- kalau nanti mau diaktifkan, tambahkan `featureMedian`/`featureIQR` (atau `featureQ1`/`featureQ3`) ke `TrainedModelWeights`, hitung di trainer.ts, baca di predictor.ts.
Perlu dikonfirmasi ke akun Claude/sesi lain yang commit langsung ke GitHub apakah perubahan mereka (yang disebut di chat log user) SUDAH ter-push -- kalau sudah, ada risiko dua versi berbeda dari perubahan yang sama perlu direkonsiliasi manual sebelum merge (pola sama seperti Session Log 13, "Reconciliation").
Update (lanjutan langsung sesi sama) -- Barrel `features/index.ts` dilengkapi
User bertanya status 6 file di `services/ml/features/` (encoder/index/normalizer/scaler/selector/vectorizer). Diverifikasi satu-satu ke kode: `vectorizer.ts` & `scaler.ts` AKTIF (dipakai trainer.ts/predictor.ts, lihat di atas). `statistics.ts` (folder sama, tidak disebut user tapi relevan) JUGA aktif, dipakai trainer.ts sejak sebelum sesi ini. `encoder.ts` orphan disengaja (lihat di atas). `normalizer.ts` (L2/Z-score/unit vector normalization) dan `selector.ts` (feature selection MANUAL/VARIANCE/CORRELATION/IMPORTANCE) -- BARU ditemukan keduanya JUGA orphan total, belum pernah dibahas sesi manapun sebelumnya.
`features/index.ts` (0.1.0 -> 0.2.0): sebelumnya cuma re-export `encoder.ts` (padahal 5 file lain di folder sama sudah ada). Dilengkapi jadi re-export SEMUA 6 file (encoder/vectorizer/scaler/statistics/normalizer/selector) + tipe-tipenya masing-masing -- PERUBAHAN MURNI HOUSEKEEPING, TIDAK mengubah reachability/behavior apapun (trainer.ts/predictor.ts tetap impor langsung per-file seperti sebelumnya, bukan lewat barrel ini -- sengaja, supaya diff Session Log 17 sebelumnya tetap minimal). Diverifikasi tidak ada bentrok nama export lewat isolated tsc (barrel ml/index.ts yang `export *` dari features/dataset/labeling/models/storage sekaligus -- 0 konflik identifier).
`normalizer.ts` & `selector.ts` SENGAJA TIDAK diintegrasikan ke jalur training sesi ini. `selector.ts` khususnya punya risiko SAMA PERSIS seperti `encoder.ts`: mengaktifkan `FeatureSelector.select()` di trainer.ts akan mengubah `featureOrder`/jumlah dimensi model (kalau fitur dibuang), bikin model lama tidak kompatibel -- keputusan produk terpisah, bukan sekadar "sambung kabel". `normalizer.ts` risikonya lebih rendah (menormalisasi SATU vector relatif terhadap dirinya sendiri, beda konsep dari `FeatureScaler` yang per-kolom lintas dataset) tapi tetap belum ada use-case konkret yang diverifikasi butuh ini -- dibiarkan orphan sampai ada alasan jelas.
---
Session Log 15 — Fee/Volume + Atribusi Profit->Strategi
Melanjutkan audit `services/analytics/*` dari sesi Claude lain. Kesimpulan audit:
`portfolioAnalytics.ts` - REDUNDAN dengan `/api/analytics/risk.ts` yang sudah ada, tidak diwire.
`performanceAnalytics.ts` + `analyticsEngine.ts` - generic metric tracker tanpa target spesifik, tidak diwire.
`tradingAnalytics.ts` - sebagian redundan, TAPI totalFees/totalVolume genuinely baru & berguna.
`strategyAnalytics.ts` - SEBELUMNYA terblokir (nama strategi cuma tercatat di BUY, profit terealisasi di SELL, siklus berbeda). Prasyaratnya dikerjakan sesi ini.
Perubahan skema (prasyarat strategyAnalytics)
`BotState.strategyAtEntry?: string` (baru, `botState.ts`) - simpan nama strategi yang membuka posisi, supaya bisa dibaca lagi saat SELL (siklus/invocation berbeda).
`TradeLog.strategy?: string` (baru, `logService.ts`) dan `PaperTradeLog` via field `strategy` (paper, sudah fleksibel lewat index signature).
`LiveTradeRequest.strategy?` dan `PaperTradeRequest.strategy?` (baru) - diteruskan ke `recordTrade()`/`logPaperTrade()`.
`engine.ts` disentuh MINIMAL (4 titik, semua cuma nambah satu field ke object literal yang sudah ada, TIDAK ada logika yang diubah):
`tradingService.buy({...})` di case BUY: `+ strategy: strategyResult.strategy`
`updateBotState({...inPosition:true...})` setelah BUY: `+ strategyAtEntry: strategyResult.strategy`
Kedua `tradingService.sell({...})` (SL/TP paksa DAN sinyal SELL biasa): `+ strategy: state.strategyAtEntry`
Kedua `updateBotState({...inPosition:false...})`: `+ strategyAtEntry: ""` (bersihkan)
`/api/analytics/risk.ts` diperkaya
`totalVolumeIdr`, `totalFeesIdr` (fee 0 untuk paper - JUJUR ditampilkan, bukan diestimasi, karena paper trading belum mensimulasikan fee).
`strategyBreakdown[]` (trades/winRate/totalPnl/averagePnl per strategi) - trade LAMA (sebelum field `strategy` ada) otomatis masuk kelompok `"(tidak diketahui)"`, bukan ditebak/dihilangkan.
`dashboard/analytics.tsx` - tambah 2 card (volume/fee) + tabel breakdown per strategi.
Catatan penting
Atribusi strategi baru berlaku untuk trade BARU sejak fitur ini di-deploy - riwayat lama tidak bisa direkonstruksi (data `strategy` memang tidak pernah dicatat sebelumnya). Ini expected & sudah ditangani (dikelompokkan "(tidak diketahui)"), bukan bug.
Diverifikasi: reinstall node_modules bersih, `tsc --noEmit` + `npm run build` PENUH sukses, 0 error, 55 route ter-generate. Perubahan di `engine.ts` diverifikasi SANGAT hati-hati (cuma penambahan field ke object literal existing, tidak ada perubahan alur/kondisi) mengingat file ini aktif dikerjakan banyak sesi.
BELUM diverifikasi via build asli - sandbox tanpa akses internet, sama seperti sesi-sesi sebelumnya. WAJIB jalankan `npm run build`/cek log Vercel sebelum deploy.
Belum ada UI dashboard yang menampilkan `featureWarnings` dari response training - baru ada di JSON API, belum di `ml-lab.tsx`. Bisa ditambahkan kalau diminta.
---
Session Log 19 — Dashboard Overview: Pair Selector (Sebelumnya Hardcode btc_idr)
User bertanya kenapa dashboard selalu tampil BTC/IDR - apakah BUY cuma bisa di pair itu. KLARIFIKASI PENTING: bot TIDAK PERNAH dibatasi ke BTC/IDR - scanner/index.ts sudah scan SELURUH pair Indodax (atau fallback 5 pair) dan BUY bisa terjadi ke pair manapun yang lolos opportunityScore. Keterbatasan MURNI di tampilan dashboard (pages/dashboard/index.tsx hardcode `pair=btc_idr` di fetch + PriceChart), bukan di bot.
Yang dikerjakan
`services/firebase/botState.ts` - fungsi baru `getAllTrackedPairs()` (list semua doc ID di koleksi `bot_state`, tanpa filter inPosition - beda dari `getOpenPositionPairs()` yang sudah ada, itu HANYA posisi yang lagi terbuka).
`pages/api/bot/pairs.ts` (BARU) - expose `getAllTrackedPairs()`, fallback ke 5 pair statis (sama seperti FALLBACK_PAIRS di scanner/index.ts) kalau bot_state masih kosong total (instalasi baru).
`pages/dashboard/index.tsx` - dropdown pemilih pair (state `selectedPair`, default tetap "btc_idr" untuk kompatibilitas), mengisi pilihan dari `/api/bot/pairs`. `loadBotState()` sekarang reactive ke `selectedPair` (refetch otomatis begitu pair diganti, bukan nunggu interval berikutnya). `PriceChart` dan label StatusCard "Price" ikut pair yang dipilih, bukan hardcode "BTC/IDR" lagi.
Temuan sampingan (BELUM ditindaklanjuti, di luar scope pertanyaan user)
`components/DashboardOverview.tsx` - komponen presentasional yang MENGKLAIM (lewat komentar header filenya sendiri, merujuk "Session Log 7" dari cabang sesi lain) sudah menggabungkan StatusCard/PriceChart/RiskBadge/RecentActivity/BacktestSummary/ActivityView jadi satu dashboard utuh - TAPI diverifikasi grep, TIDAK PERNAH diimpor halaman manapun. `pages/dashboard/index.tsx` (halaman yang SEBENARNYA aktif) punya JSX inline SENDIRI yang terpisah total dari komponen ini. Kemungkinan klaim "integrasi selesai" di sesi cabang lain itu keliru, atau memang untuk halaman lain yang belum dibuat. Perlu diklarifikasi/diputuskan user kalau mau ditindaklanjuti - JANGAN diasumsikan sudah aktif.
Belum ditegakkan / catatan jujur
`PriceChart.tsx` masih placeholder statis ("Coming Soon", badge "LIVE" menyesatkan) - lihat diskusi sebelumnya di percakapan ini, BELUM diperbaiki sesi ini (pertanyaan user fokus ke pair selector, bukan grafiknya).
BELUM diverifikasi via build asli - sandbox tanpa akses internet. WAJIB `npm run build`/cek log Vercel sebelum deploy.
`strategyAnalytics.ts` (disebut di komentar live.ts terkait field `strategy`) BELUM diaudit sesi ini - FYI untuk audit berikutnya.
---
Session Log 21 — 10 Pair Watchlist Default (BOT_PAIRS)
User minta 10 pair rekomendasi (5 low risk, 3 medium risk, 2 high risk/altcoin) dimasukkan LANGSUNG ke kode, bukan cuma disarankan lewat env var Vercel manual. Semua 10 pair diverifikasi via web search benar-benar terdaftar di Indodax (termasuk PEPE - dicek langsung indodax.com/market/PEPEIDR) sebelum dimasukkan, bukan ditebak.
Yang dikerjakan
`config/trading.ts` - `DEFAULT_WATCHLIST_PAIRS` (baru): btc/eth/bnb/xrp/sol (low), ada/dot/avax (medium), doge/pepe (high/altcoin) - dipakai `TRADING_CONFIG.pairs` sebagai fallback HANYA kalau `BOT_PAIRS` env var tidak diisi (behavior lama dipertahankan: kalau user isi BOT_PAIRS manual di Vercel, itu tetap menang, default 10 pair ini tidak dipaksakan menimpa).
`pages/api/bot/pairs.ts` - fallback list dashboard SEKARANG baca langsung dari `TRADING_CONFIG.pairs` (bukan array hardcode terpisah lagi) - menghindari 2 sumber kebenaran yang bisa drift, konsisten otomatis dengan config/trading.ts ke depannya.
Konteks (dari investigasi sebelumnya di percakapan ini)
Ini watchlist FALLBACK - tetap digabung dengan hasil scan market (opportunity yang lolos threshold) dan pair yang sedang open position (lihat executeCron() di scheduler/cron.ts). 10 pair ini akan SELALU diproses tiap siklus cron TERLEPAS scanner menemukan peluang lain atau tidak - inilah yang akan mengisi dropdown dashboard dengan lebih dari cuma BTC/IDR.
Belum ditegakkan / catatan jujur
BELUM diverifikasi via build asli - sandbox tanpa akses internet. WAJIB `npm run build`/cek log Vercel sebelum deploy.
Root cause ASLI kenapa dropdown cuma BTC/IDR (apakah cron-scan.yml gagal jalan, atau qualifiedPairs scanner selalu 0) BELUM terkonfirmasi - user diminta cek tab GitHub Actions + log Vercel `/api/cron/scan` untuk baris "[SCAN CYCLE] Scan selesai: X/Y pair qualified". Perubahan sesi ini adalah MITIGASI (watchlist floor terjamin), BUKAN perbaikan root cause kalau root cause-nya ternyata cron tidak jalan sama sekali.

Session Log 22 — Fitur Baru: Checklist "Priority Pairs" untuk Mengurangi Risiko Timeout
User minta fitur: dari ~493 pair yang di-scan tiap siklus (top-8 qualified diproses TradingEngine, lihat MAX_CANDIDATE_PAIRS_PER_CYCLE di scanCycle.ts), operator bisa CENTANG lewat dashboard subset mana yang benar-benar mau dieksekusi otomatis -- bukan daftar bebas, tapi FILTER dari top kandidat scanner siklus TERBARU (checklist option = hasil scan hari ini, berubah-ubah tiap siklus). Yang dicentang jadi prioritas auto-live-trading, yang tidak dicentang tetap ter-scan/kelihatan tapi TIDAK dieksekusi otomatis ("second alternative", observability saja). Tujuan: kurangi jumlah pair yang benar-benar diproses per siklus untuk mengurangi risiko timeout cron-job.org (hard limit 30 detik, lihat catatan MAX_CANDIDATE_PAIRS_PER_CYCLE). Rekomendasi AI untuk bantu milih pair SENGAJA ditunda (user pilih checklist manual dulu).

Desain (dikonfirmasi user sebelum eksekusi lewat 2 pertanyaan): checklist adalah FILTER terhadap candidatePairs siklus berjalan (bukan tambahan di atas scan seperti semula ditawarkan) -- kalau checklist non-kosong, HANYA irisan (priorityPairs ∩ candidatePairs siklus ini) + openPositionPairs (safety, tidak pernah bisa di-uncheck) yang diproses TradingEngine. Kalau checklist KOSONG (default/belum pernah diisi): TIDAK ADA PERUBAHAN dari perilaku union lama (candidatePairs + openPositionPairs + TRADING_CONFIG.pairs) -- fitur ini 100% opt-in.

Yang dikerjakan
`services/firebase/botControl.ts` -- `BotControl` interface ditambah field opsional `priorityPairs?: string[]`, `updateBotControl()` sekarang terima field ini juga (Partial Pick diperluas).
`services/scheduler/cron.ts` -- `executeCron()` sekarang fetch `getBotControl()` SEKALI di awal (sebelum union pairs, bukan per-pair seperti di engine.ts). Kalau `control.priorityPairs` non-kosong: pairs yang diproses = openPositionPairs ∪ (priorityPairs ∩ candidatePairs siklus ini), SISANYA (candidatePairs yang tidak dicentang) dicatat sebagai log info "[Priority Pairs] ... second alternative" (observability, tidak diproses). Kalau kosong: union lama tidak berubah sama sekali.
`pages/api/bot/control.ts` -- POST body sekarang terima `priorityPairs: string[]` opsional (validasi: array of string, dedup+normalize lowercase/trim di server, TIDAK divalidasi terhadap candidatePairs saat SAVE -- validasi overlap terjadi saat EKSEKUSI di cron.ts, jadi menyimpan pair yang sedang tidak qualified tidak error, cuma belum akan dieksekusi sampai qualified).
`pages/api/scanner/candidates.ts` (BARU) -- GET read-only, baca `scannerResults/latest` (`topOpportunities` + `qualifiedPairs`), dipakai UI checklist. TIDAK pakai verifyApiAuth (data publik hasil analisa pasar, bukan mutasi). Balas array kosong (bukan error) kalau dokumen belum pernah ada.
`components/BotControlPanel.tsx` -- section baru "Priority Pairs" (checkbox list dari `/api/scanner/candidates`, tombol "Simpan Checklist" POST ke `/api/bot/control`). Checklist lokal disinkronkan dari `control.priorityPairs` begitu dimuat. Fail-safe: gagal load candidates cukup tampilkan "belum ada data scan", tidak memblokir seluruh panel Bot Control (Emergency Stop/Trading Mode tetap berfungsi independen).

Yang BELUM dikerjakan / catatan jujur
BELUM di-`tsc`/build sungguhan -- sandbox tanpa internet, konsisten seluruh sesi sebelumnya.
Rekomendasi AI untuk bantu milih pair (skor/confidence AI ditampilkan di sebelah checklist) SENGAJA ditunda atas permintaan user eksplisit -- checklist manual (opportunityScore dari scanner saja, sudah ditampilkan) cukup untuk versi ini.
`priorityPairs` yang disimpan tapi TIDAK PERNAH qualified di scan manapun akan diam-diam tidak pernah tereksekusi selamanya tanpa peringatan eksplisit ke user (cuma kelihatan implisit dari checkbox yang tetap tercentang tapi tidak pernah muncul di transaction history) -- kalau mau UX lebih baik ke depan, bisa ditambah badge "belum pernah qualified" di checklist.
Belum ada tombol "reset ke mode otomatis penuh" eksplisit di UI -- user harus uncheck semua secara manual lalu Simpan (fungsional tapi kurang jelas secara UX).

---
Session Log 24 — package.json Dipulihkan, Fokus Ulang ke AutoIDX, Pembatas Fluid Active CPU (Claude Code, akses repo langsung)
Konteks: project Vercel sempat di-PAUSE user karena overload "Fluid Active". Sesi ini punya akses git push langsung ke repo dan akses npm, jadi SEMUA perubahan di bawah SUDAH diverifikasi `npm install` + `tsc --noEmit` (0 error) + `next build` (sukses, env Firebase dummy). Catatan lama "sandbox tanpa internet / BELUM di-tsc" TIDAK berlaku untuk sesi ini.

Yang dikerjakan
`package.json` + `package-lock.json` (BARU) -- repo SEBELUMNYA tidak punya package.json sama sekali (build mustahil). Dependensi diturunkan dari import nyata di `src/`: next 14.2.35, react/react-dom 18.3.1, firebase 10.12.4, firebase-admin 12.3.1 (+ typescript, tailwind, postcss, autoprefixer, eslint di devDependencies). Tidak ada recharts/axios/zod/SDK AI (panggilan AI pakai fetch REST). Node 22.x. Script: dev, build, start, lint, `typecheck` DAN `type-check` (ci.yml pakai yang berhubung, docs pakai yang tidak). `validate-env`/`check-build` di docs/deployment.md TIDAK pernah ada implementasinya -- belum dibuat.
`.gitignore` -- tambah `.next/` dan `next-env.d.ts`.
`README.md` dan `vercel.json` -- sebelumnya berisi sisa proyek LAIN (Portal Akademik SMANSASOO; vercel.json me-rewrite `/` ke `/index.html` yang tidak ada). Diganti konten AURA Trade OS / hanya security headers. Aset `public/` sudah AURA, tidak diubah.
`services/scheduler/cronLock.ts` -- `acquireCronLock(minIntervalMs)`: lock sekarang di-"release" dengan flag `released:true` (bukan dihapus) supaya `lockedAt` jadi patokan throttle. `getScanMinIntervalMs()` baca env `CRON_SCAN_MIN_INTERVAL_SECONDS` (default 60, minimum 10).
`pages/api/cron/scan.ts` -- request yang datang lebih cepat dari batas itu dijawab `200 {throttled:true}` tanpa scan. Pembatas biaya: berapa pun sering cron-job.org menembak, scan penuh tidak lebih sering dari ini.
`services/scheduler/cronHeartbeat.ts` -- `EXPECTED_INTERVAL_MS` sekarang `max(30s, getScanMinIntervalMs())`, supaya menaikkan interval tidak memicu alarm palsu "Cron Scan Tidak Responsif" dari /api/cron/reconcile.
`utils/visibleInterval.ts` (BARU) -- `setVisibleInterval()` berhenti saat tab tidak terlihat; dipakai semua polling dashboard (9 file). `utils/constants.ts` REFRESH_INTERVALS dilonggarkan: TICKER/LOGS 15s (dulu 5s/3s), PORTFOLIO/STATUS 30s (dulu 15s/10s).

Temuan penting
Penyebab utama beban Fluid Active = frekuensi cron scan (komentar kode menyebut cron-job.org tiap 30 detik; user melaporkan 1 menit) x durasi satu siklus (~12-30 detik, hampir semua menunggu network). BUKAN jumlah pair: 400+ pair hanya 1 request `getSummaryTickers()`; analisa mendalam dibatasi `DEEP_SCAN_LIMIT=30` pair, eksekusi `MAX_CANDIDATE_PAIRS_PER_CYCLE=8`.
Reconcile (cron 5 menit) ringan: kalau mode bukan live aktif, langsung return setelah cek heartbeat.
Sumber kebenaran mode paper/live = dokumen Firestore `bot_control/main`, BUKAN env var (`BOT_MODE` hanya nilai awal). Live butuh DUA syarat: `bot_control.mode==="live"` DAN env `BOT_LIVE_CONFIRM=true`. Badge status di header (`SystemStatusBadge`, bukan orphan) menampilkan Paper/Live/"Live Diminta - Masih Paper"/Emergency Stop.
`cacheCleaner.ts` yang dulu dikira bermasalah TIDAK error di kode asli (tsc bersih) -- tidak perlu diperbaiki; folder `services/cache/` juga kandidat hapus di Orphanfile.md.

Rekomendasi operasional (belum dilakukan, di luar kode)
Interval cron-job.org scan -> 2-5 menit; set `CRON_SCAN_MIN_INTERVAL_SECONDS` (mis. 120) di Vercel; pastikan `bot_control/main.mode` = paper dan `BOT_LIVE_CONFIRM` bukan true sebelum resume project; pantau Usage -> Fluid Active CPU 1-2 jam pertama. Kalau masih tinggi: turunkan `DEEP_SCAN_LIMIT` (30->15) / `MAX_CANDIDATE_PAIRS_PER_CYCLE` (8->4) -- BELUM diubah.
Belum diverifikasi: koneksi nyata ke Firestore/Indodax (build pakai env dummy) dan CPU aktual per siklus.

---

## Session Log 25 (2026-10-07)

**Heartbeat & health.** `/api/health/status` melaporkan `cronScan: DEAD` karena pemanggilan `recordHeartbeat()` hilang di commit 8b6c9de1 (26 Agu). Dikembalikan di `pages/api/cron/scan.ts` (d3a482cd). Terverifikasi: `ok:true`, `cronScan: ALIVE`, rekonsiliasi konsisten. Pengaturan cron-job.org saat ini: scan tiap 10 menit, reconcile tiap 15 menit (akan ditinjau lagi bulan depan). Env: `CRON_SCAN_MIN_INTERVAL_SECONDS=480`, `BOT_CANARY_RECONCILIATION_MAX_AGE_MINUTES=20`.

**Keputusan orphan.** File orphan AI/ML TIDAK dihapus; disinkronkan bertahap (lihat `docs/ai-ml-integration-map.md`): shadow mode dulu, training berat di luar Vercel, jalur aktif jadi dasar. Audit graf import ulang: 626 file orphan dari 1025 (angka di `Orphanfile.md` usang). Uji hapus semua orphan di salinan: `tsc` dan `next build` lolos.

**`services/observability/` (fokus integrasi pertama).**
- AKTIF: `profiler.ts` + `phaseTimer.ts` (baru). `runScanCycle()` kini mengukur durasi per tahap (`scan`, `persist`, `calibration`, `trading`) lewat `PhaseTimer`; hasilnya (`phasesMs`) ada di respons `/api/cron/scan` dan di dokumen heartbeat (`lastPhasesMs`). Tujuannya mengukur tahap mana yang paling banyak makan Fluid Active CPU. Tidak ada singleton/state global.
- SHADOW (dipindah ke `_shadow/observability/`, dikeluarkan dari build lewat `tsconfig.exclude`): `tracing`, `span`, `traceContext`, `correlation`, `traceExporter`, `profilerReport`. Alasan: `TracingManager.spans` tumbuh tanpa batas di instance serverless hangat, dan `traceContext`/`correlation` memakai state global yang bisa saling menimpa. Syarat aktivasi ulang ada di `_shadow/observability/README.md`.

**Catatan:** `.github/workflows/cron-reconcile.yml` memanggil `/api/cron/scan` (seharusnya `/api/cron/reconcile`); jadwalnya nonaktif, hanya manual. Belum diperbaiki.

**`services/telemetry/` (2026-10-07) -- DIHAPUS.** 9 file (574 baris) murni kontrak interface (Collector/Processor/Buffer/Exporter/Storage/Uploader) dengan `TelemetryManager` berisi fungsi kosong, nol importer. Dirancang untuk ekspor OTLP/protobuf ke collector eksternal, tidak realistis di Vercel Hobby; kebutuhan metrik per siklus sudah dicakup `observability/phaseTimer` + heartbeat. Bisa dipulihkan dari git: `git show c093f141:src/services/telemetry/<file>`. Verifikasi: `tsc` + `next build` lolos.

**`services/diagnostics/` (2026-10-07) -- DIHAPUS.** 9 file (1.334 baris), nol importer. `DiagnosticsCollector` mengisi `cpuUsage`, `memoryUsage`, `activeJobs`, `errorCount`, `warningCount` dengan angka tetap 0 (stub "Future integrations"), jadi `DiagnosticsAnalyzer` tidak pernah menemukan masalah (sinyal "sehat" palsu); `DiagnosticsStorage` menumpuk laporan di memori tanpa batas; fungsinya sudah dicakup `services/health/`. Pulihkan dari git bila perlu: `git show 206b0121:src/services/diagnostics/<file>`.

**Fix alarm palsu "Memori Proses WARNING ~89%".** `health/checks/memoryHealth.ts` menghitung `heapUsed / heapTotal`. `heapTotal` hanyalah heap yang sedang dialokasikan V8 (sengaja pas-pasan), jadi rasio itu hampir selalu 80-90% walau memori aman (proses Node baru: ~4MB/5MB, padahal batas heap 8.240MB). Sekarang pembaginya `v8.getHeapStatistics().heap_size_limit` (batas OOM sebenarnya). `heapTotalMB` tetap dilaporkan. Catatan: pada Vercel batas container (bukan hanya heap V8) bisa lebih kecil; `rssMB` tetap tersedia untuk dipantau.

**`services/errors/` (2026-10-07) -- DIPERTAHANKAN, dipetakan.** 22 file: 10 aktif (`error`, `errorCategory`, `errorCode`, `errorContext`, `errorFactory`, `errorHandler`, `errorMetadata`, `errorSeverity`, `riskError`, `validationError`; dipakai `trading/engine.ts`, `cron/reconcile.ts`, `liveOrderValidator.ts`), 12 orphan, tidak ada yang dihapus.
- Terpasang sekarang: `cron/scan.ts` catch -> `handleError()` + `recordLog("SYSTEM","danger",...)` (sebelumnya hanya `console.error`; log Vercel Hobby singkat). Respons 500 kini memuat `category` dan `retryable`. Catatan: `recordLog` fire-and-forget (lihat komentar di logService.ts), jadi pada kegagalan bisa hilang bila function dibekukan lebih dulu -- trade-off yang sudah diterima.
- Orphan stateless, aman untuk Vercel dan server fisik (murni fungsi/kelas, hanya bergantung pada modul inti): `errorSerializer` (toApi/toStorage/toTelemetry), `errorNormalizer`, kelas domain `exchangeError`, `networkError`, `marketError`, `strategyError`, `operationalError`, `runtimeError`, `configurationError`. Tidak ada biaya runtime selama tidak di-import. Calon pemasangan: `ErrorSerializer.toApi` untuk respons API seragam; `exchangeError`/`networkError` (retryAfterMs, rateLimited) bila klien Indodax diseragamkan.
- Orphan BERSTATE, jangan diaktifkan di Vercel: `errorManager` (riwayat error di memori, terbatas `maxRecords`) dan `errorRegistry` (Map global). Di serverless state hilang tiap instance dingin dan tidak terlihat antar-instance; berguna hanya di server fisik/proses panjang. Lihat juga empat sistem error paralel: `services/errors`, `src/errors`, `src/lib/error`, `services/exchange/errors` -- sebaiknya disatukan bertahap.

**Penyatuan sistem error (2026-10-08).** Ada 4 hierarki error paralel (`services/errors` = AURAError, `services/exchange/errors`, `src/errors`, `src/lib/error`) plus ±12 kelas `Indodax*Error`; semuanya masih aktif dan dipakai puluhan tempat (validators, API route, klien exchange), jadi TIDAK dihapus/di-rename. Penyatuan dilakukan di satu titik lewat adaptor: `services/errors/legacyErrorAdapter.ts` (`inferLegacyErrorCode`) dipanggil dari `normalizeAURAError()` (`error.ts`, cabang Error biasa). Pemetaan berbasis nama/bentuk (duck typing, tanpa import kelas lama, stateless): `RateLimitError`/`IndodaxRateLimitError` -> `EXCHANGE_RATE_LIMIT`; `AuthenticationError`/`IndodaxAuthError` -> `EXCHANGE_AUTHENTICATION_FAILED`; `NetworkError` -> `NETWORK_ERROR` (pesan timeout -> `NETWORK_TIMEOUT`); `Indodax*Error`/`ExchangeError` -> `EXCHANGE_ERROR`; `AbortError`/`TimeoutError` -> `NETWORK_TIMEOUT`; kode Node/undici (`ETIMEDOUT`, `ECONNRESET`, `ENOTFOUND`, `ECONNREFUSED`, juga pada `error.cause` untuk "fetch failed") -> kode `NETWORK_*`; `AppError.code` (`CONFIG_ERROR`, `VALIDATION_ERROR`, `INDODAX_ERROR`, `FIREBASE_ERROR`) -> kode terpusat. Hasil terukur (`handleError`, sebelum -> sesudah): semua error lama tadinya `category: unknown, retryable: false`; sekarang rate limit = `exchange/retryable`, timeout & koneksi putus = `network/retryable`, autentikasi = `authentication/tidak retryable`, config = `configuration`. Error yang tidak dikenali tetap `unknown` (perilaku lama). Efek: log `[Scan]`/`[Reconciliation]` di Firestore kini menampilkan kategori + retryable yang benar. Tidak ada perubahan perilaku trading (nilai `retryable` hanya dipakai untuk log/respons). Langkah lanjut bila ingin: migrasi bertahap kelas-kelas lama agar `extends AURAError` langsung, lalu hapus adaptor.

**`services/runtime/` (2026-10-08) -- DIPETAKAN untuk serverless vs server fisik.**
- AKTIF: `runtimeEnvironment.ts` kini punya `detectRuntimeEnvironment(env = process.env)` (murni, stateless, dari env var saja): `VERCEL`/`AWS_LAMBDA_FUNCTION_NAME`/`NETLIFY`/`FUNCTION_TARGET` -> `serverless`; `KUBERNETES_SERVICE_HOST`/`container` -> `container`; production tanpa penanda -> `cloud` (VPS/server fisik); selain itu `local`. Mengembalikan `capabilities.persistentMemory` / `backgroundTimers` (false di serverless dan edge). Diuji 7 skenario. `/api/health/status` menambah field `deployment` (di Vercel harus `"serverless"`). Tipe `runtimeInfo/Flags/Profile/Metrics` tetap di `src/`.
- SHADOW (`_shadow/runtime/`, di luar build): `bootstrap`, `runtime`, `health` (state machine di memori; di serverless hilang tiap instance dingin, dan gerbang `canTrade()`-nya bergantung pada `RecoveryManager` yang di kodenya ditandai stub "JANGAN pakai untuk keputusan trading sungguhan"), `runtimeDiagnostics` (tumpang tindih `services/health/`, memakai rumus heapUsed/heapTotal yang menyebabkan alarm memori palsu), `runtimeInspector`/`runtimeOptimizer`/`runtimeManager` (penasihat tanpa sumber data). Syarat aktivasi di server fisik ada di `_shadow/runtime/README.md`. `src/services/index.ts` (barrel orphan) diperbarui: tidak lagi mengekspor file yang dipindah.
- Aturan ke depan: fitur yang butuh proses berumur panjang (state memori, setInterval, scheduler internal) hanya boleh aktif bila `detectRuntimeEnvironment().capabilities.persistentMemory === true`.

**Fix `/api/health/status` 503 permanen di mode paper (2026-10-08).** Penyebab: rekonsiliasi dianggap wajib di semua mode, padahal `cron/reconcile.ts` hanya merekam statusnya di mode LIVE; di paper status itu tidak pernah ada -> `ok:false`/503 selamanya (alarm palsu di uptime monitor). Sebaliknya di mode live, status lama tetap dianggap "ok" selama `consistent:true` walau cron reconcile sudah mati. Perbaikan: logika dipindah ke fungsi murni `services/health/statusVerdict.ts` (`evaluateHealth`, `getReconciliationMaxAgeMs`), endpoint membaca mode dari `getBotControl()`. Aturan: scan harus ALIVE (semua mode); LIVE -> rekonsiliasi wajib ada + konsisten + SEGAR (batas umur = `BOT_CANARY_RECONCILIATION_MAX_AGE_MINUTES`, default 15, sama dengan gerbang BUY di `trading/live.ts`); PAPER -> rekonsiliasi tidak wajib; mode tidak terbaca -> diperlakukan LIVE (fail-closed). Bentuk JSON: `reconciliation` kini `{required, consistent, fresh, lastCheckedAgoMs}` (kunci lama `consistent` dan `lastCheckedAgoMs` tetap ada; `required` dan `fresh` baru). Tidak ada data baru yang sensitif (mode tidak ditampilkan). Biaya: +1 baca Firestore per panggilan (endpoint sudah dibatasi 60/menit/IP). Diuji 8 skenario. Efek di live: bila cron reconcile berhenti >20 menit, health kini 503 (sebelumnya tetap ok).

**`services/resilience/` (2026-10-08).** 19 file: 11 aktif (`retryExecutor`+policy/backoff/result/attempt/error/strategy, `circuitBreaker`+config/state), 8 orphan.
- TEMUAN & FIX (Vercel/Fluid CPU): `CircuitBreaker` di `scanner/index.ts` membungkus `indodaxMarketService.getPriceSeries()`, yang menelan SEMUA error dan mengembalikan `[]` -> breaker tidak pernah melihat kegagalan dan TIDAK PERNAH trip; saat Indodax down/429, scan tetap menembak request ke semua kandidat sampai timeout. Perbaikan: `indodaxApi.getTradesOrThrow()` + `indodaxMarketService.getPriceSeriesOrThrow()` (melempar untuk jaringan/timeout/429/5xx/antrean limiter penuh; HTTP 4xx lain seperti 404 pair tidak ada tetap `[]` dan TIDAK menghitung kegagalan). Status HTTP dibaca dari `error.cause` karena `retryExecutor` membungkus error dalam `RetryError`. Versi lama (`getTrades`, `getPriceSeries`) tidak berubah kontraknya. Scanner memakai varian baru; pair yang dilewati karena breaker OPEN dihitung dan dilog SATU baris (`[SCANNER] Circuit breaker OPEN: N pair dilewati cepat`), bukan satu baris error per pair. Uji simulasi 40 pair (concurrency 16, fetch dimock): normal 40 request/40 ok; 404 40 request/40 ok (breaker tidak trip); 429 dan jaringan putus 32 request (turun dari 80) dengan 24 pair dilewati cepat. Perilaku trading tidak berubah (pair gagal sebelumnya juga terlewat karena series kosong), hanya lebih cepat dan hemat request.
- KEPUTUSAN (dikoreksi 2026-10-08): `getOrderBookDepth` SENGAJA tetap menelan error dan JANGAN dibuat melempar. Depth kosong akibat fetch gagal membuat `evaluateMarketQuality` menolak pair (`Incomplete order book`, fail-closed, terbukti lewat uji). Bila dibuat melempar, catch di scanner ("fail-safe: tetap loloskan pair") akan meloloskan pair TANPA cek spread -> lebih berisiko untuk dana live. `getCandles` informasional saja; dibiarkan. Catatan lama yang menyebut ini kandidat perbaikan sudah dibatalkan.
- SHADOW (`_shadow/resilience/`): `retryRegistry/Manager/Factory/Context`, `recoveryManager/Policy/Context`, `resilienceManager`, dan barrel lama (registry `Map` di memori, tidak bermakna di serverless). `index.ts` baru hanya mengekspor modul aktif.

**`services/network/` (2026-10-08) -- 8 file DIHAPUS, 2 file ke shadow.** Semua 10 file orphan (nol importer nyata). Dihapus: `bandwidthMonitor` (mengembalikan 0 tetap), `connectionPool` (pencatat `Map`, bukan pool koneksi), `networkManager`/`networkMetrics` (agregator atas modul-modul itu), `latencyMonitor` (duplikat `services/monitor/latencyMonitor` yang aktif di `indodax/api.js`), `networkHealth` (duplikat `services/health/checks/networkHealth`), `retryPolicy` (duplikat `services/resilience/retryExecutor`), `index.ts`. Pulihkan: `git show c0cbfda6:src/services/network/<file>`. Shadow (`_shadow/network/`): `dnsResolver` dan `proxyManager` (proxyManager baru pemegang konfigurasi, belum menerapkan proxy; berpotensi dasar bila API key Indodax di-whitelist IP dan harus lewat proxy IP tetap, karena IP keluar Vercel dinamis). Verifikasi: `tsc` + `next build` lolos.

**`services/validation/` (2026-10-08).** 15 file; 50b578a5 dan sebelumnya: 11 aktif di jalur ORDER LIVE (`liveOrderValidator` -> `SchemaValidator`+`validationManager`; `liveSellValidator` -> `ValidationFactory`; `pages/api/backtest/run`) -> TIDAK DISENTUH. Orphan `validationRule` (1971 baris, pabrik rule paralel dengan primitive/object/array validator), `validationRegistry` (888 baris, duplikat registry di `validationManager`) dan `validationPipeline` (74 baris, tanpa pemakai) dipindah ke `_shadow/validation/` (salinan di `_shadow` diunggah pemilik lewat GitHub; salinan di `src/` dihapus setelah dipastikan identik). Verifikasi: `tsc` + `next build` lolos; uji langsung validator live: BUY valid lolos, nominal di bawah minimum (10000) dan format pair salah ditolak, SELL valid lolos, jumlah nol ditolak. Catatan kecil: pesan SELL amount<=0 berbunyi "must be at least 5e-324" (benar secara logika, kurang ramah dibaca).

**`services/bus/` (2026-10-08) -- DIHAPUS (20 file, 2.133 baris).** Semua orphan, nol importer; message bus in-memory v0.0.7 (bus/commandBus/eventBus/registry/queue/middleware) yang merupakan versi LAMA dan duplikat dari `services/events/` (v0.2.0, lebih matang) dan `services/commands/` (punya commandBus sendiri). Tiga sistem messaging itu tidak saling import (sesuai audit `docs/Orphanintegrationroadmap.md` bagian 2). In-memory queue/Map tidak bermakna lintas-invocation di serverless. Pulihkan: `git show bf604798:src/services/bus/<file>`. **Satu-satunya kandidat integrasi masa depan: `services/events/`** (use-case: decoupling notifikasi, mis. "trade sukses -> log + notifikasi + metrik" tanpa `live.ts` mengenal ketiganya); gunakan SATU instance per siklus/permintaan (tanpa state global) dan jangan aktifkan bersamaan dengan `commands/`. Verifikasi: `tsc` + `next build` lolos.

### Session Log 26 - messaging (events + commands) -> shadow (2026-10-08)
- `src/services/events/` (25 file) dan `src/services/commands/` (19 file) dipindah ke `_shadow/messaging/` (nol importer, singleton ber-state, handler berurutan tanpa timeout).
- Duplikasi terukur: Serializer (1 baris beda), Registry (6) -> rencana basis generik di `_shadow/messaging/README.md`.
- `tsc --noEmit` lolos. Pulihkan dari git bila perlu.

### Session Log 27 - core -> shadow (2026-10-08)
- `src/services/core/` (6 file, kernel proses/shutdown/applicationContext/health/version/metadata) dipindah ke `_shadow/core/`; `maintenance/maintenanceManager.ts` ikut ke `_shadow/maintenance/` (satu-satunya pemakai applicationContext, flag maintenance di memori tidak berlaku di serverless).
- `/api/health/status` kini juga mengembalikan `build` (7 karakter `VERCEL_GIT_COMMIT_SHA`), pengganti versi hardcode `version.ts`.

### Session Log 28 - serialization dihapus (2026-10-08)
- `src/services/serialization/` (6 file, 273 baris) dihapus: hanya interface kosong (Binary/Encryption/Compression) + `JsonSerializer` pembungkus tipis `JSON.stringify/parse`; nol importer. Pemakai nyata punya serializer sendiri (`errors/errorSerializer`, `audit/auditSerializer`).
- Pulihkan: `git show f42560c8:src/services/serialization/<file>`.

### Session Log 29 - jobs -> shadow (2026-10-08)
- `src/services/jobs/` (5 file) dipindah ke `_shadow/jobs/`: pembungkus dengan flag di memori, tanpa penjadwal; heartbeatJob digantikan `cronHeartbeat` (Firestore); cleanupJob hanya membersihkan cache memori.
- Kebutuhan nyata tercatat di README: retensi data Firestore via route cron.

### Session Log 30 - maintenance, bootstrap, plugins -> shadow (2026-10-08)
- `maintenance/` (5 file), `bootstrap/` (6), `plugins/` (10) dipindah ke `_shadow/` (nol importer; semua state memori/proses panjang). README tiap folder + indeks `_shadow/README.md` berisi arah pengembangan.
- Catatan keamanan: `PluginSandbox` hanya daftar izin, bukan isolasi nyata.
- `tsc` dan `next build` lolos.

### Session Log 31 - persistence, configuration -> shadow (2026-10-08)
- `persistence/` (5 file, hanya interface repository) dan `configuration/` (9 file, config & feature flag di memori) dipindah ke `_shadow/`; barrel `services/index.ts` dibersihkan dari 5 re-export persistence.
- Peluang prioritas tinggi dicatat: feature flag berbasis Firestore (`bot_control/flags`, TTL cache 30-60 dtk) memakai API `FeatureFlags` dari shadow.
- `tsc` lolos.

### Session Log 32 - Feature flag Firestore (2026-10-08)
- Baru: `src/services/firebase/featureFlags.ts`. Dokumen `bot_control/flags` { aiShadowPrediction, aiAdvancedLabeling, eventBus } -> boolean. Fail-closed (default semua false, error/Firestore down/nilai non-boolean = mati), hanya baca (tidak seed), cache memori TTL 60 dtk, hanya flag terdaftar.
- API: `getFeatureFlags()`, `isFeatureEnabled(name)`, `resolveFeatureFlags(raw)` (murni, 6 skenario lulus). Belum ada pemakai; pemakai pertama: shadow prediction Fase 3.
- Aturan: flag tidak boleh melonggarkan gate live (mode live + BOT_LIVE_CONFIRM).

### Session Log 33 - automation (2026-10-08)
- Deteksi graf import ulang: aktif hanya `dispatcher.ts` (webhook) dan `notifier.ts` (Telegram; trading/engine + cron/reconcile). 8 orphan (engine, health, index, lifecycle, monitor, queue, scheduler, worker; 1762 baris; antrean array memori, setInterval, state proses panjang) dipindah ke `_shadow/automation/`.
- `notifier.telegram()` diberi `AbortSignal.timeout(5000)` (sebelumnya tanpa timeout, padahal di-await dari alur trading/reconcile dengan batas cron 30 dtk).
- Belum ditangani: tidak ada deduplikasi/cooldown notifikasi; error reconcile yang menetap bisa mengirim alert tiap 15 menit.

### Session Log 34 - Benchmark buy & hold + rekomendasi pair berbasis bukti (2026-10-08)
- Baru `services/backtest/benchmark.ts` (murni): `calculateBuyAndHold` (fee+slippage sama dengan strategi) dan `evaluateEvidence` -> TERBUKTI / TIDAK_MENGALAHKAN_BUY_HOLD / RUGI / DATA_KURANG (min 10 transaksi). 7 skenario lulus.
- `/api/backtest/run` kini mengembalikan `benchmark` + `coveredDays`; `/api/backtest/batch` mengembalikan per pair `buyHoldReturnPercent`, `excessReturnPercent`, `verdict`, plus `recommendedPairs` (hanya TERBUKTI, urut selisih) dan `coveredDays`.
- `recommendedPairs` hanya SARAN: tidak pernah menulis `bot_control.priorityPairs` otomatis (checklist tetap dicentang manual di panel / POST /api/bot/control).
- Catatan: MAX_CANDLES=1000 -> 1h hanya ~41 hari, 4h ~166 hari; 365 hari penuh hanya di 1d. Lihat `coveredDays`.
- Indodax tidak terjangkau dari sandbox, jadi backtest nyata harus dijalankan dari app yang sudah deploy.

### Session Log 35 - Proteksi endpoint backtest (2026-10-08)
- Baru `lib/auth/operatorAuth.ts` (`verifyOperatorAccess`): terima `Authorization: Bearer` berisi CRON_SECRET ATAU Firebase ID token; selain itu 401. Fail-closed (tanpa header = ditolak; CRON_SECRET belum di-set tidak membuka akses).
- Diterapkan ke `/api/backtest/run` dan `/api/backtest/batch` (sebelumnya terbuka tanpa auth). 4 skenario lulus (tanpa header, secret benar, token salah, tanpa prefix Bearer).
- Catatan: `src/pages/api/backtest/page.tsx` (UI lama, berada di folder api) melakukan fetch tanpa token sehingga tidak akan lolos; bukan jalur yang dipakai.

### Session Log 36 - Audit UI/UX + perbaikan (2026-10-08)
- Verifikasi: `tsc`, `next build` lolos; 18 rute UI dibuka di Chromium headless (tanpa login semuanya redirect ke /login = gerbang auth bekerja). Firebase memakai env dummy sehingga data nyata tidak teruji.
- Regresi buatan sendiri diperbaiki: halaman `/backtest` memanggil `/api/backtest/run` tanpa token (kena 401 setelah proteksi) -> kini kirim Firebase ID token, atau pesan "login dulu".
- Bug hidrasi React #418: `ThemeToggleButton` merender ikon sesuai tema client saat server selalu "dark" -> pakai nilai server sampai mounted.
- Bug CSS (pre-existing): `.glass-nav {position:relative}` dan `.nav-pill {display:block; padding}` menimpa utilitas Tailwind (`fixed`/`sticky`, `flex`, `px-0`) -> pindah ke `:where()` (spesifisitas 0). Efek: kartu login di HP tidak lagi terdorong ke kanan (lebar 147px -> 358px), sidebar desktop rapat di bawah header, ikon nav sejajar dengan label.
- Catatan proses: `pkill -f "next dev"` pada shell yang sama membunuh shell sendiri; gunakan pola `[n]ext-server`.

### Session Log 37 - Slider Take Profit 1-5% + TP tetap lewat flag (2026-10-10)
- Temuan: "Take Profit (%)" (default 3 via BOT_TARGET_PROFIT) BUKAN TP asli; hanya pembilang rasio TP/SL. TP asli = SL ATR (ATR% x 1.5, jepit 0.5-8%) x rasio (3/1=3) -> 1.5%-24%; mis. ATR 4% => TP 18%. TP dihitung sekali saat BUY (calculateAtrStopLevels) lalu disimpan di bot_state. Tidak ada target "per siklus".
- Baru: flag `fixedTakeProfit` (Firestore bot_control/flags, default MATI). Nyala: TP = persis slider (jepit 1-5%) dari harga beli; SL tetap ATR. Mati: perilaku lama identik (diuji). `calculateAtrStopLevels(..., fixedTakeProfitPercent?)`; engine memanggil `isFeatureEnabled` hanya saat BUY.
- UI /settings/risk: Take Profit kini slider 1-5% step 0.1 (nilai tersimpan di luar rentang ditampilkan terjepit, tersimpan hanya bila digeser). Server tetap menerima 0.1-50.
- Uji: 6 skenario (lama, flag mati identik, TP tetap 2%, pair volatil 18%->5%, fallback ATR=0, fixed 0 diabaikan). tsc + next build lolos.

### Session Log 38 - Audit menyeluruh & penutupan endpoint terbuka (2026-10-10)
- Audit auth semua API: ditemukan TERBUKA tanpa login -> `PUT/GET /api/settings` (siapa pun bisa ubah trade amount/SL/TP/posisi maks), `GET /api/paper-trading/status`, `GET /api/market` (scan penuh publik, tanpa batas), `GET /api/market/[pair]/depth` (pair tak divalidasi, tanpa timeout).
- Perbaikan: `/api/settings` (GET+PUT) dan `/api/paper-trading/status` wajib Firebase ID token (`verifyBearerToken` baru di `lib/auth/verifyApiAuth.ts`); halaman settings/bot|risk|strategy dan dashboard/paper-trading memakai `utils/authedFetch.ts`; `/api/market` dibatasi 12 req/menit/IP; depth divalidasi regex pair + timeout 8 dtk. Endpoint publik by design (dibiarkan): `/api/health`, `/api/bot/control` GET, `/api/scanner/candidates`, `/api/logs`-style sudah ber-token.
- Diuji tanpa kredensial: settings GET/PUT 401, paper-trading 401, backtest 401, depth pair berbahaya 400.
- `.github/workflows/cron-reconcile.yml` memanggil /api/cron/scan (salinan workflow scan) -> diperbaiki ke /api/cron/reconcile (manual dispatch saja).
- Belum teruji: alur setelah login (tidak ada Firebase asli di sandbox).

### Session Log 39 - liveTrading: shadow 72 orphan + aktifkan uncertainOrderReconciler di balik flag (2026-10-10)
- Jalur live nyata sudah matang: `liveOrderLock` (idempotensi Firestore, status UNCERTAIN menahan pair+side), `client_order_id`, timeout 6 dtk, kanari, gerbang rekonsiliasi segar. 72 orphan `liveTrading/*` (desain paralel: gate, execution, canary, exchange, engine, monitor, risk, persistence, reconciliation) dipindah ke `_shadow/liveTrading/` + README (padanan aktif & syarat aktivasi). Sisa aktif: 8 file.
- Diaktifkan (flag `uncertainOrderReconcile`, default MATI, Firestore `bot_control/flags`): `reconcileUncertainOrders()` dipanggil dari `/api/cron/reconcile`. Lock UNCERTAIN otomatis di-resolve HANYA bila riwayat trade DAN open order Indodax membuktikan order tidak tereksekusi; ada trade/open order -> `needsManualReview` + log DANGER; gagal cek -> dilewati. Tambahan pengaman: open order => eskalasi; `markedUncertainAt` hilang => dilewati (tidak menebak). 8 skenario uji lulus (klien bursa tiruan).
- Sebelum flag dinyalakan di live: uji di paper / dengan lock UNCERTAIN buatan; resolusi otomatis hanya melepas lock, tidak membuka/menutup posisi.
- tsc + next build lolos.

### Session Log 40 - indicator: uji silang rumus + shadow 14 orphan + perbaikan kasus harga datar (2026-10-10)
- `services/indicators/` (aktif, jamak) diuji terhadap implementasi buku teks (200 candle acak deterministik): EMA, RSI Wilder, ATR Wilder, Bollinger, Stochastic, MACD, ADX cocok.
- Dua bug kasus tepi diperbaiki: RSI saat harga datar (avgGain=avgLoss=0) kini 50 (sebelumnya 100 = "jenuh beli"); Stochastic %K saat range high=low kini 50 (sebelumnya 0 = "jenuh jual"). Kedua kasus hanya muncul pada pair tanpa pergerakan.
- `services/indicator/` (tunggal): 14 orphan duplikat -> `_shadow/indicator/` + README; tetap aktif `trend/sma.ts`, `volume/obv.ts`.
- tsc + next build lolos.

### Session Log 41 - ML: shadow prediction + penilaian vs harga nyata, 20 orphan dirapikan (2026-10-10)
- Audit: `ml/{manager,pipeline,loader,archive,registry}` ternyata placeholder/in-memory (tak berguna di Vercel); `labeling/engine` dan `models/evaluator` nyata.
- Baru `ml/shadow/scoring.ts` (murni) + `shadowStore.ts`: bila flag `aiShadowPrediction` menyala, `engine.ts` mencatat prediksi model aktif tiap siklus (id per pair per 15 menit) ke `ml_shadow_predictions`; `/api/cron/reconcile` (sebelum gerbang live, jalan juga di paper) menilai prediksi >=10 jam terhadap candle nyata memakai LabelingEngine+ModelEvaluator -> `ml_shadow_scores/summary` dengan verdict terhadap baseline (kelas mayoritas, rata-rata return). Tidak memengaruhi order; semua dibungkus try/catch.
- Diuji (fungsi murni): naik/turun/datar/belum jatuh tempo/candle kurang/kedaluwarsa + ringkasan. Belum teruji dengan Firestore/Indodax asli (tidak ada di sandbox).
- Orphan ML lain -> `_shadow/ml/` + README. `services/ml/` 0 orphan. Belum dikerjakan: `services/ai` (75 orphan), training offline.
- Prasyarat jalan: ada model aktif (`POST /api/ml/train`) lalu nyalakan flag `aiShadowPrediction` di `bot_control/flags`.

### Session Log 42 - intelligence & market: shadow lapisan mati (2026-10-10)
- Temuan: di `market/`, websocket/ticker/orderbook/candleBuilder tampak aktif hanya karena barrel `index.ts` diimpor sebagai tipe; runtime tidak dipakai. Runtime nyata: `types`, agregator volume/candle, filter spread/liquidity (scanner/marketQuality).
- `market/`: 20+ file -> `_shadow/market/` + README; `index.ts` kini hanya re-export tipe. `intelligence/`: 23 orphan -> `_shadow/intelligence/` + README (jalur AI paralel, cache in-memory, kerangka sumber data); `fusion/{decision,confidence}` tetap (tipe dipakai explanation.ts).
- Tidak ada perubahan perilaku trading. tsc + next build lolos.

### Session Log 43 - backtest & indodax: shadow duplikat + Sharpe dianualisasi (2026-10-10)
- Backtest aktif sudah memodelkan fee 0,3% + slippage 0,1%. 25 orphan (mesin kedua, replay, simulated*, metrics tambahan) -> `_shadow/backtest/`.
- BUG diperbaiki: `metrics.ts` Sharpe sebelumnya per-periode tanpa anualisasi (angka jauh terlalu kecil, mis. ~93x pada candle 1 jam). Kini x sqrt(periode/tahun) dari median jarak timestamp kurva ekuitas, risk-free 0. Diuji (detik/ms, 1h->8760, 1d->365). Angka Sharpe lama tidak sebanding dengan yang baru.
- Indodax: 15 orphan -> `_shadow/indodax/`. Auth orphan memakai nonce (lama) vs klien live timestamp+recvWindow; sengaja tidak dipasang ke jalur order.
- Tiga klien Indodax masih hidup (api.js, liveTrading/exchange/indodaxClient, services/exchange) - konsolidasi = pekerjaan terpisah.
- tsc + next build lolos.

### Session Log 44 - pipeline & security (2026-10-10)
- `pipeline/` (9 file) -> `_shadow/pipeline/`: kerangka generik tanpa stage terdaftar; alur bot sudah eksplisit di cron.ts -> engine.ts.
- `security/`: 10 orphan -> `_shadow/security/` (guard in-memory, sistem token/peran ganda, csrf, ipGuard, signature, secretManager). Aktif: `encryption.ts`, `rateLimitStore.ts`.
- Tinjauan jalur aktif: AES-256-GCM benar; cronAuth + verifikasi webhook waktu-konstan; rate limit fail-open sengaja. Tidak ada perubahan kode aktif.
- Gap nyata yang tercatat: belum ada jejak audit perubahan setelan/mode bot (opsi: koleksi Firestore `audit_logs`).
- tsc + next build lolos.

### Session Log 45 - audit trail, agen operasional, watchlist bertahap, pengaman siklus, insiden kuota Firestore (2026-10-11 s/d 2026-10-13)
Fitur baru (semua di balik flag Firestore `bot_control/flags` atau persetujuan pemilik; tidak melonggarkan gerbang live):
- `audit_logs`: jejak perubahan setelan, mode/emergency stop, akun Indodax, dan flag (`services/firebase/auditTrail.ts`, secret disamarkan, tidak pernah melempar). Emergency stop otomatis (reconcile guard / dispatcher PAUSE_TRADING) kini tercatat beserta alasan.
- Grafik pair dashboard hidup (candle Indodax) + tata letak mobile diperbaiki. Orphan di luar `services/` dirapikan ke `_shadow/non-services/`.
- AI: ChatGPT/Claude/Gemini terpasang; tiap LLM dan konsensus mencatat prediksi shadow per sumber (`ml_shadow_predictions.source`), rapor di `ml_shadow_scores/by_source`, papan skor `AiScoreboard`.
- Agen operasional (`services/agents/*`, flag `opsAgent`, cron `/api/cron/agent`): laporan harian + usulan (`agent_recommendations`) yang HANYA berlaku setelah pemilik (`BOT_OWNER_UID`) menyetujui; whitelist: maxOpenPositions, stopLossPercent, targetProfitPercent, priorityPairs, watchlist_add. Agen tidak menyentuh mode live, emergency stop, API key, atau kode. Aturan agen pengembang (branch saja, tanpa push ke main) di `docs/agents.md`.
- Portal: halaman Agen Operasional, widget sidebar kinerja agen, lonceng notifikasi (trade, perubahan setelan/flag, emergency stop, usulan agen; pengganti Telegram), panel Flag Fitur di Settings (khusus pemilik, ter-audit).
- Watchlist: flag `watchlistOnly` (hanya watchlist + posisi terbuka yang dieksekusi), watchlist dikelola dari portal (`bot_control/main.watchlist`, kosong = env/default 10 pair), usulan +1 pair per minggu menuju 25 pair (target Juli 2027), setiap usulan wajib disetujui pemilik.

Perbaikan setelah laporan operasional 2026-10-12:
- Pengaman batas waktu siklus (`cron.ts`): pair baru tidak dimulai lagi setelah 20 dtk sejak awal siklus (batas cron-job.org 30 dtk); posisi terbuka diproses lebih dulu, sisanya diputar per menit; pair yang dilewati dicatat di log.
- Reconcile: selisih dibaca ulang setelah 4 dtk sebelum emergency stop (menyingkirkan balapan dengan order); log/audit memuat diagnosis kemungkinan penyebab (mis. sisa posisi mode paper di `bot_state` vs saldo Indodax 0). Reconcile sempat timeout 30 dtk karena housekeeping (penilaian shadow + hapus log) tanpa anggaran waktu; kini dibatasi 9 dtk, paralel, penulisan batch.
- Kartu Settings "Trading Pair Universe" mengikuti flag `watchlistOnly`; kartu Priority Pairs membedakan "belum pernah scan" dari "scan jalan tapi tidak ada yang lolos filter"; `scannedAt` API kandidat kini waktu scan sebenarnya (sebelumnya now - durasi).

INSIDEN 2026-10-12 (kuota Firestore Spark terlampaui): Reads 51rb (batas 50rb/hari) dan Deletes 20rb (batas 20rb/hari). Akibat: akun Indodax gagal dimuat di Settings, sistem 5/7, reconcile timeout. Penyebab utama berasal dari fitur sesi ini: lonceng notifikasi polling 60 dtk x ~310 baca per panggilan, dan hapus log lama 400 dokumen per 30 menit. Perbaikan (`e8efd257`): cache TTL server 5 menit (`lib/cache/ttlCache.ts`), polling klien 10 menit hanya saat tab terlihat, housekeeping reconcile sekali per jam, hapus log 100/proses, ringkasan shadow dihitung ulang paling sering tiap 3 jam. Perkiraan kasar (belum diukur): ~40rb -> ~10rb baca/hari dari fitur-fitur itu. Opsi: upgrade ke Blaze (kuota gratis sama, tanpa pemutusan layanan).

Belum teruji / terbuka:
- Semua fitur baru hanya teruji lewat tsc, next build, dan uji fungsi murni (data tiruan); belum dengan Firestore/Indodax asli. Log dan deployment Vercel tidak bisa dibaca dari sesi ini (403).
- Penyebab emergency stop berulang di mode live belum terkonfirmasi (dugaan: posisi sisa paper di `bot_state`). Bot tidak membersihkan posisi sendiri. Usulan: halaman pemilik untuk membandingkan `bot_state` dengan saldo Indodax + tombol bersihkan ber-audit.
- Query shadow scoring memuat maks. 150 dokumen belum-dinilai; bila antrean menumpuk, skor per-AI bisa tertinggal.
- Sebelum kembali ke live: bersihkan posisi paper di `bot_state`, pastikan `BOT_LIVE_CONFIRM=true`, `BOT_OWNER_UID` terisi, Max Open Position 1 di hari pertama, reconcile Successful. Cron `/api/cron/agent` sudah dibuat di cron-job.org (harian 06.30 WIB).
- tsc + next build lolos pada setiap commit sesi ini.

### Session Log 46 - Production Assurance (Phase 41-50) tahap 1: test, risk fail-closed, hemat kuota, pemutus kuota (2026-10-13)
Roadmap Phase 41-50 (Production Assurance & Safe Live Trading) dimulai; urutan diputuskan Claude: 48 (test) -> 41 -> 42 -> 43 -> 46 -> kuota, lalu 44/45.
- Audit orphan seluruh `src` (445 file, skrip kini membaca .js juga): 0 folder orphan. Tersisa 3 file tak terimpor: `scripts/validateEnv.ts` & `checkBuild.ts` (dipanggil lewat package.json) dan `services/index.ts` (barrel 27 baris, belum diputuskan).
- Phase 48: `npm test` (node:test + tsx 4.19.2, folder `tests/`). 45 test: SafetyGate, classify posisi hantu, validator order live, position sizing, batas rugi harian, pembatas interval, pemutus kuota. CI (`ci.yml`) menjalankan test sebelum build.
- Phase 41: build lokal tanpa env Firebase berhenti di "Firebase config missing" - disengaja (fail-fast), bukan bug. tsc dan kompilasi lulus.
- Phase 42 BUG: `getRiskState()` gagal-terbuka (baca Firestore gagal -> rugi harian dianggap 0, batas rugi mati diam-diam; `recordRealizedPnl` bahkan bisa menimpa akumulasi). Kini `readFailed` ditandai, `safety/dailyLossGuard.ts` memblokir BUY di mode live bila status tak terbaca, dan pencatatan tidak menimpa. Paper tidak diblokir. Batas posisi terbuka & eksposur total sudah fail-closed.
- Phase 43: alur order sudah benar (lock sebelum kirim, UNCERTAIN menahan lock, PENDING kedaluwarsa). Terbuka: `clientOrderId` didukung klien tetapi tidak dikirim dari `trading/live.ts` (perlu uji canary format yang diterima Indodax sebelum diaktifkan).
- Phase 46: hanya 3 endpoint tanpa auth (data pasar publik); `/api/scanner/candidates` kini di-cache 30 dtk (cegah penyalahgunaan kuota). Repo bersih dari secret. `npm audit`: 23 kerentanan (1 kritis) di rantai next/firebase/firebase-admin - butuh naik versi mayor, DITUNDA (stabilkan dulu).
- Kuota Firestore: sumber terbesar ditemukan = kalibrasi AI Score (`evaluateDueCalibrations` baca s.d. 300 dok + tulis s.d. 10 dok TIAP siklus scan, ~18rb baca/jam saat ramai). Kini sekali per 10 menit (`lib/cache/interval.ts`, di memori instance). Kuota habis lagi pukul ~13.15 WIB (reconcile & scan timeout 30 dtk); pulih setelah reset 14.00 WIB (scan 18,5 dtk & reconcile 6,9 dtk Successful pukul 19.10-19.15). Hemat reads belum terukur - cek Firebase Usage.
- Pemutus kuota (`lib/quota/quotaBreaker.ts`, scan & reconcile): error RESOURCE_EXHAUSTED -> 503 cepat + cooldown 3 menit, batas handler 25 dtk, tidak menulis log ke Firestore saat kuota habis. Cooldown di memori instance.
- Catatan proses: `positionClassify.ts`, `quotaBreaker.ts`, dan edit `package.json`/`scan.ts` muncul di working tree bukan dari sesi ini (kemungkinan sesi/proses lain di repo yang sama); isinya ditinjau dan dipertahankan. Cek bila ada proses lain yang mengedit repo ini.
- Terbuka: hantu `xrp_idr` (user membersihkan via Settings -> Cek Posisi vs Saldo Indodax), Phase 44/45/47/49/50, konsolidasi 3 klien Indodax, naik versi dependensi.
- tsc + 45 test lulus pada setiap commit (8aeebc75, bed93c46, aa1cd4b6, 55fc5ceb).

### Session Log 47 - Production Assurance tahap 2: pemutus order, alert, runbook, soak, simulasi, perbaikan mobile (2026-10-14)
Mencakup Phase 44, 45, 47, 49 (Phase 50 menunggu hasil soak/canary).
- Pemutus order (`safety/orderBreaker.ts` + `firebase/orderBreakerStore.ts`, doc `risk_state/order_breaker`): 3 kegagalan kirim BUY beruntun -> BUY diblokir 10 menit, lalu half-open (1 percobaan); fail-closed bila status tak terbaca; SELL tidak pernah diblokir. Dipasang di `trading/live.ts` sebelum lock BUY.
- Riwayat reconcile (`safety/reconciliationHistory.ts`): koleksi `reconciliation_history` hanya ditulis saat status berubah (hemat tulis).
- Alert terpusat (`alerts/raiseAlert.ts`): DAILY_LOSS_LIMIT, ORDER_BREAKER, ORDER_UNCERTAIN; cooldown 30 menit per jenis; tampil di lonceng lewat pola `[ALERT:*]`.
- `docs/runbook.md` (7 insiden) dan `docs/paper-soak-canary.md`: Tahap A paper soak 7 hari (mulai 2026-10-14, paling cepat selesai 2026-10-21), Tahap B canary Rp10.000/order 14 hari (B1-B6). Durasi tidak dipersingkat.
- Simulasi acak berbenih (`tests/simulation.test.ts`) menemukan BUG: batas rugi harian tidak dikunci (setelah rugi >= batas, satu SELL laba bisa menurunkan rugi di bawah batas dan BUY lanjut). Perbaikan: `lossLimitLatched` + `latchLossLimit()` sampai pergantian hari UTC (07.00 WIB), `dailyLossGuard.latched`, alert DAILY_LOSS_LIMIT.
- Harness bursa tiruan (`tests/liveFlow.test.ts`, `mock.module`): menjalankan `live.ts`, `liveOrderLock`, `orderBreakerStore` ASLI dengan Firestore/Indodax palsu. Teruji: UNCERTAIN menahan lock (BUY & SELL), pemutus buka/half-open/tutup, fail-closed, BUY bersamaan hanya satu lolos, lock PENDING kedaluwarsa 60 dtk vs UNCERTAIN tidak, fuzz 150 skenario. Mutasi pada lock/pemutus terbukti ditangkap. `npm test` kini memakai `--experimental-test-module-mocks` (75 test). Tidak membuktikan perilaku Indodax asli (format client_order_id, fee, slippage) - itu tugas canary.
- Mobile: chart keluar bingkai karena `main`/kolom grid tanpa `min-w-0` dan SVG berlebar piksel tetap. Perbaikan: `min-w-0` di `DashboardLayout` dan grid dashboard, SVG `width=100%` + viewBox, tombol timeframe lebih besar, tabel analytics/ml-lab/activity dibungkus `overflow-x-auto`. Belum diverifikasi visual di perangkat nyata.
- Status pengguna: mode Paper, Emergency Stop off, hantu `xrp_idr` bersih.
- UI header (53135f6e): badge gear mengumpulkan notifikasi (+angka belum dibaca), status subsistem, tema, mode, dan akun dalam satu dropdown; klik baris Mode membuka pilihan Paper/Live (Live wajib konfirmasi, endpoint `/api/bot/control` yang sama). Pil header sempat putih di Safari iOS (backdrop-filter bersarang) - override `.glass-nav .glass` (18ee08e7). Log aktivitas & grid dashboard kini tidak melebihi lebar HP (75a592bf, d758928f).
- Akun Indodax (2f4ad865) - Tahap 1: bot memakai SATU akun aktif. Sebelumnya `getActiveIndodaxAccount` memakai `limit(1)` tanpa urutan, sehingga >1 akun aktif = pilihan acak (risiko reconcile membandingkan saldo akun yang salah). Kini: akun baru nonaktif bila sudah ada yang aktif; mengaktifkan satu menonaktifkan lainnya (batch atomik); pilihan deterministik (tertua) + log peringatan; ganti/hapus/nonaktifkan akun aktif ditolak 409 bila Live punya posisi terbuka, ada order UNCERTAIN, atau status tak terbaca (`services/accounts/accountSelection.ts`, 8 test). Tahap 2 (beberapa akun sekaligus, per-akun saldo/posisi/lock/pemutus/batas rugi/reconcile) DITUNDA sampai canary.
- `npm audit` per 2026-10-15: 35 kerentanan (1 kritis `next`, 17 high, 17 moderate), hampir semuanya butuh naik versi mayor (next 14->16, firebase-admin 12->14, firebase 10->9.14 saran npm/tailwind 3->4). Yang tanpa mayor hanya `tsx` (dev, tidak terpakai di runtime). Tidak diubah: naik mayor di tengah soak merusak bukti; jadwalkan setelah canary.
- Terbuka: isi tabel evidence Tahap A, ukur Firebase Usage reads, `clientOrderId` (uji di canary), konsolidasi 3 klien Indodax, naik versi dependensi (npm audit 23), nasib barrel `services/index.ts`.
- Commit: fe92bc2d, 78b77d1f, serta perbaikan mobile.

### Log 47 - tambahan 2026-10-15 (pengukuran Firestore)
- Usage hari kuota (3 jam 20 mnt setelah reset 14:00 WIB): writes 2K (proyeksi ~14,4K/20K), reads 2,4K (~17K/50K), deletes 800 (~5,8K/20K). Dibanding 12 Okt (reads 51K, deletes 20K): reads turun ~60%, deletes ~76%. Writes tersisa ~72% kuota - sisa ruang tipis untuk canary / 25 pair.
- Koleksi `scannerHistory` tidak pernah dibaca dan tidak pernah dibersihkan -> penulisan per siklus dihentikan (-~1.440 write/hari). Dokumen lama bisa dihapus manual dari Console.
- Panel "Performa per Strategi" ternyata sudah ada (Analytics > Breakdown per Strategi, dari /api/analytics/risk).
- "Memori Proses" desimal panjang (1.7652259332023574%) diperbaiki: dibulatkan 1 desimal di memoryHealth.ts (hasil) dan SystemStatusPanel.tsx (tampilan); logika status tetap memakai nilai mentah.
- 2026-10-21 07.10 TERVERIFIKASI di produksi: lastPublicFailures kosong, lastQualifiedCount 21 (sebelumnya selalu 0), scan 5,1 dtk, durasi siklus 13,1 dtk, writes: logs 2 + aiCalibrationSnapshots 10 (baru: scanner kini punya topOpportunities) + bot_state 10 + scannerResults 1. CATATAN: 21/30 lolos = ambang skor mungkin terlalu longgar utk skor berbasis candle 60m (sebelumnya tick 50 trade) - evaluasi sebelum scannerExecution dinyalakan.
- 2026-10-21 07.05: setelah scanner pakai candle, muncul "403 depth" x22 (scan 4,9 dtk, qualified 0 karena gerbang spread gagal). Dokumen resmi Indodax (btcid/indodax-official-api-docs Public-RestAPI.md): endpoint per-pair = /api/{ticker|depth|trades}/{id tanpa _}; format lama /api/btc_idr/{depth|trades} = 403 dari server kita. api.js diganti ke format resmi (toPairId); respons buy/sell, trades[], ticker{} sama persis. Catatan: liveTrading indodaxClient.ping() memanggil /api/ticker tanpa pair (hanya cek koneksi). Menunggu siklus 07.10+ utk verifikasi.
- 2026-10-21: lastPublicFailures = "403 trades HTTP Error: 403" x30 => Indodax MEMBLOKIR /api/{pair}/trades dari server (scanner buta, lastQualifiedCount 0). Scanner kini ambil harga dari candle TradingView (getCandles, resolusi 60, sama dgn mesin trading) dan memakai ulang candle utk volume surge. PENGAMAN: flag baru `scannerExecution` (default MATI) - kandidat scanner hanya dieksekusi bila flag ini ON dan watchlistOnly OFF, supaya perbaikan scanner TIDAK otomatis menambah pair yg di-trade (perluasan 10->25 tetap bertahap, keputusan pemilik). Deletes ~200/jam = pruneOldLogs 100 x 2 run/jam (reconcile tiap 15 mnt, menit<30) - sehat.
- 2026-10-20 18.55: lastWriteCounts siklus 18.50: activity_logs 5, bot_state 10, scannerResults 1 (~19 write/siklus, ~115/jam, turun ~80% dari 590). lastPublicFailures = "Error is not retryable" x30 (pembungkus RetryError menyembunyikan status asli; ringkasan kini menembus cause -> status+endpoint). lastQualifiedCount selalu 0 => scanner kemungkinan buta (30 kandidat trades gagal tiap siklus). Menunggu 19.00.
- 2026-10-20 18.40: Log "Latency measurement failed." (DANGER) = ~30/siklus = sumber "210 error/24 jam" di Agen + ~30 write/siklus: indodax/api.js fetchPublicWithRetry membungkus request publik dgn latencyMonitor.measure; tiap kegagalan menulis log tanpa penyebab. Diganti: tidak menulis log per kegagalan; ringkasan penyebab (5 teratas) ke heartbeat `lastPublicFailures`. PERLU DIBACA: penyebab sebenarnya (429/403/timeout?) = risiko untuk Live. Juga: agen opsAgent menghitung profit%/nilai posisi dari entry/current/coinAmount.
- 2026-10-20 14.00: PENYEBAB TERUKUR (lastWriteCounts, 1 siklus): activity_logs 80 + bot_state 10 + scannerResults 1 (+3 tetap) = ~94 write/siklus; cron scan tiap 10 mnt (bukan 1 mnt) => ~590/jam. Throttle memori sebelumnya TIDAK PERNAH bekerja (siklus 10 mnt, instance dingin). Diganti sampling tanpa state: log rutin per pair (started, Confidence, Trend+Volume, ML, AI, HOLD, Trading Engine HOLD) 1x/jam per pair bergiliran; trade/order/sanity/warning/danger selalu ditulis. Target ~230 write/jam. TERTUNDA: bot_state 10/siklus (updateBotState currentPrice+lastSignal per pair, engine.ts:969) - sentuh engine, tunggu soak selesai.
- 2026-10-20 13.44: usage sehari penuh (23j44m): writes 14K (~590/jam, TIDAK turun dari sebelum perubahan), reads 16K (31,7%), deletes 4,8K (24%). Perubahan throttle log + hentikan scannerHistory/latency tidak terlihat dampaknya -> sumber write belum terbukti. Dibuat penghitung write per koleksi (services/firebase/writeCounter.ts) -> field `lastWriteCounts` di dokumen system_status/cronHeartbeat (Firestore Console), tanpa write tambahan. Polling UI: /api/health tiap 15 dtk (read-only, ~reads 16K/hari).
- 2026-10-18: usage 22.39: writes 5,2K dalam 8j39m = ~600/jam (masih belum turun). Temuan: cron.ts menulis per pair per siklus "Cron execution started", "Trading Engine ...", "[Confidence Info]" + ringkasan per siklus; latency_stats/*/entries ditulis tiap siklus tanpa pembaca/retensi. Tindakan: throttle kini juga menekan duplikat PERSIS (info/success, 10 mnt; warning/danger selalu ditulis); flush latency dihentikan. Ukur ulang.
- 2026-10-16: throttle diperluas ke AI Advisory/Explainability/Consensus & Effective Config (usage 16 Okt 20.25: writes 3.9K dalam 6j25m = ~600/jam, belum turun dari 15 Okt -> throttle awal terlalu sempit). Ukur ulang.
- Log advisory "[ML Advisory PAIR]" & "[Trend+Volume Advisory PAIR]" (observability-only) ditulis per pair kandidat tiap siklus -> di-throttle 1x/5 menit per pair+jenis (services/firebase/advisoryLogThrottle.ts, dipanggil dari recordLog). Log trade/order/alarm tidak ditahan. Estimasi hemat: sebagian dari ~5 write/siklus; ukur di Usage besok.
- Terbuka: cari sumber ~5 write/siklus di mesin trading, sumber ~240 delete/jam; ukur ulang usage ~13.30 WIB besok (angka sehari penuh).

### Session Log 48 - Canary dimulai, kesiapan canary, perbaikan jalur pair & Portfolio (2026-10-22)
- Pagi: cron terkonfirmasi hidup (heartbeat 04.50 dan 07.30; heartbeat "20.10" yang sempat terbaca = data semalam yang terlambat terbaca). 07.30: lastPublicFailures kosong, durasi 10,4 dtk, qualified 21, bot_state 10 (watchlist kembali diproses).
- Uji koneksi API key (`POST /api/settings/indodax-test`, tombol di Settings > Akun Indodax, khusus pemilik, baca-saja `getInfo`): lulus dari server Vercel (selisih jam ~1,1 dtk, recvWindow 5 dtk). Izin TRADE tidak bisa dibuktikan tanpa order sungguhan -> bukti ada di order canary pertama. Diagnosis kegagalan di `services/accounts/connectionDiagnosis.ts` (3 test).
- TEMUAN: batas exposure per trade = `maxExposurePercent` (20%) x ekuitas (live = saldo IDR asli), langit-langit 50% (`config/limits.ts`). Saldo Rp19.926 -> batas Rp3.985 < order Rp10.000 -> SEMUA live BUY akan diblokir `[EXPOSURE]` (min order juga Rp10.000). Syarat: saldo >= Rp50.000 untuk 20%. Pemilik top up ke Rp74.926.
- Panel "Kesiapan Canary" (Canary Monitor; `GET /api/canary/readiness`, `services/canary/readiness.ts`, 6 test): menilai akun aktif, emergency stop, BOT_CANARY_ENABLED, nominal vs batas canary & min order, batas posisi, saldo vs exposure (per trade & total), rekonsiliasi segar, order UNCERTAIN, posisi nyangkut, BOT_LIVE_CONFIRM, mode. Baca-saja (1 panggilan getInfo per klik).
- Rekonsiliasi: `cron/reconcile` SENGAJA dilewati saat Paper, jadi status basi (11.659 mnt) sampai mode Live; setelah Live, BUY ditahan sampai reconcile pertama (maks ~15 mnt). Praktik: tekan "eksekusi sekarang" job reconcile di cron-job.org tepat setelah pindah Live.
- BUG (dua lapis): (1) checklist Priority Pairs non-kosong MELEWATI `watchlistOnly` & `scannerExecution` (cron.ts) -> bot memproses kandidat scanner (termasuk USDT/USDC) dan MENGABAIKAN watchlist; bot_state turun 10 -> 5 write/siklus sebagai petunjuk. Perbaikan: `services/scheduler/pairSelection.ts` (`selectCyclePairs`, 5 test) - kandidat scanner hanya dieksekusi bila scannerExecution ON dan watchlistOnly OFF. (2) stablecoin (`scanner/stablecoins.ts`) dikeluarkan dari kandidat scanner. Data paper sejak ~20.10 (21 Okt) s.d. 05.05 (22 Okt) berasal dari kandidat, bukan watchlist -> jangan dihitung sebagai bukti soak watchlist.
- Keputusan pemilik: checklist Priority Pairs DIHAPUS dari UI (cron mengabaikan nilai lama; agen tidak lagi mengusulkan `priority_pairs`). Pair yang ditradingkan = watchlist (+ posisi terbuka); penambahan hanya lewat usulan agen `watchlist_add` yang disetujui pemilik. Dashboard "pilihan pair" = semua dokumen bot_state (riwayat), BUKAN watchlist.
- Edit tak terduga: perubahan penghapusan UI Priority Pairs ditemukan sebagai edit belum-commit di folder kerja (bukan dari sesi ini); diperiksa, lulus verifikasi, di-commit. Perlu dicek siapa/apa yang mengedit repo secara paralel.
- CANARY DIMULAI 2026-10-22 ~07.53 WIB (keputusan pemilik tetap 07.10 sesuai rencana awal; Claude menyarankan menunggu s.d. 23 Okt pagi karena data watchlist bersih baru ~2 jam). Konfigurasi: mode Live, order Rp10.000, maxOpenPositions=1, BOT_CANARY_ENABLED=true, BOT_CANARY_MAX_TRADE_AMOUNT=10000, saldo Rp74.926; "Periksa Sekarang" semua hijau. Konfirmasi BOT_CANARY_MAX_DAILY_LOSS_IDR=3000 masih terbuka.
- BUG: Portfolio & Riwayat mode Live membaca koleksi `trades` yang dipakai bersama paper (field `mode`) -> menampilkan 42 trade paper (Rp-1.254, win 45,2%) seolah live. Perbaikan: filter `where("mode","==","live")` (tanpa orderBy agar tanpa composite index) di `portfolio/summary.ts` & `trades/history.ts` + tes penjaga. Trade live lama tanpa field `mode` tidak ikut tampil.
- Statistik paper (42 trade): profit factor 0,68, ekspektasi Rp-30/trade (belum termasuk biaya; dengan ~0,6% round-trip ~Rp60 jadi ~Rp-90), rata-rata untung Rp140 vs rugi Rp171 -> break-even butuh win rate ~64% setelah biaya, aktual 45%. Sampel kecil, tapi searah dengan estimasi -0,93%/trade. Canary hanya membuktikan EKSEKUSI, bukan profit; jangan naikkan nominal berdasarkan canary saja.
- Usulan agen: ZEREBRO ke watchlist (11/25) - Claude menyarankan jangan disetujui dulu; per 19.50 watchlist sudah 11 pair dan zerebro_idr diproses (pemilik menyetujui). 12 error/24 jam kemungkinan sisa 403 sebelum perbaikan 21 Okt (belum diverifikasi di Activity Logs). ML 45% < baseline 71%: tandai dibaca, tidak hapus key (ML penasihat).
- Status 20.10: belum ada order live sejak 07.53 (~12 jam); semua sinyal HOLD (MACD Momentum Positive gagal di hampir semua pair); reconcile 20.00 konsisten 0 mismatch; tidak ada warning/danger. Label `[Confidence Info]` bisa kontradiktif (mis. HIGH + "Weak strategy setup") - kosmetik, tidak memengaruhi keputusan.
- Roadmap pasca-canary (ditunda, tidak diubah selama canary): evaluasi strategi/backtest dengan biaya, pengaman spread tepat sebelum order, trailing take-profit (flag trailingStop sudah ada), laboratorium strategi agen (usul aturan -> backtest + paper bayangan -> persetujuan pemilik), ATR sizing hanya bila nominal naik. Tidak diadopsi: Grid/DCA, delta-netral/funding rate (Indodax spot-only), WebSocket/DEX (Vercel serverless).
- Commit: eaba63a, 69de6a1, fa198b7, 282077e, 6928699. 112 test lulus, tsc & build bersih.
- Terbuka: order canary pertama (bukti izin trade, format clientOrderId, fee/slippage riil), konfirmasi BOT_CANARY_MAX_DAILY_LOSS_IDR, cek 12 error di Activity Logs, audit editor paralel di repo, dependensi (npm audit), konsolidasi klien Indodax, Phase 50 setelah canary.

### Session Log 49 - Uji izin trade, pengaman ScoreEngine, durasi siklus (2026-10-23)
- Cek repo 2026-10-24 05.27: tidak ada commit dari luar sesi; HEAD = fc2998d, working tree bersih. Pemilik menegaskan tidak ada sesi Claude lain selama soak/canary; sumber edit belum-commit Priority Pairs (Log 48) tetap tidak teridentifikasi, sudah diperiksa & lulus verifikasi.
- Heartbeat 14.40: lastRunAt segar, lastPublicFailures kosong, durasi 16,4 dtk (scan 6,0 / trading 8,1 / kalibrasi 2,1 / persist 0,3), qualified 12, writes 46 (logs 14 + kalibrasi 20 + bot_state 11 + scanner 1). Tren durasi 6,9 -> 10,4 -> 13,0 -> 16,4 dtk (sebagian karena siklus kalibrasi dan watchlist 11 pair). Batas keras cron-job.org 30 dtk. TAHAN penambahan pair bila lastDurationMs > 22 dtk pada siklus tanpa kalibrasi; perluasan >15 pair butuh paralelisasi dulu (taksiran linear ~0,7 dtk/pair trading, belum terukur).
- Activity Logs 14.10-14.45: reconcile konsisten tiap 15 mnt, tanpa error/danger. 14.20.24 SOL_IDR: strategi BUY (RSI Recovery + Stochastic + MACD Momentum Positive semua OK) DITOLAK "Sanity Check 2 - ScoreEngine" (`checkRuleScoreContradiction`, engine.ts): MomentumRule + VolatilityRule -> HOLD conf 0 ("MACD bearish, Positive histogram; Low volatility, Above middle band, Bollinger squeeze"); veto bila SELL atau HOLD dengan conf < 30. BTC/ETH/SOL ditolak tiap siklus (alasan identik wajar: indikator candle 60m). Dua definisi MACD berlawanan (syarat strategi = momentum positif, pengaman = garis MACD > 0) -> di pasar lemah dengan volatilitas rendah hampir semua BUY di-veto. Label `[Confidence Info]` kontradiktif (VERY_HIGH padahal HOLD) - kosmetik.
- Canary ~31 jam tanpa order (14.45). Aturan keputusan: tunggu s.d. 25 Okt ~08.00 (72 jam) tanpa ubah kode; bila belum ada BUY pilih: terus menunggu (canary diperpanjang) atau uji eksekusi. Pengaman ScoreEngine TIDAK dilonggarkan selama canary.
- KOREKSI: order manual di aplikasi Indodax TIDAK menguji izin trade API key (tidak lewat API). Reconcile hanya membandingkan koin pada pair berposisi tercatat; order manual di pair tanpa posisi tidak memicu mismatch.
- Uji Izin Trade (b3c4ba5, fc2998d): `POST /api/settings/indodax-trade-test` (pemilik, 3x/jam, ditolak bila ada posisi terbuka/UNCERTAIN, audit `indodax_trade_test.run`) + tombol di Settings > Akun Indodax. Alur (`services/accounts/tradePermissionTest.ts`, 9 test): limit BUY BTC/IDR Rp10.000 pada ~40% di bawah pasar (dibulatkan ke kelipatan Rp1 juta), batalkan (3 percobaan), verifikasi lewat openOrders; gagal batal = hasil merah + ID order untuk dibatalkan manual. Klien Indodax mendapat `cancelOrder`. Run pertama: PLACE_REJECTED "Please submit Limit order type with btc quantity specified" -> limit BUY Indodax WAJIB jumlah koin (`btc`), bukan `idr`; diperbaiki (coinAmount dibulatkan KE ATAS 8 desimal agar nilai >= Rp10.000). Market BUY jalur bot tidak berubah (tetap `idr`). Hasil run ulang: BELUM dilaporkan.
- Temuan: `live.ts` tidak mengirim `clientOrderId` ke Indodax (hanya pair, type, order_type=market, idr) -> item checklist canary "verifikasi format clientOrderId" tidak relevan.
- Analisis fitur "bot 2026" (Grid/DCA/trailing, ML filter, delta-netral, ATR sizing, spread/rugi harian, CEX+DEX): dipetakan di Log 48 (roadmap pasca-canary); belum ada perubahan strategi.
- Commit: b3c4ba5, fc2998d. 121 test lulus, tsc & build bersih.
- Terbuka: hasil run ulang Uji Izin Trade, order canary pertama (izin trade, fee/slippage riil), konfirmasi BOT_CANARY_MAX_DAILY_LOSS_IDR=3000, pantau durasi siklus (>22 dtk), keputusan 25 Okt 08.00, evaluasi strategi/backtest pasca-canary, dependensi (npm audit), konsolidasi klien Indodax, Phase 50.

### Session Log 50 - Minimum order Indodax, guard BUY, nominal canary Rp15.000 (2026-10-24)
- Temuan: BUY ADA_IDR Rp10.000 (00.00.49, harga Rp3.920, 2,54566326 koin, fee dipotong -> nilai posisi ~Rp9.979) tidak bisa dijual: Indodax menerapkan minimum order Rp10.000 juga pada SELL ("Minimum order 2.59268861 ADA"). SELL baru lolos bila harga >= ~Rp3.928; take profit 2% ada di ~Rp3.998. Stop-loss tidak mungkin tereksekusi pada nominal Rp10.000. Menjual manual di aplikasi Indodax diblokir batas yang sama.
- Dampak: SELL ADA diulang tiap siklus -> ~18 FAILED di metrik canary (error rate 85,7%) -> status CRITICAL (memblokir BUY baru). Penyebab dibuktikan dari kode: semua gerbang `buy()` melempar sebelum blok pencatatan FAILED, jadi FAILED berasal dari jalur `sell()`. Koreksi: dugaan awal "penolakan gerbang BUY dihitung FAILED" SALAH.
- Perbaikan (4261927, 89cd32c, 2767eb3): `services/trading/minOrder.ts` (MIN_ORDER_IDR 10.000, fee beli 0,5%, margin 1,05, `BelowMinimumOrderError`, `checkSellableAtStop`); guard BUY live di engine memblokir bila nilai posisi di level SL < Rp10.500 (SL = max(slider, SL ATR 0,5-8%)), log `[MIN ORDER]`; SELL di bawah minimum tidak dikirim/tidak ambil lock/tidak dicatat FAILED/tidak memicu alert, log `[MIN ORDER] SELL ... ditunda` dibatasi 1x/jam per instance; error "Minimum order" dari bursa diklasifikasikan sama. Tes: `tests/minOrder.test.ts` + 3 skenario bursa-palsu di `tests/liveFlow.test.ts`. Label `[Confidence Info]` diperjelas (bukan dasar keputusan). 131 test lulus, tsc & build bersih.
- Konfigurasi canary baru: slider Trade Amount Rp10.000-15.000 (sebelumnya terkunci di kode DAN oleh BOT_MAX_TRADE_AMOUNT default 10000); env Vercel via konektor: BOT_MAX_EXPOSURE=30 (diset pemilik), BOT_MAX_TRADE_AMOUNT=15000 (diset sesi ini), BOT_CANARY_MAX_TRADE_AMOUNT=15000 (diset pemilik; nilai sensitive tidak terbaca, terkonfirmasi lewat panel kesiapan "Rp15.000 vs Rp15.000"), redeploy. Trade Amount Rp15.000, Max Open Position 1, metrik canary direset pemilik. Panel kesiapan hijau; sisa peringatan "1 posisi terbuka" = ADA (wajar).
- Pembelajaran: Rp10.000 terlalu kecil untuk canary yang bermakna (tidak bisa stop-loss). Nominal minimum aman ~Rp10.700 pada SL 1% dan ~Rp11.500 pada SL 8%; Rp15.000 dipilih untuk margin. Jangan naikkan nominal hanya karena canary lancar: canary membuktikan eksekusi, bukan profit (paper 42 trade, PF 0,68, win rate 45% vs ~64% dibutuhkan).
- Hindari: menghubungkan PnL ke Canary Monitor sebelum `maxLoss` (default 0 di `canaryMetrics.ts`, tidak terisi dari BOT_CANARY_MAX_DAILY_LOSS_IDR) diisi - bila tidak, SELL rugi pertama langsung membuat status CRITICAL. Win rate/PnL canary = 0 hanya masalah tampilan.
- Usulan agen: tambah BIRB/BR ke watchlist (12/25) disarankan DITOLAK selama canary; "39 error/24 jam" diduga sebagian besar SELL ADA (perlu turun setelah deploy); ML 45% vs baseline 72% -> tandai dibaca.
- Status 24 Okt 21.00: ADA belum terjual (menunggu harga >= ~Rp3.928), bot tidak membuka posisi baru (Max Open Position 1), belum ada BUY Rp15.000. Belum dilaporkan: Activity Logs/Canary Monitor pasca-reset, nilai Stop Loss di Settings, saldo total Portfolio.
- Terbuka: ADA tertutup lalu BUY Rp15.000 pertama; pastikan tidak ada FAILED baru dan log `[MIN ORDER]` <= 1x/jam; keputusan lanjut/perpanjang canary; isi `maxLoss` canary dari env lalu hubungkan PnL; ScoreEngine veto (definisi MACD bertentangan) dan evaluasi strategi dengan biaya pasca-canary; konfirmasi BOT_CANARY_MAX_DAILY_LOSS_IDR=3000; pantau durasi siklus (>22 dtk); npm audit, konsolidasi klien Indodax, Phase 50.

### Session Log 51 - Siklus penuh pertama Rp15.000, pelepasan ADA, watchlist 13 pair (2026-10-25)
- Pelepasan posisi di bawah minimum order (388ffe5): `POST /api/positions/release` (pemilik, `confirm:true`, audit, tanpa order) + tombol "Lepas dari bot (tanpa jual)" di panel Cek Posisi; syarat: koin ada di bursa (>=98% catatan) dan nilai < Rp10.000 pada harga pasar. Koin yang dilepas dicatat di Firestore `bot_control/unmanaged_holdings` dan DIKURANGKAN dari saldo bursa pada rekonsiliasi (`cron/reconcile.ts`) dan cek posisi, agar BUY pair yang sama tidak memicu emergency stop. 135 test lulus. Pemilik menekan tombol 05.05: ADA_IDR (2,54566326) dilepas; sisa tetap di dompet. Catatan "di luar kelolaan" TIDAK berkurang otomatis -- bila sisa dijual manual, bersihkan catatan itu (kalau tidak, saldo dianggap kurang dari catatan). Fitur jual sisa koin dibatasi pada catatan "di luar kelolaan" (opt-in per aset); cakupan seluruh saldo pair = tujuan jangka panjang.
- Siklus pertama (nominal Rp15.000): BUY BR_IDR 25 Okt 06.00.43 @8.392, 1,78351006 koin (fee riil ~0,22%); SELL BR_IDR 18.10.28 @8.077, jumlah sama persis. Harga -3,75% -> hampir pasti Stop Loss (log sebelum 18.30 sudah tidak ada di portal, tidak terkonfirmasi). PnL bersih perkiraan ~ -Rp600-630 (-4,1%). Tidak ada FAILED; BUY BNB_IDR 18.20.36 @13.434.457, 0,00111415 (~Rp14.968) 10 menit setelah SL. Canary Monitor 19.06: 3 order, error 0%, latensi rata-rata 4.455 ms, status WARNING (sampel kecil), Win Rate/PnL = 0 (tidak tersambung; kerugian riil tidak tercermin).
- Temuan: `BOT_CANARY_MAX_DAILY_LOSS_IDR` tidak dipakai kode mana pun (hanya dibaca ke config); batas rugi harian yang aktif = `dailyLossGuard` berbasis persen (5% modal awal, ~Rp3.250). Ekuitas live untuk batas exposure per trade = saldo IDR bebas saja: dengan 1 posisi terbuka (bebas Rp49.850) 30% = Rp14.955 < Rp15.000 -> panel kesiapan ❌ (hijau lagi setelah posisi tutup; lantai kasar modal ~Rp50.000). Gerbang `buy()` melempar sebelum pencatatan FAILED (koreksi dugaan awal di Log 50).
- Watchlist 13 pair (disetujui pemilik via usulan agen: BR/IDR dan kemungkinan BIRB; sebelumnya 11). Heartbeat 19.15: durasi 15.975 ms (scan 7.144, trading 7.831, kalibrasi 731, persist 267), qualified 8, tanpa kegagalan publik; tanpa kalibrasi ~ +0,5 dtk/pair (13 pair ~15,3 dtk vs 11 pair ~14,3 dtk); ruang sampai 22 dtk ~10 pair [Menebak]. Tulis Firestore ~34/siklus (~4.900/hari).
- Keputusan: usulan agen "Naikkan Max Open Positions ke 2" DITOLAK pemilik (efektif butuh 3 perubahan: Settings, BOT_CANARY_MAX_OPEN_ORDERS, BOT_MAX_EXPOSURE >= 43; satu siklus rugi belum cukup bukti). Max Open Position tetap 1. Usulan "39 error/24 jam" diduga SELL ADA berulang (sebelum perbaikan).
- Pembelajaran: log aplikasi berumur pendek di portal (> ~jam hilang) -> catat alasan SL/TP dan PnL% di dokumen trade; PnL canary harus tersambung (isi `maxLoss` dari env dulu, default 0 membuat rugi pertama langsung CRITICAL); jangan naikkan nominal/posisi dari satu siklus.
- Terbuka: SELL BNB_IDR (kirim potongan log saat terjadi); beberapa siklus BUY->SELL tanpa FAILED sebelum menaikkan batas; sambungkan PnL ke Canary Monitor; catat alasan/PnL% di trade; ScoreEngine veto (definisi MACD bertentangan) dan evaluasi strategi dengan biaya pasca-canary (paper PF 0,68, win rate 45% vs ~64% dibutuhkan); fitur jual sisa koin "di luar kelolaan"; npm audit, konsolidasi klien Indodax, Phase 50.

### Log 51 - tambahan 2026-10-26 (SELL BNB, struktur R:R)
- SELL BNB_IDR 26 Okt ~10.00 WIB @13.317.776 vs BUY @13.434.457 (-0,87%, stop-loss ATR sempit; jumlah koin 0,00111415). PnL bersih perkiraan ~ -Rp190-220 (-1,3% s.d. -1,5%; fee jual riil belum terkonfirmasi, kemungkinan ~0,2-0,4%). Siklus penuh ke-2 juga berakhir stop-loss (BR -3,75%, BNB -0,87%); belum ada take-profit live.
- Canary Monitor 26 Okt 12.02: 4 order, 0 gagal, error 0%, latensi rata-rata 4.128 ms, status WARNING (sampel kecil), kesiapan semua hijau, 0 posisi terbuka, rekonsiliasi konsisten, saldo IDR Rp64.628. Jalur TP live BELUM teruji.
- Temuan struktural [Kemungkinan Besar; flag `fixedTakeProfit` belum diverifikasi aktif]: TP dibatasi 2% sementara SL ATR 0,5-8% -> rasio untung-rugi terbalik pada pair volatil. Setelah fee ~0,44%: impas win rate ~46% (SL 0,87%) vs ~73% (SL 3,75%). Masuk agenda evaluasi strategi pasca-canary (batasi SL maksimum menurut nominal, TP proporsional ATR, atau saring pair menurut R:R sebelum masuk). Tidak diubah selama canary.
- Keputusan: lanjutkan canary tanpa menaikkan nominal/posisi; kriteria selesai yang disarankan: >=1 take-profit live dan ~5 siklus penuh tanpa FAILED. Agenda pasca-canary juga mencakup update Node.js (engines 24.x via Preview dulu; project Vercel sudah 24.x, package.json engines masih 22.x) dan fitur fase berikutnya.

### Session Log 52 - Tahap 1 batas posisi (2026-10-27)
- Keputusan pemilik 27 Okt ~04.09 WIB: mulai Tahap 1 jalur Max Open Position bertahap (target jangka menengah 10; Tahap 0 = 1 posisi, Tahap 1 = 2 posisi, Tahap 2 = 3-4, Tahap 3 = 5-6, Tahap 4 = 10; naik tahap berdasarkan bukti dan modal, bukan sekaligus). Modal perkiraan per tahap (batas exposure total 50%, nominal Rp15.000): 2 posisi ~Rp60.000+, 3 ~Rp90.000, 4 ~Rp120.000, 10 ~Rp300.000 [perkiraan; cara hitung batas total saat ada posisi terbuka belum diverifikasi].
- Syarat Tahap 1 yang disarankan Claude: >=1 take-profit live, ~5 siklus penuh tanpa FAILED, PnL tersambung ke Canary Monitor. Menurut data yang diketahui (26 Okt 12.02) baru 2 siklus penuh, keduanya stop-loss (BR -3,75%, BNB -0,87%): syarat belum terpenuhi saat keputusan; Claude menyatakan ketidaksetujuan dan pemilik tetap melanjutkan (keputusan pemilik, sebagian karena usulan agen "Max Open Positions ke 2").
- Verifikasi via konektor Vercel 27 Okt 04.1x WIB (hanya yang terbaca): env `BOT_CANARY_MAX_OPEN_ORDERS` TIDAK ada (default 1 berlaku); `BOT_MAX_EXPOSURE`=30 tidak berubah sejak 24 Okt (butuh >=31, disarankan 35); tidak ada redeploy setelah perubahan env (deploy terakhir commit aba57cf, 26 Okt). Nilai Settings Max Open Position tidak terbaca dari sini. Akibatnya Tahap 1 BELUM efektif: BUY kedua tetap ditolak (batas exposure per trade 30% x saldo bebas ~Rp49.600 = ~Rp14.900 < Rp15.000, lalu gerbang canary maxOpenOrders=1).
- Tiga perubahan yang diperlukan agar Tahap 1 efektif: Settings Max Open Position=2; Vercel `BOT_CANARY_MAX_OPEN_ORDERS`=2; Vercel `BOT_MAX_EXPOSURE`=35; lalu Redeploy. Batas pengaman tetap: nominal Rp15.000, exposure total 50%, rugi harian 5% (~Rp3.250), veto ScoreEngine. Kriteria mundur ke 1 posisi: dua stop-loss berturut-turut atau rugi bersih harian > ~Rp1.500.
- Koreksi Claude: sebelumnya menyebut BOT_MAX_EXPOSURE perlu >=43 untuk 2 posisi; yang benar >=31 (saat BUY kedua hanya satu posisi terbuka).
- Terbuka: perubahan env + redeploy + konfirmasi Settings; BUY kedua pertama (Canary Monitor + log); take-profit live pertama; PnL canary tersambung; evaluasi strategi berbiaya (R:R terbalik pada pair volatil); update Node.js via Preview; fitur jual sisa koin "di luar kelolaan".

### Session Log 53 - Insiden AVAX 27 Okt, migrasi riwayat ke API v2, timeout body (2026-10-28)
- Insiden terjelaskan (riwayat v2, 28 Okt 05.00): BUY ZEREBRO 27 Okt 02.00.47 (tercatat) dan BUY AVAX 02.00.51 (Rp14.968 @161.941, 0,09243489; TIDAK tercatat) terjadi satu siklus, selisih 4 detik. BUY AVAX tereksekusi tetapi respons tidak selesai terbaca -> kunci UNCERTAIN (avax_idr BUY), CRITICAL (latensi rata-rata 74.645 ms ~ satu request ~10 menit), selisih saldo ~Rp15k. Pemilik menjual AVAX manual 21.26.54 (Rp14.702, rugi ~Rp266). Siklus lain sehat: BR (SL), BNB (SL), SOL (BUY 26 Okt 19.00 -> SELL 27 Okt 01.50), ZEREBRO TP (SELL 10.20 @551 vs BUY @538, +2,4%). ADA dibereskan manual pemilik (BUY Rp9.978 21.30; SELL Rp19.489 28 Okt 04.59). Saldo IDR Rp73.695.
- Koreksi Claude: menilai AVAX 0,0924 sebagai sisa kecil dari jumlah koin; padahal nilainya ~Rp14.800 dan modalnya (Wallet Indodax) Rp14.969 = nominal canary. Penandaan AVAX "di luar kelolaan" sempat menutupi posisi bot yang hilang. DOGE 100,919 terbukti milik pemilik (CSV 2021: 99,374 + 1,545), seluruhnya saldo BEKU di Indodax (kemungkinan order jual lama; belum dikonfirmasi).
- Bug ditemukan (e6a2aa2): `fetchWithTimeout` membatalkan timer saat header tiba, sebelum `response.json()`; body menggantung tanpa batas waktu. Kini body dibaca penuh di dalam jendela timeout (tes baru). Penyebab pasti insiden belum terbukti (log Vercel hilang) [Kemungkinan Besar].
- Riwayat: `tradeHistory`/`orderHistory` legacy DEPRECATED (dihentikan 7 Apr 2026); diganti `GET /api/v2/myTrades` dan `/api/v2/order/histories` (X-APIKEY + Sign HMAC-SHA256 atas query string, timestamp+recvWindow). API v2 WAJIB kunci TAPIv2 khusus (kunci lama 401). Kunci v2 opsional per akun di Settings > API Indodax (terenkripsi, izin Reading saja disarankan); v1 tetap untuk trading/saldo. `uncertainOrderReconciler` kini bisa memverifikasi lewat v2. Dokumen resmi dibaca via git clone (WebFetch diblokir allowlist).
- Fitur: panel dompet menampilkan trade terbaru lintas pair; tombol "Tandai di luar kelolaan" dan "Batalkan penandaan" (penandaan basi bersaldo 0 tetap tampil agar bisa dibatalkan; basi bisa memicu emergency stop saat bot membeli aset yang sama).
- RISIKO STRATEGIS: endpoint legacy (method=...) hanya "masa transisi terbatas"; bila dihentikan, getInfo/trade/cancelOrder bot ikut mati. Migrasi penuh ke v2 (kunci TAPIv2 trading) harus dijadwalkan SEBELUM tanggal pemberhentian diumumkan, bukan sekadar item pasca-canary.
- Status 28 Okt 05.05: canary direset, 0 order, UNCERTAIN bersih, semua gerbang hijau; Settings 2 / canary 2 (rekomendasi Claude: 1 posisi dulu, keputusan pemilik: lanjut). Kriteria keluar canary: >=5 order sehat (minimumSampleSize 5), error <=5%, latensi rata-rata <=5.000 ms.
- Terbuka: batalkan penandaan basi ADA/AVAX; pantau latensi siklus pertama (normal 1-3 dtk); migrasi trading ke v2; evaluasi strategi berbiaya; update Node.js via Preview; PnL tersambung ke Canary Monitor.

### Session Log 54 - Lot ganda BIRB/FARTCOIN, kuota Firestore habis, cron mati, watchlist seimbang (2026-10-28 s.d. 2026-11-05)
- BIRB 28 Okt ~13.10: dua BUY BIRB berurutan; reconcile mismatch (bot 11,42671755 vs bursa 22,69007345), emergency stop otomatis (MANUAL_RECOVERY). Akar masalah terbukti dari kode: `case "BUY"` tidak punya cek `state.inPosition` per pair, dan `bot_state` baru ditulis setelah order, sehingga BUY serentak membaca state/hitungan lama (balapan). Perbaikan: guard per-pair (`[POSISI ADA]`, 2ca1b8f) dan reservasi slot atomik `bot_control/buy_slots` (`buySlots.ts`, TTL 120 dtk, fail-closed); klaim slot pair yang sama juga ditolak (e390bcf, celah pertama membiarkan BUY pair sama serentak). BIRB tidak bisa dijual sementara (pair "Pemeliharaan"), terjual manual kemudian; sisa debu 0,1126.
- Gerbang canary mengikuti Settings Max Open Position (e77c595, `canaryLimit.ts`); env `BOT_CANARY_MAX_OPEN_ORDERS` hanya cadangan. Ambang latensi canary default 8000 ms (33d974d, env `BOT_CANARY_MAX_AVG_LATENCY_MS`, minimum 1000); baseline normal ~4,1-4,7 dtk/order (koreksi: bukan 1-3 dtk). Daftar order terbaru + latensi di Canary Monitor (38b942f) dan log `[LATENSI LAMBAT]` per fase bila order > 12 dtk (38ebf92). Rata-rata ~50 dtk pada 28 Okt dan 31.864 ms (CRITICAL) tidak terjelaskan; hipotesis kuota Firestore DIBANTAH (Spark saat itu 4,1% tulis / 4,3% baca); tidak muncul lagi setelah reset canary (25 order, 0 gagal, rata-rata 4.154 ms pada 4 Nov).
- FARTCOIN 3 Nov (lot ganda): dua BUY terpisah 10 menit, 19.20.40 (7,01453 @2134) dan 19.30.45 (6,96557 @2149) WIB; bot hanya mencatat lot kedua (selisih 7,01452671, reconcile mismatch, emergency stop otomatis). Bukan balapan serentak. Penyebab [Menebak]: lot pertama terisi tetapi state tidak tersimpan. `updateBotState` menelan error (return false) dan engine mengabaikan hasilnya. Perbaikan (2fec719): `persistWithRetry` (3 percobaan), bila gagal -> emergency stop otomatis + log `[STATE GAGAL TERSIMPAN]` + alert `STATE_PERSIST_FAILED`; SL/TP dihitung dengan cadangan agar tidak melewati penyimpanan state. Penyebab pasti BELUM terbukti (log Vercel Hobby hanya 1 jam). Pemilik menjual kedua lot manual; 5 Nov posisi bersih (IDR Rp126.111, 0 posisi, 0 mismatch).
- Kuota Firestore Spark habis 3 dan 4 Nov: 4 Nov ~18.20 WIB bacaan 49K/50K per hari (tulis hanya 1,4K/20K), seluruh dashboard dan cron gagal `RESOURCE_EXHAUSTED`. Reset harian tengah malam Pasifik = 15.00 WIB (PST sejak 1 Nov) [Kemungkinan Besar]. Koreksi Claude: sempat mengaitkan kuota habis dengan lot ganda FARTCOIN; kuota tulis masih ada saat itu, jadi dugaan itu melemah.
- Pemakai baca terbesar [Kemungkinan Besar]: `/api/portfolio/summary` (mode live membaca sampai 300 dokumen trade) dipanggil tiap 15 dtk per tab; Vercel 12 jam menunjukkan ~2.400 panggilan masing-masing health/portfolio/config (~1 per 18 dtk) = ada tab lama yang belum dimuat ulang. Perkiraan siklus scan ~75 baca/siklus (belum terukur; interval 60 dtk bisa 100K+/hari) [Menebak].
- Penghematan (f0faf91, 04d4930): cache ringkasan portfolio 60 dtk; polling dashboard 60-120 dtk; cache TTL 15 dtk untuk `bot_control`, `risk_state`, settings (jalur tulis PnL membaca `fresh`, kegagalan baca tidak di-cache); saat emergency stop hanya pair berposisi terbuka diproses (`pairsForStopState`); interval minimum scan default 120 dtk (env `CRON_SCAN_MIN_INTERVAL_SECONDS` tetap berlaku); cache `/api/health` 30 dtk; penghitung baca per siklus (`readCounter.ts`, field `reads` di respons `/api/cron/scan`, `lastReadCounts` di heartbeat).
- Cron: scan cron-job.org tidak menembak ~24 jam (reconcile: "Cron Scan Tidak Responsif ... DEAD"); kemungkinan dinonaktifkan otomatis setelah kegagalan beruntun saat kuota habis (13.40 gagal 27 dtk). Pemilik mengaktifkan ulang; scan 5 Nov 18.20 WIB (interval 20 mnt) sukses: 17/435 qualified, 17 pair diproses 7,8 dtk. Kejanggalan TERBUKA: 17 pair diproses padahal pemilik melaporkan emergency stop menyala; kemungkinan flag sebenarnya OFF saat itu atau filter `pairsForStopState` bermasalah (belum bisa diverifikasi dari log Vercel; log bot ada di Firestore). 8 kandidat scanner ikut diproses -> `scannerExecution` kemungkinan menyala.
- Watchlist: tombol "Recek watchlist" di Settings (3463b49, 9b6cc2d): reset ke 10 pair rekomendasi seimbang (3 rendah, 4 sedang, 3 tinggi) dari `scannerResults/latest.qualifiedPool` (40 kandidat; tingkat = tersil volatilitas relatif `priceRangePercent`, bukan label risiko resmi), pemilik saja, ter-audit; menolak bila pool < 10. `watchlistPick.ts`. Belum dipakai di produksi.
- Dompet: error 1109 (aset tanpa pair IDR) dilewati tanpa alarm (ba56381). Koreksi: sebelumnya disebut menggagalkan seluruh riwayat; hanya baris aset itu.
- Usulan agen: ML internal 34% vs baseline 73% -> tandai dibaca; usulan Max Open Positions 2/3 ditolak pemilik. Gemini API 404 (`GEMINI_MODEL`/kunci) BELUM dibereskan; baris "Trading Engine Error" avax/bnb/fartcoin (gagal 4,2-5,7 dtk) belum dianalisis.
- Status 5 Nov 19.45 WIB: kesiapan canary HEALTHY (emergency stop mati, 0 posisi, rekonsiliasi 14 mnt lalu konsisten, exposure 11,9%, Settings 3 -> peringatan disarankan 1 sampai canary lolos). Dua lot ganda (BIRB, FARTCOIN) berarti canary BELUM bisa dinyatakan lulus. 172 test lulus, tsc & build bersih. Commit: 2ca1b8f, e77c595, 33d974d, 38b942f, 38ebf92, e390bcf, 2fec719, f0faf91, 3463b49, 9b6cc2d, 04d4930, ba56381.
- Terbuka: verifikasi filter emergency stop (nyalakan lalu cek `pairsProcessed` hanya posisi terbuka) dan status `scannerExecution`; angka `reads` per siklus + grafik Reads Firebase 1-2 jam; pastikan kedua job cron-job.org tetap Enabled; pakai tombol Recek watchlist dan periksa 10 pair; bukti penyebab lot ganda (log `Trading Engine Error`/`[BOT STATE UPDATE ERROR]` bila terulang); Gemini 404; Max Open Position 3 (peringatan kesiapan); pertimbangan Blaze + budget alert; migrasi trading ke API v2 sebelum endpoint legacy dihentikan; evaluasi strategi berbiaya (R:R terbalik); Node.js 24; PnL ke Canary Monitor; jual sisa koin "di luar kelolaan"; npm audit; Phase 50.

### Session Log 55 -- Peran agen CFO dan CTO (7 Nov 2026)
- `analysis.ts`: bagian **CFO** (eksposur, PnL kumulatif canary vs batas rugi, SL overshoot >1 poin dari SL) dan **CTO** (umur heartbeat scan, durasi scan, proyeksi baca Firestore dari `lastReadCounts` x 144 siklus, latensi order canary).
- Maks 1 usulan per peran per hari, hanya `kind: "note"` (tidak mengubah config). CFO: `loss_limit_near` (>=70% batas) atau `sl_overshoot`. CTO: `cron_dead` (>25 menit tanpa scan) atau `reads_high` (>=60% kuota).
- `opsAgent.ts` menambah 2 read (canary_metrics/live, system_status/cronHeartbeat) per run harian; tidak menambah read per siklus scan.
- Catatan: ambang DEAD di `cronHeartbeat.ts` (10x interval 120 dtk = 20 menit, ALIVE <=6 menit) membuat status "STALE" pada cron 10 menit; CTO memakai ambang sendiri (2,5x interval cron).
- Tes: `tests/cfoCto.test.ts`. 188 pass, tsc bersih, build OK.

### Session Log 56 -- Fase belajar: konteks trade (7 Nov 2026)
- Keputusan pemilik: fokus profit; target akhir November max 10 open position (bertahap, berbasis data). SL/TP/Max Position TIDAK diubah selama pengumpulan data.
- `tradeContext.ts` (baru): `buildEntryContext` (ATR%, RSI, SL%, TP%, waktu entry) disimpan di `bot_state.entryContext` saat BUY; `buildExitContext` (alasan STOP_LOSS/TAKE_PROFIT/SIGNAL, PnL% kotor, lama ditahan, kondisi entry) disimpan di field `ctx` dokumen trade SELL. Dibersihkan (`null`) saat exit. Tidak mengubah perilaku trading; tidak menambah read.
- Berlaku untuk BUY setelah deploy ini; trade lama tidak punya `ctx`. Tes: `tests/tradeContext.test.ts` (193 pass).
- Rencana: setelah ~20 SELL ber-`ctx`, analisis pola SL (tier, ATR%, RSI saat entry) lalu pilih pengungkit (filter SL% maks, kualitas entry, trailing).
- Panel Kesiapan Canary: baris "exposure total" kini memakai `checkPortfolioExposure` + `getOpenExposureIdr` (sama dengan engine); sebelumnya hanya order/kas sehingga menyesatkan (18,8% vs ~48%). Gerbang BUY asli tidak berubah. 194 pass.

### Session Log 57 -- Sumber baca Firestore (7 Nov 2026)
- 10.37 WIB: Reads 23K (46%) sejak reset 15.00 WIB kemarin (~1,17K/jam, proyeksi ~28K/hari). Scan hanya ~32 baca/siklus (~4,6K/hari), jadi ~80% berasal dari tempat lain. Dugaan utama: tab dashboard terbuka -> `/api/logs/recent?limit=10` tiap 60 dtk = 10 log + 20 trade = 30 baca/panggilan (~1,8K/jam).
- `logs/recent.ts`: cache 100 dtk per instance (setengah panggilan kena cache). Dugaan, belum terukur; verifikasi lewat Firebase Usage.

### Session Log 58 -- Perbaikan Gemini 404 (8 Nov 2026)
- Penyebab (Kemungkinan Besar): `GEMINI_MODEL` tidak diset di Vercel, kode memakai bawaan `gemini-2.5-flash`; dokumentasi Google: model 2.5 hanya untuk pengguna lama, kunci dibuat Agu 2026 -> 404.
- Perbaikan: env production `GEMINI_MODEL=gemini-3.5-flash-lite` (stabil, tanpa jadwal shutdown). `gemini.ts`: pesan error memuat teks error Google + nama model; konten menggabungkan bagian teks non-thought.
- Belum terverifikasi: panggilan nyata ke API (tanpa akses jaringan dari sandbox). Verifikasi: log scan tidak lagi memuat "Gemini API Error". Bila masih gagal, pesan error baru menunjukkan sebabnya.

### Session Log 59 -- Perbaikan drawdown canary & CFO (8 Nov 2026)
- BUG (saya, commit 1f0c644): setelah PnL disambungkan, kurva PnL canary berawal dari 0, jadi drawdown = (puncak - sekarang) / puncak membengkak. SELL +Rp326 lalu rugi total -Rp571 -> drawdown 275% (> 3%) -> status CRITICAL -> BUY live DIBLOKIR walau rugi baru 19% dari batas Rp3.000. Terdeteksi dari laporan agen 8 Nov (CFO: "Status canary: CRITICAL").
- Perbaikan: `capitalBase` (env `BOT_CANARY_CAPITAL_IDR`, default Rp100.000 = maxLoss/maxDrawdown); penyebut drawdown = max(puncak, capitalBase). Tes pembuktian: tes lama tanpa acuan -> CRITICAL, dengan acuan -> tidak.
- CFO: SL overshoot kini dibandingkan batas engine 8% (bukan settings.stopLossPercent=2%, yang salah acuan dan menandai 3 trade).
- Gemini: laporan agen menulis "Ditulis oleh gemini" -> GEMINI_MODEL=gemini-3.5-flash-lite bekerja.
- Temuan laporan: 67 trade/30 hari menang 46%, rata-rata -0,58%/trade setelah biaya (ekspektasi negatif); ML 15% vs baseline 71% (shadow). ERN disetujui (13/25) tapi watchlist tampil 12 -- perlu diverifikasi.
- 197 tes lulus.
- KOREKSI (9a75091 tidak efektif): `capitalBase` belum ada di DEFAULT_CANARY_METRICS_CONFIG (replace gagal diam-diam; tes memberi nilai manual). Diperbaiki + tes konfigurasi bawaan tanpa argumen. 198 pass.

### Session Log 60 -- Eksperimen rasio TP:SL (8 Nov 2026, 15.11 WIB)
- Settings sebelum: SL 2%, TP 2% (rasio 1:1; mode ATR: TP = SL_ATR x TP/SL). Win rate terukur 46% (67 trade/30 hari), rata-rata -0,58%/trade setelah fee ~0,63%; win rate impas pada 1:1 = 54-66%.
- Perubahan pemilik: **TP 4%** (SL tetap 2%) -> rasio 2:1. Berlaku untuk BUY baru; posisi DRX dan XAUT tetap pada level lama.
- Pengujian: ~20 SELL setelah perubahan; jangan ubah Max Open Position / cron; bandingkan memakai `ctx` (exitReason, pnlPercent, entry_*). Status flag `fixedTakeProfit` belum dikonfirmasi pemilik (harus MATI agar rasio efektif 2:1).
- Reads hari penuh ~20K (40%); cron 5 menit ditahan (hitungan ulang: +144 x 54 = +7,8K -> ~56%).
- 15.13 WIB: pemilik MEMATIKAN flag `fixedTakeProfit` (status sebelumnya tidak dikonfirmasi; kemungkinan menyala). Awal resmi eksperimen: TP 4% / SL 2% / flag mati. BUY sebelum 15.13 (DRX, XAUT) memakai level lama dan dikeluarkan dari evaluasi.
- 15.20 WIB: dropdown pair Overview kini = watchlist (Trading Pair Universe) + posisi terbuka (`selectDisplayPairs`), bukan semua dokumen bot_state. 201 pass.
- 9 Nov: notifikasi SELL kini menampilkan alasan exit (SL/TP/sinyal), lama ditahan, dan SL/TP saat entry dari `ctx` (hanya trade yang punya ctx). Trigger: SELL BTC/IDR -1,02% (kotor) tanpa alasan di notifikasi. 202 pass.

### Session Log 61 -- Lantai SL dari Settings, eksperimen v2 (9 Nov 2026)
- Temuan: SELL BTC/IDR 9 Nov 04.50 (BUY 8 Nov 22.20): SL 0,5% / TP 1% saat entry (ATR BTC rendah -> SL dipaksa ke batas minimum 0,5%, TP = 2 x 0,5%). Fee ~0,63% -> untung bersih +0,37% vs rugi -1,13%: win rate impas 75%. Rugi aktual -1,02% (~-1,65% bersih, ~-Rp248). Penyebab selisih 0,52 poin di atas SL (jeda siklus vs selip market order) belum terbukti; minta baris log "Stop Loss (ATR) tercapai ... @ harga" ~04.50.
- Perubahan (disetujui pemilik, "ya"): `calculateAtrStopLevels` memakai Stop Loss Settings (2%) sebagai LANTAI: SL = min(8, max(lantai, 1,5 x ATR%)); lantai dibatasi 0,5-8%. Pair tenang: SL 2% / TP 4% (rasio 2:1, win rate impas ~44%). Posisi yang sudah terbuka tetap memakai level tersimpan.
- Eksperimen v2 dimulai pada deploy commit ini (cek Vercel). v1 (15.13 WIB 8 Nov sampai deploy ini) dipisah: SELL #1 = BTC (SL 0,5/TP 1, -1,65% bersih).
- Tes `tests/slFloor.test.ts`; 209 pass; build OK.
- 9 Nov 11.05: Activity hanya 30 menit sehingga log pemicu SL BTC 04.50 tidak terlihat. Notifikasi SELL kini juga memuat "harga saat pemicu x%" (dari ctx.pnlPercent, harga terbaca sebelum order) agar selip order vs jeda siklus terbaca tanpa log. 209 pass.

### Session Log 62 -- Pengamat exit SL/TP `/api/cron/exit`, eksperimen v3 (10 Nov 2026)
- Motivasi: SL/TP hanya dicek tiap 10 menit (cron scan) -> selip di atas SL (UAI -9,35% vs SL 8%; BTC -1,02% vs SL 0,5%). Penyebab belum terbukti (jeda siklus vs selip market order vs harga candle basi).
- Usulan pemilik disesuaikan: bukan scan watchlist kedua (mahal), tapi pengamat KHUSUS posisi terbuka: tanpa scan/indikator/BUY. Harga = ticker publik terkini; level SL/TP dari bot_state.
- Kode: `TradingEngine.executeRiskExit` (diekstrak dari run(), perilaku identik) + `runExitCheck`; `services/scheduler/exitCycle.ts`; `pages/api/cron/exit.ts` (auth CRON_SECRET, throttle 60 dtk, heartbeat `system_status/exitHeartbeat`, mengembalikan `reads`). `cronLock`: doc `cronExit` saling-eksklusi dengan `cronScan` (skip bila yang lain jalan).
- Cron-job.org: "AURA exit", tiap 2 menit pada menit ganjil, header Authorization sama dengan scan. Eksperimen v3 = mulai dari deploy ini (SELL setelahnya dipisah dari v1/v2).
- Perkiraan biaya reads: ~5/panggilan x 720/hari = ~3,6K (tidak terukur; cek field `reads` di respons). 213 pass.

### Session Log 63 -- Canary CRITICAL, bedah 5 SELL, batas lebar SL (eksperimen v4), 11 Nov 2026
- 11 Nov 04.45: Canary CRITICAL (rugi kumulatif -Rp4.042 > Rp3.000; drawdown 4,4% > 3%; win rate 28,6%, 57 order). BUY diblokir, SELL tetap jalan. Panel Kesiapan menulis "Siap" padahal BUY terblokir -> diperbaiki (cek `canaryStatus`; CRITICAL = gagal).
- Bedah 5 SELL terakhir (semua Stop Loss, 0 Take Profit): ERN -7,50% (SL 7,18/TP 14,36), ICNT -6,45% (SL 6,07/TP 12,14), ENA -2,14%, XRP -2,07%, ENA -1,86%. Dua SL lebar ~60% dari rugi kotor (~Rp2.087 dari ~Rp3.000), fee ~Rp470. Selip pemicu vs SL hanya 0,05-0,42 poin; harga isi ICNT lebih baik dari pemicu -> bukan selip/jeda penyebab utama.
- Eksperimen "SL 2%/TP 4%" ternyata campuran: Settings 2% hanya LANTAI; pair volatil memakai SL = 1,5 x ATR% (maks 8%) dan TP 2 x SL (12-14%, tak terjangkau 6-9 jam). Order tetap Rp15.000 -> rugi di SL 7% ~Rp1.050 vs ~Rp300 pada 2%.
- Keputusan pemilik (11 Nov, "A"): batasi BUY pada pair yang SL aktualnya <= batas. Batas default 3% (usulan saya; pemilik tidak menyebut angka) via env `BOT_MAX_ENTRY_SL_PERCENT` (0 = nonaktif). `services/trading/slWidthCap.ts`; guard live di engine BUY. Eksperimen v4 dimulai pada deploy ini; BUY tetap terblokir selama Canary CRITICAL (reset metrik/batas rugi = keputusan terpisah pemilik).
- Vercel Hobby: batas 100 deploy/24 jam (`api-deployments-free-per-day`) menolak commit 4242fbf dan c037470 (10 Nov ~11.20 WIB). Deploy ditunda sampai batas pulih; kumpulkan perubahan dalam satu commit. 217 pass.
- 11 Nov 18.37: pemilik memutuskan reset canary (eksperimen v4). Syarat: anggaran rugi kumulatif diturunkan ke Rp1.500 (`BOT_CANARY_MAX_DAILY_LOSS_IDR`, nilai sebelumnya tidak terbaca karena env bertipe sensitive), Max Open Position 1 (dilakukan pemilik di Settings sebelum reset). Syarat berhenti: evaluasi pada 10 SELL; berhenti bila win rate < 40% atau rata-rata bersih < -0,5%/trade. Reset tidak mengubah SL maupun pengamat exit (SELL tidak pernah diblokir CRITICAL).
- 12 Nov: CFO tidak lagi menandai SL overshoot untuk SELL sebelum pengamat exit aktif (10 Nov 2026 08.37 WIB; `EXIT_WATCHER_START_MS`, override lewat `OpsInput.cfoOvershootSinceMs`). Trigger: catatan CFO berulang tiap hari tentang UAI -9,35% (trade lama). Teks usulan diperbarui (penyebab dugaan bukan lagi jeda 10 menit). Opsi yang dipilih: cutoff tanggal (opsi 1), bukan filter SL per trade. 218 pass.
- 12 Nov 13.00: SELL pertama v4 yang terlihat: ETH/IDR -0,79% kotor, alasan "sinyal jual" (bukan SL/TP), ditahan 7 jam, SL 2%/TP 4% saat entry; perkiraan rugi bersih setelah fee ~Rp210.

### Session Log 64 -- Tahap 0 skill Trader: pengukuran tanpa mengubah keputusan trading (27 Nov 2026)
- Latar: pemilik menanyakan apakah seluruh "skill Trader" (setup berkualitas, risiko per trade, eksekusi, jurnal, biaya) sudah ada. Pemetaan ke kode: SL ATR/TP 2:1/batas posisi/batas rugi/volume minimum/spread di scanner/candle 1 jam/jurnal ada; sizing RISK_BASED ada tapi mati (default FIXED, dan memakai SL statis); ADX dihitung (featureBuilder) tapi tidak jadi gerbang; tidak ada kalender berita; pengaman spread saat order belum ada. Scale-out tidak mungkin (Rp15.000 -> setengahnya di bawah minimum order Rp10.000).
- Rencana bertahap yang disetujui pemilik: Tahap 0 (ukur) -> 1 (gerbang sideways/spread/volatilitas, uji Backtest+Paper) -> 2 (sizing berbasis risiko) -> 3 (strategi baru, Paper dulu). Live tidak disentuh sampai ada bukti Paper (>= 20 SELL, rata-rata bersih setelah fee > 0).
- Tahap 0 (kode): `EntryContext` dan `bot_state.entryContext` kini mencatat `adx` dan `strategy` (nama strategi pemicu BUY); SELL `ctx` mendapat `entry_adx` dan `entry_strategy`. Laporan agen (bagian Trader) memuat `summarizeExitPaths`: SELL 30 hari dikelompokkan per exitReason (STOP_LOSS/TAKE_PROFIT/SIGNAL) dan per strategi: jumlah, win rate, rata-rata bersih setelah biaya 0,6%, lama ditahan. Spread saat entry sengaja BELUM dicatat (butuh panggilan order book di jalur BUY live; dikerjakan di Tahap 1 bersama gerbangnya).
- Perilaku trading TIDAK berubah. 221 tes lulus. Catatan lingkungan: container baru tidak punya node_modules; `npm ci` dulu agar tsc memakai TypeScript 5.5.3 proyek (npx mengambil versi terbaru dan gagal di baseUrl).

### Session Log 65 -- Tahap 1 (bagian Backtest): gerbang entry opsional (27 Nov 2026)
- `services/backtest/entryGates.ts` (murni, default MATI): (1) SIDEWAYS: blok BUY bila ADX < `minAdx`; (2) MOVE_TOO_SMALL: blok bila TP% < `minMoveCostMultiple` x biaya bolak-balik% ((fee+slippage) x 2); (3) VOL_SPIKE: blok bila range candle terakhir > `maxVolSpikeMultiple` x rata-rata range 20 candle sebelumnya (butuh >= 5 riwayat). ADX tak tersedia tidak diblok.
- Dipasang di `BacktestSimulator` sebelum `executeBuy`; `/api/backtest/run` menerima body `entryGates: {minAdx, minMoveCostMultiple, maxVolSpikeMultiple}` dan mengembalikan `gateBlocks` (jumlah BUY terblokir per alasan). Live TIDAK disentuh. 226 tes lulus.
- Batasan Backtest: SL/TP dicek pada close candle (lebih optimistis dari live), spread dipatok 0,001 (gerbang spread tidak bisa diuji di sini), rasio TP pakai default RISK_CONFIG bukan Settings live. Hasil hanya untuk membandingkan dengan/tanpa gerbang. Ambang kandidat (ADX 20, 3x biaya, 2x volatilitas) adalah tebakan awal.
- 27 Nov (lanjutan Log 65): halaman `/backtest` (src/app/backtest/page.tsx) diperbaiki: menampilkan hari yang benar-benar tercakup + rentang tanggal (API membatasi 1000 candle -> 1 jam hanya ~41 hari; peringatan muncul bila terpotong), pembanding buy&hold, isian gerbang (ADX min, TP x biaya, lonjakan volatilitas, EMA bullish wajib) + jumlah BUY terblokir, opsi strategi MOMENTUM, batas periode 365. Bug tanggal trade diperbaiki (simulator memakai timestamp candle, bukan Date.now(); id trade unik). Hasil acuan (ETH 1 jam ~41 hari, pasar turun ~-27%): AURA_TREND 17 trade/win 29,4%/net -17,5%; EMA_CROSSOVER 19 trade/win 10,5%/net -19,6%; sinyal masuk kedua strategi hampir identik. Catatan: ada salinan lama halaman di src/pages/api/backtest/page.tsx (tidak dipakai, tidak diubah). 227 tes lulus.
- 28 Nov: Backtest ETH 4 jam 160 hari (21 Jun-28 Nov; buy&hold -1,84%) dengan AURA_TREND: baseline (gerbang TP x3 tidak memblok apa pun) 32 trade, win 21,9%, net -29,15%, DD 45,7%; EMA wajib 27 trade, net -18,97%; ADX min 25 24 trade, net -29,18%; ADX min 30 18 trade, net -16,29%. Temuan: kolom Profit/PF/win rate sebelumnya memakai profit KOTOR (sebelum fee), tidak cocok dengan Net Profit (selisih = fee ~Rp6,2 ribu per trade; mis. baseline kotor -Rp92 ribu vs net -Rp291 ribu). Diperbaiki: profitLoss/returnPercent trade kini bersih fee (jumlah trade = perubahan ekuitas, ada tes `backtestNetProfit`). Bug tanggal trade ternyata belum terpasang di commit de899ed (regex tidak cocok); kini memakai timestamp candle. Kesimpulan: sinyal gerbang EMA ~ impas kotor (-2,2%), biaya trade yang menggerus; mengurangi jumlah trade menolong sebagian besar karena biaya.

### Session Log 66 -- Kandidat strategi "AURA_QUALITY" (hanya Backtest) dan uji banyak pair (28 Nov 2026)
- Hasil ETH 4 jam 160 hari dengan ADX min 30 + TP x3 (gerbang kedua tidak memblok): 18 trade, win 22,2%, net -16,29%, PF 0,68 (kini bersih fee), tanggal trade sudah benar.
- Permintaan pemilik: "langsung eksekusi buat skill dan strategy". Dikerjakan HANYA sisi Backtest: `AURA_QUALITY` = AURA_TREND + EMA wajib + ADX >= 30 (`QUALITY_PRESET`, `resolveBacktestStrategy`, `parseEntryGates` di `backtest/entryGates.ts`). Sengaja BUKAN strategi terdaftar di strategyManager/registry karena `engine.ts checkStrategyContradiction` memakai `strategyManager.compare()` atas semua strategi terdaftar: mendaftarkan strategi baru akan mengubah cek kontradiksi di jalur live. Live TIDAK disentuh.
- Halaman `/backtest`: opsi strategi AURA Quality + bagian "Uji Banyak Pair" (daftar pair manual, memakai endpoint `/api/backtest/batch` yang kini menerima `entryGates`; kolom Return vs Buy & Hold). 230 tes lulus.
- Syarat sebelum menyentuh live: AURA_QUALITY mengalahkan buy&hold dan net > 0 setelah fee di >= 4 dari 6 pair (periode 160 hari/4 jam), lalu Paper >= 20 SELL dengan rata-rata bersih > 0. Pemasangan ke mode strategi perlu keputusan terpisah (menyentuh jalur live).

### Session Log 67 -- Simulasi otonom lintas rezim (data ETH/USDT 2021) dan koreksi preset (28 Nov 2026)
- Indodax/bursa lain tidak terjangkau dari container. Data: repo GitHub publik `nabojyoti/CryptoReturnPredictor` (ETHUSDT 15 menit, 1 Jan-29 Des 2021, pihak ketiga, USDT). Dibersihkan (234 baris dibuang: OHLC tidak konsisten/lonjakan >12% antar bar) lalu diagregasi ke 4 jam. Jendela 960 candle (5 jendela, saling tumpang tindih -> sekitar 3 rezim independen). Simulasi memakai kode repo yang sama (`BacktestSimulator`), biaya fee 0,3%/sisi.
- Hasil rata-rata net 5 jendela (B&H per jendela +244/+81/+5/+132/+92%): AURA_TREND +7,5%; EMA_CROSSOVER +10,1%; MOMENTUM -6,0%; AURA+ADX30 +4,3%; AURA+EMA wajib +24,5%; AURA_QUALITY lama (EMA+ADX30) -5,2%; kontrol entry ACAK (SL/TP sama, 30 seed) +10,4% dengan sebaran p10-p90 sekitar -36..+89 per jendela. Rata-rata bruto per trade: AURA +1,19%, EMA +1,01%, MOMENTUM +0,67%, AURA+EMA +1,72%, acak +1,53%.
- Kesimpulan: tidak ada strategi yang terbukti berbeda dari entry acak (sebaran acak jauh lebih besar dari selisih antar strategi) dan semua kalah dari buy&hold di pasar naik. Satu pengecualian yang konsisten: EMA cepat>lambat WAJIB memperbaiki AURA_TREND di 5/5 jendela 2021 dan di ETH 2026 (-29,6% -> -19,0%) -> celah "EMA hanya berbobot" nyata. ADX30 tidak robust (-48,8% di jendela 1 2021) -> dibuang dari preset `QUALITY_PRESET` (kini hanya EMA wajib).
- Sensitivitas biaya (4 jendela): fee 0,63% vs 0,3% round trip -> rata-rata net AURA 13,5% vs 25,1%; AURA+EMA 31,9% vs 42,4%. Slippage di config Backtest tampaknya tidak berpengaruh (simulator memakai nilai tetap di fillSimulator).
- Live tidak disentuh. Rekomendasi: perketat syarat EMA di jalur live HANYA setelah uji Paper; ukur dulu tarif maker/limit akun.

### Session Log 68 -- Simulasi 10 pair (Binance 4 jam, Jan 2025-23 Nov 2026) (28 Nov 2026)
- Data: repo publik `Speirsy11/crypto-dataset` (Binance USDT, parquet via LFS; file nyata diambil dari media.githubusercontent.com). 10 pair: BTC ETH SOL BNB XRP TRX DOGE ZEC ADA BCH. 4 jendela non-tumpang-tindih x 960 bar 4 jam, fee 0,315%/sisi (0,63% round trip), kode `BacktestSimulator` yang sama; kontrol acak (SL/TP sama, 10 seed, p=0,03).
- Rata-rata net per pair (4 jendela): AURA_TREND -18,4%; AURA_QUALITY (EMA wajib) -14,4%; EMA_CROSSOVER -18,4%; MOMENTUM -10,6%; ACAK -9,8%; buy&hold +20,8% (didominasi ZEC +318%; tanpa ZEC sekitar -12%). Persen pair-jendela net>0: AURA 15%, QUALITY 15%, EMA 8%, MOMENTUM 28%, ACAK 20% (n=40). Win rate rata-rata 25-28% semua (sama dengan acak; harapan acak pada TP 3:1 = 25%).
- AURA_QUALITY > AURA_TREND di 30/40 pair-jendela; di jendela terbaru (17 Jun-23 Nov 2026) rata-rata 10 pair: QUALITY -1,9% vs AURA -17,6% vs acak -16,3% vs B&H -4,9%. Namun QUALITY > acak hanya 12/40 dan > buy&hold 15/40.
- Kesimpulan: tidak ada bukti keunggulan entry pada pair mana pun kecuali tren eksplosif (ZEC); memperbanyak pair tidak memperbaiki hasil. Pair kecil/baru yang dipakai live (ICNT, ERN, ENA, UAI, BEAT, PIPPIN) tidak ada di dataset -> belum teruji. Live tidak disentuh.

### Session Log 69 -- Gerbang EMA bullish wajib di jalur live (default MATI) (28 Nov 2026)
- Atas persetujuan pemilik ("Nomor 1 dulu, bisa di push ke main dan live"): `services/trading/emaGate.ts` + guard di `engine.ts` (sebelum guard sellability). Bila env `BOT_REQUIRE_EMA_BULLISH=true`, BUY strategi AURA_TREND diblokir saat EMA cepat <= EMA lambat (log `[EMA BELUM BULLISH]`, riskBlocked). Hanya BUY; SELL/SL/TP tak berubah; strategi lain tak terpengaruh; data EMA kosong tidak diblok.
- Default MATI: perilaku live tidak berubah sampai env diisi di Vercel (Production) dan redeploy. Dasar: Log 67-68 (30/40 pair-jendela lebih baik dari AURA_TREND biasa; jendela terbaru -1,9% vs -17,6%), tetapi belum mengalahkan entry acak (12/40) -> uji Paper/canary, evaluasi pada >= 10 SELL baru. 234 tes lulus.

### Session Log 70 -- BOT_REQUIRE_EMA_BULLISH=true dinyalakan di Production (29 Nov 2026)
- Atas permintaan pemilik ("Kamu bisa menambahkan di vercel saya"), env `BOT_REQUIRE_EMA_BULLISH=true` (plain, Production) ditambahkan lewat Vercel MCP dan dideploy via commit ini. Berlaku untuk BUY AURA_TREND (mode BALANCED) sejak deploy ini; eksperimen "EMA wajib" dimulai.
- Evaluasi: setelah >= 10 SELL baru. Matikan (ubah ke `false`/hapus env + redeploy) bila win rate < 40% atau rata-rata bersih < -0,5%/trade. Jangan ubah parameter lain selama evaluasi. Pantau log `[EMA BELUM BULLISH]` (jumlah BUY yang ditahan).

### Session Log 71 -- Uji filter rezim BTC (simulasi 10 pair, 4 jam) (29 Nov 2026)
- Hook Backtest-saja `allowEntryAt(timestamp)` di `BacktestConfig`/simulator (tidak dipakai live). Filter: BUY hanya bila close bar sebelumnya BTC > EMA(200) 4 jam (~33 hari); EMA(50) juga diuji. Data Binance, 4 jendela x 960 bar, fee 0,63% round trip, 10 pair.
- Rata-rata net per pair: AURA_QUALITY -14,4%; + rezim EMA50 -12,9%; + rezim EMA200 -3,0% (tanpa ZEC -20,8% -> -9,6%); entry acak -10,4%; acak + rezim EMA200 -3,3%. Pair-jendela untung: 15% -> 32% (QUALITY -> +EMA200). Q+EMA200 > QUALITY di 34/40, tetapi hanya > acak+EMA200 di 18/40; acak+EMA200 > acak di 33/40.
- Kesimpulan: rezim pasar (jangan beli saat BTC di bawah EMA200) adalah satu-satunya filter yang memperbaiki hasil secara luas (kurangi rugi ~11 poin), tetapi manfaatnya datang dari tidak-trading di pasar turun, bukan dari kualitas sinyal. Rata-rata tetap <= 0. Belum dipasang di live (perlu data BTC per siklus dan uji timeframe 1 jam, karena EMA200 4 jam != EMA200 1 jam).

### Session Log 72 -- Uji filter rezim BTC pada candle 1 jam (timeframe live) (29 Nov 2026)
- Data Binance 1 jam, 10 pair, 6 jendela x 960 bar (40 hari) tersebar Jan 2025-Nov 2026, fee 0,63% round trip. Filter BTC memakai bar sebelumnya (tanpa lookahead): close > EMA200 jam (~8 hari) atau > EMA800 jam (~33 hari). Candle live = 60 menit, hanya 100 bar riwayat per pair (`getCandles limit:100`), jadi filter EMA panjang butuh pengambilan data BTC tambahan per siklus.
- Rata-rata net per pair: AURA_TREND -16,9%; AURA_QUALITY (EMA wajib) -13,3%; +BTC EMA200 -9,8%; +BTC EMA800 -5,2%; entry acak -12,0%; acak + BTC EMA800 -2,9%. Pair-jendela untung hanya 7-13% di semua varian. QUALITY > AURA di 42/60; +EMA800 > QUALITY di 42/60; tetapi QUALITY+EMA800 > acak+EMA800 hanya di 20/60 (33%).
- Kesimpulan: di timeframe live (1 jam), tidak ada kombinasi yang untung secara rata-rata; strategi lebih buruk dari entry acak pada rezim yang sama; manfaat filter datang dari mengurangi jumlah trade/exposure. Tidak ada bukti keunggulan entry. Syarat sebelum uang nyata ditambah: kandidat strategi harus mengalahkan acak+rezim di >= 60% pair-jendela dan net rata-rata > 0 pada 1 jam di simulasi, baru Paper >= 20 SELL.

### Session Log 73 -- Kandidat AURA_BREAKOUT (Backtest saja) + uji simulasi (29 Nov 2026)
- Pencarian strategi baru (10 pair Binance 1 jam, fee 0,63%, SL=1,5xATR lantai 2%/maks 3%, TP 2:1, tahan maks 72 jam; setel 2025, uji 2026; kontrol entry acak + filter rezim BTC EMA800 jam). Breakout (close > high N bar, volume >= 1,5-2,5x rata-rata 20 bar, ADX>=20/30, EMA50>EMA200) mengalahkan entry acak (acak -0,5% sampai -0,6%/trade; breakout -0,15% sampai -0,45%), tetapi rata-rata net tetap <= 0 di 2026 (terbaik -0,18% sampai -0,26%/trade) dan hanya menang atas acak di 5-6 dari 10 pair (2025: 7-8). Pullback dalam uptrend lebih buruk dari acak (-0,65% sampai -0,83%/trade). Tidak lolos kriteria (>= 60% pair DAN net rata-rata > 0).
- Kode: `src/services/backtest/breakoutSignal.ts` (murni), opsi Backtest `AURA_BREAKOUT` (di-resolve ke AURA_TREND untuk fitur + `config.breakout`; BUY dari aturan breakout, SELL dari SL/TP ATR atau batas waktu tahan). BUKAN strategi terdaftar di strategyManager, jadi tidak mempengaruhi `compare()`/live. Tes: `tests/breakoutSignal.test.ts`.
- Uji di simulator TypeScript (potongan 1000 bar, 10 pair, fee 0,315%/sisi + spread/slippage internal): rata-rata net per trade ~ +0,03% (2025) dan -0,11% (2026) tanpa filter BTC; -0,06% dan -0,04% dengan filter BTC EMA800; win rate ~33% (lebih rendah dari simulasi cepat karena SL/TP dicek per close + spread internal). Praktis impas, tidak positif.
- Fee: bot live memakai order market (taker). Sumber publik pihak ketiga: IDR taker 0,20% + CFX 0,022% (+PPh 0,21% jual) = ~0,632% pulang-pergi; maker ~0,432%. Maker tidak diadopsi (SL harus market, fill breakout limit tidak bisa diuji di candle). Tier akun belum diverifikasi.
- Keputusan: breakout TIDAK masuk Paper/live. Canary tetap AURA_TREND + gerbang EMA.

### Session Log 74 -- Perbaikan Paper Trading: fee, slippage, statistik uji, reset (5 Des 2026)
- Temuan dari halaman Paper pemilik: P&L Paper GROSS (tanpa fee), Paper idle sejak 21 Okt 2026 23.10, dua posisi stablecoin (USDC_IDR, USDT_IDR) tersangkut ~45 hari (scanner kini sudah mengecualikan stablecoin), Total Equity kurang Rp10.000 (equity di-set = saldo saja saat ada posisi lain). 9 SELL terlihat: gross +Rp266, net setelah fee ~ -Rp300.
- `services/trading/paperFees.ts` (murni): fee default 0,315%/sisi (env `PAPER_FEE_PERCENT`), slippage default 0,1%/sisi (ASUMSI, env `PAPER_SLIPPAGE_PERCENT`), harga isi BUY lebih mahal / SELL lebih murah, `computePaperRoundTrip` (P&L net), `PaperStats`/`paperVerdict` (lolos bila >= 20 SELL dan rata-rata net per trade > 0).
- `trading/paper.ts`: saldo dipotong fee beli/jual, pnlIdr/pnlPercent di log SELL kini NET (juga `grossPnlIdr`, `feeIdr`, `marketPrice`, `feeIncluded:true`), equity = saldo + nilai beli semua posisi terbuka, `portfolio.stats` diperbarui tiap SELL (tanpa baca Firestore tambahan di status).
- `/api/paper-trading/status` mengembalikan `verdict`, `statsSince`, `feeModel`; `/api/paper-trading/reset` (POST {confirm:true}) mereset saldo/posisi/statistik, ditolak 409 saat mode LIVE; riwayat log lama tidak dihapus. Halaman Paper: kartu "Hasil Uji (net setelah fee)" + tombol Reset Paper.
- Tes: `tests/paperFees.test.ts` (243 tes lulus), typecheck bersih. Trade Paper lama tanpa `feeIncluded` tidak ikut statistik uji.
- Setelah deploy: ubah mode ke Paper, tekan Reset Paper sekali, lalu biarkan sampai >= 20 SELL. Live tetap ditahan sampai akhir 2026 (keputusan pemilik 4 Des).

### Session Log 75 -- Fee nyata Indodax diukur dari transaksi pemilik (7 Des 2026)
- Tes manual pemilik (market/instant, DOGE, pasar IDR): BUY Rp10.000 -> koin senilai Rp9.978 @904, biaya admin Rp20 = 0,20%. SELL 40,77323007 DOGE @903 (Rp36.818) -> biaya Rp154 = 0,418% (diterima Rp36.664). Pulang-pergi ~0,62%, jadi asumsi 0,63% di simulasi terkonfirmasi (selisih 0,01 poin); sisi jual ~2x sisi beli (diduga pajak jual 0,21%, belum diverifikasi dari rincian Indodax).
- Estimasi round trip 11,0376 DOGE: beli Rp9.998 (incl. fee), jual Rp9.967 - fee ~Rp42 = ~Rp9.925, rugi ~Rp73 (~0,73%) dalam 8 menit walau harga hanya turun Rp1 (0,11%) -> biaya tetap yang menentukan.
- Paper: fee asimetris sesuai pengukuran (beli 0,20% / jual 0,42%; env `PAPER_BUY_FEE_PERCENT`/`PAPER_SELL_FEE_PERCENT`), menggantikan 0,315%/sisi. Backtest tetap 0,3%/sisi (round trip 0,6%, cukup dekat). Kesimpulan: kerugian canary lebih besar dari simulasi bukan karena fee, kemungkinan spread/slippage -> pencatatan spread saat order jadi langkah berikut. Limit/maker tidak mengubah pajak jual. Tes 244 lulus.

### Session Log 76 -- Fee resmi Indodax dikonfirmasi (7 Des 2026)
- Halaman Biaya Trading Indodax (IDR Market PRO) dari pemilik: BELI maker 0,1111% / taker 0,2111% (service 0,1%/0,2%, pajak 0%, biaya bursa 0,0111%); JUAL maker 0,3211% / taker 0,4211% (service 0,1%/0,2%, pajak 0,21%, biaya bursa 0,0111%). Pulang-pergi taker 0,6322%, maker 0,4322% (hemat maksimal 0,2 poin; pajak jual 0,21% tetap).
- Paper dipasang ke angka taker resmi: beli 0,2111%, jual 0,4211% (menggantikan 0,20/0,42 hasil ukur; selisih beli Rp20 vs Rp21 kemungkinan pembulatan). Tes lulus.

### Session Log 77 -- Pencatatan spread saat order (7 Des 2026)
- Tujuan: mengukur berapa yang hilang ke spread/slippage pada order market (rata-rata kerugian canary ~ -0,8%/trade lebih buruk dari simulasi sementara fee sudah terkonfirmasi ~0,63% pulang-pergi) dan memutuskan pair mana yang terlalu mahal / apakah limit order (maker) layak dibangun. HANYA observasi: tidak mengubah keputusan, urutan, atau parameter order.
- `services/trading/spreadSnapshot.ts` (murni + fetch publik): `fetchBestBidAsk(pair)` ke `indodax.com/api/{pair}/depth` (timeout 1,5 dtk, TIDAK pernah melempar), `buildSpreadSnapshot` (bestBid/bestAsk/mid, spread%, biaya vs mid%), `summarizeSpreads`. Di `live.ts` kuotasi diambil bersamaan dengan `client.trade` (tanpa menambah latensi), disimpan di `trades.spread`; di `paper.ts` dibandingkan dengan harga pasar yang dipakai Paper.
- Catatan interpretasi: fillPrice live = harga efektif dari respons order (BUY: spend/receive; SELL: receive_idr/jumlah, yang mungkin sudah NET fee), jadi "biaya vs mid" live belum dibersihkan dari fee 0,21%/0,42%; raw response sudah ada di log SYSTEM untuk verifikasi.
- `/api/analytics/spread` (login, baca maks 500 dokumen, dipanggil on-demand) + kartu "Spread saat Order" di halaman Paper. Tes baru `tests/spreadSnapshot.test.ts` (249 tes lulus).
- Langkah berikut setelah >= 20 order berspread tercatat: tentukan pair terlalu mahal (spread > ~0,5%), bandingkan biaya vs mid terhadap asumsi slippage Paper 0,1%/sisi, lalu putuskan limit SELL take-profit.

### Session Log 78 -- Pengecekan penegakan Max Open Position + gerbang usulan Agen (7 Des 2026)
- Hasil audit kode: penegakan Max Open Position benar. `engine.ts` memblokir BUY bila `getOpenPositionsCount() >= effectiveConfig.maxOpenPositions` dan di live menambah reservasi slot atomik (`claimBuySlot`) agar BUY serentak tidak lolos. Batas efektif = Settings.maxOpenPositions yang di-clamp ke 1..min(env RISK_CONFIG, MAX_OPEN_POSITIONS). Jadi tiga posisi bersamaan pada 2 Des (fartcoin 20.00, cst 20.10, sui 20.20) berarti Settings > 1 saat itu, bukan celah di kode; sumber yang diketahui: usulan Agen "raise_max_positions" (sebelumnya muncul bila BUY diblokir >= 5x/24 jam, juga pernah menjadikan Max 2 pada 14 Nov dan 3 pada 5 Nov).
- Perbaikan: `analysis.ts` kini hanya mengusulkan menaikkan Max Open Positions bila ada bukti ekspektasi positif (>= 20 SELL 30 hari dengan `ctx.pnlPercent`, rata-rata bersih setelah biaya 0,6% > 0). Selain itu muncul catatan "Jangan naikkan Max Open Positions dulu" tanpa patch. Usulan tetap perlu persetujuan pemilik. Fungsi baru `expectancyEvidence`, tes `tests/agentMaxOpenGate.test.ts` (252 tes lulus).
- Tetap berlaku: Settings Max Open Position harus 1; panel Kesiapan Canary sudah memberi peringatan bila bukan 1.

### Session Log 79 -- Paper kini memakai batas lebar SL yang sama dengan live (8 Des 2026)
- Temuan dari halaman Paper pemilik (8 Des): 7 SELL sejak 6 Des, win rate 28,6%, rata-rata net -2,04%/trade; kerugian besar di pair kecil (CST -13,05%, HIGH -8,69% dan -6,47%) padahal canary memakai filter SL <= 3%. Penyebab: di `engine.ts` guard `[SL TERLALU LEBAR]` (dan min-order) hanya berjalan saat `modeLabel === "live"`, jadi Paper membeli pair dengan SL ATR sampai 8% dan hasilnya tidak mewakili konfigurasi canary.
- Perbaikan: guard `checkSlWidthCap` (BOT_MAX_ENTRY_SL_PERCENT, default 3%) kini berlaku untuk live DAN paper; guard min-order tetap live saja. Teks fee di kartu Paper diformat 4 desimal (sebelumnya 0.4210999999999999%).
- Temuan lain: "Dihitung sejak 6 Des 09.30" = waktu SELL pertama setelah deploy (bukan Reset Paper): USDC_IDR dan USDT_IDR (posisi Okt) masih terbuka dan equity/P&L (+2,65%) masih mengandung saldo lama. Data 7 SELL itu dibuang dari penilaian; pemilik perlu menekan Reset Paper setelah deploy ini agar uji dimulai dengan gerbang yang setara live.

### Session Log 80 -- Slider nominal Rp10.000-500.000 dengan penunjuk batas pengaman (8 Des 2026)
- Permintaan pemilik: slider Trade Amount kembali ke rentang Rp10.000-500.000 (sebelumnya dikunci max Rp15.000 selama fase canary).
- `pages/settings/risk.tsx`: TRADE_AMOUNT_MAX 15.000 -> 500.000 (step 5.000). Slider hanya mengatur nilai tersimpan; nominal yang DIPAKAI bot tetap dipotong server oleh `BOT_MAX_TRADE_AMOUNT` (BOT_CONFIG.maxTradeAmount; saat ini 15.000 di Vercel) dan untuk live oleh `BOT_CANARY_MAX_TRADE_AMOUNT` (gerbang `live.ts` CANARY_REJECTED bila nominal efektif melebihinya). Halaman kini menampilkan batas pengaman aktif dan nominal efektif (dari /api/settings/config) serta peringatan bila slider melewati batas.
- Menaikkan batas nyata = ubah env Vercel (BOT_MAX_TRADE_AMOUNT, BOT_CANARY_MAX_TRADE_AMOUNT, cek BOT_MAX_EXPOSURE) dan redeploy; belum dilakukan. Rekomendasi tetap: jangan naikkan nominal sebelum Paper lolos (>= 20 SELL, rata-rata net > 0).

### Session Log 81 -- Kantor AI: 4 peran tambahan di modul Agen (9 Des 2026)
- Permintaan pemilik: menambah peran Kantor AI sesuai kebutuhan nyata proyek. Modul Agen kini 10 peran: HRD, Manajer, Trader, Analis Pair, CFO, CTO + **Risiko & Kepatuhan**, **Auditor**, **Biaya & Likuiditas**, **Peneliti Strategi** (`services/agents/office.ts`, murni, tanpa LLM, dipanggil dari `analyzeOps`).
- Aturan: usulan hanya bertipe `note` (tanpa patch), maksimal 1 per peran per hari, tanpa eksekusi/persetujuan otomatis. RISIKO boleh harian; AUDITOR/BIAYA/PENELITI membuat usulan hanya pada hari Senin WIB (temuan tetap tampil di laporan harian) agar catatan kronis tidak berulang.
- RISIKO: Max Open != 1 (kebijakan pemilik), canary CRITICAL saat mode live. AUDITOR: posisi Paper dibuka sebelum periode uji (perlu Reset Paper), posisi tertahan > 7 hari. BIAYA: pair dengan spread rata-rata > 0,5% (n >= 3), selip nyata > asumsi Paper 0,1%/sisi (n >= 10). PENELITI: verdict Paper (>= 20 SELL, net > 0), aturan henti dini (>= 10 SELL dan win rate < 40% atau net < -0,5%), jendela review 31 Des 2026 (7 hari; bukan pemicu otomatis).
- Data: `collectOpsInput` menambah 2 pembacaan Firestore per hari (`paper_portfolio/default`, `paper_positions` terbuka); spread diambil dari 400 trades yang sudah dibaca. Bug yang ditemukan tes: Auditor sempat berhenti bila portfolio Paper kosong; diperbaiki. Tes `tests/agentOffice.test.ts`; 260 tes lulus, `tsc` bersih.

### Session Log 82 -- Kantor AI pixel art + simulasi rapat harian (9 Des 2026)
- Halaman baru `/dashboard/office` (menu "Kantor AI"): kanvas pixel art, 10 karyawan di meja kerja; tanda seru merah = ada usulan menunggu, titik hijau = normal; klik meja menampilkan status; tombol "Mulai rapat harian" membuat karyawan berjalan ke meja rapat dan melapor bergiliran (3,2 dtk per giliran).
- Isi rapat 100% dari data nyata (`services/agents/officeScene.ts`, murni): judul usulan menunggu, atau baris pertama laporan peran itu; Manajer membuka dan menutup. Tidak ada dialog karangan, tidak ada LLM, tidak ada pembacaan Firestore tambahan (memakai /api/agent/report), tidak ada aksi ke bot. Tes `tests/officeScene.test.ts` (264 tes total).
- Belum diverifikasi secara visual di browser (halaman butuh login); periksa tampilan setelah deploy.
- Pembaruan (9 Des 2026): kanvas 400x240 piksel logis, diskalakan bilangan bulat mengikuti lebar jendela (hingga 4x, tajam di layar desktop/retina). Animasi kerja menurut peran dan status (`roleActivity`): mengetik (tangan bergantian, layar teks bergulir), Trader/Analis Pair memantau chart candle, CFO/Biaya grafik batang, CTO/Auditor terminal log, peran dengan usulan menunggu memegang kertas dan tanda seru berkedip, peran tanpa laporan minum kopi. Papan tulis dinding menampilkan jumlah usulan menunggu (data nyata). Diverifikasi lewat render headless (mode meja kerja dan rapat).

### Session Log 83 -- Perkiraan 20 SELL Paper + daftar periksa kembali-live (9 Des 2026)
- `paperEta` (paperFees.ts): laju SELL/hari sejak periode uji dan perkiraan tanggal 20 SELL; null bila periode < 24 jam atau < 3 SELL (laju dari sampel kecil menyesatkan). `/api/paper-trading/status` mengembalikan `eta`; kartu "Jumlah SELL" menampilkannya sebagai perkiraan kasar.
- `liveReturnChecklist` (office.ts): >= 20 SELL, rata-rata net > 0, Max Open = 1, canary tidak CRITICAL. Keputusan TETAP_TAHAN kecuali semuanya terpenuhi; LAYAK_DIPERTIMBANGKAN tetap butuh persetujuan pemilik. Tampil di laporan Peneliti Strategi mulai 7 hari sebelum 31 Des dan di usulan review akhir tahun. 267 tes lulus.

### Session Log 84 -- Memori keputusan agen (12 Des 2026)
- Peningkatan #1 "Kantor AI": agen kini punya memori dari usulan yang tersimpan (`services/agents/memory.ts`, murni): usulan yang masih menunggu tidak dibuat ulang; ditolak ditahan 14 hari; ditandai dibaca/disetujui 7 hari; aturan keselamatan (`canary_critical_live`, `max_open_policy`) hanya 3 hari. Saat muncul lagi setelah cooldown, detail diberi awalan "Muncul lagi: ... sebelumnya ditolak pada <tanggal>".
- Memori hanya menahan atau menandai usulan; tidak menambah usulan, mengubah patch, atau menyetujui apa pun. Berlaku untuk semua 10 peran. Baris ringkasan "Memori keputusan: N usulan tidak dibuat ulang" ditambahkan ke laporan Manajer.
- Biaya: +80 baca Firestore/hari (query 80 usulan terbaru); gagal baca -> berjalan tanpa memori. Tes `tests/agentMemory.test.ts`; 274 tes lulus, `tsc` bersih. Berikutnya (belum dikerjakan): #2 rantai kerja Manajer lintas peran.

### Session Log 85 -- Rantai kerja: ringkasan lintas peran Manajer (12 Des 2026)
- Peningkatan #2 "Kantor AI" (`services/agents/briefing.ts`, murni): Manajer menyusun ringkasan di baris teratas laporannya: jumlah kritis dan perlu keputusan, daftar [KRITIS] (aturan keselamatan), maks 3 baris [KEPUTUSAN] diurutkan menurut prioritas peran (Risiko, Auditor, CFO, CTO, Peneliti, Biaya, Trader, Pair, Manajer, HRD), plus "Hubungan" antar peran dengan aturan tetap (posisi tertahan vs Max Open = 1; bukti Paper buruk + canary CRITICAL; selip melebihi asumsi Paper; Paper tercemar posisi lama vs vonis Peneliti).
- Kondisi hubungan memakai temuan SEBELUM memori (agar tetap terlihat walau usulannya ditahan); hitungan keputusan memakai usulan SETELAH memori. Hanya merangkum dan mengurutkan: tidak membuat/mengubah usulan, tanpa baca Firestore tambahan. Rapat di halaman Kantor otomatis memakai baris ini karena Manajer melapor baris pertama laporannya. 279 tes lulus, `tsc` bersih.

### Session Log 86 -- Perbaikan pencatatan spread yang selalu kosong (13 Des 2026)
- Temuan: kartu "Spread saat Order" melaporkan 0 dari 200 order punya data spread, padahal ~16 order Paper sudah terjadi sejak 9 Des. Penyebab paling mungkin: `fetchBestBidAsk` memakai batas waktu 1,5 dtk, sedangkan halaman depth yang sama (alamat dan parser sama) memakai 8 dtk; depth Indodax mengembalikan seluruh buku order. Kegagalan dulu diam total (return null tanpa log). Belum bisa diukur langsung (sandbox tidak menjangkau indodax.com).
- Perbaikan: `DEPTH_TIMEOUT_MS = 6000` dan `console.warn("[SPREAD] ...")` untuk status non-OK, depth tidak terbaca, atau error jaringan, agar penyebab sebenarnya terlihat di log Vercel bila masih gagal. Di jalur live kuotasi dimulai bersamaan dengan order dan di-await setelahnya, jadi paling buruk menambah beberapa detik sebelum pencatatan, bukan menunda order. Order sebelum deploy ini tidak punya data spread. 279 tes lulus.
