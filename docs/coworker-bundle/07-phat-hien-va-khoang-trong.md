# 07. Phát hiện, mâu thuẫn và khoảng trống

Baseline: HEAD `b8525312b`. Chương này liệt kê những điều chưa khẳng định được hoặc đã thấy lệch giữa ý định và mã. Các mục đã đóng ở chương 02–04 không lặp lại ở đây.

## 1. Mâu thuẫn giữa tài liệu ý định và mã

- Docstring của gói coworker nhắc `docs/coworker/README.md` làm tài liệu tích hợp. Chưa đối chiếu nội dung tài liệu đó với mã; xem `docs/coworker/` như ý định, mã được ưu tiên. [A]
- Thư mục `docs/coworker/` có plan và proposal (ví dụ `advisor-steering.md`, `obscura-setup.md`) được mã nhắc trong comment. Tính đúng của từng điểm chưa kiểm. [H]

## 2. Phát hiện từ đọc mã

- Route workflow nằm ở lớp WebUI, không nằm trong gói coworker. [V]
- Coworker không đọc khóa từ `config.json`, mà từ file riêng. [V]
- Khóa `max_uses` trong cấu hình advisor của `coworker.json` (mặc định 0, tối đa 200) bằng 0 nghĩa là không giới hạn tổng số lần gọi: trần chỉ tính khi `max_uses > 0`, và đầu ra hiển thị "unlimited". [V] Việc giới hạn theo turn (`max_per_turn`) có còn áp dụng khi `max_uses = 0` không: [H], suy từ hai giá trị mặc định; chưa đọc đường thực thi.
- Run workflow được lưu trong workspace tại `.coworker/workflow-runs/<slug>/<run-id>/`, còn usage của proxy là file `usage_log.jsonl` trong thư mục runtime `llm_proxy` (vị trí ở phụ lục). Hai nơi lưu khác nhau. [V]
- Số liệu coworker dùng SQLite; ghi có duyệt dùng một file JSON cho mỗi đề xuất. [V]

## 3. Khoảng trống còn lại

Các điểm dưới đây chưa đọc đủ thân hàm, nên mọi mô tả liên quan chỉ ở mức [H]:

- **Advisor:** chương 02 §7 mô tả cuộc gọi tư vấn, trạng thái, bằng chứng, nhận diện lặp lỗi và checkpoint với tag [V]. Mục này trước đây ghi chưa đọc; hai chương không còn mâu thuẫn, nhưng thân `consult`, `state`, `evidence`, `stuck`, `checkpoint` chưa được đối chiếu lại trong phiên này, nên khi dựng cần đọc lại từng hàm.
- **Hook:** phần sau khi đặt TTL cache trong điểm sửa yêu cầu, phần giữa và cuối của điểm tiếp tục run, và các hàm chặn lệnh ghi trong hook. Chương 01 đã mô tả đúng phạm vi đã đọc.
- **Workflow:** phần chưng cất (distill) và bộ biên dịch (compiler) chưa đọc thân; chương 03 ghi distill ở mức [H] theo docstring.
- **Context:** các module tỉa, tối ưu payload và keep-warm, mới ở mức tên.
- **Surfaces:** lớp API phiên và lớp API cài đặt dành cho WebUI, cùng phần WebUI tương ứng, chưa đọc.
- **Usage và models của proxy:** chưa đọc thân. Ảnh hưởng: ngân sách theo khóa và thống kê sử dụng chưa mô tả đầy đủ.
- **Phòng, agent, trình duyệt, obscura, coding, ảnh, ghi có duyệt:** chỉ biết tên hàm và vị trí lưu (chương 05).
- Ánh xạ từng test case với hành vi.
- Thành phần WebUI (ngoài tên file).
- Chương 06: hành vi bên trong từng route, và việc hai route khởi chạy/điều khiển run có kiểm tra WebSocket đã xác thực như các route ghi khác.
- Chưa khởi động server, chưa gọi nhà cung cấp, chưa chạy workflow thật.

## 4. Câu hỏi cần người dùng xác nhận

1. Có đọc sâu thân hàm của một khối cụ thể trước không. Đề xuất: khối tư vấn (gọi tư vấn và trạng thái), vì nó quyết định ngân sách và cổng.
2. Bộ tài liệu có chấp nhận ở mức chữ ký và điểm quyết định, hay cần mức hành vi đầy đủ?
3. Thư mục `<MagicMock id=…>` ở gốc repo còn cần xử lý không. Hiện để nguyên, không xóa.

## Phụ lục truy vết

| Mục | Vị trí |
|---|---|
| Khóa cấu hình `max_uses`, `max_per_turn` | `nanobot/coworker/config.py:41`, `:45` [V] |
| Trần số lần advisor khi `max_uses > 0` | `nanobot/coworker/advisor/state.py:88` [V] |
| Hiển thị "unlimited" | `nanobot/coworker/advisor/tool.py:367` [V] |
| Thư mục lưu run workflow | `nanobot/coworker/workflows/registry.py:140` [V] |
| File usage của proxy | `nanobot/llm_proxy/usage.py:18` [V] |
