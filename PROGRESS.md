# Recapio – Session Footprint

Cập nhật: 26/12/2026. Thiết kế: [ADD.md](ADD.md) (v0.3). Lộ trình: [PLAN.md](PLAN.md).

## Quyết định đã chốt

- **Backend:** TypeScript (Hono) trên Cloudflare Workers (chuyển từ Python sau Spike 1.1).
- **Database:** Cloudflare D1 (SQLite), lưu transcript **vĩnh viễn** (không tự xóa).
- **Data model:** `participants(meeting_id, discord_id)` **không FK** sang `users`; 3 lớp ghi nhận người tham gia (snapshot khi mở cuộc họp, `POST /bot/v1/meetings/{id}/participants` khi join/leave, upsert phòng hờ khi nhận utterance). 3 index bắt buộc.
- **ASR:** Workers AI `@cf/openai/whisper-large-v3-turbo` (giữ interface `Transcriber`, không tinh chỉnh ASR).
- **Quyền xem:** Chỉ người từng có mặt trong kênh voice lúc ghi (`participants`).
- **UX live vs hậu meeting:** Bot đẩy transcript trực tiếp vào Thread trong kênh voice Discord (ưu tiên Private Thread, gộp/edit theo người nói để tránh rate-limit); Web FE tập trung vào quản lý cuộc họp, truy vấn lịch sử, biên bản/PDF và Hỏi AI.
- **Quy trình:** Ponytail `full`; được phép gọi Claude ở Herdr (`w17:p6` hoặc pane mới) khi có task song song. Không tự `git commit`.
- **Branching:** Mỗi feature/giai đoạn tách 1 branch riêng từ `main` (vd: `feat/phase-4-bot-k8s`, `feat/phase-5-gemini-summary`, `feat/phase-6-devops`), review xong mới merge vào `main`.

## Đã xong

- **Mốc 0:** Tài liệu gốc đã commit, code cũ lưu ở nhánh `legacy/v1`.
- **Spike 1.1 (đã xóa `spikes/`):** Chạy thật trên Cloudflare Free — 30/30 WAV 15 s pass chức năng, nhưng Python Worker tốn CPU median **38 ms** (p90 90 ms, max 117 ms) vượt 10 ms Free → chốt chuyển **TypeScript (Hono)**. Đã xóa Worker & D1 `recapio-spike-1-1` trên cloud.
- **Spike 1.2 (PASS, đã xóa `spikes/`):** `py-cord[voice]` commit `777bc23ccc8d000cf56248726e25bfa0dc61c49f` + `davey 0.1.7` + `numpy` (bỏ `librosa`/`soundfile`) giải mã DAVE rõ tiếng thật (WAV 16 kHz mono 8.2s: *"lô lô lô 1 2 3 4"*). Lưu ý `py-cord 2.8.2` truyền `VoiceData(.pcm)` & `Member(.id)` vào `Sink.write()`. Đã chuyển `.env` sang `recapio-discord-bot/.env` (gitignore) và xóa `spikes/` (lịch sử còn ở commit `2f0dd11`).
- **Giai đoạn 2 (local) — `recapio-backend/`:**
  - `2.5` Đã xóa toàn bộ code Go cũ (0 file `.go` còn lại trong repo).
  - `2.1` Schema D1 + 3 index tại `recapio-backend/migrations/0001_init.sql` (`db:migrate:local` PASS, 9 commands).
  - `2.2` Auth: `BOT_TOKEN` (SHA-256 constant-time), Discord OAuth2 (`state` CSRF cookie), HS256 JWT qua Web Crypto trong cookie `HttpOnly; SameSite=Lax`, middleware `requireUser` & `requireParticipant`.
  - `2.3` API đầy đủ `/bot/v1/*` (mở họp, participants join/leave, utterances có dedup `client_id` + defensive upsert + giới hạn 2 MB `413` + map lỗi `429`/`503`, đóng họp) và `/v1/*` (`health`, `meetings`, `utterances`, `ws`, `summary`).
  - `2.4` Durable Object `MeetingRoom` dùng WebSocket Hibernation API (`src/meeting-room.ts`).
  - Đã pass: `npm run typecheck`, `npm run db:migrate:local`, `npm test` (3/3 PASS trong `workerd`).

- **Giai đoạn 3 (local) — `recapio-front-end/`:**
  - `3.1` Nâng **Next.js `16.5.3`** (Turbopack) + `@opennextjs/cloudflare 1.21.2`, xóa các gói thừa (`stripe`, `js-cookie`, `react-cookie`, `highlight.js`, `html2pdf.js`, `jspdf`, `marked`, `react-markdown`). `npm audit --audit-level=critical` → **PASS (0 critical; còn 1 high `tar`, 4 moderate `terser` trong OpenNext)**.
  - `3.2` Đã xóa `/api/gemini`, `app/redirect`, `redirect-temp`, `Ai_Agent.tsx` (ẩn tóm tắt & hỏi AI tới Giai đoạn 5).
  - `3.3` Nối API tương đối `/v1/*` + ID dạng chuỗi: `/` → `/main`, `/login` → `/v1/auth/login`, `/main` gọi `/v1/auth/me` + `/v1/meetings` + logout, `ChatRoom` tải `/v1/meetings/:id/utterances` và mở WebSocket cùng origin `/v1/meetings/:id/ws` (dedup theo `client_id`, sort `started_at ASC`).
  - `3.4` Cấu hình `open-next.config.ts`, `custom-worker.ts` (service binding `BACKEND` chuyển `/v1/*` sang `recapio-backend`), `wrangler.jsonc`. `npm run build:cf` → **PASS** (mọi route đều prerender tĩnh `○`, tránh giới hạn 10 ms CPU SSR).

- **Giai đoạn 2 (cloud) — đã deploy:**
  - D1 `recapio-db` (`bae90f4d-24f5-4ad5-9852-78c70e91bf60`, region APAC) đã tạo và apply `0001_init.sql` `--remote` (9 commands, 0.98 ms).
  - Worker `recapio-backend`: `https://recapio-backend.trunghqsoft.workers.dev` (86.07 KiB / gzip 21.96 KiB, version `f26cbed1-eafc-4ec5-9270-efc87f6cb9f0`).
  - Secrets đã đặt random (không in/không lưu git): `BOT_TOKEN`, `JWT_SECRET`. (Ghi đè `BOT_TOKEN` khi cấu hình bot; bổ sung 3 secret Discord OAuth khi có app Discord.)
- **Giai đoạn 3 (cloud) — đã deploy:**
  - Worker `recapio-frontend`: `https://recapio-frontend.trunghqsoft.workers.dev` (gzip 985.79 KiB, startup 13 ms, service binding `BACKEND` → `recapio-backend`, version `45367e34-4dc4-447f-a64f-a5b0cfd62a18`).
- **Live smoke checks (PASS):**
  - `GET FE /login` → `200`
  - `GET FE /v1/health` (qua service binding) → `200 {"ok":true}`
  - `GET FE /v1/meetings` (không cookie) → `401`
  - `POST BE /bot/v1/meetings` (không token) → `401`

## Chưa làm / Hoãn

- **Spike 1.2 đa người nói & UDP `kind-lab`:** Chưa test 2–3 người nói song song và chưa kiểm chứng voice UDP từ pod `kind-lab` trên WSL2.
- **Spike 1.3 (chất lượng Whisper thật):** Có thể test bằng file audio WAV 16 kHz mono bất kỳ.
- **Discord OAuth & đo CPU Hono TS thật:** Chưa đặt 3 secret Discord OAuth (`DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_REDIRECT_URI`), chưa test live đăng nhập Discord, chưa test live WebSocket qua service binding (Spike 1.4 phần WS) và chưa đo CPU time `POST /bot/v1/meetings/:id/utterances` bằng `wrangler tail`.
- **Giai đoạn 4–6:** Bot hoàn chỉnh trên `kind-lab`, Gemini summary/ask, CI/CD + SOPS + Argo CD + Terraform + backup D1.

## Lệnh kiểm tra nhanh

```bash
# Backend (Hono TS)
cd recapio-backend
npm run typecheck
npm run db:migrate:local
npm test

# Frontend (Next.js 16 + OpenNext Cloudflare)
cd recapio-front-end
npm run build:cf
npm audit --audit-level=critical

# Bot (Spike 1.2 đã dọn, chuyển sang recapio-discord-bot/)
```

## Bắt đầu lại ở đây (Next step)

1. **Hoàn thiện auth thật trên Cloudflare** (khi có Discord OAuth client, đặt redirect URL `https://recapio-frontend.trunghqsoft.workers.dev/v1/auth/callback` trong Discord Developer Portal):
   - Đặt 3 secret trong `recapio-backend/`: `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_REDIRECT_URI` (và ghi đè `BOT_TOKEN` khi nối bot).
   - Test live login Discord + mở WebSocket `/v1/meetings/:id/ws` qua `recapio-frontend` + đo CPU Hono TS bằng `wrangler tail`.
2. **Trước Giai đoạn 4:** chạy live **Spike 1.2** (`py-cord` DAVE) trên Discord với 2–3 người/luồng nói. Nếu pass → tách nhánh `feat/phase-4-bot-k8s` làm bot hoàn chỉnh + Dockerfile + k8s `kind-lab` (có thể giao Claude `w17:p6` làm song song).
3. Lưu ý mạng: nếu VPN công ty (`192.168.200.x`) chặn `*.workers.dev`, tắt VPN khi gọi cloud Workers.
