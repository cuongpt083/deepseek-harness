# 03. Workflow engine: hành vi, trạng thái, bất biến và hợp đồng

Baseline: HEAD `b8525312b`. Chương này là đặc tả hành vi để tái lập trên DeepSeek Harness (`dsh`, xem `00` §4). Không chứa tên hàm hay mã. Mọi khẳng định [V] đã được đối chiếu với đoạn mã đã đọc đầy đủ; vị trí `file:line` nằm ở Phụ lục A.

Tag: [V] đã đọc đoạn mã đầy đủ; [H] suy từ cấu trúc hoặc chưa đọc hết; [A] quyết định cần người dùng xác nhận; [D] lấy từ tài liệu harness đích.

## 1. Trách nhiệm và phân vai

- Mã giữ trạng thái run, luật chuyển bước, giới hạn lặp, đồ thị join và nhật ký. [V]
- Mô hình chỉ làm việc của một bước và báo kết quả trong một khối JSON. Mô hình không tự chuyển bước. [V]
- Lỗi được phát hiện trước khi trạng thái đổi; run giữ nguyên và có thể thử lại. [V]
- Thông điệp lỗi là một phần hợp đồng: được hiển thị nguyên văn cho mô hình để sửa. [V]

## 2. Định dạng bundle

Một workflow là một thư mục:

- `workflow.md`: frontmatter gồm `start` (một wikilink tới bước đầu), tùy chọn `max_events` (mặc định 1000), `name`, `description`. [V]
- `steps/<slug>.md`: một file mỗi bước. Frontmatter: `type`, `title`, `max_attempts` (mặc định 10), `on_fail` (`abort` hoặc `continue`, mặc định `abort`). [V]
- Mục `## Next`: mỗi gạch đầu dòng là một cạnh, dạng `[[slug]]` với tùy chọn `— when: <điều kiện>`. Chỉ wikilink đầu tiên trong dòng là cạnh; dòng có nhiều wikilink bị cảnh báo. [V]
- Mục `## Output`: một khối JSON Schema (tập con: type, required, properties, enum, items, additionalProperties false). [V]

Loại bước: `task`, `decision`, `parallel`, `join`, `human`, `end`. [V]

## 3. Kiểm tra bundle (trước khi chạy)

Lỗi chặn chạy: [V]
- Không có `start`, hoặc `start` không tồn tại trong `steps/`.
- Loại bước lạ, `on_fail` ngoài `abort`/`continue`, schema lỗi cú pháp.
- Cạnh trỏ tới bước không tồn tại.
- `end` có cạnh ra.
- `decision` có dưới 2 cạnh; `enum` của `route` có giá trị không phải cạnh; `parallel` có dưới 2 nhánh.

Cảnh báo (không chặn): [V] decision thiếu `when`; `task`/`human`/`join` có nhiều cạnh; bước không cạnh và không phải `end`; hai join trên cùng chu trình; bước không tới được từ `start`.

Chế độ strict (chỉ dùng cho bundle do sinh ra): thiếu schema decision, hoặc cạnh không có trong `enum` đều thành lỗi. [V]

## 4. Trạng thái run

- Mỗi bước có: số lần thử (`attempts`), trạng thái (`queued`, `focus`, `waiting`, `done`, `failed`, `cancelled`), thời điểm bắt đầu/kết thúc, thời lượng, danh sách đầu ra, danh sách nhánh đã đến (`arrived`) và nhánh đã đến ở lần kích hoạt gần nhất. [V]
- Run có: id, workflow, trạng thái (`running`, `done`, `failed`), tập bước đang hoạt động (`active`), danh sách bước lỗi, số sự kiện, và `graph_hash`. [V]
- Bộ đếm sự kiện chỉ tăng. Khi số sự kiện vượt `max_events`, run bị hủy với lý do ghi trong nhật ký. [V]

## 5. Chuyển trạng thái

### 5.1 Kích hoạt bước
- Mỗi lần kích hoạt tăng `attempts`. Nếu `attempts + 1 > max_attempts` thì run `failed` với lý do "không hội tụ", không kích hoạt bước. [V]
- Bước `join`: ghi nhận nhánh đến. Nếu còn bước **khác** đang hoạt động và có đường tới join, join ở trạng thái `waiting`. Khi không còn chặn, join được kích hoạt lại (vòng đánh giá lại). [V]
- Khi join được kích hoạt, danh sách nhánh đã đến được chuyển sang trường "đã đến lần kích hoạt gần nhất" và danh sách đến hiện tại được xóa. [V]

### 5.2 Hoàn tất bước
Thứ tự kiểm tra, lỗi đều xảy ra **trước** khi đổi trạng thái: [V]
1. Bước phải tồn tại (`bad_step`).
2. Bước phải đang `active` (`not_active`).
3. Nếu bước là join đang `waiting`: lỗi `join_waiting`, liệt kê nhánh còn chặn.
4. Nếu bước không ở `focus`: lỗi `not_active`.
5. Nếu bước khai báo schema và không phải báo lỗi (`fail`): phải có đầu ra (`schema_mismatch`), phải là JSON hợp lệ, và phải khớp schema; lỗi liệt kê từng trường.

Chọn cạnh tiếp theo: [V]
- `end` hoặc không có cạnh: không đi tiếp.
- `parallel`: đi tất cả nhánh.
- Một cạnh và không có chỉ định đích tường minh: đi cạnh đó.
- Còn lại: đích lấy từ chỉ định tường minh hoặc trường `route` của đầu ra. Không có đích: `missing_route`, liệt kê lựa chọn. Đích không phải cạnh: `routing_violation`. `decision` không có `reason`: `missing_reason`.

Sau khi hợp lệ: bước thành `done` (hoặc `failed`), đầu ra được thêm vào lịch sử, cộng thời lượng; bước bị bỏ khỏi `active`; phát sự kiện `step_done`/`step_failed`. [V]

Khi bước lỗi (`fail`): [V]
- Ghi vào danh sách bước lỗi.
- `on_fail = continue`: nhánh bị bỏ (`branch_abandoned`), join được đánh giá lại, và run kết thúc nếu không còn bước hoạt động.
- `on_fail = abort`: run `failed`, mọi bước đang `focus`/`waiting` thành `cancelled`.

Chuyển tiếp: kích hoạt từng đích; nếu run kết thúc giữa chừng thì dừng; sau đó đánh giá lại join và kiểm tra kết thúc. Run `done` khi không còn bước hoạt động và chưa bị hủy. [V]

### 5.3 Ghim đồ thị (graph pin)
- Khi bắt đầu, run ghim `graph_hash` là băm của `start`, `max_events`, và với mỗi bước: loại, `on_fail`, `max_attempts`, cạnh kèm `when`, schema. Văn bản mô tả (prose) không nằm trong băm. [V]
- Nếu đồ thị đổi giữa chừng: lỗi `graph_changed`, run không đi tiếp. Có thể chấp nhận đổi và ghim lại bằng tùy chọn tường minh. [V]

## 6. Điều khiển theo phiên (driver)

Một phiên chỉ có tối đa một run đang gắn (binding). Binding nằm trong trạng thái phiên và gồm: tham chiếu bundle, thư mục, run id, cờ đang chờ (pending), bước đang chờ đầu ra, số lần thử lại, số lượt bước, bước người dùng đang chặn, và cờ chấp nhận đổi đồ thị. [V]

- Bắt đầu run khi đã có binding: từ chối (`run ... still active`). [V]
- Bundle không hợp lệ: từ chối bắt đầu. [V]
- Hủy: đưa run về `failed` với lý do "cancelled by user" rồi xóa binding; nếu run không đọc được vẫn xóa binding. [V]
- Tiếp tục (resume): đặt lại `pending`, `awaiting`, số lần thử, số lượt. [V]

### 6.1 Sau mỗi lượt của mô hình (hook kết thúc lượt)
- Nếu tính năng tắt: không làm gì. [V]
- Chưa có binding và tin người dùng có mẫu `[auto-workflow-cron:<ref>] <input>`: bắt đầu run theo lịch. [V]
- Lượt không phải lượt của bước đang chờ:
  - Nếu đang chờ bước `human` và người dùng vừa trả lời: nối câu trả lời vào lịch sử bước, bỏ chờ, tiêm lại bước kèm dấu "người dùng đã trả lời". [V]
  - Nếu đang tạm dừng hoặc đã có bước chờ: không làm gì. [V]
  - Còn lại: tiêm bước kế tiếp. [V]
- Lượt là lượt của bước đang chờ:
  - Lấy khối JSON cuối cùng trong phản hồi (ưu tiên khối ```json, sau đó khối bất kỳ, sau đó đối tượng JSON cân bằng cuối cùng trong văn bản). [V]
  - Bước `human`: nếu chưa có JSON hoặc người dùng chưa trả lời, bước vẫn chờ người dùng (`human_wait`, `pending=false`). Nếu mô hình đã báo kết quả trước khi người dùng trả lời, ghi `premature_human_output`. [V]
  - Bước `human` có `user_quote`: chuỗi này phải là chuỗi con (sau chuẩn hóa hoa/thường, khoảng trắng và dấu nháy) của câu trả lời thật; nếu không, lỗi `invalid_user_quote`. [V]
  - Kiểm ghim đồ thị, rồi hoàn tất bước. Thành công: xóa số lần thử, lưu run, tiêm bước kế tiếp. [V]
  - Lỗi của engine: ghi `step_rejected`. Nếu `graph_changed`: tạm dừng. Nếu không, tăng số lần thử; nếu còn trong ngưỡng thử lại thì tiêm lại bước kèm đúng thông điệp lỗi. Hết lượt thử: bước bị hoàn tất với `fail` (ghi chú "engine rejected output"), số lần thử về 0. [V]

### 6.2 Tiêm bước
- Chọn bước `focus` đầu tiên theo thứ tự chữ cái. Không có bước `focus` (chỉ còn join đang chờ): tạm dừng với thông báo "stuck". [V]
- Tăng số lượt; vượt ngưỡng số lượt tối đa (cấu hình) thì tạm dừng. [V]
- Nội dung tiêm gồm: tiêu đề workflow, run id, đầu vào, lỗi lần trước (nếu có), hướng dẫn bước, quy tắc người dùng (với `human`), danh sách route bắt buộc (nếu có từ 2 cạnh), schema, và một ví dụ được sinh từ schema. [V]

### 6.3 Kết thúc
- Run `done` hoặc `failed` thì xóa binding và báo kết quả, kèm danh sách bước lỗi nếu có. [V]

## 7. Đăng ký và lưu trữ

- Ref: `<slug>` (trong `workflows/`) hoặc `skill:<skill>/<slug>`. Ref không hợp lệ hoặc có thư mục ẩn bị từ chối. [V]
- Thứ tự tìm: bản trong workspace trước, rồi bản đóng gói sẵn của skill. Bản trong workspace thắng và cho phép người dùng ghim hoặc vá bundle mà không sửa bản cài. [V]
- Liệt kê: workflow trong workspace, skill trong workspace, rồi skill đóng gói. Nếu skill có cùng tên trong workspace, bản đóng gói bị bỏ qua. Bundle lỗi vẫn được liệt kê với thông báo lỗi. [V]
- Lưu run: `workspace/.coworker/workflow-runs/<slug>/<run-id>/run.json` (ghi tạm rồi thay thế nguyên tử, **không fsync**) và `trace.jsonl` (chỉ thêm). [V]
- Sau mỗi lần lưu, phát sự kiện cho bên lắng nghe; lỗi của bên lắng nghe bị nuốt, không ảnh hưởng run. [V]
- Run id: thời điểm + mã từ pid và nano giây. Không đảm bảo duy nhất tuyệt đối [H].

## 8. Hợp đồng ngoài

- Công cụ: `workflow_run` (chạy/điều khiển) và `workflow_distill` (distill draft). Người dùng cũng có thể gọi `/workflow save <slug> [--raw] [--from ref1,ref2] [--focus <hint>]` chạy nền. [V]
- WebUI đọc qua HTTP; khởi chạy qua WebSocket. [H] chưa đọc lại trong phiên này.
- Distill: sinh bundle `<slug>-draft`, không ghi đè, không tự đăng ký, không tự chạy; raw hoặc LLM auto có fallback raw, ghi chú `DISTILL_NOTES.md`, không thêm Session event. [V]

## 9. Mâu thuẫn và khoảng trống

- **Không fsync** khi ghi `run.json`: ghi tạm rồi thay thế, không có `fsync`. Mất điện giữa chừng có thể mất trạng thái bước vừa xong. [V] (đã đọc đầy đủ hàm ghi)
- **Chưa xác định**: ghi `trace.jsonl` và `run.json` không nguyên tử cùng nhau. Nếu tiến trình chết giữa hai ghi, nhật ký có thể lệch với trạng thái. [H]
- **Thất bại sau khi hết lượt thử**: nhánh này hoàn tất bước ở trạng thái lỗi, không kèm đầu ra. Trạng thái bước được đọc từ run đã lưu nên không rõ có thể ném lỗi ngoài nhánh xử lý hay không. [H] chưa kiểm chứng bằng chạy thử.
- **Cổng người dùng**: khi người dùng trả lời trong lúc bước `human` chưa mở, câu trả lời được coi là phản hồi tiếp theo của bước. [H]
- **Chọn đích**: mô hình chọn đích bằng trường `route`; engine chỉ kiểm tra đích thuộc tập cạnh, không kiểm tra điều kiện `when` có đúng không. [V]
- Ngưỡng mặc định số lần thử lại và số lượt tối đa mỗi run: đọc từ cấu hình workflow, chưa đọc lại phần cấu hình trong phiên này. [H]

## 10. Điểm nối trên DeepSeek Harness [D]

| Thành phần | Điểm nối đề xuất | Ghi chú |
|---|---|---|
| Binding và trạng thái phiên | session state của `dsh` | [D] |
| Tiêm bước | `agent.inject()` (request kế tiếp) hoặc `agent/pre-step` (waterfall, phải gọi `next()`) | [V docs/architecture.md:161] |
| Chốt lượt, đọc JSON, gọi engine | `agent/turn-stopping` (serial, không `next()`); tiếp tục bằng `agent.steer()` | [V docs/subsystems/core.md:1067] |
| Ghi run và trace | session event hoặc file trong workspace | [A] |
| Cổng công cụ `workflow_run` | `tools/pre-execute` | [D] |

Lưu ý: không dùng `agent/request` (đã ghi là deprecated) để điều khiển bước. [D]

Quan hệ với `dsh-workflow`: đó là engine chạy script JS do mô hình viết (một engine mỗi context, workflow đã lưu hoãn) [V README]. Workflow đồ thị là service anh em tái dùng sự kiện `workflow/*` và `ctx.jobs`, không đặt trong `ctx.workflowEngine`; cần Agent Note. [H] Sổ lỗi và phép kiểm: `09` §4.

## Phụ lục A. Truy vết (Python, không thuộc thân thiết kế)

Engine:
- Lỗi có mã: `nanobot/coworker/workflows/engine.py:25` [V]
- Trạng thái run, nạp từ bản lưu: `nanobot/coworker/workflows/engine.py:48` [V]
- Join bị chặn: `nanobot/coworker/workflows/engine.py:116` [V]
- Hủy run: `nanobot/coworker/workflows/engine.py:121` [V]
- Kích hoạt và kiểm số lần: `nanobot/coworker/workflows/engine.py:133` [V]
- Kích hoạt join: `nanobot/coworker/workflows/engine.py:152` [V]
- Đánh giá lại join: `nanobot/coworker/workflows/engine.py:169` [V]
- Kết thúc run: `nanobot/coworker/workflows/engine.py:187` [V]
- Hoàn tất bước: `nanobot/coworker/workflows/engine.py:199` [V]
- Ghim đồ thị: `nanobot/coworker/workflows/engine.py:336` [V]
- Bắt đầu run: `nanobot/coworker/workflows/engine.py:351` [V]
- Bước focus: `nanobot/coworker/workflows/engine.py:374` [V]

Format:
- Cạnh: `nanobot/coworker/workflows/format.py:37` [V]
- Bước: `nanobot/coworker/workflows/format.py:45` [V]
- Phân tích mục Next: `nanobot/coworker/workflows/format.py:103` [V]
- Schema đầu ra: `nanobot/coworker/workflows/format.py:128` [V]
- Nạp bước: `nanobot/coworker/workflows/format.py:150` [V]
- Nạp workflow: `nanobot/coworker/workflows/format.py:168` [V]
- Đến được: `nanobot/coworker/workflows/format.py:193` [V]
- Băm đồ thị: `nanobot/coworker/workflows/format.py:211` [V]
- Kiểm bundle: `nanobot/coworker/workflows/format.py:222` [V]
- Kiểm schema: `nanobot/coworker/workflows/format.py:285` [V]

Driver:
- Binding: `nanobot/coworker/workflows/drive.py:56` [V]
- Bắt đầu: `nanobot/coworker/workflows/drive.py:73` [V]
- Trạng thái: `nanobot/coworker/workflows/drive.py:101` [V]
- Hủy: `nanobot/coworker/workflows/drive.py:123` [V]
- Tiếp tục: `nanobot/coworker/workflows/drive.py:139` [V]
- Trích JSON: `nanobot/coworker/workflows/drive.py:152` [V]
- Tạo prompt bước: `nanobot/coworker/workflows/drive.py:236` [V]
- Xử lý lượt kết thúc: `nanobot/coworker/workflows/drive.py:279` [V]
- Tiêm bước: `nanobot/coworker/workflows/drive.py:387` [V]
- Kết thúc: `nanobot/coworker/workflows/drive.py:413` [V]

Registry:
- Phân giải ref: `nanobot/coworker/workflows/registry.py:59` [V]
- Liệt kê: `nanobot/coworker/workflows/registry.py:87` [V]
- Run id: `nanobot/coworker/workflows/registry.py:134` [V]
- Lưu và nạp run: `nanobot/coworker/workflows/registry.py:138` [V]
