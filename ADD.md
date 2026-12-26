# Recapio – Architecture Design Document

| | |
|---|---|
| Phiên bản | 0.3 |
| Ngày | 26/12/2026 |
| Trạng thái | Thiết kế đích, **chưa triển khai** |
| Tài liệu liên quan | [PLAN.md](PLAN.md) (lộ trình) |

## 1. Giới thiệu

Recapio là trợ lý họp cho Discord: ghi lại cuộc họp voice thành chữ, hiện trực tiếp trên web và tạo biên bản.

Đây là dự án cá nhân. Web và API chạy trên Cloudflare, bot chạy trên Kubernetes.

## 2. Yêu cầu

### 2.1 Chức năng

| ID | Yêu cầu |
|---|---|
| F1 | Người dùng gọi lệnh để bot vào, rời kênh voice và bắt đầu, kết thúc ghi |
| F2 | Bot thông báo trong kênh khi bắt đầu ghi |
| F3 | Mỗi câu nói được chuyển thành chữ, kèm người nói và thời gian |
| F4 | Bot đăng transcript trực tiếp vào Thread trong kênh voice Discord; Web giữ thêm WebSocket nếu người dùng mở xem trực tiếp |
| F5 | Đăng nhập bằng Discord. Chỉ người tham gia cuộc họp được xem |
| F6 | Khi cuộc họp kết thúc, tự tạo biên bản (tóm tắt, ý chính, việc cần làm) và gửi link vào kênh. Trên web tạo lại và xuất PDF được |
| F7 | Hỏi AI về đoạn transcript được chọn |

### 2.2 Chất lượng

Các con số là mục tiêu thiết kế, chưa đo.

| ID | Thuộc tính | Mục tiêu |
|---|---|---|
| Q1 | Độ trễ | Chữ hiện trong 5 giây sau khi nói xong câu |
| Q2 | Tải | 1 cuộc họp cùng lúc, tối đa 10 người |
| Q3 | Tin cậy | Lỗi tạm thời không làm mất câu (bot gửi lại), gửi lại không tạo bản trùng |
| Q4 | Bảo mật | Mọi API đều xác thực; không có secret trong git |
| Q5 | Riêng tư | Không lưu audio, chỉ lưu chữ |
| Q6 | Vận hành | Deploy bằng lệnh hoặc CI, không thao tác tay trên dashboard |
| Q7 | Thay đổi | Đổi model nhận dạng mà không sửa bot, front-end hay database |

### 2.3 Ràng buộc

- Chi phí 0 đồng, dùng Cloudflare Workers gói free.
- Gói free giới hạn **10 ms CPU mỗi request** (không tính thời gian chờ I/O).
- Workers AI free khoảng 214 phút audio/ngày.
- Bot voice cần UDP và chạy liên tục nên không đặt trên Workers; chạy trên kind ở máy local.
- Voice của Discord bắt buộc mã hóa DAVE.
- Việc nhận audio không được Discord công bố tài liệu.

## 3. Bối cảnh hệ thống

```mermaid
flowchart LR
    U["Người dùng"]
    R["Recapio"]
    D["Discord"]
    G["Google Gemini"]

    U -->|"nói trong kênh voice"| D
    U -->|"xem transcript, biên bản"| R
    D <-->|"lệnh, audio, đăng nhập"| R
    R -->|"transcript"| G
```

Audio từng câu chỉ đi từ bot tới Cloudflare. Transcript được gửi thêm tới Gemini.

## 4. Container

```mermaid
flowchart TB
    B["Trình duyệt"]
    D["Discord"]
    G["Gemini"]

    subgraph CF["Cloudflare"]
        F["frontend Worker (Next.js)"]
        A["backend Worker (TypeScript, Hono)"]
        R["Durable Object MeetingRoom"]
        DB[("D1")]
        AI["Workers AI"]
    end

    subgraph K["kind cluster recapio, namespace recapio"]
        O["bot (Python, py-cord)"]
    end

    B -->|"web và /v1"| F
    F -->|"service binding"| A
    A --> DB
    A --> AI
    A --> R
    A --> G
    O <-->|"gateway WebSocket, voice UDP"| D
    O -->|"HTTPS /bot/v1"| A
```

| Container | Chạy ở | Trách nhiệm | Trạng thái giữ |
|---|---|---|---|
| `bot` | kind, 1 replica | Nhận lệnh, nhận audio, cắt câu, gửi backend | Bộ đệm audio, hàng đợi gửi lại |
| `frontend` | Workers | Giao diện, xuất PDF, chuyển tiếp `/v1` sang backend | Không |
| `backend` | Workers (TypeScript, Hono) | Xác thực, nghiệp vụ, gọi model, lưu | Không |
| `MeetingRoom` | Durable Objects | Giữ WebSocket của một cuộc họp và phát câu mới | Danh sách kết nối |
| `D1` | Cloudflare | Dữ liệu | Toàn bộ |

Web và API đi chung một địa chỉ `*.workers.dev`, nên không cần domain, CORS hay gateway.

## 5. Thiết kế thành phần

### 5.1 Bot

| Module | Việc |
|---|---|
| `commands` | `/record`, `/stop`. Khi `/record`: mở Thread transcript ngay trong kênh voice (ưu tiên Private Thread nếu server hỗ trợ, fallback Public Thread). Khi `/stop`: gửi hết câu còn trong hàng đợi, đóng cuộc họp, đăng link biên bản |
| `receiver` | Nhận Opus theo từng người (DAVE được giải mã trong thư viện) |
| `segmenter` | Mỗi người một bộ đệm; ngắt khi im lặng ~0,5s hoặc dài ~15s; bỏ đoạn quá ngắn |
| `sender` | Đóng gói wav 16 kHz mono, gửi kèm `utteranceId`, thử lại có giãn cách |

Hàng đợi nằm trong bộ nhớ: bot khởi động lại thì mất các câu chưa gửi. Chấp nhận được ở quy mô này.

### 5.2 Backend

| Module | Việc |
|---|---|
| `auth` | Discord OAuth, JWT trong cookie `httpOnly`; token riêng cho bot |
| `meetings` | Mở, đóng cuộc họp, người tham gia, kiểm tra quyền |
| `transcribe` | Giao diện `Transcriber(audio) -> text`; bản đầu dùng binding Workers AI |
| `records` | Đọc, ghi D1 |
| `realtime` | Durable Object `MeetingRoom`, dùng WebSocket hibernation |
| `summary` | Chạy khi đóng cuộc họp hoặc khi người dùng bấm tạo lại: ghép transcript kèm tên người nói, gọi Gemini, lưu biên bản |

Việc nặng CPU (xử lý audio) để ở bot; backend chỉ chuyển tiếp dữ liệu.

### 5.3 Front-end

| Trang | Việc |
|---|---|
| Đăng nhập | Chuyển sang Discord |
| Danh sách cuộc họp | Các cuộc họp người dùng đã tham gia |
| Phòng họp | Tập trung tác vụ hậu meeting & quản lý: xem lại/truy vấn transcript, hỏi AI, xem, tạo lại và xuất biên bản PDF (vẫn giữ live WebSocket khi mở cuộc họp đang ghi) |

Build bằng `@opennextjs/cloudflare`. Entry Worker tùy biến chuyển `/v1/*`, gồm cả WebSocket, sang backend trước khi vào Next.js. Trình duyệt chỉ dùng đường dẫn tương đối.

## 6. Dữ liệu (D1)

```mermaid
erDiagram
    meetings ||--o{ participants : "có"
    meetings ||--o{ utterances : "gồm"
    meetings ||--o{ summaries : "có"

    users {
        text discord_id PK
        text username
        text avatar_url
        text created_at
        text last_login_at
    }
    meetings {
        text id PK
        text guild_id
        text guild_name
        text channel_id
        text channel_name
        text started_by
        text status
        text started_at
        text ended_at
    }
    participants {
        text meeting_id PK,FK
        text discord_id PK
        text display_name
        text first_joined_at
        text last_left_at
    }
    utterances {
        integer id PK
        text client_id UK
        text meeting_id FK
        text speaker_id
        text content
        text started_at
        text ended_at
    }
    summaries {
        integer id PK
        text meeting_id FK
        text content
        text model
        text created_at
    }
```

- ID Discord lưu và truyền **dạng chuỗi** (Snowflake), vì lớn hơn giới hạn số nguyên chính xác của JavaScript.
- `meetings.id` dùng UUID/ULID; thêm `guild_name`, `channel_name`, `started_by`, `status` (`recording | ended`) để hiển thị danh sách cuộc họp.
- Tách `participants` khỏi `users` (không FK `participants.discord_id -> users.discord_id`) vì người trong kênh voice có thể chưa từng đăng nhập web; mỗi `(meeting_id, discord_id)` chỉ giữ 1 dòng đơn giản (`first_joined_at`, `last_left_at`).
- Ghi nhận người có mặt theo 3 lớp: snapshot khi mở cuộc họp (`POST /bot/v1/meetings`), cập nhật khi vào/ra kênh voice (`POST /bot/v1/meetings/{id}/participants`), và upsert phòng hờ (`ON CONFLICT DO NOTHING`) khi nhận utterance.
- `utterances.client_id` chống ghi trùng khi bot gửi lại.
- Thời gian lưu dạng ISO 8601 (UTC). Transcript lưu **vĩnh viễn** trên D1 (không tự xóa).
- 3 index bắt buộc: `participants(discord_id, meeting_id)`, `utterances(meeting_id, started_at)`, `summaries(meeting_id, created_at DESC)`.

## 7. Giao diện

| Method, đường dẫn | Ai gọi | Xác thực | Việc |
|---|---|---|---|
| `POST /bot/v1/meetings` | bot | bot token | Mở cuộc họp (kèm tên server/kênh và danh sách người đang trong voice) |
| `POST /bot/v1/meetings/{id}/participants` | bot | bot token | Ghi nhận người vào/ra kênh voice |
| `POST /bot/v1/meetings/{id}/utterances` | bot | bot token | Gửi một câu (wav, `utteranceId`, người nói, thời gian) |
| `POST /bot/v1/meetings/{id}/end` | bot | bot token | Đóng cuộc họp và tạo biên bản |
| `GET /v1/auth/login`, `GET /v1/auth/callback` | trình duyệt | công khai | Đăng nhập |
| `GET /v1/meetings` | trình duyệt | JWT | Danh sách |
| `GET /v1/meetings/{id}/utterances` | trình duyệt | JWT + quyền | Lịch sử |
| `GET /v1/meetings/{id}/ws` | trình duyệt | JWT + quyền | Nhận câu mới |
| `GET /v1/meetings/{id}/summary` | trình duyệt | JWT + quyền | Xem biên bản |
| `POST /v1/meetings/{id}/summary` | trình duyệt | JWT + quyền | Tạo lại biên bản |
| `POST /v1/meetings/{id}/ask` | trình duyệt | JWT + quyền | Hỏi AI |
| `GET /v1/health` | giám sát | công khai | Kiểm tra sống |

Bot nằm ngoài Cloudflare nên `/bot/v1` **công khai trên internet** và chỉ được bảo vệ bằng token.

## 8. Luồng chạy

### 8.1 Ghi và hiện transcript

```mermaid
sequenceDiagram
    participant D as Discord
    participant O as bot
    participant A as backend
    participant W as Workers AI
    participant P as D1
    participant R as MeetingRoom
    participant B as trình duyệt

    D->>O: audio của một người
    O->>O: cắt câu
    O->>A: POST utterances (wav)
    A->>W: transcribe
    W-->>A: text
    A->>P: lưu (bỏ qua nếu trùng client_id)
    A->>R: câu mới
    R-->>B: đẩy qua WebSocket
    A-->>O: 201
```

Sau khi backend trả `201`, bot đăng `text` vừa nhận vào Thread của cuộc họp (gộp/sửa tin gần nhất theo người nói để tránh rate-limit Discord). Nếu Workers AI lỗi, backend trả 503 và bot gửi lại. Nếu hết hạn mức ngày, backend trả 429, bot dừng gửi và báo trong kênh.

Các câu có thể về không đúng thứ tự, nên web sắp xếp theo `started_at`.

### 8.2 Tạo biên bản khi họp xong

```mermaid
sequenceDiagram
    participant O as bot
    participant A as backend
    participant P as D1
    participant G as Gemini
    participant B as trình duyệt

    O->>O: /stop, gửi hết câu còn trong hàng đợi
    O->>A: POST end
    A->>P: đóng cuộc họp, đọc câu nói và tên người nói
    A->>G: prompt kèm transcript
    G-->>A: biên bản
    A->>P: lưu
    A-->>O: kết quả
    O->>O: đăng link vào kênh
    B->>A: GET summary
    A-->>B: biên bản
    B->>B: xuất PDF
```

Gemini lỗi thì cuộc họp vẫn đóng và transcript còn nguyên; bot đăng link, người dùng bấm tạo lại trên web. "Hỏi AI" là chức năng riêng, dùng được cả trong lúc họp.

## 9. Triển khai

Service nào chạy ở đâu: xem [PLAN.md](PLAN.md#service-nào-deploy-ở-đâu).

**Cloudflare:** cấu hình bằng `wrangler` cho từng Worker (binding D1, Durable Object, Workers AI, service binding). Secret đặt bằng `wrangler secret`. Schema D1 quản bằng file migration.

**kind:**

| Đối tượng k8s | Dùng cho |
|---|---|
| Deployment (1 replica, `Recreate`) | `bot` |
| Secret | Discord token, bot token |
| ConfigMap | URL backend, tham số cắt câu |

- Bot chỉ kết nối đi ra nên không cần Service hay gateway.
- Một replica vì hai bot cùng token sẽ xử lý trùng.
- Image nạp bằng `kind load`, về sau lấy từ GHCR.
- Container chạy non-root, có resource request, limit và liveness probe.
- Lệnh luôn chỉ định context `kind-recapio`.

## 10. Bảo mật

| Mối lo | Biện pháp |
|---|---|
| API công khai từ lần deploy đầu | Có xác thực trước khi deploy, không để endpoint mở |
| Người lạ đọc transcript | JWT và kiểm tra người tham gia ở mọi endpoint |
| Giả mạo câu nói, tốn hạn mức AI | Bot token dài, ngẫu nhiên; giới hạn kích thước request |
| Lộ secret | `wrangler secret`, `.env` gitignore, SOPS cho k8s |
| CSRF | Cookie `SameSite=Lax`, cùng một origin |
| XSS từ nội dung AI | Làm sạch HTML trước khi xuất PDF |
| Ghi âm không đồng ý | Bot thông báo khi ghi (F2) |

## 11. Vận hành

- **Log:** Workers Logs cho Worker, stdout cho bot; kèm `meetingId`, `utteranceId`.
- **Metrics:** CPU time và lỗi của Worker, số phút audio đã dùng, độ trễ gửi của bot.
- **Sao lưu:** `wrangler d1 export`.
- **CI/CD:** GitHub Actions deploy Worker bằng `wrangler`, build image bot; Argo CD kéo manifest về kind.

## 12. Quyết định kiến trúc

| # | Quyết định | Lý do | Đánh đổi |
|---|---|---|---|
| D1 | Nhận dạng theo từng câu, không streaming | Đơn giản, không tự nuôi model | Chữ hiện sau khi nói xong |
| D2 | Workers AI Whisper large-v3-turbo | Free, không cần GPU | Có hạn mức |
| D3 | Đưa tối đa lên Cloudflare | Yêu cầu của chủ dự án; không phải nuôi server | Phụ thuộc một nhà cung cấp; k8s chỉ còn một service |
| D4 | Backend TypeScript (Hono) trên Workers | Spike 1.1 đo Python Worker tốn 38 ms CPU median (>10 ms free) | Khác ngôn ngữ với bot Python |
| D5 | D1 thay Postgres, Durable Objects thay hub trong bộ nhớ | Đi cùng Workers | Viết lại phần dữ liệu và realtime |
| D6 | Bot Python `py-cord` trên kind, 1 replica | Voice cần UDP; vẫn luyện được k8s | Máy local phải bật; **chưa kiểm chứng** DAVE |
| D7 | Gọi model và LLM chỉ từ backend | Secret và xác thực ở một chỗ | Backend nhiều việc hơn |
| D8 | HTTP, không dùng message queue | Tải rất nhỏ | Không bền qua lần khởi động lại của bot |

## 13. Rủi ro

| Rủi ro | Ảnh hưởng | Ứng phó |
|---|---|---|
| Không nhận được audio qua DAVE | Dự án không chạy | Làm thử đầu tiên với 2–3 người nói; dự phòng `discord.js` |
| Next.js render phía server vượt 10 ms CPU | Trang lỗi | Ưu tiên trang tĩnh, lấy dữ liệu ở client |
| Tiếng Việt chen tiếng Anh nhận sai nhiều | Biên bản kém | Thử giọng thật; dự phòng VietNote |
| Hạn mức free thay đổi, model bị ngừng | Ngừng một chức năng | Tên model cấu hình được, có giao diện `Transcriber` |
| UDP từ pod trong kind trên WSL2 không ổn | Bot không chạy trong cụm | Chạy bot bằng Docker ngoài cụm |

## 14. Quyết định bổ sung đã chốt

- **ASR / Ngôn ngữ:** Không tập trung tinh chỉnh ASR; dùng thẳng Workers AI (`whisper-large-v3-turbo`), giữ interface `Transcriber` gọn để thay nếu cần.
- **Quyền xem transcript:** Chỉ người từng có mặt trong kênh voice lúc ghi (xác định qua bảng `participants`).
- **Thời gian lưu transcript:** Lưu vĩnh viễn trên Cloudflare D1 (SQLite), không tự xóa.
