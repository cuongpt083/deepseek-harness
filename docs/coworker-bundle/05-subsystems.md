# 05. Các subsystem còn lại của coworker

Baseline: HEAD `b8525312b`. Tag: [V] = đã đọc đoạn mã trong phiên này; [H] = suy từ tên, docstring hoặc cấu trúc, chưa đọc thân hàm đủ để khẳng định. Chương này chỉ mô tả ở mức trách nhiệm. Tên và vị trí nằm ở Phụ lục truy vết.

Phần lớn các subsystem dưới đây mới được đối chiếu ở mức tên và docstring. Mọi khẳng định về hành vi trong chương này là [H] trừ khi ghi khác.

## 1. Phòng và agent con

- Mỗi phòng (room) là một không gian chứa nhiều agent. Trạng thái phòng được lưu trong thư mục `.coworker/rooms` thuộc workspace. [V]
- Agent có thể được ủy thác việc (delegation) từ phòng, và có công cụ đọc trạng thái phòng. [V] tên công cụ; luồng xử lý: [H].
- Có hàng đợi và bộ lập lịch cho phòng, cùng logic tiếp tục phòng bị gián đoạn. [H] theo tên; chưa đọc thân.
- Mỗi agent có thư mục nhà riêng, bộ kỹ năng và tập công cụ lọc theo mẫu cho phép. [H] theo tên.
- Bốn công cụ gửi cho LLM thuộc nhóm phòng và agent: `agents_list`, `room_delegate`, `room_state` (nhóm phòng), `agent_notes` (ghi chú riêng của agent). [V] tên, đối chiếu hai tập hằng tên công cụ (xem Phụ lục truy vết). Logic: [H].

## 2. Trình duyệt (bsk) và phiên web

- Bốn công cụ trình duyệt: mở phiên, thao tác trang, đọc trang, tương tác. [V] tên.
- Có daemon quản lý bsk (khởi động, bảo đảm đang chạy, dừng, trạng thái). [V] tên; hành vi: [H].
- Có chính sách URL (chặn theo host, chế độ theo host). [V] tên; danh sách chặn cụ thể: [H].
- Có registry phiên do coworker sở hữu, và nhận biết phiên đã kết thúc theo nhiều lý do. [V] tên; chi tiết lý do: [H] (đã biết ba lý do được nhắc trong ghi chú của dự án, cần đối chiếu lại).
- Client web Gemini và client vẽ ảnh dùng bsk; có pacing và ledger sử dụng theo giờ/ngày. [V] tên.
- Trình duyệt mặc định tắt (`coworker.browser.enabled=false`). Daemon bsk không tự khởi động (`auto_start_daemon=false`): daemon là tiến trình riêng sống lâu hơn ứng dụng nên việc bật do người dùng quyết. [V] đọc khai báo cấu hình.
- Giới hạn mặc định của phiên trình duyệt: tối đa 2 phiên mỗi khóa, 5 phiên tổng, nhàn rỗi 30 phút thì dọn, mỗi lệnh 120 giây; chặn mặc định gmail/outlook; persona được tương tác: marketer, designer, sales. [V] đọc khai báo cấu hình; cách áp dụng khi chạy: [H].
- Trần dùng phiên web Gemini mặc định: trả lời 20 lượt/giờ và 120 lượt/ngày; vẽ ảnh 20 ảnh/giờ và 100 ảnh/ngày (một yêu cầu `count=N` tốn N suất); khoảng cách tối thiểu giữa các lượt 3 giây cộng jitter 2 giây. [V] đọc khai báo cấu hình; điểm ép trần khi chạy: [H].

## 3. Obscura (trình duyệt headless qua CDP)

- Bốn công cụ phiên, trang, đọc, thao tác. [V] tên.
- Chặn địa chỉ IP riêng ở mức literal. [V] tên; phạm vi kiểm: [H]. Khóa cấu hình `allow_private_network` mặc định `false`. [V]
- Có vòng dọn phiên nhàn rỗi. [V] tên. Mặc định nhàn rỗi 15 phút, tối đa 1 phiên mỗi khóa và 8 phiên tổng. [V] khai báo cấu hình.
- Mặc định tắt (`coworker.obscura.enabled=false`); chạy JavaScript tùy ý (`evaluate_enabled`) cũng tắt; chụp màn hình bật; `stealth` và `obey_robots` đều tắt. [V] đọc khai báo cấu hình; cần cài binary riêng theo ghi chú trong cấu hình. [V] comment.

## 4. Lập trình (coding)

- Một công cụ `coding_agent` làm đầu vào cho luồng lập trình. [V] hằng tên.
- Luồng lập trình mặc định tắt (`coworker.coding.enabled=false`); giá trị backend mặc định chỉ có thể là `pi`, và tên cũ `agy` được chuyển thành `pi` kèm cảnh báo. [V] đọc khai báo cấu hình.
- Có module backend `pi` (RPC) và `jsonl` (tiến trình con). Hàm chọn backend chỉ nhận tên `pi`, báo lỗi với mọi tên khác. [V] (xem Phụ lục truy vết). Backend `jsonl` vì vậy không được chọn qua hàm này; cách nó được dùng khác: [H]. Giao thức chi tiết: [H].
- Có sandbox theo nền tảng (macOS seatbelt, WSL). [V] tên; hành vi theo nền tảng: [H].
- Chụp snapshot manifest trước và sau khi chạy, có khôi phục. [V] tên; logic so sánh: [H].
- Có lệnh khởi tạo repo và lệnh kiểm tra môi trường (doctor). [V] tên.
- Có lớp task và registry task; task bị gián đoạn được thông báo lại khi phục hồi. [V] tên.

## 5. Context

- Tỉa context theo hai mức (soft trim, hard clear). [V] tên; ngưỡng: [H].
- Tối ưu payload và phân loại "rác" trong context. [V] tên; quy tắc phân loại: [H].
- Giữ cache ấm (keep-warm): có đánh giá, có runner, có hủy. [V] tên; thời điểm gửi ping so với turn thật: [H].
- Chính sách TTL cache theo họ nhà cung cấp, có kiểm hỗ trợ TTL một giờ. [V] tên.
- Đếm metrics trong bộ nhớ theo lời gọi. [V] tên.
- Công cụ đánh dấu context là đã bỏ đi (`mark_context_wasted`). [V] tên.

## 6. Xử lý ảnh

- Năm công cụ: đọc chú thích vùng, sửa ảnh, ghép ảnh, vẽ chữ, lưu phiên bản. [V] tên.
- Chú thích vùng được phân tích từ dữ liệu người dùng đánh dấu. [V] tên; định dạng: [H].
- Phiên bản ảnh được lưu và có dọn bản cũ. [V] tên; đường dẫn lưu: [H].
- Ảnh có thể lưu ra workspace. [V] tên.

## 7. Ghi có duyệt (staged writes)

- Một công cụ `file_write_staged` tạo đề xuất ghi, chưa ghi thật. [V] tên.
- Mặc định tắt (`coworker.staging.enabled=false`). [V] đọc khai báo cấu hình.
- Mỗi đề xuất là một file JSON riêng trong `.coworker/staged`. Ghi bằng file tạm rồi đổi tên đè lên file đích, nên một lần ghi không để lại file dở. Khi đọc, file hỏng do tiến trình bị giết bị bỏ qua thay vì làm hỏng cả danh sách. [V]
- Bốn trạng thái: chờ duyệt, đã chấp nhận, đã từ chối, bị thay thế. [V]
- Đề xuất bị từ chối nếu nội dung không phải chuỗi (400), lớn hơn 5 MiB (413), đường dẫn là thư mục (400) hoặc nằm ngoài dự án (403). [V]
- Đề xuất ghi đè file đã có phải kèm phiên bản đã đọc; thiếu phiên bản hoặc file đã đổi từ lúc đọc thì bị từ chối (409) và trả phiên bản hiện tại. [V]
- Đề xuất mới cho cùng đường dẫn đánh dấu mọi đề xuất chờ duyệt cũ của đường dẫn đó là bị thay thế. [V]
- Danh sách chờ duyệt xếp mới nhất trước và gắn cờ "cũ" khi file đã đổi so với phiên bản gốc của đề xuất. [V]
- Chấp nhận cho phép ghi một phần: người dùng gửi nội dung đã ghép từ các phần giữ lại, ghi với cùng kiểm tra phiên bản; nội dung phần ghi được lưu kèm bản ghi. Nếu file đã đổi thì báo 409 (đề xuất cũ). [V]
- Bước thay thế đề xuất cũ là đọc-sửa-ghi từng file không có khóa trong đoạn mã đã đọc, nên hai tiến trình đề xuất cùng lúc cho một đường dẫn có thể không loại trừ nhau. [V] cho đoạn mã đã đọc; "không có cơ chế khóa nào ở tầng khác" vẫn là [H].
- Có các thao tác ở lớp công cụ: chụp baseline, giữ, bỏ; chặn đường dẫn bị khóa. [V] tên; logic: [H].

## 8. Số liệu (metrics)

- Lưu bằng SQLite trong thư mục dữ liệu của ứng dụng. [V] vị trí tệp.
- Có bốn bảng: số liệu chung, lần chạy lập trình, kết quả tool và lời gọi advisor. [V] đọc câu lệnh tạo bảng.
- Phân loại lỗi tool thành các nhóm. [V] tên hàm; danh sách nhóm: [H].
- Dữ liệu được giữ theo cửa sổ 30 ngày. [V] theo docstring; cơ chế dọn: [H].

## 9. Khối khác

- Persona: chọn persona theo session và cấu hình. [V] tên.
- Chỉ thị (directives): các đoạn prompt có điều kiện. [V] tên.
- Hai lớp API cho WebUI: một cho cài đặt, một cho các thao tác theo session (advisor, keep-warm, context, persona, coding). [V] tên.

## 10. Kiểm thử

Khoảng 118 file test nhắc tới `coworker`, đếm bằng grep. Các nhóm chính gồm phòng, ghi có duyệt, số liệu, keep-warm, xử lý ảnh, trình duyệt và obscura. [V] số lượng và tên file; ánh xạ từng test với hành vi: [H], chưa làm.

## 11. Câu hỏi mở

- Thứ tự giữa ping keep-warm và turn thật khi cùng nhà cung cấp: [H].
- Cách cân bằng tải giữa các agent trong phòng: [H].
- Hai tiến trình đề xuất đồng thời cho cùng đường dẫn có thể làm mất một dấu "bị thay thế" hay không: [H], chưa tái hiện.

## Phụ lục truy vết

| Subsystem | Vị trí tiêu biểu |
|---|---|
| Phòng: thư mục lưu | `nanobot/coworker/room/store.py:31–32` [V] |
| Công cụ trình duyệt | `nanobot/coworker/browser/tools.py:28–31` [V] (đọc tên hằng) |
| Công cụ obscura | `nanobot/coworker/obscura/tools.py:34–37` [V] (đọc tên hằng) |
| Công cụ lập trình | `nanobot/coworker/coding/tools.py:20` [V] |
| Ghi có duyệt: công cụ | `nanobot/coworker/staged/tools.py:14` [V] |
| Phòng: tập tên công cụ | `nanobot/coworker/room/tools.py:25` [V] |
| Agent: tập công cụ luôn bật | `nanobot/coworker/agents/toolset.py:22` [V] |
| Lập trình: hàm chọn backend chỉ nhận `pi` | `nanobot/coworker/coding/backends/base.py:172–180` [V] |
| Cấu hình lập trình mặc định tắt, backend `pi` | `nanobot/coworker/config.py:235–237` [V] |
| Cấu hình staging/ảnh/trình duyệt mặc định tắt | `nanobot/coworker/config.py:292–295`, `:298–301`, `:306–309` [V] |
| Trần phiên trình duyệt và trần web Gemini | `nanobot/coworker/config.py:316–344` [V] |
| Obscura mặc định tắt | `nanobot/coworker/obscura/config.py:20–21` [V] |
| Obscura: giới hạn phiên | `nanobot/coworker/obscura/config.py:27–28` [V] |
| Ghi có duyệt: đề xuất, thay thế đề xuất cũ | `nanobot/coworker/staged/store.py:87–141` [V] |
| Ghi có duyệt: thư mục | `nanobot/coworker/staged/store.py:21`, `:39` [V] |
| Ghi có duyệt: ghi record | `nanobot/coworker/staged/store.py:63–68` [V] |
| Công cụ đánh dấu context | `nanobot/coworker/context/tools.py:19` [V] |
| Số liệu: vị trí SQLite | `nanobot/coworker/metrics_store/__init__.py:62–63` [V] |
| Số liệu: bốn bảng | `nanobot/coworker/metrics_store/store.py:193`, `:220`, `:240`, `:253` [V] |

Tên hàm và lớp thuộc các subsystem (theo tên, chưa đọc thân): room (`RoomActor`, `Delegation`, `maybe_start_room_run`, `resume_room`, `RoomQueueStore`); agents (`AgentRuntime`, `GuestHook`, `init_agent`, `apply_policy`); browser (`start_daemon`, `ensure_daemon`, `PolicyError`, `BrowserSessionRegistry`); websession (`BskWebSessionClient`, `PacingPolicy`, `UsageLedger`); obscura (`CdpConnection`, `idle_reaper_loop`, `is_private_ip_literal`); coding (`SandboxPolicy`, `take_snapshot`, `diff_manifest`, `restore`, `plan_init`, `run_doctor`, `TaskRegistry`); context (`prune_context_messages`, `optimize_payload`, `CacheTtlPolicy`, `keepalive.evaluate`); image (`parse_annotations`, `composite`, `save_version`); metrics (`MetricRow`, `classify_tool_error`); khác (`resolve_persona`, `update_coworker_settings`, `coworker_metrics_payload`). Số lượng và chữ ký đầy đủ xem `08-phu-luc-inventory.md`.
