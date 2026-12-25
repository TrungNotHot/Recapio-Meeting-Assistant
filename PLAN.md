# Recapio – plan

Cập nhật: 25/12/2026. Thiết kế: [ADD.md](ADD.md).

## Mục tiêu

1. Nói trong Discord → chữ hiện trên web → tóm tắt cuộc họp.
2. Đưa tối đa lên Cloudflare.
3. Luyện DevOps: Docker, k8s (bot), CI/CD, IaC, giám sát.
4. Không tốn tiền.

## Kiến trúc

```
trình duyệt ──> [FE Worker] ──/v1──> [BE Worker] ──> D1
                                          │     ├──> Durable Object (WebSocket)
                                          │     ├──> Workers AI (Whisper)
                                          │     └──> Gemini
Discord <──> (bot) ──HTTPS /bot/v1────────┘

[ ] = Cloudflare    ( ) = pod trong kind "lab"
```

## Service nào deploy ở đâu

| Service | Chạy ở đâu | Dạng triển khai | Có từ giai đoạn |
|---|---|---|---|
| `frontend` (Next.js) | Cloudflare Workers | OpenNext + `wrangler` | 3 |
| `backend` (FastAPI) | Cloudflare Python Workers | `pywrangler` | 2 |
| Database | Cloudflare D1 | Migration bằng `wrangler` | 2 |
| Realtime | Cloudflare Durable Objects | Đi kèm backend | 2 |
| Nhận dạng giọng nói | Cloudflare Workers AI | Binding, không deploy | 2 |
| `bot` (Python) | kind `lab` | Deployment, 1 replica | 4 |
| Tóm tắt, hỏi đáp | Google Gemini | Gọi API | 3 |
| Source, CI, image | GitHub, Actions, GHCR | Không deploy | 5 |

Không còn dùng: Postgres, Traefik, gateway.

## Cụm kind

Dùng cụm `lab` (context `kind-lab`).

- Lệnh ghi rõ `--context kind-lab`, không dựa vào context hiện hành.
- Secret nằm trong file `.env` đã gitignore.

## Cấu trúc thư mục

```
recapio-backend/       Worker Python: src/, migrations/, wrangler.jsonc
recapio-front-end/     Next.js + wrangler.jsonc
recapio-discord-bot/   bot + Dockerfile
deploy/k8s/            manifest của bot (Kustomize)
Makefile               dev, deploy, bot-up, bot-down
```

## Giai đoạn 1 – Thử hai rủi ro

Làm trước mọi thứ khác. Code thử, chưa cần đẹp.

| # | Việc | Đạt khi |
|---|---|---|
| 1.1 | Bot thử bằng `py-cord` (ghim một commit trên `master`), chạy trên máy: vào kênh, ghi wav từng người | 2–3 người cùng nói, nghe được file, đúng người |
| 1.2 | Worker Python thử, có kiểm tra token: nhận wav, gọi Workers AI, ghi D1, đẩy qua Durable Object WebSocket | Chạy trên gói free với wav 15 giây, không lỗi vượt CPU |
| 1.3 | Thử FE Worker chuyển tiếp `/v1` và WebSocket sang BE bằng service binding | Trình duyệt nhận được tin qua một địa chỉ |
| 1.4 | Thử giọng thật, tiếng Việt chen tiếng Anh | Chữ chấp nhận được |

**Nếu không đạt:**
- 1.1 → thử `discord.js`.
- 1.2 → backend viết bằng TypeScript (Hono); hoặc chỉ Durable Object viết TypeScript.
- 1.4 → thử VietNote.

## Giai đoạn 2 – Backend

| # | Việc | Đạt khi |
|---|---|---|
| 2.1 | Schema D1 theo ADD mục 6 | Migration chạy local và trên cloud |
| 2.2 | API `/bot/v1` và `/v1` theo ADD mục 7, có xác thực ngay từ đầu | Test qua; gọi không token bị 401 |
| 2.3 | Discord OAuth, JWT, kiểm tra người tham gia | Người ngoài cuộc họp bị 403 |
| 2.4 | Durable Object `MeetingRoom` | Hai trình duyệt cùng nhận câu mới |
| 2.5 | Xóa code Go (bản cũ ở `legacy/v1`) | Repo không còn file `.go` |

## Giai đoạn 3 – Front-end

| # | Việc | Đạt khi |
|---|---|---|
| 3.1 | Nâng `next` 16.5, bỏ thư viện thừa | `npm audit` không còn critical |
| 3.2 | Deploy bằng `@opennextjs/cloudflare` | Mở được trên `*.workers.dev` |
| 3.3 | Dùng API mới, đường dẫn tương đối, ID dạng chuỗi | Đăng nhập, xem được cuộc họp |
| 3.4 | Tóm tắt và hỏi đáp gọi qua backend, `gemini-3.6-flash`; bỏ `/api/gemini` | Ra biên bản, xuất được PDF |

## Giai đoạn 4 – Bot hoàn chỉnh trên k8s

| # | Việc | Đạt khi |
|---|---|---|
| 4.1 | Viết bot theo ADD 5.1: cắt câu, gửi, thử lại | Nói trong Discord, chữ hiện trên web |
| 4.2 | Dockerfile bot (non-root) | `docker build` xong, chạy được |
| 4.3 | `deploy/k8s`: Deployment 1 replica, Secret, ConfigMap, liveness probe | Pod Ready, `/record` hoạt động từ trong cụm |
| 4.4 | Makefile | `make bot-up` dựng lại đủ |

## Giai đoạn 5 – DevOps

| # | Việc | Đạt khi |
|---|---|---|
| 5.1 | GitHub Actions ở `.github/` gốc repo: test, `wrangler deploy`, build image bot lên GHCR; xóa workflow cũ | Push lên `main` là deploy |
| 5.2 | Terraform cho tài nguyên Cloudflare (D1, binding cần tạo trước) | `plan` không có thay đổi lạ |
| 5.3 | Secret k8s mã hóa bằng SOPS | Git không có secret dạng thô |
| 5.4 | Argo CD trong kind, kéo manifest bot | Đổi image là cụm tự cập nhật |
| 5.5 | Prometheus, Grafana cho bot; Workers Logs cho API | Có dashboard |
| 5.6 | `wrangler d1 export` định kỳ | Khôi phục được dữ liệu |

## Dọn dẹp

Đã xóa `recapio-model` (bản cũ ở nhánh `legacy/v1`).

Sau giai đoạn 4: xóa code bot cũ, sửa README.

## Không làm

Kafka, service mesh, Databricks, domain riêng.

## Bạn cần chuẩn bị

| Khi nào | Thứ |
|---|---|
| Giai đoạn 1 | Discord bot token, một server Discord để thử; tài khoản Cloudflare, chạy `wrangler login` |
| Giai đoạn 2 | Discord OAuth client |
| Giai đoạn 3 | Gemini API key |
| Giai đoạn 5 | Quyết định repo public hay private |
