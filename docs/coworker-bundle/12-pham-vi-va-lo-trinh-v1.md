# 12. Phạm vi và lộ trình v1 (đã chốt)

Tài liệu này ghi các quyết định phạm vi và lộ trình cho bản dựng trên DeepSeek Harness (`dsh`), sau khi đối chiếu bộ bundle 00–11 với mã nguồn `dsh` và với baseline NGTutorBot. Baseline NGTutorBot dùng cho Context/keep-warm là HEAD `f3339c0b` (bundle 00–11 ghi `b8525312b`; Context/keep-warm khi đó chỉ có [H] nên đã đọc lại theo HEAD). Chương 05 §5 được thay bằng §3 dưới đây.

## 1. Quyết định đã chốt

| Mã | Quyết định |
|---|---|
| D1 | Phạm vi v1 gồm: workflow đồ thị, advisor, LLM proxy, context/keep-warm (bản rút gọn ở §3) |
| D2 | Toàn bộ subsystem khác của chương 05 (phòng/agent con, trình duyệt, obscura, coding, xử lý ảnh, số liệu SQLite, ghi có duyệt/AC-80) ra khỏi v1 |
| D3 | Chương 11 (Anthropic OAuth + patcher) ra khỏi v1, tách thành quyết định riêng |
| D4 | Optimizer của context/keep-warm hoãn sang **v1.1**; v1.1 thiết kế theo mô hình `dsh` (session event + message projection, `token-meter`, prompt section, capability của route), giữ nguyên các bất biến hành vi đã [V] của bản gốc |
| D5 | Pruner dùng cơ chế hiện có của `dsh` (`compaction-tool-result-pruner`, `compaction-basic`, `token-meter`); không port pruner hai tầng tỷ lệ |
| D6 | `compaction_override` ra khỏi v1; `reuse_live_call_context` ra khỏi v1 |
| D7 | Keep-warm là một package/service dùng chung về mã cho agent-session và LLM proxy; theo D14 mỗi tiến trình có instance riêng, không chia sẻ trạng thái runtime qua tiến trình |
| D8 | `mark_context_wasted` giữ trong v1, kèm luật bỏ cặp call/result khi cache nguội (một phần của optimizer, xem AC-94) |
| D9 | Baseline đọc mã NGTutorBot theo HEAD `f3339c0b` |
| D10 | Distill workflow hoãn sang v1.1 (đang [H], không có AC đủ chắc); run id duy nhất được chấp nhận |
| D11 | Workflow đồ thị là seam anh em của `ctx.workflowEngine` (không đặt trong `ctx.workflowEngine`), tái dùng từ vựng `workflow/*` và `ctx.jobs` |
| D12 | WebUI và lưu trạng thái đa tiến trình ra khỏi v1 |
| D13 | P08: chu kỳ ngân sách dùng block đều **4 giờ** thay cho block 5 giờ (không còn khối cuối 4 giờ dị biệt); block căn theo múi giờ cấu hình |
| D14 | P14: proxy chạy trong **tiến trình riêng** (profile `dsh` riêng, ví dụ `llm-proxy`), chỉ khởi chạy khi người dùng bật, không tự động bật khi khởi động `dsh`; không nằm trong profile web/headless/base |
| D15 | P15: proxy xác thực API key theo cơ chế riêng theo P02 (băm HMAC-SHA-256 với pepper lưu trong credential record riêng của proxy, so sánh hằng thời gian); khoá API của proxy độc lập, không dùng chung khoá/token xác thực của `dsh` |
| D16 | A02: **giữ hành vi gốc** — phê duyệt (cả review của advisor lẫn phê duyệt người dùng) gắn mã khởi động tiến trình; sau restart phải review/duyệt lại (review đã duyệt đọc ra là chưa duyệt với lý do `restart: a new review is required`, coverage vẫn giữ; phê duyệt người dùng từ tiến trình khác bị bỏ); ghi thành luật hành vi có test |
| D17 | A12: **giữ mặc định gốc** `first_consult_gap=2`, `reconsult_gap=12`; cả hai là `Config` và có test ghi lại mặc định |
| D18 | A13: **chọn (c)** — khi `max_uses=0` thì bỏ luôn giới hạn trần theo lượt ở chính sách `legacy` (không còn `turn_limit`); `max_uses>0` mới áp trần theo lượt `max_per_turn` (miền 1–20, mặc định 2) cùng phần bù `turn_refill_steps`; chính sách `evidence` vốn không có trần theo lượt |

Các mục còn đề xuất, cần xác nhận trước giai đoạn tương ứng: P16 chọn (b) `purpose` phụ + nhật ký kiểm toán riêng. Ba chi tiết nhỏ của D13–D15 ghi theo cách hiểu mặc định, chỉnh khi cần: tên khoá chu kỳ `4h` và múi giờ mặc định (P08); cách người dùng bật proxy (chạy tay `dsh --profile llm-proxy` hay có lệnh bật/tắt tiến trình con) (P14); vị trí lưu pepper và việc proxy dùng credential provider của host (P15).

## 2. Phạm vi v1

| Năng lực | Nội dung v1 | AC |
|---|---|---|
| Workflow đồ thị | Engine máy trạng thái thuần, format bundle, driver (session event + projection), registry, tool | AC-40..AC-53 (trừ distill) |
| Advisor | Chính sách nhịp, admit, sổ ghi, cổng hoàn tất, cổng cam kết, công cụ `advisor`, gói bằng chứng, nhận diện lặp lỗi, checkpoint | AC-10..AC-32, trừ mục bằng chứng "đề xuất ghi chờ duyệt" và `file_write_staged`; AC-18 theo D16 (restart phải duyệt lại), AC-28 theo D17 (mặc định 2/12), AC-29 theo D18 (`max_uses=0` bỏ luôn trần lượt) |
| LLM proxy | Profile/listener riêng, khoá + throttle, router, ngân sách có giữ chỗ, usage, ánh xạ OpenAI/Anthropic, CLI khoá | AC-60..AC-73; P01–P17 |
| Context/keep-warm | Theo §3: keep-warm service dùng chung, `mark_context_wasted`, nối cấu hình compaction/token-meter/`cacheRetention` | AC-90..AC-95 |

Ngoài v1: phần còn lại chương 05, chương 11, WebUI, đa tiến trình, distill, optimizer đầy đủ (v1.1), `compaction_override`, `reuse_live_call_context`.

## 3. Context/keep-warm: hành vi đã [V] tại HEAD `f3339c0b`

Baseline tổ chức logic trong `nanobot/coworker/context/`: `optimizer.py` (optimizer cache-aware), `pruning.py` (pruner hai tầng khi cache lạnh), `keepalive.py` + `cache_policy.py` + `keepalive_state.py` (keep-warm), `tools.py` (`mark_context_wasted`), `metrics.py` (thống kê cache trong bộ nhớ cho WebUI). Điểm nối vào hook nằm ở `nanobot/coworker/hook.py` (`transform_request`, `adjust_provider_context`, `after_iteration`, `on_finally`) và cấu hình ở `nanobot/coworker/config.py` (`TrimConfig`, `KeepaliveConfig`, `ContextPruningSchema`, `ContextConfig`).

Mặc định cấu hình: `trim.enabled=false`, `max_turns=20`; `optimize=false`; `pruning.enabled=false`, `keep_last_assistants=3`, `soft_trim_ratio=0.3`, `hard_clear_ratio=0.5`, `min_prunable_tool_chars=50000`; `freeze_system_prompt=false`, `freeze_max_hold_minutes=60`; `cache_ttl_seconds=None`; `keepalive.enabled=false`, `strategy=ping`, `window_minutes=30`, `max_pings=4`, `lead_seconds=60`.

| Khối | Bản gốc [V] | Vị trí trên `dsh` trong v1 |
|---|---|---|
| Keep-warm | Runner nền tick 15 s; capture messages + tools của request thật cuối cùng theo session; `evaluate` trả `none/kickstart/rewarm/ping`; ping = gửi lại đúng payload đã capture + một user turn cố định, bỏ phản hồi, cập nhật `last_touch`, `pings`, `warm_hits`, token đã tốn; `mark_in_flight` chặn ping khi lượt thật đang chạy; `ttl1h` đặt `cache_retention="long"` và bỏ ping định kỳ khi provider hỗ trợ | Service dùng chung mới (Agent Note); capture dựng lại từ session log thay vì giữ bản sao trong RAM; ping là request phụ khai báo `purpose` trong `LlmRequestPurposeMap`; usage vào `token-meter`; suppression dựa trên trạng thái lượt/step của agent; TTL/lead/ping_cap là `Config` theo capability của route |
| `mark_context_wasted` | Tool nhận `recent` (1..50), `ids`, `reason`; lỗi khi không có gì để đánh dấu; gộp khử trùng, tối đa 500 id trong session state; cặp call/result bị bỏ khỏi payload chỉ khi bật optimize và cache nguội; bảo vệ lượt hiện tại; tool bị ẩn khi optimizer tắt | Tool mới + session event/projection cho `wasted_ids`; một luật bỏ cặp khi cache nguội trong v1 |
| Optimizer (block trim, junk prune, rewrite tất định, system-prompt freeze) | Chỉ áp thay đổi tiền tố khi cache nguội; khi ấm tái lập nguyên byte; fingerprint theo nội dung; `structural_hash`/`soft_hash` cho drift system prompt; latch optimize/trim | **v1.1**: thiết kế session event + message projection theo mô hình `dsh`; drift dựa trên prompt section của `ctx.systemPrompt`; ngưỡng và áp lực theo `token-meter` |
| Pruner hai tầng | Chỉ chạy khi cache lạnh; ước lượng ký tự/4, ảnh 8000 ký tự; soft trim 4000 (1500+1500) và thay ảnh bằng marker; hard clear khi còn ≥ 0.5 và tổng tool ≥ 50000 | Dùng `compaction-tool-result-pruner` và `compaction-basic` hiện có; không port hai tầng tỷ lệ |
| Metrics context | In-memory theo session (calls, token vào/ra, cache read/write, hit rate, 20 lần gần nhất, tối đa 200 session) cho WebUI | Dùng `token-meter` (`tokenUsage`, `contextPressure`, `contextBreakdown`); WebUI ngoài phạm vi |

Hạn chế của bản gốc không mang sang: state `_states`/`_captures` chỉ trong RAM và mất khi khởi động lại; `_captures` giữ toàn bộ messages + tools cho mọi session không giới hạn; nhận diện họ provider theo chuỗi tên/provider hoặc tên model; đường hook hard-clear không truyền `persist_cleared` nên placeholder không có đường dẫn bản lưu; `wasted_ids` nằm trong metadata đọc-sửa-ghi không event-sourced.

## 4. Điều kiện nghiệm thu cho context/keep-warm v1

- **AC-90 Chính sách cache theo họ provider.** Bảng test: Anthropic direct TTL 300 s (3600 s khi `long`), lead 60, ping_cap 6, `guaranteed=true`; OpenAI 300/60/4; Gemini/Antigravity 240/45/2; xAI/Grok 240/45/2; provider không xác định trả `None` (không keep-warm); `ttl_override` chỉ nhận ≥ 30; chiến lược `ttl1h` chỉ có hiệu lực với route khai báo hỗ trợ TTL 1 giờ. [V `cache_policy.py`, test `test_cache_policy.py`]
- **AC-91 Bảng `evaluate`.** `kickstart` khi thời điểm đặt cấu hình mới hơn lần chạm cache và số lỗi < 2; `none` khi đang ping, đang có lượt thật, bị tắt, không có policy, `ttl1h` được hỗ trợ, quá `window_minutes`, đã đủ `min(ping_cap, max_pings)`, hoặc đang backoff sau 2 lỗi trong 120 s; `rewarm` khi quá hạn + 20 s; `ping` khi tới `expires − lead_s`. [V `keepalive.py`, test `test_keepalive.py`]
- **AC-92 Vòng đời ping.** Ping gửi lại đúng payload đã capture kèm một user turn cố định, bỏ phản hồi, ghi token vào bộ đếm; cập nhật `last_touch`, `pings`, `warm_hits`; lỗi tăng bộ đếm lỗi và bật backoff; `ttl1h` kickstart gửi retention `long` và bật cờ `ttl1h_armed`; không ping khi một lượt thật của cùng phiên đang chạy. [V `keepalive.py`, `hook.py`, test `test_keepalive.py`]
- **AC-93 Ghi đè theo phiên.** Override `enabled/strategy/window_min` lưu bền theo phiên; `window_min` kẹp 1..120, mặc định 30; không có override thì kế thừa cấu hình toàn cục; đặt lại override kích hoạt `kickstart` ở tick kế tiếp. [V `keepalive_state.py`, test `test_keepalive_state.py`]
- **AC-94 `mark_context_wasted`.** Nhận `recent` 1..50, `ids`, `reason`; trả lỗi khi không có gì để đánh dấu; gộp khử trùng, tối đa 500 id; cặp call/result bị bỏ khỏi payload chỉ khi cache nguội; lượt hiện tại được bảo vệ; tool bị ẩn khi optimizer tắt. [V `context/tools.py`, `optimizer.py`]
- **AC-95 Dùng lại hạ tầng `dsh`.** Pruner và metrics chỉ cấu hình `compaction-tool-result-pruner`, `compaction-basic`, `token-meter`; không thêm kho lưu hay tool trùng chức năng; đọc trạng thái không ghi gì. [D-09 M04, A09]
- **AC-96 Hoãn optimizer (v1.1).** Các bất biến hành vi của optimizer gốc được ghi thành yêu cầu v1.1: chỉ áp thay đổi tiền tố khi cache nguội; rewrite tất định; bảo vệ lượt hiện tại; giới hạn thời gian giữ system prompt; ngưỡng là `Config` có test mặc định; mọi thay đổi model-visible đi qua session event + projection. [V `optimizer.py`, `config.py`]

## 5. Lộ trình

| Giai đoạn | Nội dung | Ước lượng thô |
|---|---|---|
| P0 — Chốt và chứng minh | Xác nhận các mục còn đề xuất ở §1; spike P17 (ánh xạ OpenAI/Anthropic ↔ `Message`), spike P14/P15 (listener LAN, TLS, `auth: anonymous`, kiểm nguồn); thiết kế purpose `cache-warm` và projection cho `wasted_ids`; Agent Note cho service keep-warm, auxiliary requests, seam workflow | 1–2 tuần |
| P1 — Workflow đồ thị | Engine thuần và test thuộc tính, format/validate, session event + projection cho run/binding, driver gắn `agent/turn-stopping`/`inject`/`steer`, registry, tool | 3–4 tuần |
| P2 — Advisor | Policy/admit/sổ (thuần, test trước), consult/prompt/evidence, cổng hoàn tất và cổng cam kết, stuck/checkpoint, công cụ và trạng thái | 6–7 tuần |
| P2.5 — Context/keep-warm v1 | Keep-warm service dùng chung, `mark_context_wasted`, nối cấu hình compaction/token-meter/`cacheRetention`, test AC-90..AC-95 | 1,5–2,5 tuần |
| P3 — LLM proxy | Khoá/throttle, storage/ngân sách có giữ chỗ (block 4 giờ), router/usage, adapter wire, tiến trình/profile riêng bật theo yêu cầu, CLI; dùng keep-warm package dùng chung (instance riêng trong tiến trình proxy) | 5–7 tuần |
| P4 — Gia cố | Snapshot phiên, expected output TS/Python SDK, doc-sync, build/hygiene, rà AC [A]/[H] | 1–2 tuần |
| v1.1 — Optimizer đầy đủ | Thiết kế projection/session event cho thay đổi payload khi nguội; block trim, junk prune, rewrite, system-prompt freeze theo prompt section | +3–4 tuần |

Tổng v1: khoảng 18–22 người-tuần cho một người; P1, P2.5 và P3 có thể chạy song song sau P0. P2.5 đứng trước P3 để proxy dùng lại keep-warm service.

## 6. Cổng kiểm theo giai đoạn

Mỗi giai đoạn: unit/property test theo AC; snapshot phiên ghi lại (keyless); cập nhật expected output TS và Python SDK khi đụng `SessionEventMap`; `typecheck`, `lint`, `duplication`, `hygiene`; `doc-sync`; README và Model Experience cho mỗi package mới; Agent Note cho seam mới (keep-warm, workflow đồ thị, P14/P16); không thêm API phá vỡ công khai nên không cần upgrade guide.

## 7. Truy vết nguồn (NGTutorBot HEAD `f3339c0b`)

| Khối | Vị trí |
|---|---|
| Keep-warm | `nanobot/coworker/context/keepalive.py`, `cache_policy.py`, `keepalive_state.py`; test `tests/coworker/test_keepalive.py`, `test_keepalive_state.py`, `test_cache_policy.py` |
| `mark_context_wasted` | `nanobot/coworker/context/tools.py`; phần áp dụng trong `optimizer.py` (`_drop_wasted`, `wasted_applied`) |
| Optimizer | `nanobot/coworker/context/optimizer.py`; test `tests/coworker/test_optimizer.py`, `test_auto_optimize.py` |
| Pruner | `nanobot/coworker/context/pruning.py`; test `tests/coworker/test_context_pruning.py` |
| Metrics context | `nanobot/coworker/context/metrics.py`; `hook.py:1013-1015` |
| Điểm nối hook | `nanobot/coworker/hook.py:1096` (`transform_request`), `:1315` (`adjust_provider_context`), `:1013` (`after_iteration`), `:1054` (`on_finally`) |
| Cấu hình | `nanobot/coworker/config.py:154-184` |
| Bản keep-warm thứ hai của proxy | `nanobot/llm_proxy/context.py:60-287` |
