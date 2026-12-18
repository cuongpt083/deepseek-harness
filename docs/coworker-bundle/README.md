# Coworker, Workflow và LLM Proxy: tài liệu hành vi tái lập

## 1. Phạm vi

Bộ tài liệu mô tả hành vi ba khối đã có trong nanobot (repo NGTutorBot), để dựng bản tương đương trên DeepSeek Harness (`dsh`):

- `nanobot/coworker/`: advisor, phòng và agent con, trình duyệt, obscura, lập trình, ảnh, context, ghi có duyệt, số liệu, và lớp điều phối.
- `nanobot/coworker/workflows/`: engine workflow dạng đồ thị bước.
- `nanobot/llm_proxy/`: server HTTP tương thích OpenAI và Anthropic.
- `nanobot/providers/anthropic_oauth.py` và `nanobot/providers/patcher/`: OAuth Anthropic và patcher outbound; không mở rộng sang provider khác.

Đây không phải đặc tả yêu cầu. Đây là kết quả truy ngược từ mã nguồn. Tài liệu viết theo hành vi và trạng thái; tên Python và vị trí `file:line` chỉ nằm trong phụ lục truy vết của từng chương.

## 2. Baseline bằng chứng

- Repo: checkout NGTutorBot (fork riêng, không công khai); các script trong `tools/` nhận đường dẫn qua biến môi trường `NGTUTORBOT_REPO`
- HEAD khi khảo sát: `b8525312b2a2dc836698c86f0604c0c34c80ad29`
- Mọi trích dẫn `file:line` chỉ đúng với SHA này.
- Worktree lúc khảo sát: ` M .gitignore` (thay đổi của người dùng, không thuộc bộ tài liệu).

## 3. Phương pháp

1. Quét AST (stdlib) trên snapshot baseline của `nanobot/coworker`, `nanobot/llm_proxy`, `nanobot/providers/anthropic_oauth.py` và `nanobot/providers/patcher/*.py`. Kết quả do `tools/gen_inventory.py` sinh ra, ghi ở `08-phu-luc-inventory.md`.
2. Grep tên hằng công cụ, route HTTP, khóa cấu hình và đường dẫn lưu trữ.
3. Đọc thân hàm có chọn lọc tại các điểm quyết định: engine workflow, driver, registry, ngân sách, usage, router, hook, cấu hình.
4. Mọi mục không đọc thân hàm được ghi rõ là chưa đọc.

Không có chương nào được sinh từ bản nháp, plan hay proposal trong `docs/coworker/`. Thư mục đó chỉ được dùng làm **ý định**. Mâu thuẫn với mã được ghi ở chương 07; mã được ưu tiên.

## 4. Chú thích tag

- **[V]**: đã đọc đoạn mã đầy đủ trong phiên, hoặc đã kiểm bằng grep/AST, có `file:line` hoặc vị trí cụ thể.
- **[H]**: suy ra từ tên, docstring hoặc cấu trúc; chưa đọc thân hàm đủ để khẳng định.
- **[A]**: giả định cần người dùng xác nhận.
- **[D]**: lấy từ tài liệu của harness đích (DeepSeek Harness, `deepseek-ai/deepseek-harness`), không kiểm bằng mã cục bộ. Dùng trong `00-thiet-ke-tai-lap.md`.

Quy tắc: một docstring hay tên hàm chỉ chứng minh "module khai báo X", không chứng minh hành vi. Hành vi chỉ được tag [V] khi đã đọc thân hàm. Trích dẫn `file:line` trong chương chỉ được gắn [V] khi dòng đã được đọc tại baseline; `tools/check_cites.py` kiểm điều này cho các trích dẫn có dạng đường dẫn đầy đủ trong dấu backtick.

## 5. Cấu trúc bộ tài liệu

| File | Nội dung |
|---|---|
| `README.md` | Phạm vi, phương pháp, tag, baseline (file này) |
| `00-thiet-ke-tai-lap.md` | Thiết kế tái lập trên DeepSeek Harness: điểm nối, bất biến, điều chưa xác minh |
| `01-kien-truc-tong-quan.md` | Coworker gắn vào vòng đời agent như thế nào |
| `02-advisor.md` | Tool advisor, chính sách nhịp, sổ ghi, ngân sách, cổng hoàn tất |
| `03-workflows.md` | Định dạng, engine, driver, registry, lưu run |
| `04-llm-proxy.md` | Server, router, engine, ngân sách, usage, khóa |
| `05-subsystems.md` | Các subsystem còn lại của coworker (mức trách nhiệm) |
| `06-giao-dien.md` | CLI, cấu hình, route HTTP, công cụ gửi cho LLM, WebUI |
| `07-phat-hien-va-khoang-trong.md` | Mâu thuẫn, khoảng trống, việc chưa đọc |
| `08-phu-luc-inventory.md` | Sinh tự động từ AST, không sửa tay |
| `10-muc-tieu-va-ac.md` | Mục tiêu (aim) và điều kiện nghiệm thu (AC) cho bản dựng; độc lập với codebase `dsh` |
| `09-thiet-ke-sua-loi.md` | Sổ lỗi gốc → hành vi mới → điểm nối `dsh` → phép kiểm, cho 02–05 |
| `11-anthropic-oauth-patcher.md` | OAuth Anthropic và patcher outbound, hành vi và cảnh báo |
| `12-pham-vi-va-lo-trinh-v1.md` | Quyết định phạm vi/lộ trình v1, hành vi context/keep-warm đã chốt, AC-90..AC-96 |
| `13-ke-hoach-trien-khai-v1.md` | Kế hoạch triển khai v1 và v1.1: giai đoạn, đầu ra, phụ thuộc, tiêu chí, cổng kiểm |
| `14-thiet-ke-p0.md` | Thiết kế P0: bố cục package, cấu hình, event/projection, spike keep-warm, thiết kế workflow/advisor và kế hoạch kiểm thử |
| `15-thiet-ke-optimizer-v1.1.md` | Thiết kế P5.0: event + message projection cho optimizer, prompt-section freeze, token-meter/compaction và ràng buộc AC-96 |
| `16-thiet-ke-ui-settings-coworker.md` | Thiết kế trang Coworker trong Settings: package client chuyên biệt, tab cấu hình, Host settings exposure và ranh giới activation |
| `17-ke-hoach-trien-khai-ui-settings-coworker.md` | Kế hoạch triển khai `ui-settings-coworker`: phase, công việc, phụ thuộc, kiểm thử và quyết định mở |
| `tools/gen_inventory.py` | Sinh phụ lục 08 |
| `tools/check_cites.py` | Kiểm trích dẫn `file:line` có tag [V] |

## 6. Giới hạn đã biết

- Không đọc hết thân hàm của mọi module. Với module chỉ có danh sách hàm, mô tả là chữ ký, không phải hành vi.
- Chưa ánh xạ từng test case với hành vi; chỉ đếm số file test nhắc tới từng khối.
- Chưa kiểm chứng chạy thực tế: không khởi động server, không gọi nhà cung cấp, không chạy workflow. Test giả lập không chứng minh Anthropic thật chấp nhận request.
- Chương 11 là bản khảo sát có giới hạn; chưa xác minh đầy đủ SSE bất thường, runtime dsh hay quyền sử dụng subscription OAuth. Không khảo sát các provider khác.
