# Spike 1.1 – Python Worker trên Cloudflare Free

Ngày: 26/12/2026. URL: `https://recapio-spike-1-1.trunghqsoft.workers.dev`

## Kết quả: chạy được, nhưng CPU vượt xa 10 ms

- Theo tiêu chí trong PLAN ("không lỗi vượt CPU"): **Pass**, 32 request `POST /utterance` thành công, không có lỗi 1102.
- Theo ngân sách 10 ms của gói free: **Fail**, `POST /utterance` median 38 ms.

## Khuyến nghị: chuyển backend sang TypeScript (Hono)

Chưa gặp lỗi có vẻ là nhờ Cloudflare cho phép thỉnh thoảng vượt; vượt liên tục thì có thể bị cắt (suy luận, chưa tái hiện được). FastAPI sẽ tốn thêm CPU. Giai đoạn 2 chưa bắt đầu nên đổi lúc này rẻ nhất.

**Chưa đo bản TypeScript**, nên chưa có số chứng minh nó nằm dưới 10 ms. Nếu muốn giữ Python thì cần chấp nhận rủi ro lỗi 1102 khi họp thật.

## CPU time (từ `wrangler tail`, ms)

| Request | n | median | p90 | max |
|---|---|---|---|---|
| `POST /utterance` (base64 trong V8) | 21 | 38 | 90 | 117 |
| `POST /utterance?b64=py` (base64 trong Python) | 11 | 29 | 53 | 76 |
| `GET /ws` (Worker, phần lớn) | 3 | 15 | 18 | 18 |
| `GET /health` (đã ấm) | 30 | 4 | 8 | 20 |
| Durable Object `broadcast` | 32 | 1 | 2 | 3 |

Hai đường base64 không khác nhau đáng kể (mẫu nhỏ, chạy ở hai thời điểm). Chưa tìm xem CPU tốn ở đâu. Durable Object viết bằng Python nằm trong ngân sách.

## Chức năng trên cloud

| Hạng mục | Kết quả |
|---|---|
| 401 khi thiếu / sai token | Pass |
| WAV 15 s → Whisper → D1 → 2 WebSocket cùng nhận | Pass 30/30 |
| Gửi lại cùng `client_id` chỉ có 1 dòng D1 | Pass |
| Worker Startup Time | 438 ms (giới hạn 1 s) |

## Ghi chú

- **Độ trễ:** client đo 9–28 s mỗi câu, trong khi ADD (Q1) đặt mục tiêu 5 s. Wall time phía Worker median khoảng 3–4 s; phần chênh chưa tìm hiểu.
- File test là tiếng bíp nên Whisper trả `.`; chất lượng nhận dạng là việc của bước 1.3.
- Chưa kiểm: Durable Object thức dậy sau hibernation, FastAPI, tải liên tục nhiều người.
- Mạng công ty (DNS `192.168.200.x`) chặn `*.workers.dev`; phải ra khỏi VPN mới gọi được.

## Chạy lại

```bash
uv sync
set -a; . ./.dev.vars; set +a
uv run test_spike.py https://recapio-spike-1-1.trunghqsoft.workers.dev --remote --runs 20
# CPU: chạy song song `npx wrangler tail recapio-spike-1-1 --format json > tail.log`
```

Local (AI giả):

```bash
npx wrangler d1 migrations apply recapio-spike-1-1 --local -c wrangler.local.jsonc
uv run pywrangler dev -c wrangler.local.jsonc -c local/fake-ai.jsonc --port 8787
uv run test_spike.py -c wrangler.local.jsonc --runs 5   # terminal khác, sau khi nạp .dev.vars
```

## Dọn (Worker đang public, `/ws` không xác thực)

```bash
npx wrangler delete --name recapio-spike-1-1
npx wrangler d1 delete recapio-spike-1-1
```
