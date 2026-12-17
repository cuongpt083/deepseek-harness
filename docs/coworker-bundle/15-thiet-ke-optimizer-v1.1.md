# 15. Thiết kế P5.0: optimizer v1.1 trên `dsh`

Tài liệu này ghi các quyết định thiết kế của P5.0 trong `13-ke-hoach-trien-khai-v1.md` cho `@deepseek-ai/dsh-context-optimizer`. Các hành vi nền vẫn thuộc `12` §3–§4; tài liệu này chốt cách hiện thực bằng event log + message projection, prompt section của `ctx.systemPrompt`, `token-meter` và phối hợp với compaction.

## 1. Biểu diễn thay đổi payload bằng event + projection

Mỗi lần cache nguội, `ctx.contextOptimizer` tính một quyết định hoàn chỉnh từ baseline surface (bỏ qua projection `context/optimize` trước đó nhưng giữ các projection khác như `context/wasted-drop`, `advisor/tool-note`, `image/offload`) rồi ghi một event chỉ-log `context/optimize`: `{ decisionId, reason: 'cache-cold', marker, policy, trimAnchorSeq, droppedSeq, rewritten, restored }`. `policy` chốt optimize/trim đã latch, `trimAnchorSeq` là mốc cắt lịch sử, `droppedSeq` và `rewritten` là tập đang hoạt động hoàn chỉnh, còn `restored` khôi phục nội dung baseline cho các seq từng bị optimizer sửa ở quyết định trước.

`context/optimize` là `@messageProjection`. Projection thuần áp `restored` trước, rồi `rewritten` (nội dung thay thế chính xác), rồi `droppedSeq` (nội dung rỗng) và giữ nguyên message id, event bền và các projection khác. Vì mỗi event nêu tập hoàn chỉnh, quyết định lạnh sau có thể bỏ một thay đổi cũ khi tắt trim/optimize mà không cần event thay thế surface; dựng lại log cho cùng byte. Hot-path ấm không ghi event nào và dùng lại đúng quyết định đã ghi.

Event được ghi ở `agent/pre-step` trước khi request kế tiếp dựng, với event `request/header`/`assistant/message` gần nhất và `cache_ttl_seconds` (hoặc TTL keep-warm của route, mặc định 300 s) quyết định nóng/lạnh. Lượt hiện tại được bảo vệ theo `turn/start` mở; phần đầu system giữ lại; node thay thế của compaction không bị chọn làm mục tiêu junk/rewrite.

## 2. Nối `wasted_ids` v1

Trước khi tính quyết định của mình, optimizer gọi `ctx.contextWaste.dropForSession(session, { cold: true })` nếu service waste đang mount. Cặp đã đánh dấu vẫn dùng event `context/wasted-drop` và projection sẵn có, không có cơ chế bỏ cặp thứ hai. `dropForSession` nhận tùy chọn `cold` do optimizer quyết định; lựa chọn bỏ qua cặp mà message đã bị projection khác làm rỗng/mất call block để hai projection không xung đột. `context/optimize` loại các seq đã bị waste-drop khỏi mục tiêu của mình.

## 3. Đóng băng system prompt theo prompt section

Freeze chạy trong waterfall `system-prompt/assemble`. Sau `next()`, optimizer so danh sách section hiện tại (định danh `name`, `order`, `complete`, `retire`; nội dung render qua `renderPrompt`) với effective section đã commit được fold từ các event `system/message` (`source.sections`, `reset`, `complete`, `compaction/summary` cần rebuild). Drift chỉ nội dung (cùng định danh, khác text) được giữ từ lần defer đầu tối đa `freeze_max_hold_minutes`; drift cấu trúc được giữ từ `frozenSince` tối đa cùng trần; cold, history rewrite (compaction/rebuild hoặc node non-system đầu đổi vị trí) và quá trần thì nhận ngay.

Khi giữ, listener trả về presentation với danh sách section đã commit (interpolate false), nên `systemUpdates()` không ghi `system/message` nào và model tiếp tục thấy prompt đã log; khi nhận, hệ thống tự ghi `system/message` thường. Không có thay đổi model-visible nào ngoài event log. Vì `system-prompt` khôi phục section complete sau waterfall, section complete đang hoạt động được nhận ngay (ghi ở Known Limitations).

## 4. Ngưỡng, token-meter và compaction

`token-meter` cung cấp `measure()`/`contextPressure()` cho `statusFor(session)`; tỉ lệ token/contextWindow được phân loại `normal/soft/hard` theo `pruning.soft_trim_ratio`/`hard_clear_ratio`. Các ngưỡng khác là `Config` có miền: `trim.max_turns` (1–10000), `pruning.keep_last_assistants` (0–100), `pruning.min_prunable_tool_chars` (≥0, mặc định 50000 cho elision kết quả lớn), `freeze_max_hold_minutes` (1–1440), `cache_ttl_seconds` (30–86400 hoặc null).

D5 không port pruner hai tầng tỉ lệ. Node thay thế của compaction (`surfaceOp` dạng replace) bị loại khỏi junk/rewrite; khi `pruning.enabled=true`, optimizer bỏ qua elision kết quả công cụ lớn và để `compaction-tool-result-pruner`/`compaction-basic` cắt. Khi false, optimizer thực hiện elision tất định theo `min_prunable_tool_chars` để không cắt kép bởi hai cơ chế cùng lúc.

## 5. Bất biến AC-96 và kiểm thử

- Chỉ áp thay đổi tiền tố khi cold; warm không ghi event, cùng byte.
- Rewrite tất định: heredoc chỉ đổi `command` trong tool-call args; kết quả lớn cắt đầu/cuối theo marker cố định; bỏ nudge theo regex cố định; test thuộc tính kiểm hai lần cho cùng output.
- Bảo vệ lượt hiện tại và node compaction; giới hạn thời gian giữ system prompt; cấu hình có mặc định và test validation.
- Mọi thay đổi model-visible đi qua `context/optimize`/`context/wasted-drop`/`system/message` và projection thuần; đọc `stateOf`/`statusFor` không ghi event.
- Test gồm pure transforms chuyển từ `test_optimizer.py`/`test_auto_optimize.py`, tích hợp pre-step cold/warm/waste/restore, snapshot phiên `context-optimizer-freeze`, và test byte ổn định tiền tố.
