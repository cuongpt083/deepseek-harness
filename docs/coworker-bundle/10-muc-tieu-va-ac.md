# 10. Mục tiêu và điều kiện nghiệm thu cho bản tái lập

Mục đích: chuyển các chương hành vi 02–05 và các cam kết sửa lỗi ở `09` thành mục tiêu (aim) và điều kiện nghiệm thu (acceptance criteria, AC). Chương này chỉ mô tả hành vi quan sát được và độc lập với codebase đích. Tính khả thi trên DeepSeek Harness (`dsh`) được xác minh ở một phiên khác; mọi điểm nối ở `09` chỉ là gợi ý triển khai, không thuộc AC.

## 0. Nghĩa của tag trên mỗi AC

- **[V §x]**: hành vi của bản gốc, đã được ghi là [V] ở chương/mục `§x` của bundle. AC yêu cầu bản dựng giữ nguyên hành vi đó.
- **[D-09 xx]**: cam kết thiết kế mới (không phải hành vi gốc) lấy từ dòng `xx` của `09`. Không phải sự kiện đã kiểm chứng.
- **[A]**: có điều kiện: phụ thuộc quyết định còn mở ở §6; AC chỉ có hiệu lực sau khi quyết định được chốt.
- **[H]**: hành vi gốc chưa đọc đủ; AC là giả định cần xác nhận.

Một AC có thể mang nhiều tag. Mục tiêu (§1) và điều kiện tổng thể (§8) là cam kết, không phải sự kiện.

## 1. Mục tiêu tổng quát (aim)

Dựng lại ba năng lực của coworker gốc: **advisor** (tư vấn bên thứ hai có ngân sách, sổ ghi, cổng), **workflow đồ thị** (máy trạng thái thuần điều khiển run theo bundle), và **chia sẻ kết nối LLM** (ứng dụng ngoài trong LAN dùng các nhà cung cấp đã cấu hình trên máy, qua giao diện tương thích OpenAI/Anthropic), cùng một số subsystem phụ, với ba cam kết:

1. Giữ hành vi đã [V] ở chương 02–05, trừ khi một dòng của `09` sửa nó.
2. Không mang lỗi gốc đã biết (`09`) sang bản dựng.
3. Mọi quyết định mở ở §6 được chốt trước khi dựng.

Ngoài phạm vi: chọn công nghệ lưu trữ, cách đăng ký plugin, cấu trúc package (thuộc phiên khả thi).

## 2. Ba bảng liệt kê dùng cho AC chung

### T1. Đầu vào model-visible (cho AC-01)

| Id | Đầu vào | Nguồn hành vi |
|---|---|---|
| M1 | Lời nhắc nhịp advisor (kèm marker cố định) | 02 §3 |
| M2 | Thông điệp cổng hoàn tất và cổng cam kết | 02 §5.4, §6 |
| M3 | Ghi chú gắn vào kết quả công cụ (kẹt lỗi, checkpoint) | 02 §7.7, §7.8, §7.9 |
| M4 | Payload từ chối trả về executor | 02 §7.6 |
| M5 | Prompt gửi reviewer (transcript, bằng chứng, sổ mở, câu hỏi) | 02 §7.2 |
| M6 | Nội dung bước workflow được tiêm | 03 §6.2 |
| M7 | Thông điệp lỗi của engine workflow được tiêm lại | 03 §6.1 |
| M8 | Request từ client ngoài đi qua proxy | 04 §6; `09` P16 |

### T2. Danh mục mã lỗi (cho AC-02)

| Nhóm | Mã |
|---|---|
| Advisor | `advisor_error`, `advisor_disabled`, `advisor_unavailable`, `insufficient_context`, `not_needed`, `in_flight`, `budget_exhausted`, `turn_limit`, `max_uses_exceeded`, `advisor_review_required` (02 §7.1, §7.6, §6.3) |
| Từ chối phê duyệt review | `no explicit proceed verdict`, `open findings`, `manifest unknown`, `project or HEAD changed during the review`, `files changed during the review`, `changed files not fully reviewed` (02 §6.2) |
| Workflow | `bad_step`, `not_active`, `join_waiting`, `schema_mismatch`, `missing_route`, `routing_violation`, `missing_reason`, `graph_changed`, `invalid_user_quote`, `step_rejected` (03 §5.2, §6.1) |
| Proxy | 401 (`missing`/`invalid`/`disabled`), 429 throttle kèm `Retry-After`, 429 ngân sách, 403 khóa không được dùng nhà cung cấp, 404 không có ứng viên, 400 thiếu model, 502 không tạo được bộ gọi, 413 body quá lớn (04 §3, §4, §5.3; 413 từ `09` P12) |

### T3. Số điều chỉnh được và miền hợp lệ (cho AC-04)

Giá trị là mặc định của bản gốc; miền chỉ ghi khi bản gốc đã [V]; ô "—" nghĩa là miền chưa được ghi, cần chốt khi viết cấu hình [A].

| Số | Mặc định | Miền | Nguồn |
|---|---|---|---|
| `max_uses` | 0 | 0–200 | 02 §2 |
| `max_per_turn` | 2 | 1–20 | 02 §2 |
| `first_consult_gap` | 2 | ≥1 | 02 §2 |
| `reconsult_gap` | 12 | ≥3 | 02 §2 |
| `refill_steps` | 25 | ≥0 | 02 §2 |
| `turn_refill_steps` | 0 | ≥0 | 02 §2 |
| `checkpoint_files` | 5 | ≥2 | 02 §2 |
| `timeout_seconds` (tư vấn) | 180 | 10–1800 | 02 §2 |
| Khóa mô hình sau lỗi thứ hai | 30 phút | — | 02 §7.2 |
| Trần transcript gửi reviewer | 480 000 ký tự | — | 02 §7.2 |
| Rút kết quả công cụ dài | >4000 → 2000 đầu + 1000 đuôi | — | 02 §7.2 |
| Hạn mỗi lệnh git thu bằng chứng | 6 giây | — | 02 §7.3 |
| Trần bằng chứng (tổng, diff/file, số file) | 40 000 / 8000 / 12 | — | 02 §7.3 |
| `max_events` workflow | 1000 | — | 03 §2 |
| `max_attempts` mỗi bước | 10 | — | 03 §2 |
| Throttle xác thực proxy | 10 lần / 60 s / khóa 60 s | — | 04 §3 |
| Kích thước body proxy | 32 MiB | — | `nanobot/llm_proxy/server.py:29` [V] |
| Hạn reservation ngân sách | (mới) | — | `09` P04 |

Ghi chú P0: các dòng proxy của T3 (throttle xác thực, kích thước body, hạn reservation) được giữ làm hồ sơ nhưng thuộc phạm vi N/A vì D19 loại LLM proxy khỏi v1/v1.1. AC-90..AC-96 (context/keep-warm) nằm ở `12-pham-vi-va-lo-trinh-v1.md` §4; thiết kế `Config` tương ứng ở `14-thiet-ke-p0.md`.

## 3. AC chung

- **AC-01 Tái dựng được.** Với mỗi đầu vào T1, tồn tại một đường tái dựng từ dữ liệu bền cho ra nội dung giống từng byte với bản đã gửi. Kiểm: dựng hai lần cho cùng trạng thái, so từng byte; xóa dữ liệu bền thì phép dựng lại thất bại thay vì cho kết quả khác. [D-09 A10, P16]
- **AC-02 Lỗi là hợp đồng.** Mỗi mã ở T2 có thông điệp nguyên văn được ghi trong tài liệu, không đổi giữa các lần chạy cùng cấu hình; thông điệp lỗi workflow hiển thị nguyên văn cho mô hình. [V 03 §1, 02 §6.2]
- **AC-03 Cấu hình sai thì không nạp.** Mỗi giá trị ngoài miền ở T3, và cặp cấu hình mâu thuẫn (ví dụ chính sách `evidence` mà sổ tắt), làm nạp thất bại với thông điệp nêu tên trường. Không có đường âm thầm dùng mặc định. [V 02 §2: cặp `evidence` + sổ tắt phải báo lỗi rõ, không dựa validator vì bộ nạp gốc nuốt lỗi; D-09 A07 cho cơ chế "nạp thất bại"; miền T3 là [V] 02 §2 bảng cấu hình]
- **AC-04 Số điều chỉnh là cấu hình.** Mỗi dòng của T3 đọc được từ cấu hình và có test đổi giá trị rồi quan sát hành vi đổi theo. [D-09 P09, P12, A04, A05, W07]
- **AC-05 Bền trước khi báo xong.** Sau khi báo hoàn tất một bước workflow, đóng một mục sổ advisor, hoặc ghi token vào ngân sách, giết tiến trình rồi mở lại vẫn thấy trạng thái đó. [D-09 W01, P06]
- **AC-06 Không mất cập nhật đồng thời.** Với N thao tác tăng đồng thời trên cùng một bản ghi (bộ đếm bước advisor, `used` của một khóa, đề xuất staged), giá trị cuối bằng đúng giá trị đầu cộng tổng các lần tăng; không thao tác nào bị ghi đè. Với đề xuất staged (S01, không phải phép tăng): hai thao tác đồng thời lên cùng một đường dẫn cho ra đúng một đề xuất chờ duyệt và các đề xuất còn lại ở trạng thái bị thay thế; không đề xuất nào biến mất hay cùng ở trạng thái chờ. [D-09 A11, P03, S01]

## 4. AC cho advisor (chương 02)

Mục tiêu: một lượt tư vấn từ mô hình mạnh hơn, có ngân sách, sổ ghi có cấu trúc, cổng hoàn tất và cổng cam kết, đúng ở cả hai chính sách `legacy` và `evidence`.

- **AC-10 Nhịp nhắc.** Bảng test: coding xong chưa tư vấn → `coding_result`; chưa tư vấn và bước ≥ `first_consult_gap` → `first`; đã tư vấn và bước ≥ `reconsult_gap` → `reconsult`; còn lại không nhắc. Bước làm việc đếm đúng nhóm công cụ không-đọc-khảo sát và đặt lại ở mỗi lời gọi advisor. [V 02 §3]
- **AC-11 Admit.** Bảng test phủ mọi nhánh: `legacy` (`max_uses_exceeded`, `turn_limit`, cho phép, lượt bổ sung = bước/`turn_refill_steps`), `evidence` (`in_flight`, `not_needed`, `budget_exhausted`, cho phép). Admit là hàm thuần: cùng trạng thái, cùng kết quả. [V 02 §4]
- **AC-12 Sổ ghi.** `must_fix`/`verify` mới thay thế cũ (mục vắng coi như đóng); `do_not`/`pitfalls` tích lũy, khử trùng không phân biệt hoa thường, giữ tối đa 8 mục gần nhất; khối JSON thiếu hoặc lỗi thì sổ không đổi; thiếu `verdict` thì không được coi là phê duyệt; chỉ advisor đổi trạng thái `done_when`. [V 02 §5.1–5.2; "tối đa 8" là [V 02 §5.2 dòng 104]]
- **AC-13 Đầu ra của cổng hoàn tất.** Khi sổ còn mục `must_fix`/`verify` mở, cổng trả quyết định "chặn" kèm thông điệp liệt kê từng mục; ở chính sách `evidence`, bằng chứng do executor gửi chỉ chuyển mục sang "đã sửa nhưng chưa review", không đóng mục. [V 02 §5.4]
- **AC-14 Cổng cam kết.** Bộ phân loại gán đúng năm lớp (`destructive`, `publication`, `unsupported_commit_form`, `local_commit`, `other`), lệnh ghép lấy lớp rủi ro cao nhất. Phê duyệt review chỉ khi đủ năm điều kiện của 02 §6.2; mỗi lý do từ chối trả nguyên văn (T2). Phê duyệt của người dùng gắn một manifest chính xác và một lớp hành động, dùng được tối đa một lần, không đặt được cho manifest `unknown`. [V 02 §6.1–6.2, §7.7]
- **AC-15 Phạm vi bao phủ.** Một file chỉ được coi là đã gửi đủ khi nội dung hoàn chỉnh (không bị cắt ở giới hạn riêng) và còn nguyên sau lần cắt tổng; các file còn lại nằm trong danh sách "bị bỏ hoặc bị cắt" và không bao giờ được coi là bao phủ; phần bị cắt mang dấu cắt kèm số ký tự mất. [V 02 §7.3 cho điều kiện "nguyên sau cả hai giới hạn"; H 02 §8 cho đường gửi qua `files` (suy từ giới hạn, chưa chạy thử); D-09 A05 cho dấu cắt]
- **AC-16 Ngữ cảnh mỏng.** Khi không được phép mỏng, run hiện tại không có kết quả công cụ ngoài nhóm không-bằng-chứng, toàn phiên có dưới 3 kết quả như vậy, và run có dưới 6000 ký tự: trả `insufficient_context`, không tính lượt, đánh dấu từ chối sớm để lần sau được chấp nhận. Được phép mỏng khi brainstorm, room review (ngoài v1 theo D2, AC-31 N/A), đã từ chối sớm, đã dùng ít nhất một lần, hoặc người dùng yêu cầu rõ. [V 02 §7.2]
- **AC-17 Cầu chì theo khóa mô hình.** Lần lỗi thứ hai liên tiếp khóa mô hình 30 phút (cấu hình được); một lần thành công xóa bộ đếm; khóa đang mở thì trả `advisor_unavailable` mà không gọi mô hình; thất bại gồm ngoại lệ, quá hạn, `finish_reason` lỗi, nội dung rỗng. [V 02 §7.2]
- **AC-18 Phê duyệt và khởi động lại.** Theo D16 (giữ hành vi gốc): phê duyệt gắn mã khởi động tiến trình; sau restart review đã duyệt đọc ra là chưa duyệt với lý do nguyên văn `restart: a new review is required` nhưng coverage vẫn giữ; phê duyệt người dùng từ tiến trình khác bị bỏ; phê duyệt người dùng dùng tối đa một lần. [V 02 §7.7; D16]
- **AC-19 Checkpoint đúng điểm.** Checkpoint `before_write` làm công cụ ghi bị giữ trước khi nó chạy; `after_exec` bắn sau khi lệnh khớp chạy xong; `after_steps:n` thay khoảng nhắc; mỗi checkpoint bắn tối đa một lần cho mỗi lần tư vấn và không bắn khi hết trần. (Hành vi gốc: `before_write` bắn sau lần ghi khớp đầu [V 02 §7.9].) [D-09 A01]
- **AC-20 Nhận diện lặp lỗi.** Lần thứ hai gặp cùng chữ ký lỗi thì báo kẹt, lần thứ ba trở đi không báo lại [V 02 §7.8]; chữ ký không phụ thuộc đối số: cùng một lỗi với hai dòng lệnh khác đối số tính là lặp [D-09 A08, thay cho chữ ký gốc là lệnh chuẩn hóa khoảng trắng]; bộ đếm xóa khi executor gọi advisor; chỉ chạy khi advisor bật, chế độ `coding`, `stuck_detection` bật, chưa hết trần. [V 02 §7.8]
- **AC-21 Đọc không có tác dụng phụ.** Đọc trạng thái advisor trên phiên trống hai lần không tạo bản ghi hay thay đổi dữ liệu bền. [D-09 A09; V 01 §3 mô tả lỗi gốc]
- **AC-22 Ghi chú gắn kết quả cũ.** Ghi chú gắn vào kết quả công cụ cũ mang cùng nội dung, byte ổn định, nối đúng một lần ở mỗi lần dựng request, và dựng lại được từ dữ liệu bền (T1 M3). [V 02 §7.7 cho "byte ổn định, không nối hai lần"; D-09 A10 cho tái dựng]
- **AC-23 Reset theo transcript.** Khi số tin của phiên ít hơn số đã thấy lần trước, các trạng thái theo transcript (số lượt dùng, cờ từ chối sớm, lịch sử, sổ, ghi chú, bộ đếm bước, cờ checkpoint, scope đã kết luận, trạng thái review) reset; preset, chế độ, epoch giữ. [V 02 §7.7]
- **AC-24 Lệnh bọc.** `sudo sh -c 'git push'`, `bash -c "git commit"`, `env git reset --hard` đều bị giữ ở cổng cam kết; lệnh có dấu hiệu không đảo ngược mà không phân loại được bị coi `unsupported_commit_form`. [V 02 §6.1 cho quy tắc; D-09 A03 cho bộ fixture; H 02 §8: lệnh bọc lạ có thể lọt]
- **AC-25 Bằng chứng thiếu được đánh dấu.** Khi một lệnh thu bằng chứng quá hạn hoặc lỗi, gói gửi reviewer chứa dấu `evidence_unavailable` kèm lý do; không im lặng. (Hành vi gốc: lỗi bị nuốt [V 02 §7.3].) [D-09 A04]
- **AC-26 Không mang trường chết.** Trần tổng ghi đè theo phiên chỉ tồn tại nếu có thao tác ghi tường minh có test ghi–đọc. [D-09 A06; V 02 §8 mô tả trường chỉ có chỗ đọc]
- **AC-27 Đồng thời.** Hai hook đồng thời tăng bộ đếm bước: tổng đúng (xem AC-06). [D-09 A11]
- **AC-28 Ngưỡng nhắc.** Theo D17: `first_consult_gap` mặc định 2 và `reconsult_gap` mặc định 12; cả hai là `Config` có miền và có test ghi lại mặc định. [D17; V 02 §2]
- **AC-29 `max_per_turn` khi `max_uses = 0`.** Theo D18: khi `max_uses=0`, chính sách `legacy` bỏ luôn trần theo lượt (không còn `turn_limit`); khi `max_uses>0`, áp `max_per_turn` (1–20, mặc định 2) cùng phần bù `turn_refill_steps`; chính sách `evidence` không có trần theo lượt. [D18]
- **AC-30 Manifest.** Manifest có dạng `{root, head, paths}`; `paths` là `unknown` khi git lỗi/hết giờ, quá 500 đường dẫn, có submodule, đường dẫn lạ hoặc symlink; cây sạch là `{}` chứ không phải `unknown`; file xóa mang giá trị `deleted`. [V 02 §7.3]
- **AC-31 Room review — N/A trong v1.** Phòng nhiều agent ngoài v1 theo D2; hành vi gốc được giữ làm tham chiếu ở 02 §7.1. [V 02 §7.1; D2]
- **AC-32 Hai lần admit.** Ở `evidence`, trạng thái được đọc lại và admit lần hai sau các bước có chờ; scope được đăng ký "đang chạy" ngay sau admit không có chờ xen giữa, và luôn được nhả ở mọi đường thoát. Hai lời gọi đồng thời cùng scope: một chạy, một nhận `in_flight`. [V 02 §7.1]

## 5. AC cho workflow đồ thị (chương 03)

Mục tiêu: engine máy trạng thái thuần điều khiển run theo bundle; mô hình chỉ làm một bước và báo kết quả trong một khối JSON; có resume, ghim đồ thị, cổng người dùng. Workflow đồ thị là một năng lực riêng, không thay thế workflow dạng script của `dsh` (quan hệ giữa hai bên thuộc phiên khả thi).

> Phạm vi P0: AC-40..AC-53; AC-50 được triển khai sau P5 theo quyết định port đầy đủ raw + LLM auto.

- **AC-40 Kiểm bundle.** Mỗi lỗi chặn và mỗi cảnh báo ở 03 §3 có một test; chế độ strict biến thiếu schema `decision` hoặc cạnh ngoài `enum` thành lỗi. [V 03 §3]
- **AC-41 Lỗi trước khi đổi trạng thái.** Mỗi lỗi ở 03 §5.2 xảy ra trước khi trạng thái đổi; run giữ nguyên và thử lại được. [V 03 §5.2]
- **AC-42 Join.** Join chờ khi còn bước khác đang hoạt động; khi kích hoạt, nhánh đã đến chuyển sang "lần gần nhất"; `on_fail=continue` bỏ nhánh và đánh giá lại join; `on_fail=abort` hủy các bước `focus`/`waiting`; run `done` khi không còn bước hoạt động. [V 03 §5.1–5.2]
- **AC-43 Ghim đồ thị.** `graph_hash` phủ `start`, `max_events` và mỗi bước (loại, `on_fail`, `max_attempts`, cạnh kèm `when`, schema), không phủ prose; đồ thị đổi giữa chừng → `graph_changed` và run không đi tiếp; chấp nhận đổi là tùy chọn tường minh. [V 03 §5.3]
- **AC-44 Bền và dựng lại được.** Trạng thái run dựng lại được từ chuỗi sự kiện chỉ-thêm tại mọi điểm cắt; giết tiến trình ngay sau khi hoàn tất bước thì mở lại thấy bước `done`. (Hành vi gốc: `run.json` không fsync, không nguyên tử với `trace.jsonl` [V 03 §9].) [D-09 W01, W02]
- **AC-45 Resume.** Resume đặt lại `pending`, `awaiting`, số lần thử, số lượt; run tiếp tục từ bước đang chờ và không chạy lại bước `done`. [V 03 §6 cho phần đặt lại; H cho "không chạy lại bước `done`", chưa đọc]
- **AC-46 Cổng người dùng.** Câu trả lời đến trước khi bước `human` mở được xếp hàng và dùng đúng một lần; `user_quote` không là chuỗi con (sau chuẩn hóa) của câu trả lời thật → `invalid_user_quote`; mô hình báo kết quả khi người dùng chưa trả lời → bước vẫn chờ và ghi `premature_human_output`. [V 03 §6.1 cho quote và premature; D-09 W05 cho xếp hàng; H 03 §9 cho hành vi gốc khi trả lời sớm]
- **AC-47 Thử lại và hết lượt.** Lỗi engine tăng số lần thử và tiêm lại đúng thông điệp lỗi; hết ngưỡng thử lại thì bước hoàn tất với `fail` ("engine rejected output") và số lần thử về 0; `attempts + 1 > max_attempts` → run `failed` "không hội tụ". [V 03 §5.1, §6.1; D-09 W04 cho định nghĩa kết cục sau `fail`]
- **AC-48 Không treo.** Với mọi đồ thị hợp lệ (kể cả có chu trình), run luôn đạt trạng thái cuối hoặc bị hủy vì `max_events` với lý do ghi rõ. Kiểm bằng bộ đồ thị sinh ngẫu nhiên. [D-09 W09; V 03 §4 cho `max_events`]
- **AC-49 Registry.** Ref là `<slug>` hoặc `skill:<skill>/<slug>`; ref không hợp lệ hoặc có thư mục ẩn bị từ chối; bản workspace thắng bản đóng gói; bundle lỗi vẫn được liệt kê kèm thông báo; một phiên chỉ có tối đa một run đang gắn. [V 03 §6, §7]
- **AC-50 Distill.** Distill sinh bundle `<slug>-draft`, không ghi đè bundle đã có, không tự đăng ký, không tự chạy; `workflow_distill` và `/workflow save` hỗ trợ raw tất định cùng LLM auto dùng preset advisor, circuit breaker dùng chung, quyền đọc session theo workspace/cwd và ghi qua `ctx.fs` theo sandbox của session. [V 03 §8; thiết kế port trong `workflow_distill` + `/workflow save`]
- **AC-51 Lỗi listener được chứa.** Listener lỗi không đổi trạng thái run, được ghi log, và tăng một bộ đếm quan sát được. (Hành vi gốc: lỗi bị nuốt [V 03 §7].) [D-09 W03]
- **AC-52 Ghi lý do chọn đích.** Đích do mô hình chọn và lý do (`reason`) được ghi vào nhật ký run; đích ngoài tập cạnh bị từ chối nguyên văn. [V 03 §5.2 cho từ chối; D-09 W06 cho ghi nhật ký]
- **AC-53 Run id duy nhất.** Hai run bắt đầu đồng thời có id khác nhau. (Hành vi gốc: không đảm bảo [H 03 §7].) [A]

## 6. AC cho chia sẻ kết nối LLM (chương 04) — N/A theo D19

D19 loại LLM proxy khỏi v1/v1.1; toàn bộ AC-60..AC-73 dưới đây được giữ làm hồ sơ tham chiếu cho một phiên quyết định phạm vi riêng, không phải điều kiện nghiệm thu v1.

- **AC-60 Xác thực khóa.** Bốn kết quả: thiếu bí mật → `missing`; băm không khớp → `invalid`; khóa tắt → `disabled`; khóa bật → thành công; so sánh hằng thời gian. Bí mật chỉ nhận qua header; gửi qua tham số truy vấn → 401; log không chứa bí mật thô; kho khóa không có bí mật băm hợp lệ thì xác thực luôn thất bại. Bí mật thô chỉ hiện một lần khi tạo hoặc tái tạo; tái tạo giữ id và cấu hình, vô hiệu bí mật cũ. [V 04 §2–3 cho bốn kết quả, hằng thời gian, hiện một lần, tái tạo; D-09 P01, P02 cho header-only và băm]
- **AC-61 Quyền theo khóa.** Nếu khóa có danh sách nhà cung cấp thì chỉ các nhà đó; nếu không và có danh sách model thì so với model yêu cầu; cả hai trống thì cho phép; danh sách model trả về lọc theo quyền. [V 04 §2, §3]
- **AC-62 Định tuyến.** Remap khớp thì chỉ dùng cặp đó; không khớp thì ứng viên theo tiền tố `nhà-cung-cấp/model`, khóa cấu hình, khóa đăng ký; chỉ giữ nhà cung cấp dùng được trên máy; OAuth đứng trước; 403 của ứng viên đầu không chặn ứng viên sau; không ứng viên → 404; thiếu model → 400. [V 04 §4]
- **AC-63 Ngân sách có giữ chỗ.** Với hạn mức H và n request đồng thời, tại mọi thời điểm `used + reserved ≤ H`; request không đủ chỗ nhận 429 trước khi gọi nhà cung cấp; reservation rò (tiến trình chết) được thu hồi sau hạn cấu hình, `used` không đổi. (Hành vi gốc: không giữ chỗ nên có thể vượt hạn mức [V 04 §5.2].) [D-09 P03, P04]
- **AC-64 Token của lời gọi hỏng.** Nhà cung cấp trả một phần rồi lỗi: token đã nhận được ghi vào `used`; lỗi trước byte đầu tiên: hoàn toàn bộ chỗ giữ, `used` không đổi; usage thiếu thì ước lượng ký tự/4 (tối thiểu 1 mỗi chiều) và đánh dấu ước lượng. [V 04 §5.2 cho ước lượng; D-09 P05 cho hai nhánh lỗi]
- **AC-65 Ghi bền, lỗi không nuốt.** Lỗi ghi trạng thái ngân sách làm request thất bại với mã lỗi (không trả thành công); kho trạng thái hỏng hoặc sai phiên bản thì các route proxy không mở. (Hành vi gốc: ghi đè cả file, nuốt lỗi, hỏng thì coi như chưa dùng [V 04 §5.2].) [D-09 P06, P07]
- **AC-66 Chu kỳ ngân sách.** Mỗi chu kỳ (`5h`, `daily`, `weekly` ISO, `monthly`, `lifetime`, `none`) có bucket đúng lịch; khi bucket đổi, số dùng coi như 0. Khối `5h` cuối ngày: giữ 4 giờ như gốc hoặc sửa thành đều. [V 04 §5.1 cho bucket; A §6 #3 cho khối cuối]
- **AC-67 Hai giao diện lỗi.** Vượt ngân sách không streaming → HTTP 429 (OpenAI `insufficient_quota`, Anthropic `rate_limit_error`); stream đã mở thì lỗi đi trong SSE; OpenAI gửi `[DONE]` trước khi đóng. [V 04 §5.3]
- **AC-68 Usage.** `/v1/usage` trả tổng hợp lượt và token theo khóa trong cửa sổ thời gian kèm trạng thái ngân sách; trường chi phí không xuất hiện khi chưa có bảng giá; lỗi ghi usage không làm hỏng phản hồi nhưng tăng bộ đếm quan sát được. [V 04 §6 cho tổng hợp và lỗi ghi không hỏng phản hồi; D-09 P10, P11]
- **AC-69 Biên mạng.** Bind một IP LAN cụ thể; địa chỉ wildcard bị từ chối khi nạp; khi bind ngoài loopback thì bắt buộc cấu hình TLS, thiếu cert/key thì nạp thất bại [D-09 P13]; listener của proxy không phục vụ giao diện quản trị hay giao diện web nào ngoài route proxy và health; không có route quản trị không xác thực. Với khóa proxy hợp lệ, không route nào ngoài route proxy trả dữ liệu. [V 04 §3 cho danh sách route của proxy gốc: health, models, usage, completions, messages; "không phục vụ route nào khác" là cam kết D-09 P13, P14, không phải hành vi gốc đã [V]] [A: cơ chế xác thực P15, §6 #2]
- **AC-70 Kiểm toán request ngoài.** Mỗi request qua proxy có một bản ghi kiểm toán cùng `request_id` với bản ghi usage, theo phương án P16 đã chốt; xóa bản ghi thì phép tái dựng thất bại. [D-09 P16] [A: §6 #1]
- **AC-71 Ánh xạ hai chiều.** Bộ fixture hội thoại (tool call, ảnh, nhiều system message) đi qua ánh xạ OpenAI/Anthropic → nội bộ → ngược lại giữ nguyên nội dung. [D-09 P17]
- **AC-72 Throttle.** Từ ngưỡng thất bại (mặc định 10 trong 60 giây) khóa nguồn 60 giây, trả 429 kèm `Retry-After` kể cả khi bí mật đúng; thành công xóa bộ đếm; ngưỡng là cấu hình; một nguồn sai không chặn nguồn khác. [V 04 §3; D-09 P09 cho khóa theo cặp]
- **AC-73 Body quá lớn.** Body vượt `maxBodyBytes` → 413 trước khi đọc hết. [D-09 P12]

## 7. AC cho các subsystem phụ (chương 05) — AC-80..AC-82 N/A, AC-83 gộp vào AC-92

Chương 05 phần lớn là [H]; chỉ các AC dưới đây dựa trên khẳng định đã [V]. Các khối còn lại (phòng, coding, ảnh, số liệu, context) chưa có AC cho đến khi đọc thân hàm (xem `09` S04). Theo D2, AC-80..AC-82 (ghi có duyệt, trình duyệt, obscura) ngoài v1; AC-83 được gộp vào AC-92 trong `12` §4 (vòng đời ping không đè lượt thật).

- **AC-80 Ghi có duyệt.** Mặc định tắt; đề xuất bị từ chối khi nội dung không phải chuỗi (400), lớn hơn 5 MiB (413), đường dẫn là thư mục (400) hoặc ngoài dự án (403); đề xuất ghi đè file đã có phải kèm phiên bản đã đọc, thiếu hoặc file đã đổi thì 409 kèm phiên bản hiện tại; đề xuất mới cho cùng đường dẫn đánh dấu đề xuất chờ cũ là bị thay thế; danh sách xếp mới nhất trước và gắn cờ "cũ" khi file đổi; chấp nhận một phần dùng cùng kiểm tra phiên bản. Hai đề xuất đồng thời cho một đường dẫn: đúng một đề xuất chờ duyệt, một bị thay thế. File hỏng khi đọc bị bỏ qua. [V 05 §7; D-09 S01 cho trường hợp đồng thời]
- **AC-81 Giới hạn trình duyệt.** Mặc định tắt; daemon không tự khởi động; tối đa 2 phiên mỗi khóa và 5 phiên tổng; nhàn rỗi 30 phút thì dọn; chặn mặc định gmail/outlook. [V 05 §2 cho giá trị mặc định; H cho hành vi thực thi, chưa đọc]
- **AC-82 Obscura.** Khóa `allow_private_network` mặc định `false`; địa chỉ IP riêng ở dạng literal bị chặn khi `false`; mặc định nhàn rỗi 15 phút, tối đa 1 phiên mỗi khóa và 8 phiên tổng. [V 05 §3 cho giá trị mặc định; H cho phạm vi chặn IP riêng (literal hay sau phân giải DNS)]
- **AC-83 Keep-warm không đè lượt thật — gộp vào AC-92.** Ping giữ ấm không được gửi khi một request thật của cùng phiên đang bay; lượt thật luôn thắng. Điều kiện này được kiểm ở AC-92 trong `12` §4. [D-09 S03; H 05 §11; D7]

## 8. Quyết định cần chốt trước khi dựng

Các quyết định mở của bản khảo sát đã được chốt trong `12` và `13`: D16 (AC-18, giữ hành vi gốc), D17 (AC-28, mặc định 2/12), D18 (AC-29, `max_uses=0` bỏ trần lượt), D19 (AC-60..AC-73 N/A), D2 (AC-31, AC-80..AC-82 N/A; AC-83 gộp AC-92), D10 (AC-50 hoãn nhưng đã triển khai qua port đầy đủ raw + LLM auto), D4 (AC-96 v1.1), D12 (WebUI/đa tiến trình N/A). P0.1–P0.8 chốt chi tiết hiện thực trong `14-thiet-ke-p0.md`; AC-53 được chấp nhận (run id duy nhất).

## 9. Truy vết `09` → AC

Mỗi dòng của `09` (46 dòng) ánh xạ tới một AC hoặc "N/A" kèm lý do.

| Dòng `09` | AC | Dòng `09` | AC |
|---|---|---|---|
| P01 | AC-60 | A09 | AC-21 |
| P02 | AC-60 | A10 | AC-22 |
| P03 | AC-63 | A11 | AC-27, AC-06 |
| P04 | AC-63 | A12 | AC-28 |
| P05 | AC-64 | A13 | AC-29 |
| P06 | AC-65 | A14 | N/A: sửa tài liệu bảng điểm nối, thuộc phiên khả thi |
| P07 | AC-65 | A15 | N/A: ánh xạ sang package có sẵn, thuộc phiên khả thi |
| P08 | AC-66 | W01 | AC-44 |
| P09 | AC-72 | W02 | AC-44 |
| P10 | AC-68 | W03 | AC-51 |
| P11 | AC-68 | W04 | AC-47 |
| P12 | AC-73 | W05 | AC-46 |
| P13 | AC-69 | W06 | AC-52 |
| P14 | AC-69 | W07 | AC-04 |
| P15 | AC-69 | W08 | N/A: sửa tài liệu bảng điểm nối |
| P16 | AC-70 | W09 | AC-48 |
| P17 | AC-71 | W10 | AC-22 |
| A01 | AC-19 | S01 | AC-80 |
| A02 | AC-18 | S02 | AC-80 |
| A03 | AC-24 | S03 | AC-83 |
| A04 | AC-25 | S04 | N/A: chưa đọc thân hàm, chưa có hành vi để nghiệm thu |
| A05 | AC-15 | | |
| A06 | AC-26 | | |
| A07 | AC-03 | | |
| A08 | AC-20 | | |

## 10. Điều kiện nghiệm thu tổng thể

Bản dựng được coi là nghiệm thu khi (cam kết, không phải sự kiện đã đạt):

1. Mỗi AC ở §3–§7 không mang điều kiện [A] chưa chốt có một test tự động chạy xanh trên cây sạch.
2. Mỗi dòng ở §9 trỏ tới AC có test hoặc có lý do N/A.
3. Mọi mục §8 đã được chốt và kết quả ghi vào chương tương ứng; AC mang tag [A] được cập nhật tag.
4. Không có hành vi gắn [V] ở chương 02–05 bị đổi ngoài những dòng `09` nêu tên.
5. Mỗi AC mang tag [H] được đọc lại thân hàm nguồn và nâng hoặc sửa tag trước khi nghiệm thu.
