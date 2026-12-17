# 00. Thiết kế tái lập: Workflow engine, Advisor, LLM proxy trên DeepSeek Harness

Mục tiêu: mô tả hành vi, trạng thái, bất biến, hợp đồng và điểm nối để dựng bộ tính năng tương tự trên DeepSeek Harness (`dsh`). Không phải bản dịch mã. Tên Python và `file:line` chỉ nằm trong phụ lục truy vết.

## 1. Nguồn và tag

- Hành vi gốc: NGTutorBot, nanobot, HEAD `b8525312b`.
- Harness đích: `deepseek-ai/deepseek-harness` (TypeScript, plugin trên Cordis). Đọc qua tài liệu GitHub, chưa clone, chưa chạy. Tag [D].
- [V]: đã đọc đoạn mã đó đầy đủ trong phiên này.
- [H]: suy từ tên, docstring hoặc phần đã đọc nhưng bị cắt; cần đọc lại.
- [D]: lấy từ tài liệu của harness đích.
- [A]: giả định hoặc quyết định cần người dùng xác nhận.

## 2. Nguyên tắc chung (áp dụng cho cả ba)

1. Mã quyết định trạng thái, luật định tuyến và ngân sách. Mô hình chỉ thực hiện công việc của một bước và báo kết quả dạng có cấu trúc. [H]
2. Lỗi được kiểm trước khi đổi trạng thái. Kết quả bị từ chối để run ở trạng thái dùng lại được. [H]
3. Thông điệp lỗi là một phần hợp đồng, hiển thị nguyên văn cho mô hình. [H]
4. Mọi ghi trạng thái đi qua một đường duy nhất, và bản ghi đầy đủ nằm trên đĩa hoặc trong session log. [H]

## 3. Ba tính năng

| Thứ tự triển khai | Tính năng | Chương | Độ chắc |
|---|---|---|---|
| 1 | Workflow engine (máy trạng thái thuần, không I/O) | 03 (đã viết lại) | [V] engine, format, driver, registry đã đọc đầy đủ; lưu run không fsync |
| 2 | Advisor (tư vấn bên thứ hai, ngân sách, cổng hoàn tất) | 02 (đã viết lại) | [V] chính sách nhịp, admit, sổ ghi, cổng, và §7 (cuộc gọi tư vấn, state, evidence, nhận diện lặp lỗi, checkpoint) theo tag của chương 02; việc đối chiếu lại thân hàm không làm trong phiên này |
| 3 | LLM proxy (HTTP tương thích OpenAI/Anthropic, khóa, định tuyến, ngân sách) | 04 (đã viết lại) | [V] khóa, budget, router, luồng hoàn tất, máy chủ; [H] context, surfaces, usage, models (chưa đọc) |

## 4. Điểm nối trên DeepSeek Harness [D]

Đối chiếu từ tài liệu kiến trúc của harness đích, không kiểm bằng mã:

| Nhu cầu | Điểm nối đề xuất | Ghi chú |
|---|---|---|
| Lưu run và trace bền | `ctx.sessions` + session event (log bền, bổ sung dần) | Run có thể là một loại session event. Lựa chọn này [A]. |
| Chèn prompt cho từng bước | `agent/pre-step` (waterfall, phải gọi `next()`) | Có thể chấp nhận, từ chối hoặc viết lại tin nhắn đã nhận. |
| Chốt lượt khi mô hình dừng | `agent/turn-stopping` (serial, không có `next()`) | Nơi parse đầu ra bước và gọi engine. Muốn tiếp tục lượt thì gọi `agent.steer()`; không có steering thì lượt đóng [V docs/subsystems/core.md:1067]. |
| Thêm ngữ cảnh cho request kế tiếp | `agent.inject()` | Rơi vào request được nhận kế tiếp [V docs/architecture.md:161]. |
| Kiểm soát gọi tool (advisor, quyền) | `tools/pre-execute` | Dùng để gắn chính sách. |
| Ngân sách theo agent | `agent.ctx` (đăng ký có phạm vi) | [D] |
| Chia sẻ kết nối LLM cho client ngoài trong LAN | route trên `dsh-host-webserver` + `ctx.llm.stream` | Xem `04` §7 và `09` §2. Bind IP LAN cụ thể, không wildcard [V README webserver]. |
| Tạo, khôi phục, fork agent | `ctx.agents` | Dùng cho bước có agent con [A]. |
| Cấu hình | profile + bundle + `cordis.patch.yml`, `dsh --profile <tên> --dump-config` | [D] |

Lưu ý [D]: `agent/request` được ghi là deprecated cho việc điều chỉnh control. Không dùng nó cho điều khiển bước.

## 5. Điều chưa xác minh (tổng hợp)

- Ngữ nghĩa giữ chỗ ngân sách (reservation) khi nhiều request đồng thời. [V] phần đuôi: `commit_tokens` ghi sau phản hồi, `_save` ghi đè cả file và nuốt lỗi (`budget.py`). [H] vị trí `check_budget` trước lời gọi (đoạn đó bị cắt). Cần quyết định trước khi xây.
- Có lưu run trong session log hay trong file riêng. [A]
- Ngữ nghĩa cổng người dùng (human gate) khi người dùng trả lời trước khi bước được mở. [H]
- Mount hai listener hay profile riêng cho proxy; cách xác thực khóa API trên route; xử lý "model-visible ⟺ logged" cho request ngoài: `09` P14–P16. [A]
- Sổ lỗi gốc và hành vi sửa cho 02–05: `09`.

Trạng thái: 02, 03, 04 đã viết lại theo hướng hành vi, có phụ lục truy vết; `check_cites.py` exit 0 với 99 trích dẫn [V]. Các phần chưa đọc được ghi rõ trong từng chương.
