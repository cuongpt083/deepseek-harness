# 04. LLM proxy: hành vi, trạng thái, bất biến và hợp đồng

Baseline: HEAD `b8525312b`. Đặc tả hành vi để tái lập trên DeepSeek Harness (`dsh`, xem `00` §4). Không chứa tên hàm hay mã. Mọi khẳng định [V] đã được đối chiếu với đoạn mã đã đọc đầy đủ; vị trí `file:line` nằm ở Phụ lục A.

Tag: [V] đã đọc đoạn mã đầy đủ; [H] suy từ cấu trúc hoặc chưa đọc; [A] quyết định cần người dùng xác nhận; [D] lấy từ tài liệu harness đích.

Phạm vi đã đọc và phạm vi chưa đọc:
- Đã đọc đầy đủ: quản lý khóa, hạn mức (budget), router, luồng hoàn tất (completion), máy chủ HTTP (xác thực, route, vòng đời).
- Đã đối chiếu thêm các nhánh tối ưu ngữ cảnh, vòng giữ ấm cache, ghi và tổng hợp usage, lọc danh sách model và xử lý lỗi hạn mức trên hai giao diện HTTP. Phạm vi chưa kiểm nằm ở §8.

## 1. Vai trò

Proxy là một server HTTP trên máy, cho phép client bên ngoài (SDK, công cụ tương thích OpenAI hoặc Anthropic) dùng các nhà cung cấp mô hình đã cấu hình trên máy đó, với khóa do người vận hành cấp. [V]

Ba trách nhiệm chính: xác thực khóa, định tuyến model tới nhà cung cấp, kiểm soát và ghi nhận ngân sách token. [V]

## 2. Khóa (key)

- Khóa nằm trong cấu hình proxy. Chỉ lưu băm SHA-256 của bí mật (không có muối); bí mật thô chỉ hiện một lần khi tạo hoặc tái tạo. [V]
- Bí mật có tiền tố cố định và phần ngẫu nhiên URL-safe 32 byte. Hiển thị gợi ý chỉ gồm tiền tố và 4 ký tự cuối. [V]
- Mỗi khóa có: id, tên, băm, gợi ý, trạng thái bật/tắt, thời điểm tạo, danh sách nhà cung cấp cho phép (tùy chọn), danh sách model cho phép (tùy chọn), ngân sách (tùy chọn), cờ bypass Anthropic (tùy chọn). [V]
- Xác thực: không có bí mật → `missing`; băm không khớp mọi khóa → `invalid`; khớp khóa bị tắt → `disabled`; khớp khóa đang bật → thành công. So sánh băm bằng so sánh thời gian hằng số. [V]
- Quy tắc cho phép nhà cung cấp: nếu khóa có danh sách nhà cung cấp, chỉ nhà cung cấp trong danh sách được dùng. Nếu không, và có danh sách model, thì so với model yêu cầu. Nếu cả hai đều trống, cho phép. [V]
- Tái tạo bí mật giữ nguyên id và cấu hình, chỉ đổi băm và gợi ý; bí mật cũ mất hiệu lực. [V]

## 3. Xác thực tại biên HTTP

Thứ tự kiểm tra cho mọi route trừ `/health` và `/healthz`: [V]
1. Nếu IP đang bị khóa tạm (throttle): từ chối với 429 và header `Retry-After`, kể cả khi bí mật đúng.
2. Lấy bí mật từ header theo thứ tự: `Authorization: Bearer`, `x-api-key`, `x-goog-api-key`, rồi tham số truy vấn `key`.
3. Không có khóa hợp lệ: ghi một lần thất bại cho IP, trả 401 với thông điệp theo lý do.
4. Thành công: xóa bộ đếm thất bại của IP và gắn khóa vào request.

Throttle: cửa sổ 60 giây; từ 10 lần thất bại trong cửa sổ thì khóa IP 60 giây. Thành công xóa bộ đếm. [V]

Lưu ý thiết kế [H]: nhận bí mật qua tham số truy vấn có thể làm bí mật xuất hiện trong nhật ký truy cập. Đây là lựa chọn cần xem lại trên `dsh`.

Các route gồm kiểm tra sức khỏe, danh sách model theo hai định dạng (OpenAI, Anthropic), thống kê sử dụng (`/v1/usage`), chat completions và messages. [V] Danh sách model lấy alias khi bật remap, rồi model trong preset, model mặc định và fallback; trùng ID thì giữ nguồn xuất hiện trước. Kết quả được lọc theo quyền của API key. [V]

## 4. Định tuyến model

Đầu vào: model yêu cầu và cấu hình proxy. Đầu ra: danh sách ứng viên (nhà cung cấp, model thật), hoặc lỗi. [V]

Thứ tự: [V]
1. Nếu bật remap và có alias khớp đúng model yêu cầu: chỉ dùng cặp remap đó (không thử nhà cung cấp khác).
2. Nếu không: tìm nhà cung cấp có khả năng phục vụ model.
   - Tiền tố `nhà-cung-cấp/model` được ưu tiên nếu tiền tố khớp một nhà cung cấp.
   - Sau đó thêm nhà cung cấp khớp từ khóa cấu hình, rồi mọi nhà cung cấp khớp từ khóa đăng ký.
   - Chỉ giữ nhà cung cấp **có cấu hình dùng được** trên máy (OAuth, cục bộ, truy cập trực tiếp, hoặc có khóa API). Nhà cung cấp chỉ dùng để phiên âm bị loại.
   - Sắp xếp: nhà cung cấp OAuth đứng trước, còn lại giữ thứ tự ổn định.
3. Không có ứng viên: 404 "không có trên nhà cung cấp đã xác thực nào".

Với từng ứng viên theo thứ tự: [V]
- Nếu khóa không được phép dùng nhà cung cấp đó: ghi lỗi 403 và thử ứng viên kế.
- Nếu không tạo được bộ gọi cho nhà cung cấp: ghi lỗi 502 và thử ứng viên kế.
- Thành công: trả về bộ gọi đã sẵn sàng.

Kết thúc không thành công: trả lỗi cuối cùng ghi nhận được (403 hoặc 502), hoặc 502 "không định tuyến được". Thiếu model: 400. [V]

Điểm cần lưu ý [V]: khi remap khớp, không có cơ chế dự phòng sang nhà cung cấp owner khác. Khi remap không khớp, các ứng viên owner được thử theo thứ tự, và lỗi 403 của ứng viên đầu không chặn ứng viên sau.

## 5. Ngân sách token

### 5.1 Mô hình
- Ngân sách gắn với khóa: số token tối đa (tùy chọn) và chu kỳ. Chu kỳ: `5h`, `daily`, `weekly`, `monthly`, `lifetime`, hoặc `none`. Cấu hình chỉ nhận các giá trị này. [V]
- Mỗi chu kỳ có một khóa bucket theo lịch:
  - `5h`: bucket = ngày + giờ đầu của khối 5 giờ (0, 5, 10, 15, 20). Khối cuối (20) kéo dài 4 giờ, không phải 5 giờ [V].
  - `daily`, `weekly` (năm + tuần ISO), `monthly`, `lifetime` (một bucket cố định). [V]
- Trạng thái lưu một bản ghi mỗi khóa: bucket hiện tại và số token đã dùng. Khi bucket đổi, số dùng coi như 0. [V]

### 5.2 Luồng kiểm và ghi (đã xác nhận)
- Trước lời gọi nhà cung cấp: kiểm `đã dùng < hạn mức`. Không đạt → lỗi "budget exceeded" (surface sẽ trả 429). [V]
- Lời gọi nhà cung cấp. Nếu lỗi, ngoại lệ được ném ra và **không ghi** token. [V]
- Sau phản hồi thành công: nếu usage trống hoặc toàn 0, ước tính theo độ dài ký tự chia 4 (tối thiểu 1 token mỗi chiều), rồi ghi tổng token vào bucket. [V]
- Ghi bucket: ghi đè toàn bộ file trạng thái; lỗi ghi bị nuốt (không báo). [V]

Hệ quả [V]:
- Không có giữ chỗ (reservation). Nhiều request đồng thời có thể cùng qua kiểm tra khi còn ngân sách, rồi cùng ghi; tổng có thể vượt hạn mức.
- Token của lời gọi thất bại không được tính.
- Mất hoặc hỏng file trạng thái: đọc lại thành trống, mọi khóa coi như chưa dùng.
- Ngân sách được ghi đè thẳng vào file trạng thái; trong cả hai module ngân sách và nhật ký dùng không thấy khóa file hay đổi tên nguyên tử. [V] phạm vi tìm. Hệ quả: ghi đồng thời từ nhiều tiến trình có thể ghi đè lẫn nhau [H] (chưa chạy thử).

### 5.3 Hợp đồng ngoài
- Vượt ngân sách: với phản hồi không streaming, cả hai giao diện trả HTTP 429 (OpenAI: `insufficient_quota`; Anthropic: `rate_limit_error`). Nếu stream đã mở, lỗi được gửi trong SSE thay vì đổi mã HTTP; OpenAI còn gửi `[DONE]` trước khi đóng. [V]
- Trạng thái ngân sách được trả trong `/v1/usage` cùng với thống kê tổng hợp [V].

## 6. Luồng hoàn tất

Bước theo thứ tự: [V]
1. Kiểm ngân sách (§5.2).
2. Tối ưu ngữ cảnh khi bật và có phiên. Không dùng cơ chế tỉa số turn hay đóng băng prompt hệ thống; danh sách tool giữ nguyên. Nếu tối ưu lỗi, gửi payload gốc. [V]
3. Gọi nhà cung cấp kèm các tham số tùy chọn (max tokens, nhiệt độ, tool choice) và callback streaming cho nội dung, suy nghĩ, gọi tool.
4. Lỗi nhà cung cấp: ghi log và ném lại.
5. Usage thiếu thì ước tính (§5.2).
6. Ghi token vào ngân sách.
7. Khi có phiên và bật giữ ấm, lưu ngữ cảnh để gửi ping gần lúc cache hết hạn. Vòng nền bỏ qua phiên đang ping, đã quá cửa sổ giữ ấm, đã chạm trần ping hoặc không có chính sách cache phù hợp. Ping thành công cập nhật thời điểm chạm cache; lỗi được ghi nhận riêng. [V]
8. Ghi thêm một dòng JSONL gồm thời điểm, định danh và nhãn khóa, nhà cung cấp, model, số token (kể cả cache), lý do kết thúc và độ trễ; lỗi ghi không làm hỏng phản hồi. Báo cáo tổng hợp số lượt và token theo khóa trong cửa sổ thời gian; trường chi phí giữ ở 0, không phải chi phí đo được. [V]

## 7. Vòng đời và điểm nối trên DeepSeek Harness [D]

- Máy chủ là một listener riêng, tách khỏi listener của agent. Không có route quản trị không xác thực. [V]
- Kích thước body tối đa 32 MiB. [V]
- Bind mặc định: một địa chỉ cục bộ và một cổng cố định. Khi bind trên tất cả giao diện, ghi cảnh báo "LAN-EXPOSED". [V]

| Nhu cầu | Điểm nối đề xuất | Ghi chú |
|---|---|---|
| Server HTTP cho client ngoài trong LAN | route đăng ký trên `dsh-host-webserver`, bind đúng một IP literal của giao diện LAN (wildcard bị từ chối), nên bật `tls`; chạy trong profile `dsh` riêng không có route giao diện web | [V] README webserver và Connection; việc dùng profile riêng là [H] (xem `09` P13, P14) |
| Xác thực khóa API | route `auth: anonymous` kèm bộ xác minh riêng; kiểm tra nguồn (Host/Origin) của Connection vẫn áp dụng | [H] `09` P15; không đăng ký `AuthenticationProvider` toàn cục vì áp cho mọi route yêu cầu xác thực |
| Gọi mô hình | `ctx.llm.stream` | [V] README llm: `usage` đứng trước `finish`, `finish` luôn là chunk cuối |
| Bộ đếm ngân sách và khóa | `dsh-storage-domain` (`update` nối vào một chuỗi ghi, bền trước khi `resolve`) | [V] README; giữ chỗ nguyên tử chỉ trong một tiến trình (`09` P03) |
| Bí mật (pepper) | `dsh-credentials` | [V] README |
| Request ngoài không có Session | chưa chọn: `09` P16 | [A] |
| Cấu hình | profile và `Config` đã kiểm khi nạp | [D] |

## 8. Mâu thuẫn và khoảng trống

Mỗi mục dưới đây có hành vi sửa và phép kiểm ở `09-thiet-ke-sua-loi.md` §2 (P01–P17); bản tái lập không được mang các lỗi này sang. Proxy là lớp chia sẻ kết nối LLM cho ứng dụng ngoài trong LAN, không phải proxy mạng. [V-user]

- **Đua ngân sách** (§5.2): không có giữ chỗ; đây là rủi ro thiết kế, cần quyết định trước khi xây. [V]
- **Ghi đè toàn file** và nuốt lỗi ghi: mất dữ liệu ngân sách khi tiến trình chết giữa chừng hoặc khi ghi lỗi. [V] hành vi; hệ quả [H].
- **Tham số truy vấn `key`** có thể lộ bí mật qua log. [V] tồn tại; hệ quả [H].
- **Ngoài phạm vi đối chiếu**: toàn bộ trường cấu hình của từng nhà cung cấp và mức tương thích giao thức đầy đủ với SDK bên ngoài. Đối chiếu mã không thay cho kiểm thử với nhà cung cấp thật.

## Phụ lục A. Truy vết (Python, không thuộc thân thiết kế)

- Tối ưu ngữ cảnh và fallback: `nanobot/llm_proxy/context.py:85–112` [V]
- Gửi và lập lịch ping: `nanobot/llm_proxy/context.py:205–266` [V]
- Ghi usage và tổng hợp: `nanobot/llm_proxy/usage.py:21–53` [V], `nanobot/llm_proxy/usage.py:76–106` [V]
- Danh sách model và lọc theo quyền: `nanobot/llm_proxy/models.py:24–73` [V]
- Lỗi hạn mức OpenAI: `nanobot/llm_proxy/surfaces/openai_chat.py:128–135` [V], `nanobot/llm_proxy/surfaces/openai_chat.py:173–179` [V]
- Lỗi hạn mức Anthropic: `nanobot/llm_proxy/surfaces/anthropic.py:231–243` [V], `nanobot/llm_proxy/surfaces/anthropic.py:323–324` [V]

Khóa (`nanobot/llm_proxy/keys.py`):
- Băm bí mật: `nanobot/llm_proxy/keys.py:24` [V]
- Xác thực bí mật: `nanobot/llm_proxy/keys.py:45` [V]
- Quyền nhà cung cấp: `nanobot/llm_proxy/keys.py:76` [V]
- Tạo khóa: `nanobot/llm_proxy/keys.py:87` [V]

Ngân sách (`nanobot/llm_proxy/budget.py`):
- Bucket theo chu kỳ: `nanobot/llm_proxy/budget.py:15` [V]
- Ghi file trạng thái: `nanobot/llm_proxy/budget.py:54` [V]
- Trạng thái và số dùng: `nanobot/llm_proxy/budget.py:63` [V]
- Kiểm trước lời gọi: `nanobot/llm_proxy/budget.py:92` [V]
- Ghi token sau phản hồi: `nanobot/llm_proxy/budget.py:100` [V]

Router (`nanobot/llm_proxy/router.py`):
- Nhà cung cấp đã cấu hình: `nanobot/llm_proxy/router.py:26` [V]
- Ứng viên theo model: `nanobot/llm_proxy/router.py:40` [V]
- Phân giải đích: `nanobot/llm_proxy/router.py:86` [V]

Luồng hoàn tất (`nanobot/llm_proxy/engine.py`):
- Lỗi ngân sách: `nanobot/llm_proxy/engine.py:26` [V]
- Ước tính usage: `nanobot/llm_proxy/engine.py:34` [V]
- Hàm chính: `nanobot/llm_proxy/engine.py:49` [V]

Máy chủ (`nanobot/llm_proxy/server.py`):
- Throttle: `nanobot/llm_proxy/server.py:43` [V]
- Middleware xác thực: `nanobot/llm_proxy/server.py:97` [V]
- Lấy bí mật: `nanobot/llm_proxy/server.py:126` [V]
- Đăng ký route: `nanobot/llm_proxy/server.py:140` [V]
- Usage: `nanobot/llm_proxy/server.py:163` [V]
- Khởi động và dừng: `nanobot/llm_proxy/server.py:194` [V]
