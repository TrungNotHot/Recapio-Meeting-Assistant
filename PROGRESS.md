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
- **Bot runtime:** Bỏ `kind` / k8s / Argo CD — chạy trực tiếp trên máy local bằng `just bot-run` (đọc duy nhất `.env` gốc). Giữ `Dockerfile` nếu cần chạy container sau này.
- **Branching:** Mỗi feature/giai đoạn tách 1 branch riêng từ `main` (vd: `feat/phase-5-gemini-summary`, `feat/phase-6-devops`), review xong mới merge vào `main`.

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

- **Live E2E PASS (26/12/2026):**
  - Đăng nhập Discord OAuth trên `https://recapio-frontend.trunghqsoft.workers.dev` → **PASS** (cookie `HttpOnly` + service binding `/v1/*`).
  - `just bot-run` → Discord Voice (DAVE) → RMS gate (`min_rms=80`) + normalize + `SILENCE_SEC=1.0` → `recapio-backend` (`WHISPER_LANGUAGE="vi"`, version `3503220f-7a56-40bf-8bb2-c062de271042`) → Remote D1 `recapio-db` → **`"Lô, lô, lô, 1, 2, 3, 4, 5, 6."`** (1 câu 9.1 s, 0 câu ảo giác).
  - *Lưu ý:* `VoiceChannel` không có `create_thread()`; gọi `/record` ở kênh Text sẽ tạo Thread, gọi ở chat kênh Voice sẽ đăng thẳng vào chat kênh Voice.
- **Giai đoạn 4 — `recapio-discord-bot/`, `justfile` (đã bỏ `deploy/k8s/`):**
  - `4.1` Viết lại bot sạch (xóa code cũ): `config.py`, `segmenter.py` (cắt câu im lặng 1.0 s / tối đa 15 s / bỏ đoạn <0.4 s / RMS gate 80 / normalize, WAV 16 kHz mono), `sender.py` (queue + retry backoff `503` cùng `utteranceId` + dừng khi `429`), `receiver.py` (khớp `VoiceData.pcm` của `py-cord 2.8.2`), `commands.py` (`/record`, `/stop`, `on_voice_state_update`, heartbeat `/tmp/bot-alive`). `uv run pytest -v` → **3/3 PASS**.
  - `4.2` `recapio-discord-bot/Dockerfile` non-root (`uid 1000`, `ENV PYTHONPATH=/app/src`).
  - `4.3` Đã bỏ `kind`/`k8s` (`deploy/k8s/`) — dùng `just bot-run` trực tiếp.
  - `4.4` Root `justfile` (9 recipe đọc chung duy nhất `./.env` gitignore & agentignore): `dev-be`, `dev-be-docs`, `dev-fe`, `test`, `cf-secrets`, `deploy-be`, `deploy-fe`, `bot-run` (tự `pkill` bot cũ + `PYTHONPATH=src exec`), `bot-build`.

- **FE Redesign (`feat/fe-redesign`, đã merge `939d84c` & deploy):**
  - Migration `0002_meeting_title.sql` (thêm cột `title` vào `meetings`) đã apply local & remote D1 (0.54 ms).
  - Backend: thêm `PATCH /v1/meetings/:id` (chủ cuộc họp đổi tên), `DELETE /v1/meetings/:id` (Cách A: chủ xóa hẳn, người tham gia khác ẩn khỏi danh sách), đếm `participant_count`/`utterance_count` trong `GET /v1/meetings`. `tsc --noEmit` + `npm test` → **5/5 PASS (105 ms)**. Deploy version `5c0cf830-8390-46ae-bb78-14f531ad3280` (gzip 23.85 KiB, startup 1 ms).
  - Frontend: workspace 2 cột với nút đổi sáng/tối chuẩn bảng màu Google Gemini (`#ffffff`/`#f0f4f9`/`#d3e3fd` Light · `#131314`/`#1e1f20`/`#282a2c` Dark · gradient `#4285f4 → #9b72cb → #d96570`, `ThemeToggle.tsx`), scale 115% (`html { font-size: 115%; }`), tìm kiếm & highlight từ khóa + lọc theo người nói client-side, copy & tải `.md`, đổi tên inline, xóa/ẩn có confirm; xóa trang/code thừa v1 (`/pricing`, `/products`, `/blog`, `Footer`, `Header`, `LoginBox`, `Message`, `context/`). `build:cf` → còn 4 route tĩnh (`/`, `/_not-found`, `/login`, `/main`). Deploy version `7a423dfe-bfd3-44be-a73c-fb34accf3457` (gzip 918.42 KiB, startup 15 ms).
- **English UI + `/record language` (`feat/en-ui-and-record-language`, đã deploy):**
  - Migration `0003_meeting_language.sql` (cột `language DEFAULT 'vi'`, apply local & remote D1 0.58 ms).
  - Backend: `POST /bot/v1/meetings` nhận `language` (`vi | en | auto`, trả `400` nếu sai), `POST /bot/v1/meetings/:id/utterances` truyền `meeting.language` sang `Transcriber` (`auto` bỏ tham số `language`), `GET /v1/meetings` trả kèm `language`. `tsc --noEmit` + `npm test` → **6/6 PASS**. Deploy version `0d6831f8-1224-433f-a153-7cd797db02dd` (gzip 23.99 KiB, startup 2 ms).
  - Bot: dịch toàn bộ chuỗi/slash command sang tiếng Anh, thêm `@discord.option("language")` (`Vietnamese (VN)`, `English (EN)`, `Auto-detect`) cho `/record`. `uv run pytest -v` → **4/4 PASS**.
  - Frontend: chuyển toàn bộ UI/export sang tiếng Anh + badge ngôn ngữ (`VN`/`EN`/`AUTO`) trên card và header transcript. `build:cf` → 4 route tĩnh. Deploy version `d9284d7b-a879-44c8-8430-eb1bc94e677f` (gzip 918.24 KiB, startup 11 ms).

## Chưa làm / Hoãn

- **Test đa người nói & đo CPU Hono TS:** Chưa test 2–3 người nói song song và chưa đo CPU time `POST /bot/v1/meetings/:id/utterances` bằng `wrangler tail`.
- **Spike 1.3 (chất lượng Whisper thật với tiếng Việt–Anh):** Có thể test bằng file audio WAV 16 kHz mono bất kỳ.
- **Giai đoạn 5 (0 đồng — Quản lý & Tra cứu sâu):** Global Search xuyên suốt các cuộc họp (`GET /v1/search?q=...`), danh sách người tham gia (`GET /v1/meetings/:id/participants`) + thời lượng họp, và đánh dấu/ghim câu quan trọng (Bookmarks/Highlights).
- **Giai đoạn 6 (DevOps):** GitHub Actions test & `wrangler deploy`, Workers Logs, Terraform Cloudflare, backup `wrangler d1 export`.
- **Hoãn:** Gemini summary/PDF/Ask AI (tạm bỏ để giữ chi phí 0 đồng; có thể cân nhắc Workers AI LLM free tier sau).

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

# Bot (pytest, run local)
cd recapio-discord-bot && uv run pytest -v
just bot-run
```

## Bắt đầu lại ở đây (Next step)

1. **Chạy hằng ngày:** `just bot-run` (đã deploy sẵn Cloudflare FE/BE + D1 `recapio-db` + Discord OAuth).
2. **Việc còn lại (tách branch mới từ `main`):**
   - **Giai đoạn 5 (`feat/phase-5-search-and-notes`):** Global Search (`GET /v1/search?q=...`), Participants & duration panel, và Utterance Bookmarks/Highlights (0 đồng, dùng D1 có sẵn).
   - **Giai đoạn 6 (`feat/phase-6-devops`):** GitHub Actions test & `wrangler deploy`, Workers Logs, Terraform Cloudflare, backup `wrangler d1 export`.
