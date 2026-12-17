# 01. Kiến trúc tổng quan: coworker gắn vào vòng đời agent như thế nào

Baseline: HEAD `b8525312b` (xem README). Tag: [V] = đã đọc đoạn mã đầy đủ trong phiên này; [H] = suy từ tên, docstring hoặc đoạn bị cắt; [A] = cần người dùng xác nhận. Tên hàm và `file:line` nằm ở Phụ lục truy vết cuối chương.

## 1. Vai trò

Coworker là lớp mở rộng nằm ngoài lõi agent. Nó cung cấp các năng lực: tư vấn bên thứ hai (advisor), phòng (rooms) đa agent, tối ưu context và giữ cache ấm, workflow có bước, lập trình, trình duyệt, xử lý ảnh, ghi có duyệt (staged writes) và số liệu. [V]

Lõi agent không biết các năng lực này. Coworker chỉ đi qua các điểm nối (seam) do lõi cung cấp. [H] cho phần "không biết": suy từ cấu trúc gói, chưa kiểm mọi chỗ gọi.

## 2. Điểm nối với lõi

Có bốn nhóm điểm nối:

1. **Đăng ký extension lúc khởi động.** Một extension là một module cung cấp tùy chọn hai thứ: danh sách factory hook theo turn, và một hàm đăng ký lệnh slash lên bộ định tuyến lệnh (lệnh đăng ký bằng đặc tả thì xuất hiện cả trong bảng lệnh WebUI và trợ giúp). Lõi nạp các extension dựng sẵn (hiện chỉ có coworker) cộng mọi extension đăng ký qua một nhóm entry-point riêng. Extension lỗi khi nạp, khi dựng factory hoặc khi đăng ký lệnh chỉ bị ghi log và bỏ qua, không chặn agent khởi động. Module không có thì được bỏ qua im lặng. [V] đọc đầy đủ phần nạp và hai hàm điều phối.
2. **Factory theo turn.** Mỗi turn, lõi gọi factory với ngữ cảnh turn. Factory trả về một hook, hoặc không trả gì nếu coworker không cần can thiệp turn đó. [V]
3. **Các điểm chèn trên hook.** Hook có ba điểm chạm vào luồng gọi mô hình:
   - Sửa yêu cầu trước khi gửi (đổi prompt hệ thống, giữ tóm tắt đã lưu trữ, đặt TTL cache). [V] đọc được phần đầu và phần giữa thân hàm; phần cuối (xử lý tool, ghi số liệu) đọc chưa đủ. [H]
   - Điều chỉnh ngữ cảnh gọi nhà cung cấp, cụ thể đặt retention cache dài khi bật giữ ấm 1 giờ và nhà cung cấp hỗ trợ. [V] đọc đầy đủ.
   - Tiếp tục run: trả về một lời nhắc "rà soát" để lõi nối vào cùng run, chỉ khi không có tin nhắn người dùng đang chờ. Mỗi run chỉ nhắc một lần. [V] từ docstring và các điều kiện đầu hàm; phần quyết định cuối chưa đọc hết. [H]
4. **Cổng chặn lệnh ghi.** Hook có các chốt chặn trước khi tool ghi hoặc commit chạy: cổng hoàn tất mục tiêu và cổng ghi có duyệt. Hook cũng ghi kết quả tool vào trạng thái coworker. [H] tên và vai trò; thân hàm chưa đọc.

Ngoài hook, coworker gắn vào lõi qua các module dịch vụ dùng chung (cấu hình runtime, lệnh slash), một route workflow trong lớp WebUI, và một bảng ánh xạ từ sự kiện WebSocket sang HTTP cho ba thao tác workflow. [V] phần bảng ánh xạ.

## 3. Trạng thái theo session

- Trạng thái coworker nằm trong metadata của session, dưới một khóa cố định (`coworker`). Hàm đọc trạng thái tạo dict rỗng và gắn vào metadata nếu chưa có, nên lần đọc đầu tiên đã sửa metadata. [V]
- Hàm đọc trạng thái trả về một dict; metadata được lưu cùng session. [V] theo docstring; cơ chế ghi lúc hook chạy song song với lưu session là câu hỏi mở. [A]

## 4. Cấu hình

- Cấu hình coworker nằm trong một file riêng, không nằm trong `config.json`. Đường dẫn mặc định là file cạnh `config.json`, có thể đổi bằng một biến môi trường. [V]
- File sai định dạng: ghi cảnh báo và dùng giá trị mặc định, không dừng hệ thống. [V]
- Kết quả đọc được cache theo đường dẫn và thời điểm sửa file. Không đọc được thời điểm sửa (file thiếu) thì trả về mặc định. File sai định dạng hoặc sai schema cũng trả về mặc định kèm cảnh báo, và kết quả mặc định đó vẫn được cache theo mtime. [V]
- Hàm xóa cache bắt buộc đọc lại lần sau; lớp ghi cài đặt gọi nó sau mỗi lần ghi (xem chương 06). Có thêm một giá trị ghi đè trong tiến trình (dùng cho test và nhúng SDK) thắng mọi file, và một bộ đếm thế hệ tăng mỗi lần xóa cache hoặc đặt ghi đè, để phát hiện cấu hình đã đổi dù giá trị quay về như cũ. [V]

## 5. Quan hệ giữa các khối

Mỗi turn, hook đọc cấu hình và trạng thái session, chọn tính năng nào được bật, rồi tùy trạng thái gọi advisor, điều khiển workflow, tối ưu context, cổng ghi có duyệt, hoặc trình duyệt/ảnh/obscura. Thứ tự gọi khi nhiều tính năng cùng bật: [H], chưa đọc hết thân điểm sửa yêu cầu và phần sau của điểm tiếp tục run.

Chi tiết từng khối: advisor ở chương 02, workflow ở chương 03, proxy LLM ở chương 04, các khối còn lại ở chương 05, giao diện ở chương 06.

## 6. Câu hỏi mở

- Thứ tự thực thi giữa các hook khi nhiều tính năng cùng can thiệp một request: [H].
- Cách ghi metadata khi hook chạy song song với việc lưu session: [A].
- Hành vi của điểm sửa yêu cầu ở nhánh không phải persona trực tiếp, và phần xử lý sau khi đặt TTL cache: chưa đọc đủ. [H]

## Phụ lục truy vết

Chỉ dùng để đối chiếu với mã. Không dùng làm nền cho thiết kế.

| Điểm | Vị trí tại baseline |
|---|---|
| Đăng ký hook factory | `nanobot/coworker/__init__.py:17` [V] |
| Đăng ký lệnh | `nanobot/coworker/__init__.py:23` [V] |
| Nạp extension | `nanobot/agent/extensions.py:57`, `:75` [V]; danh sách dựng sẵn và nhóm entry-point ở `:21–50` [V] |
| Dịch vụ dùng chung | `nanobot/coworker/runtime.py:40` (lớp dịch vụ) [V] tên |
| Đăng ký lệnh slash | `nanobot/coworker/commands.py:523` [V] tên |
| Tải và cache cấu hình | `nanobot/coworker/config.py:364–425` [V] |
| Factory theo turn | `nanobot/coworker/hook.py:1570` [V] |
| Lớp hook | `nanobot/coworker/hook.py:283` [V] |
| Sửa yêu cầu | `nanobot/coworker/hook.py:1131` [V] (đọc `:1131–1200`) |
| Điều chỉnh ngữ cảnh nhà cung cấp | `nanobot/coworker/hook.py:1350` [V] (đọc đầy đủ `:1350–1368`) |
| Tiếp tục run | `nanobot/coworker/hook.py:1425` [V] (đọc `:1425–1450`) |
| Cổng hoàn tất mục tiêu | `nanobot/coworker/hook.py:913` [V] tên |
| Cổng ghi có duyệt | `nanobot/coworker/hook.py:972` [V] tên |
| Ghi kết quả tool | `nanobot/coworker/hook.py:527` [V] tên |
| Khóa trạng thái session | `nanobot/coworker/runtime.py:34` [V] |
| Đọc trạng thái session | `nanobot/coworker/runtime.py:180` [V] |
| Lớp cấu hình | `nanobot/coworker/config.py:347` [V] |
| Ánh xạ WebSocket sang HTTP | `nanobot/webui/ws_http.py:276` [V] |
