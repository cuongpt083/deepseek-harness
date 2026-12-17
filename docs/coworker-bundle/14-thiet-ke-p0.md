# 14. Thiết kế P0: bố cục, cấu hình, sự kiện, spike và kế hoạch kiểm thử

Tài liệu này là đầu ra của P0 trong `13-ke-hoach-trien-khai-v1.md`. Nó chốt các quyết định thiết kế chặn P1–P2.5: bố cục package và khóa `ctx`, bề mặt `Config`, từ vựng `SessionEventMap` và projection, thiết kế keep-warm kèm kết quả spike, thiết kế workflow đồ thị và advisor, kế hoạch kiểm thử, mặc định bật/tắt và bundle row. Các đặc tả hành vi vẫn thuộc `02`, `03`, `10`, `12`; tài liệu này chỉ chốt cách hiện thực các hành vi đó trên `dsh`.

## 1. P0.1 — Bố cục package, khóa `ctx` và bundle row

### 1.1 Package và khóa `ctx`

| Nhóm | Package | Vai trò | Khóa `ctx` / đăng ký |
|---|---|---|---|
| `workflow/` | `@deepseek-ai/dsh-graph-workflow` (v1) | Engine máy trạng thái thuần, parser/validator/`graph_hash`, registry bundle, event + projection cho binding/run, driver gắn vòng đời agent | `ctx.graphWorkflows` |
| `workflow/` | `@deepseek-ai/dsh-tool-graph-workflow` (v1) | Công cụ `workflow_run` và bề mặt điều khiển run | `ctx.tools` |
| `advisor/` | `@deepseek-ai/dsh-advisor` (v1) | Service Definition, miền thuần (policy, admit, ledger, classifier, review, evidence), event + projection, consult, `ctx.advisor` | `ctx.advisor` |
| `advisor/` | `@deepseek-ai/dsh-tool-advisor` (v1) | Công cụ `advisor` | `ctx.tools` |
| `advisor/` | `@deepseek-ai/dsh-advisor-driver` (v1) | Gắn vòng đời agent: đếm bước, nhắc nhịp, cổng, kẹt, checkpoint, ghi chú kết quả công cụ | `agent/*`, `tools/*` |
| `llm/` | `@deepseek-ai/dsh-cache-keepwarm` (v1) | Service keep-warm cho agent-session, policy theo route/họ provider, runner, suppression, purpose `cache-warm`, override theo phiên | `ctx.cacheKeepWarm` |
| `context/` | `@deepseek-ai/dsh-context-wasted` (v1) | Event + projection `wasted_ids`, luật bỏ cặp call/result khi cache nguội | `ctx.contextWaste` |
| `context/` | `@deepseek-ai/dsh-tool-context-wasted` (v1) | Công cụ `mark_context_wasted` | `ctx.tools` |
| `context/` | `@deepseek-ai/dsh-context-optimizer` (v1.1) | Optimizer đầy đủ dạng event + message projection | `ctx.contextOptimizer` |

Nhóm `advisor/` là nhóm mới, cập nhật `packages/README.md` và thêm `packages/advisor/README.md` khi dựng. `graph-workflow` là service anh em của `ctx.workflowEngine`, không nằm trong `ctx.workflowEngine` (D11). `tool-graph-workflow`, `tool-advisor`, `tool-context-wasted` chỉ đăng ký tool khi năng lực tương ứng đang bật, trừ `tool-advisor`: tool luôn hiện để trả `advisor_disabled` khi chưa chọn preset, khớp `02` §7.1; khi mount package và preset rỗng, advisor không gọi mô hình và không tiêu token.

Sửa bề mặt hiện có ở P1/P2.5:

- `packages/llm/llm`: thêm `GenerateOptions.cacheRetention?: CacheRetention` và phương thức `LlmAdapter.cacheCapabilities(provider, model, signal?)`; thêm trường `LlmResolvedModelInfo.cacheCapabilities?` để `ctx.llm.resolveModelInfo` trả capability đã resolve.
- `packages/llm/llm-pi-ai`: ánh xạ `options.cacheRetention ?? profile.cacheRetention` vào pi-ai; khai báo `cacheCapabilities` từ `compat.supportsLongCacheRetention` của model sau resolve; không đổi schema cấu hình route hiện có.
- `packages/llm/llm-deepseek`: khai báo `cacheCapabilities` (không hỗ trợ TTL long tường minh; chỉ nhận `none`/`short` mặc định) và từ chối `cacheRetention: 'long'` bằng `UNSUPPORTED_OPTION` khi capability không cho phép.
- `packages/llm/llm-retry`, `packages/llm/token-meter`, `packages/compaction/*`: không sửa API; dùng nguyên hợp đồng hiện có. `token-meter` nhận usage của request `purpose: 'cache-warm'` qua đường ghi usage hiện có.
- Không sửa `agent-loop`. Mọi điều khiển nhịp, cổng và tiêm nội dung dùng `agent/turn-stopping`, `agent.inject()`, `agent.steer()`, `tools/pre-execute`, `tools/post-execute` và `agent/pre-step`.

### 1.2 Bundle row và mặc định bật/tắt

Tất cả package mới nằm trong `packages/bundle/base/cordis.patch.yml` dưới dạng row **mặc định tắt** (`disabled: true`), để profile hiện có không đổi tool catalog, snapshot hay chi phí cho tới khi một profile hoặc người dùng bật tường minh:

| Row id | Package | Config mặc định khi bật | Lý do tắt mặc định |
|---|---|---|---|
| `graph-workflow` | `@deepseek-ai/dsh-graph-workflow` | `enabled: false`, `workflowsRoot: "workflows"`, `maxTurns: 200`, `maxRejections: 3`, `strict: false` | Chưa có bundle thì không thêm bề mặt nào; bật bằng patch profile |
| `tool-graph-workflow` | `@deepseek-ai/dsh-tool-graph-workflow` | `toolName: "workflow_run"`, `maxResultChars: 50000` | Chỉ đăng ký tool khi `graphWorkflows.enabled` |
| `advisor` | `@deepseek-ai/dsh-advisor` | `preset: ""` (tắt) và các trường ở §2.1 | Advisor chưa cấu hình preset là tắt, khớp `02` §2 |
| `tool-advisor` | `@deepseek-ai/dsh-tool-advisor` | `toolName: "advisor"` | Luôn đăng ký khi `advisor` và `advisor-driver` được bật; tắt cùng row `advisor` |
| `advisor-driver` | `@deepseek-ai/dsh-advisor-driver` | `{}` | Đi cùng `advisor`; không có knobs riêng |
| `cache-keepwarm` | `@deepseek-ai/dsh-cache-keepwarm` | `enabled: false`, `strategy: "ping"`, `window_minutes: 30` | Mặc định tắt theo `12` §3; người dùng bật theo profile hoặc phiên |
| `context-wasted` | `@deepseek-ai/dsh-context-wasted` | `enabled: false`, `maxIds: 500` | Tool ẩn khi tắt theo AC-94; v1 chưa có optimizer nên đây là cờ bật duy nhất |
| `tool-context-wasted` | `@deepseek-ai/dsh-tool-context-wasted` | `toolName: "mark_context_wasted"` | Chỉ đăng ký khi `contextWaste.enabled` |
| `context-optimizer` (v1.1) | `@deepseek-ai/dsh-context-optimizer` | `enabled: false` và các trường ở §2.5 | v1.1; không vào bundle v1 |

Không tạo bundle riêng: profile muốn dùng tính năng thêm một patch row với `disabled: false` và `config` đầy đủ. WebUI và lưu trạng thái đa tiến trình ngoài v1 theo D12; không thêm preset Web/SDK trong v1.

## 2. P0.1 — Bề mặt `Config` đầy đủ

Mọi trường dưới đây là trường `Config` kiểm tại thời điểm nạp bằng schemastery cộng kiểm quan hệ trong `apply`/constructor; giá trị ngoài miền hoặc cặp mâu thuẫn làm nạp thất bại với thông điệp nêu đúng tên trường. Cột "Nguồn" ghi `[V]` khi giá trị có trong baseline, `[C]` khi P0 chốt miền/mặc định cho số baseline chỉ ghi "—" ở T3.

### 2.1 `@deepseek-ai/dsh-advisor` (`Config`)

| Trường | Kiểu | Mặc định | Miền / ràng buộc | Nguồn |
|---|---|---|---|---|
| `preset` | string | `""` | Rỗng = tắt; khác rỗng phải có trong `models` | `[V]` |
| `models` | map tên → `{ provider, model, reasoningEffort? }` | `{}` | `provider`/`model` khác rỗng; `reasoningEffort` tuỳ chọn, kiểm theo route khi gọi | `[C]` ánh xạ preset gốc sang route/provider `dsh` |
| `review_policy` | `legacy` \| `evidence` | `legacy` | `evidence` bắt buộc `ledger=true` | `[V]`, AC-03 |
| `max_uses` | int | `0` | 0–200 | `[V]` |
| `max_per_turn` | int | `2` | 1–20 | `[V]`, D18 |
| `first_consult_gap` | int | `2` | ≥1 | `[V]`, D17 |
| `reconsult_gap` | int | `12` | ≥3 | `[V]`, D17 |
| `ledger` | bool | `true` | — | `[V]` |
| `checkpoint_files` | int | `5` | ≥2 | `[V]` |
| `commit_gate` | bool | `true` | — | `[V]` |
| `refill_steps` | int | `25` | ≥0 | `[V]` |
| `turn_refill_steps` | int | `0` | ≥0 | `[V]` |
| `executor_profiles` | map glob model → object | `{}` | Chỉ nhận khóa ghi đè: `first_consult_gap`, `reconsult_gap`, `max_per_turn`, `review_nudge`, `discussion_gate`, `discussion_min_chars`, `stuck_detection`, `mid_run_checkpoints`, `goal_complete_gate`; mỗi giá trị kiểm cùng miền với trường toàn cục | `[V]` khái niệm; `[C]` khóa con |
| `max_tokens` | int | `4096` | 256–64000 | `[V]` |
| `timeout_seconds` | int | `180` | 10–1800 | `[V]` |
| `review_nudge` | bool | `true` | — | `[V]` |
| `discussion_gate` | `off` \| `brainstorm` \| `always` | `brainstorm` | — | `[V]` |
| `discussion_min_chars` | int | `800` | ≥100 | `[V]` |
| `stuck_detection` | bool | `true` | — | `[V]` |
| `evidence_pack` | bool | `true` | — | `[V]` |
| `output_template` | bool | `false` | — | `[V]` |
| `done_gate_done_when` | bool | `false` | `true` bắt buộc `output_template=true` | `[V]` |
| `mid_run_checkpoints` | bool | `true` | — | `[V]` |
| `goal_complete_gate` | bool | `true` | — | `[V]` |
| `consult_failure_threshold` | int | `2` | 1–10 | `[V]` giá trị 2; `[C]` miền |
| `consult_model_lock_seconds` | int | `1800` | 1–86400 | `[V]` giá trị 30 phút; `[C]` miền |
| `consult_transcript_max_chars` | int | `480000` | 1000–5000000 | `[V]` giá trị; `[C]` miền |
| `consult_tool_result_max_chars` | int | `4000` | 100–1000000 | `[V]` giá trị; `[C]` miền |
| `consult_tool_result_head_chars` | int | `2000` | 0–`consult_tool_result_max_chars` | `[V]` giá trị; `[C]` miền |
| `consult_tool_result_tail_chars` | int | `1000` | 0–`consult_tool_result_max_chars` | `[V]` giá trị; `[C]` miền |
| `consult_tool_args_max_chars` | int | `600` | 0–100000 | `[V]` giá trị; `[C]` miền |
| `consult_insufficient_context_min_chars` | int | `6000` | ≥0 | `[V]` giá trị; `[C]` miền |
| `consult_insufficient_context_min_results` | int | `3` | ≥0 | `[V]` giá trị; `[C]` miền |
| `evidence_total_max_chars` | int | `40000` | 100–1000000 | `[V]` giá trị; `[C]` miền |
| `evidence_git_status_max_chars` | int | `3000` | 0–1000000 | `[V]` giá trị; `[C]` miền |
| `evidence_diff_file_max_chars` | int | `8000` | 0–1000000 | `[V]` giá trị; `[C]` miền |
| `evidence_diff_file_count` | int | `12` | 0–500 | `[V]` giá trị; `[C]` miền |
| `evidence_user_file_count` | int | `5` | 0–50 | `[V]` giá trị; `[C]` miền |
| `evidence_user_file_max_chars` | int | `20000` | 0–1000000 | `[V]` giá trị; `[C]` miền |
| `evidence_user_files_total_max_chars` | int | `60000` | 0–2000000 | `[V]` giá trị; `[C]` miền |
| `evidence_command_timeout_seconds` | int | `6` | 1–120 | `[V]` giá trị; `[C]` miền |
| `evidence_verify_command_count` | int | `4` | 0–20 | `[V]` giá trị; `[C]` miền |
| `evidence_verify_tail_lines` | int | `30` | 0–1000 | `[V]` giá trị; `[C]` miền |
| `evidence_manifest_max_paths` | int | `500` | 1–10000 | `[V]` giá trị; `[C]` miền |

Ràng buộc cặp: `review_policy=evidence` + `ledger=false` lỗi nạp nêu cả hai trường; `done_gate_done_when=true` + `output_template=false` lỗi nạp nêu cả hai; `preset` khác rỗng không có trong `models` lỗi nạp nêu `preset` và `models`; `executor_profiles` chứa khóa không được phép lỗi nạp nêu tên khóa và tên profile. Không mang `room_review_nudge` sang v1 vì phòng ngoài v1 (AC-31 N/A); `executor_profiles` cũng không có khóa liên quan phòng. Các trường miền `evidence_pending_*` không tồn tại vì đề xuất ghi chờ duyệt ngoài v1. `tool-advisor` có `Config { toolName: string = "advisor" }`; `advisor-driver` có `Config {}` (không nhận khóa lạ).

### 2.2 `@deepseek-ai/dsh-graph-workflow` (`Config`) và `@deepseek-ai/dsh-tool-graph-workflow`

| Trường | Kiểu | Mặc định | Miền / ràng buộc | Nguồn |
|---|---|---|---|---|
| `enabled` | bool | `false` | — | `[C]` mặc định tắt |
| `workflowsRoot` | string | `"workflows"` | Đường dẫn tương đối dưới thư mục workspace, không chứa `..`, không rỗng | `[C]` gốc bundle `03` §7 |
| `maxTurns` | int | `200` | 1–10000 | `[C]` thay ngưỡng `[H]` `03` §6.2; W07 |
| `maxRejections` | int | `3` | 0–20 | `[C]` ngưỡng thử lại `[H]` `03` §9; W07 |
| `strict` | bool | `false` | — | `[V]` khái niệm `03` §3; `[C]` mặc định |
| `defaultMaxEvents` | int | `1000` | 1–100000 | `[V]` `03` §2; `[C]` miền |
| `defaultMaxAttempts` | int | `10` | 1–100 | `[V]` `03` §2; `[C]` miền |
| `defaultStepTimeoutSeconds` | int | `0` | 0–86400; 0 = không hạn | `[C]` an toàn bổ sung, không thay đổi hành vi gốc khi 0 |
| `skillBundleSubdir` | string | `"workflows"` | Tên thư mục con trong skill, không rỗng | `[C]` `03` §7 |

`tool-graph-workflow` có `Config { toolName: string = "workflow_run", maxResultChars: int = 50000 (1–1000000) }`. Schema công cụ `workflow_run` chốt ở §4.3. Không có lệnh quản lý riêng trong v1; `action: 'status' | 'cancel' | 'resume'` nằm trong cùng công cụ.

### 2.3 `@deepseek-ai/dsh-cache-keepwarm` (`Config`)

| Trường | Kiểu | Mặc định | Miền / ràng buộc | Nguồn |
|---|---|---|---|---|
| `enabled` | bool | `false` | — | `12` §3 |
| `strategy` | `ping` \| `ttl1h` | `ping` | `ttl1h` chỉ có hiệu lực khi route đủ capability TTL 1 giờ; vẫn nạp được nhưng no-op trên route không hỗ trợ | `12` §3, AC-90 |
| `window_minutes` | int | `30` | 1–120 | `12` §3, AC-93 |
| `max_pings` | int | `4` | 0–100 | `12` §3 |
| `lead_seconds` | int | `60` | 0–3600 | `12` §3 |
| `tick_seconds` | int | `15` | 1–3600 | `12` §3 |
| `ttl_override_seconds` | int? | `null` | ≥30, ≤86400; `null` = theo bảng route | AC-90 |
| `route_families` | map route → `anthropic` \| `openai` \| `gemini` \| `xai` | `{}` | Khóa là provider route id; giá trị ngoài enum lỗi nạp | `[C]` ánh xạ capability route |
| `family_policies` | map family → `{ ttl_seconds, long_ttl_seconds?, lead_seconds, ping_cap, guaranteed }` | `{}` ghi đè bảng §3.1 | `ttl_seconds`/`long_ttl_seconds` ≥30; `lead_seconds` ≥0; `ping_cap` 0–100; khóa family phải là một trong bốn enum | AC-90 |
| `failure_threshold` | int | `2` | 1–10 | AC-91 |
| `failure_window_seconds` | int | `120` | 1–3600 | AC-91 |
| `command_enabled` | bool | `true` | — | `[C]` bề mặt override phiên bằng lệnh `/cache-keepwarm` |

Override theo phiên nằm trong event `cache-warm/override` (không phải `Config`), nhận `enabled`, `strategy`, `window_minutes` (kẹp 1–120, mặc định 30) và lệnh `reset`. Bảng policy dựng sẵn theo AC-90: anthropic `ttl_seconds=300`, `long_ttl_seconds=3600`, `lead_seconds=60`, `ping_cap=6`, `guaranteed=true`; openai `300/60/4/false`; gemini `240/45/2/false`; xai `240/45/2/false`; provider/route không xác định trả `None` (không keep-warm). Route khai báo `cacheCapabilities.longRetention=false` thì `ttl1h` không có hiệu lực.

### 2.4 `@deepseek-ai/dsh-context-wasted` (`Config`) và `@deepseek-ai/dsh-tool-context-wasted`

| Trường | Kiểu | Mặc định | Miền / ràng buộc | Nguồn |
|---|---|---|---|---|
| `enabled` | bool | `false` | Khi `false`, tool bị ẩn và không áp luật bỏ cặp | AC-94 |
| `maxIds` | int | `500` | 1–500 | AC-94 |
| `cold_after_seconds` | int | `300` | 30–86400 | `[C]` định nghĩa "cache nguội" khi không có policy keep-warm |
| `drop_pair` | bool | `true` | Chỉ có hiệu lực khi `enabled=true` | `[C]` luật v1 |

`tool-context-wasted` có `Config { toolName: string = "mark_context_wasted" }`. Tham số tool chốt: `{ recent?: integer 1..50, ids?: string[], reason?: string }`, phải có ít nhất một trong `recent`/`ids`; danh sách rỗng hoặc không trúng id nào trả lỗi công cụ `context_wasted_empty`; kết quả ghi chú ngắn số id đã đánh dấu, trừ khi `reason` rỗng. Không có `staging`/`proposal` fields (AC-80 ngoài v1).

### 2.5 `@deepseek-ai/dsh-context-optimizer` (v1.1, `Config` dự kiến)

| Trường | Kiểu | Mặc định | Miền | Nguồn |
|---|---|---|---|---|
| `enabled` | bool | `false` | — | D4 |
| `optimize` | bool | `false` | — | `12` §3 |
| `trim.enabled` | bool | `false` | — | `12` §3 |
| `trim.max_turns` | int | `20` | 1–10000 | `12` §3 |
| `pruning.enabled` | bool | `false` | — | `12` §3 |
| `pruning.keep_last_assistants` | int | `3` | 0–100 | `12` §3 |
| `pruning.soft_trim_ratio` | number | `0.3` | 0–1 | `12` §3 |
| `pruning.hard_clear_ratio` | number | `0.5` | 0–1 | `12` §3 |
| `pruning.min_prunable_tool_chars` | int | `50000` | ≥0 | `12` §3 |
| `freeze_system_prompt` | bool | `false` | — | `12` §3 |
| `freeze_max_hold_minutes` | int | `60` | 1–1440 | `12` §3 |
| `cache_ttl_seconds` | int? | `null` | ≥30, ≤86400 | `12` §3 |

`compaction_override` và `reuse_live_call_context` không có trường nào (D6).

## 3. P0.2 — Từ vựng `SessionEventMap`, projection và tương thích

### 3.1 Nguyên tắc chung

Mọi sự kiện mới là **log-only** (không phải surface event, không có `surfaceOp`, không có `sourceEventSeqs`). Không dùng `ignorable: true`: các sự kiện này mang trạng thái bắt buộc của tính năng; bản đọc cũ không biết loại sự kiện sẽ từ chối log trước khi chạy/ghi cắt đuôi, đúng quy tắc từ chối tính năng bắt buộc trong [session-format-status.md](../session-format-status.md) và ghi chú [reader compatibility](../../.agents/notes/implemented/process/2026-10-08-session-reader-compatibility-review.md). Log không dùng tính năng không chứa sự kiện mới nên bản đọc cũ đọc y hệt. Bản đọc mới đọc log cũ với trạng thái mặc định của từng projection. Vì vậy **không tăng `SESSION_FORMAT_VERSION`** cho cả ba năng lực; đây là quyết định same-version, sẽ được ghi bằng một persistence-change record riêng trong PR hiện thực từng năng lực.

Mọi đầu vào model-visible mới đi qua một trong hai đường đã có: sự kiện surface (`user/message`, `tool/result`, `assistant/message`) do cơ chế chuẩn (inject/steer/tool) ghi, hoặc message projection đọc từ log. Không có nội dung model thấy nào được sinh ngẫu nhiên lúc dựng request. Projection host-only (không khai báo `wire`, không thêm khóa `SessionProjectionMap` client) vì WebUI ngoài v1 (D12).

### 3.2 Advisor

| Sự kiện | Payload | Projection / chiếu | AC |
|---|---|---|---|
| `advisor/session` | `{ preset: string, mode: 'coding'\|'brainstorm', reasoningEffort?: string, epoch: number }` | `advisor` (host-only): preset/mode/effort/epoch hiện tại | AC-23, `02` §7.7 |
| `advisor/mode` | `{ mode: 'coding'\|'brainstorm', epoch: number }` | đổi chế độ, tăng epoch; preset giữ | AC-23 |
| `advisor/reset` | `{ reason: 'transcript', previousCount: number, count: number }` | xoá trạng thái theo transcript (số lượt, từ chối sớm, sổ, ghi chú, bước, checkpoint, lịch sử, scope, review, cổng, phê duyệt); giữ preset/mode/epoch | AC-23 |
| `advisor/consult-prompt` | `{ consultId: Branded<'AdvisorConsultId'>, scopeDigest: string, focus?: string, files: string[], provider: string, model: string, prompt: string, evidenceText?: string, transcriptCount: number }` | `advisor`: lưu prompt và tham số gọi (không đổi bộ đếm); là bản ghi M5 để tái dựng byte | AC-01 M5, AC-16, AC-17 |
| `advisor/consult-result` | `{ consultId, ok: boolean, response?: string, verdict?: 'proceed'\|'revise'\|'stop', ledgerJson?: JsonValue, evidenceBefore?: Manifest, evidenceAfter?: Manifest, errorCode?: string, failureCode?: string }` | đếm lượt thành công, lưu lịch sử 6 cặp (cắt), lưu review/ledger nếu hợp lệ, xoá từ chối sớm, ghi scope đã kết luận; cập nhật sổ | AC-10..AC-14, AC-16, AC-17 |
| `advisor/consult-declined` | `{ code: string, scopeDigest?: string, focus?: string, reason?: string }` | đánh dấu từ chối sớm khi `insufficient_context`; không đổi số lượt trong các mã còn lại | AC-11, AC-16 |
| `advisor/ledger` | `{ ledger: LedgerSnapshot, sourceConsultId?: AdvisorConsultId }` | `advisor`: sổ hiện tại (must_fix, verify, do_not, pitfalls, goal, done_when, closed) | AC-12, AC-13 |
| `advisor/review` | `{ reviewId, scopeDigest, verdict: 'proceed'\|'revise'\|'stop'\|null, approved: boolean, reasons: string[], manifestBefore: Manifest, manifestAfter: Manifest, bootId: Branded<'ProcessInstanceId'>, policy: 'legacy'\|'evidence', epoch: number, goalDigest?: string, coverage: Coverage }` | `advisor`: review hiện tại + coverage; đọc ra `approved=false` kèm lý do `restart: a new review is required` khi `bootId` khác boot hiện tại (D16); coverage vẫn giữ | AC-14, AC-18 (D16) |
| `advisor/user-approval` | `{ approvalId, manifest: Manifest\|'unknown', actionClass: string, targetKey: string, bootId: ProcessInstanceId, grant: 'allowed-once', consumedBy?: string }` | `advisor`: phê duyệt người dùng còn hiệu lực; bỏ mục có `bootId` khác (D16); tiêu một lần bằng sự kiện consume riêng | AC-14, AC-18 (D16) |
| `advisor/user-approval-consumed` | `{ approvalId, callKey: string }` | đánh dấu đã tiêu; không tiêu lại | AC-14 |
| `advisor/tool-note` | `{ noteId, targetSeq: SessionSeq, kind: 'stuck'\|'checkpoint'\|'mid-run', text: string }` | message projection (`@messageProjection`) nối `text` vào `tool/result` tại `targetSeq`, byte ổn định, mỗi event nối đúng một lần | AC-19, AC-20, AC-22, M3 |
| `advisor/nudge` | `{ kind: 'coding_result'\|'first'\|'reconsult'\|'discussion'\|'unreviewed_change', text: string, marker: string }` | nội dung M1; driver ghi kèm `user/message` source `advisor` khi tiêm; projection lưu mốc nhắc gần nhất | AC-10, M1 |
| `advisor/gate` | `{ kind: 'done'\|'commit'\|'goal', decision: 'block', message: string, findings?: string[], reason?: string }` | nội dung M2/M4; driver dùng để steer/chặn; projection lưu cổng gần nhất | AC-13, AC-14, M2, M4 |
| `advisor/stuck` | `{ callSeq: SessionSeq, signature: string, text: string }` | lưu id kẹt (tối đa 50) và ghi chú; lần thứ 3 trở đi không ghi thêm | AC-20 |
| `advisor/checkpoint` | `{ checkpointId, kind: 'before_write'\|'after_exec'\|'after_steps', consultId?: AdvisorConsultId, fired: boolean, noteId?: string }` | cờ đã bắn theo lần tư vấn, thay `reconsult_gap` bằng `after_steps:n` | AC-19 |
| `advisor/scope-concluded` | `{ scopeDigest: string }` | scope đã kết luận (tối đa 20, đẩy cũ nhất) | AC-11, AC-32 |

Các field không phải sự kiện: `in_flight` scope giữ trong RAM, giải phóng ở `finally` (AC-32); cổng và ghi chú vẫn có bản ghi bền qua các event trên. `advisor/tool-note` là loại sự kiện duy nhất cần `@messageProjection`; `advisor` projection là `key: 'advisor'`, `stateVersion: 1`, `init` lấy header rỗng mặc định.

### 3.3 Workflow đồ thị

| Sự kiện | Payload | Projection / chiếu | AC |
|---|---|---|---|
| `graph-workflow/run-start` | `{ runId: Branded<'GraphRunId'>, ref: string, dir: string, workflowName: string, input: JsonValue, graphHash: string, startedAt: string }` | `graphWorkflow` (host-only): binding đang gắn (một phiên tối đa một run), run `running`, snapshot bước ban đầu từ engine thuần | AC-40..AC-44, AC-49 |
| `graph-workflow/step-start` | `{ runId, step: string, attempt: number, turn: number }` | đặt bước `focus`, tăng `attempts`, ghi bước đang chờ đầu ra; nội dung tiêm là `user/message` source `graph-workflow` kèm `runId`/`step`/`attempt`/`kind:'step'` (M6) | AC-44, AC-45, M6 |
| `graph-workflow/step-done` | `{ runId, step, output: JsonValue, route?: string, reason?: string, durationMs: number }` | hoàn tất bước, ghi route/reason (W06), kích hoạt bước kế theo engine; không còn chạy lại bước `done` khi resume | AC-42, AC-44, AC-45, AC-52 |
| `graph-workflow/step-failed` | `{ runId, step, reason: string, code?: string, output?: JsonValue }` | bước `failed`, áp `on_fail` (`continue`/`abort`), kết thúc run nếu không còn active | AC-42, AC-47 |
| `graph-workflow/step-rejected` | `{ runId, step, code: GraphWorkflowErrorCode, message: string, attempt: number }` | chưa đổi trạng thái run; tăng bộ đếm thử lại; thông điệp lỗi tiêm lại là `user/message` source `graph-workflow` `kind:'engine-error'` (M7) | AC-41, AC-47, AC-02, M7 |
| `graph-workflow/run-resumed` | `{ runId, step?: string }` | đặt lại `pending`, `awaiting`, số lần thử, số lượt; giữ bước `done` | AC-45 |
| `graph-workflow/run-paused` | `{ runId, reason: 'stuck'\|'max_turns'\|'graph_changed'\|'human_wait' }` | tạm dừng binding, giữ run để resume/accept-change | AC-43, AC-46 |
| `graph-workflow/graph-change-accepted` | `{ runId, graphHash: string }` | ghim lại `graph_hash` một cách tường minh | AC-43 |
| `graph-workflow/human-answer` | `{ runId, answer: string, receivedSeq: SessionSeq }` | xếp hàng câu trả lời theo W05; dùng đúng một lần khi bước `human` mở | AC-46 |
| `graph-workflow/human-opened` | `{ runId, step: string }` | bước `human` chờ người dùng; nếu đã có `human-answer` xếp hàng thì gắn ngay | AC-46 |
| `graph-workflow/premature-human-output` | `{ runId, step: string }` | mô hình báo kết quả khi người dùng chưa trả lời; bước vẫn chờ | AC-46 |
| `graph-workflow/run-ended` | `{ runId, status: 'done'\|'failed'\|'cancelled', reason?: string, failedSteps?: string[] }` | đóng binding, xoá trạng thái chờ, phát `workflow/end` | AC-42, AC-44, AC-51 |

Driver ghi `user/message` (không phải log-only riêng) cho mọi nội dung tiêm M6/M7 với source khuôn `{ kind: 'graph-workflow', runId, step, attempt, kind: 'step'\|'engine-error'\|'user-answer' }`; `user/message` đã nằm trong surface và là bản ghi byte chính xác. Projection `graphWorkflow` dựng lại toàn bộ run (bước, attempts, active, output, queue người dùng, pause, graph hash, binding) từ chuỗi sự kiện tại mọi điểm cắt; không còn file `run.json`/`trace.jsonl` (W01, W02). Lỗi listener `workflow/*` được chứa và đếm bằng bộ đếm hiện có của `workflowEngine` hoặc bộ đếm riêng của `graphWorkflows` (AC-51). `graphWorkflows` phát `workflow/start`, `workflow/log`, `workflow/end` với `WorkflowRunInfo`/`WorkflowResultInfo` hiện có, dùng `WorkflowRunId` làm run id của graph (brand ghi đè qua helper); đăng ký run đang chạy như job kind `graph-workflow` khi có `ctx.jobs` để `cancel`/`status` dùng chung.

### 3.4 Keep-warm và context-wasted

| Sự kiện | Payload | Projection / chiếu | AC |
|---|---|---|---|
| `cache-warm/override` | `{ enabled?: boolean, strategy?: 'ping'\|'ttl1h', window_minutes?: number, reset?: true }` | `cacheWarm` (host-only): override phiên kẹp 1–120; `reset` xoá override; là nguồn cho `kickstart` ở tick kế tiếp | AC-93 |
| `context/wasted` | `{ ids: SessionSeq[], reason?: string, at: string }` | `wastedContext` (host-only): gộp khử trùng, tối đa `maxIds`, danh sách `wasted_ids` | AC-94 |
| `context/wasted-drop` | `{ decisionId, droppedSeq: SessionSeq[], reason: 'cache-cold', marker: string }` | message projection (`@messageProjection`): bỏ cặp call/result đã chọn khi dựng request, giữ lượt hiện tại; quyết định nằm trong event nên tái dựng được byte | AC-94, AC-01 |

Không ghi bản ghi giả vào phiên từ keep-warm; ping chỉ gọi `ctx.llm.stream` với `purpose: 'cache-warm'` và ghi usage qua `token-meter`. `cache-warm/override` là event duy nhất của keep-warm trong log; trạng thái runtime (`last_touch`, `pings`, `warm_hits`, `ttl1h_armed`, lỗi/backoff) chỉ nằm trong RAM và không xuất hiện trên transcript, khớp `12` §4 AC-92/AC-93.

### 3.5 Tương thích, catalog và expected output

- Quyết định format: thêm loại sự kiện ordinary log-only, same-version V4, không tăng `SESSION_FORMAT_VERSION`; không dùng `ignorable`. PR hiện thực phải tạo persistence-change record với `--decision same-version` và giải thích hành vi hai chiều: bản cũ từ chối log có sự kiện lạ trước khi chạy/ghi; log không có sự kiện mới giữ nguyên hành vi; bản mới đọc log cũ bằng trạng thái mặc định.
- `@messageProjection` mới (`advisor/tool-note`, `context/wasted-drop`) được khai báo trong `SessionEventMap` và tự vào `MESSAGE_PROJECTION_EVENT_TYPES` khi chạy generator; không viết tay file `known-event-types.ts`.
- `persistence-catalog` sinh lại sau mỗi PR hiện thực; expected output TS và Python SDK cập nhật trong cùng PR nơi đăng ký event (P1 cho workflow, P2 cho advisor, P2.5 cho keep-warm/context). P0 chỉ chốt bảng này, không sửa mã sinh.

## 4. P0.3 — Thiết kế keep-warm và kết quả spike

### 4.1 Kết quả spike `cacheRetention`

Đã kiểm bằng mã nguồn và một test tạm (chạy `pnpm exec vitest run` với mock server, 2 test xanh, đã xoá file tạm):

- `PiAiProviderProfile.cacheRetention?: CacheRetention` tồn tại trong [`packages/llm/llm-pi-ai/src/config.ts`](../../packages/llm/llm-pi-ai/src/config.ts) và được `profileOptions()` trong [`packages/llm/llm-pi-ai/src/adapter.ts`](../../packages/llm/llm-pi-ai/src/adapter.ts) truyền vào `snapshot.models.streamSimple(...)`; pi-ai giữ `cacheRetention` qua `buildBaseOptions`.
- Với route `anthropic-messages`, `cacheRetention: 'long'` sinh `cache_control: { type: 'ephemeral', ttl: '1h' }` khi `compat.supportsLongCacheRetention` của model là `true`; với route `openai-completions`, sinh `prompt_cache_retention: '24h'` cùng điều kiện. Hai test tạm đã xác nhận cả hai request body.
- Khai báo capability đã có sẵn theo model/route: `PiAiCompatProfile.supportsLongCacheRetention` (schema ở `config.ts`), `COMPLETIONS_COMPAT_GATE`/`RESPONSES_COMPAT_GATE`/`ANTHROPIC_COMPAT_GATE` trong `packages/llm/llm-pi-ai/src/catalog.ts`, và giá trị mặc định theo protocol trong pi-ai (`anthropic-messages`: mặc định true; `openai-completions`/`openai-responses`: theo compat model hoặc phát hiện của pi-ai).
- `GenerateOptions` hiện **không** có `cacheRetention` và `LlmAdapter` không có phương thức đọc capability; adapter chỉ đọc `profile.cacheRetention`.

### 4.2 Quyết định bề mặt LLM

Cần trường per-request vì `strategy: ttl1h` và `ttl_override` là quyết định theo phiên trong khi `profile.cacheRetention` là mặc định của cả route: không thể đặt long cho một phiên ping/kickstart mà vẫn giữ short cho phiên khác nếu chỉ có cấu hình route. Chốt:

- `GenerateOptions.cacheRetention?: CacheRetention` (union `'none' | 'short' | 'long'`, khai báo ở `packages/llm/llm/src/types.ts`, dùng chung kiểu với pi-ai thay vì import ngược). `llm-pi-ai` dùng `options.cacheRetention ?? profile.cacheRetention`; adapter khác từ chối giá trị ngoài capability đã khai báo bằng `LlmError('UNSUPPORTED_OPTION')`.
- `LlmAdapter.cacheCapabilities(provider, model, signal?): Promise<LlmCacheCapabilities> | LlmCacheCapabilities` trả `{ retention: readonly CacheRetention[], longRetention: boolean }`; mặc định base `{ retention: ['none', 'short'], longRetention: false }`; `PiAiAdapter` suy từ model đã resolve (`compat.supportsLongCacheRetention` + protocol), `llm-deepseek` khai báo `{ retention: ['none', 'short'], longRetention: false }`. `LlmResolvedModelInfo.cacheCapabilities` phản ánh cùng giá trị để `resolveModelInfo`/`prepareCall` không cần gọi riêng.
- Keep-warm tra capability đã resolve trước khi áp `ttl1h` hoặc `cacheRetention: 'long'`; route trả `longRetention: false` thì bỏ hành động long và chỉ dùng policy TTL ngắn.

### 4.3 Kiến trúc service keep-warm

- `ctx.cacheKeepWarm` (Service) inject `sessions`, `llm`, `tokenMeter`, `sessionProjections` (tuỳ chọn nhưng ship kèm). Một runner tick theo `ctx.effect` (timer `tick_seconds`), huỷ timer và mọi ping đang bay khi unload/agent dispose; trạng thái runtime theo `Agent` sống, không giữ sau dispose.
- Capture không giữ RAM: dựng lại request cuối từ session log qua `deriveMessages`/`sessionData` (surface hiện tại, system node, tool declarations, model selection của header), thêm một user turn cố định cho ping. Khi có message projection (context-wasted), capture đi qua cùng đường dựng request của loop để tiền tố khớp từng byte; không ghi bản ghi giả vào phiên.
- Policy: resolve route → family (`route_families`, nếu không có thì dò tiền tố provider id theo bảng AC-90) → `family_policies` ghi đè → `ttl_override_seconds` → capability `longRetention` → override phiên (`cache-warm/override`). Provider không xác định trả `None` = tắt keep-warm. `evaluate` thuần trả `none | kickstart | rewarm | ping` theo AC-91; `kickstart` khi cấu hình/override mới hơn `last_touch` và số lỗi < `failure_threshold`.
- Ping/kickstart: gọi `ctx.llm.stream` với `purpose: 'cache-warm'`, `sessionId` của phiên (cache key riêng cho ping? Dùng cùng `sessionId` của phiên để trúng cache; `purpose` là transport metadata ẩn model), retention `long` chỉ khi `ttl1h` và capability cho phép. Bỏ nội dung phản hồi, cộng usage vào `token-meter` bằng đường ghi usage hiện có (không sửa API), đếm `last_touch`, `pings`, `warm_hits`; lỗi tăng bộ đếm và bật backoff `failure_window_seconds` sau `failure_threshold` lỗi; không ping khi lượt thật cùng phiên đang bay (suppression đọc trạng thái `agent.status` và danh sách request thật đang chạy của phiên).
- mục `LlmRequestPurposeMap`: khai báo `'cache-warm': true` bằng module augmentation trong package `cache-keepwarm`; không thêm purpose `advisor`/`context` nào khác ở P0. `advisor` consult dùng purpose `'advisor'` khai báo trong package `advisor` (P2).
- Bề mặt override phiên: lệnh `/cache-keepwarm` đăng ký qua `ctx.commands` (`on`, `off`, `strategy ping|ttl1h`, `window <1..120>`, `reset`) để ghi `cache-warm/override`; không dùng tool để tránh thay đổi tool catalog; WebUI ngoài phạm vi.

## 5. P0.4 — Thiết kế workflow đồ thị

- Service `ctx.graphWorkflows` trong `graph-workflow` chia mô-đun: `format.ts` (parse `workflow.md`, `steps/*.md`, frontmatter, `## Next`, `## Output`, kiểm bundle, cảnh báo/lỗi strict), `engine.ts` (máy trạng thái thuần, không I/O, lỗi trước khi đổi trạng thái, join, `graph_hash`), `registry.ts` (ref `<slug>`/`skill:<skill>/<slug>`, workspace thắng skill đóng gói, bundle lỗi vẫn liệt kê), `projection.ts`, `driver.ts`.
- Gốc bundle trong workspace là `Config.workflowsRoot` (mặc định `workflows` dưới thư mục làm việc của phiên, đọc qua service working-directory hiện có); skill bundle nằm ở `<skill>/workflows/<slug>` (tên thư mục con `skillBundleSubdir`). Không lưu run ra file: trạng thái run là projection của sự kiện `graph-workflow/*`; `run.json`/`trace.jsonl` không còn.
- Ref và schema công cụ `workflow_run`: `action` mặc định `start`, enum `start | resume | cancel | status | accept_graph_change | human_answer`; `ref?: string` bắt buộc với `start`/`resume`; `input?: JsonValue`; `reason?: string`. `status` trả trạng thái projection cho phiên; `cancel` đóng run với lý do `cancelled by user`; `resume` đặt lại pending/awaiting/attempts/turns; `human_answer` ghi câu trả lời xếp hàng (W05) và không phụ thuộc bước `human` đã mở hay chưa. Khi `graphWorkflows.enabled=false`, tool không được đăng ký.
- Driver gắn vòng đời agent: `agent/turn-stopping` (serial, không có `next()`) đọc khối JSON cuối, kiểm `graph_hash`, gọi engine, ghi event bền, rồi `agent.steer()` một `user/message` source `graph-workflow` để chạy tiếp khi còn bước; `agent.inject()` để tiêm bước kế tiếp vào request sau mà không đóng lượt hiện tại; `agent/pre-step` chỉ là điểm quan sát cuối để bảo đảm bước đã tiêm có trong batch kế tiếp và không viết lại tin đã nhận. Khi người dùng trả lời đúng bước `human`, ghi `graph-workflow/human-answer` và tiêm lại bước kèm dấu đã trả lời. Khi tạm dừng vì `stuck`/`max_turns`/`graph_changed`, binding giữ nguyên và `resume`/`accept_graph_change` tiếp tục.
- Tái dùng từ vựng: phát `workflow/start`, `workflow/log`, `workflow/end` hiện có qua `ctx.events.dispatch('emit', ...)` với `WorkflowRunInfo`/`WorkflowResultInfo` (không dùng `ctx.workflowEngine`); `WorkflowRunId` của graph run dùng branded id mới `GraphRunId` và được chuyển đổi tường minh khi phát event, không trộn state với engine script. `ctx.jobs` nhận job kind `graph-workflow` khi có registry; job cancel gọi `cancel`. Lỗi listener `workflow/*` được chứa, log mức cảnh báo và tăng bộ đếm quan sát được (AC-51).
- Vì `graph-workflow` là seam anh em, Agent Note [graph workflow seam](../../.agents/notes/proposed/architecture/2026-12-17-graph-workflow-seam.md) ghi lý do không nhét vào `ctx.workflowEngine`.

## 6. P0.5 — Thiết kế advisor

- `ctx.advisor` (Service Definition + miền thuần): `admit`, `consult`, `buildEvidence`, `classifyAction`, `evaluateReview`, `ledgerOf`, `stateOf`, `setMode`. Miền thuần tách file không phụ thuộc Cordis để test bảng (policy, admit, ledger, classifier, review, stuck, checkpoint). Consult gọi `ctx.llm.stream({ provider, model, reasoningEffort, maxTokens, messages, system, sessionId: 'advisor:'+sessionId, purpose: 'advisor' })`; timeout bằng `AbortSignal.timeout(timeout_seconds*1000)`; ghi `advisor/consult-prompt` trước khi gọi và `advisor/consult-result` sau khi xong; prompt/response/evidence nằm trong event để AC-01 M5 tái dựng byte.
- Ánh xạ preset model: `Config.preset` chọn entry trong `Config.models` (`{ provider, model, reasoningEffort? }`). Không đọc preset của `dsh` (persona/preset package là cấu trúc agent, khác khái niệm model tư vấn gốc); `provider`/`model` là route/provider thật của `ctx.llm`. `preset=""` = tắt; preset khác rỗng không có trong `models` lỗi nạp; route/provider không tồn tại hoặc model không hợp lệ lúc gọi trả `advisor_error` kèm hướng dẫn sửa cấu hình (không ném ra ngoài công cụ). Đổi preset/mode ghi `advisor/session`/`advisor/mode` và tăng `epoch`.
- Trạng thái và bền: mọi trường ở `02` §7.7 suy ra từ projection `advisor` + các event §3.2; driver chỉ đọc `ProjectionHandle.readerFor(session)` và ghi event mới qua `session.append`, không đọc-sửa-ghi metadata. Reset theo transcript do driver phát hiện số tin giảm và ghi `advisor/reset`; đọc trạng thái không ghi gì (AC-21). `in_flight` và cầu chì giữ trong RAM tiến trình, mất sau restart như `02` §7.2.
- Gói bằng chứng: thu bằng `ctx.subprocess.spawn` với `argv` đã tách (không qua shell), `cwd` thư mục làm việc của phiên, `graceMs`/deadline lấy từ các trường `evidence_command_timeout_seconds`; áp policy sandbox hiện có qua `ctx.sandboxPolicy`/shell profile, không tự `spawn`. Giới hạn tổng/file/số file/lệnh lấy từ `Config` §2.1; lỗi/timeout ghi `evidence_unavailable: <reason>` vào gói (AC-25); manifest `{root, head, paths}` và `unknown` theo AC-30; đề xuất ghi chờ duyệt bị bỏ khỏi gói vì ngoài v1.
- Cổng cam kết: `tools/pre-execute` (waterfall, gọi `next()` khi không thuộc phạm vi) phân loại hành động 5 lớp + unwrap `sudo`/`sh -c`/`env`/subshell; nếu là lớp rủi ro cao và chưa có review/manifest phủ khớp thì trả `{ kind: 'ask', reason }` để `ctx.approval.request()` hỏi người dùng; phê duyệt người dùng ghi `advisor/user-approval` gắn manifest/class/boot hiện tại, dùng một lần qua `advisor/user-approval-consumed`; manifest `unknown` không đặt được phê duyệt. Không thay thế sandbox; nếu có auto-review thì là lớp bổ sung, không bỏ cổng.
- Cổng hoàn tất/goal/schedule: `agent/turn-stopping` kiểm ledger mở/done_when và goal complete; nếu chặn thì ghi `advisor/gate`, gọi `agent.steer()` với `user/message` source `advisor` chứa thông điệp M2, để loop chạy thêm bước. Nhắc nhịp dùng cùng đường `agent.steer()`/`agent.inject()` kèm `advisor/nudge` và marker cố định; đếm bước, file đã ghi và checkpoint lấy từ `tools/post-execute` (luôn gọi `next()`) và event surface, không sửa tin đã gửi.
- Checkpoint: `before_write` chặn tại `tools/pre-execute` trước khi công cụ ghi chạy (A01) bằng `deny` kèm thông điệp checkpoint, đồng thời ghi `advisor/checkpoint` + `advisor/tool-note`; `after_exec`/`after_steps` bắn sau khi kết quả công cụ/kết thúc bước được quan sát tại `tools/post-execute`/`agent/turn-stopping`; mỗi checkpoint tối đa một lần cho mỗi lần tư vấn.
- Kẹt: chữ ký lỗi lấy từ kết quả có cấu trúc theo `09` A08 (loại lỗi + phần lỗi chuẩn hoá, không phụ thuộc đối số), lần thứ hai ghi `advisor/stuck`/`advisor/tool-note`, lần ba trở đi im lặng; bộ đếm xoá khi executor gọi advisor.
- Restart D16: `bootId` là `Branded<'ProcessInstanceId'>` sinh ngẫu nhiên một lần cho mỗi lần nạp service/tiến trình, ghi vào `advisor/review` và `advisor/user-approval`. Khi đọc, review có `bootId` khác boot hiện tại được trả `approved=false` với lý do nguyên văn `restart: a new review is required`, coverage vẫn giữ; phê duyệt người dùng có `bootId` khác bị bỏ. Không thay đổi schema `ctx.approval` hiện có; `advisor/user-approval` là bản ghi nghiệp vụ song song còn `approval/asked`/`approval/decided` là audit của lần hỏi người dùng thật.
- `ctx.advisor` không sửa `goal-round-driver`, `repeat-tool-reminder`, `auto-review`, `ctx.approval`, `compaction`; trùng lặp A15 được xử lý bằng cách tiêu thụ các service đó thay vì dựng lại: goal complete gate dùng `ctx.goals`/event goal, stuck dùng chữ ký riêng nhưng chỉ ghi chú như `repeat-tool-reminder`, commit gate dùng `tools/pre-execute` + `ctx.approval` + `auto-review` khi có. Agent Note [advisor service and state](../../.agents/notes/proposed/architecture/2026-12-17-advisor-service-and-state.md) ghi seam và trạng thái.

## 7. P0.6 — Kế hoạch kiểm thử

### 7.1 Nguồn fixture hành vi

Chuyển các ca hành vi từ test NGTutorBot HEAD `f3339c0b` thành bảng fixture dữ liệu thuần (không cần mạng), dùng `packages/test-support/llm-mock-server` cho mọi lời gọi mô hình:

| Nhóm | Nguồn baseline | Bộ fixture dự kiến | AC |
|---|---|---|---|
| Policy/nhắc nhịp | `tests/coworker/test_policy.py` (tên [H] tại `12` §7) | `tests/fixtures/policy-cases.json`: công cụ đọc/không-bằng-chứng, bước, `coding_result`/`first`/`reconsult`, admit `legacy`/`evidence`, D18 2×2 | AC-10, AC-11, AC-28, AC-29 |
| Ledger | test ledger baseline | `ledger-cases.json`: merge, thay thế/tích lũy, khử trùng 8 mục, thiếu verdict, đóng bằng bằng chứng, done_when | AC-12, AC-13 |
| Review/gate | test policy/evidence baseline | `review-cases.json`: 5 điều kiện, 6 lý do từ chối nguyên văn, D16 restart, classifier 5 lớp + fixture bọc A03 | AC-14, AC-18, AC-24 |
| Evidence | test evidence baseline | `evidence-cases.json`: cắt 4000→2000+1000, tổng 480000, 40000/8000/12, 6 giây, manifest `unknown`/`{}`/`deleted`, AC-15/25/30 | AC-15, AC-25, AC-30 |
| Stuck/checkpoint | test stuck/checkpoint baseline | `stuck-cases.json` (chữ ký không phụ thuộc đối số), `checkpoint-cases.json` (before_write/after_exec/after_steps, một lần/lần tư vấn) | AC-19, AC-20 |
| Keep-warm/cache | `tests/coworker/test_cache_policy.py`, `test_keepalive.py`, `test_keepalive_state.py` | `cache-policy-cases.json`, `keepalive-cases.json`, `keepalive-state-cases.json`: bảng AC-90, bảng `evaluate` AC-91, ping/backoff/ttl1h AC-92, override AC-93 | AC-90..AC-93 |
| Context-wasted | `tests/coworker/test_optimizer.py`, `test_auto_optimize.py` phần cold drop | `wasted-cases.json` (recent/ids/500/ẩn tool/lượt hiện tại), phần optimizer để v1.1 | AC-94 |
| Workflow | test engine/format/driver/registry baseline | `workflow-cases.json`: kiểm bundle lỗi/cảnh báo/strict, lỗi trước khi đổi trạng thái, join, graph pin, human quote/premature, AC-46; sinh đồ thị ngẫu nhiên cho AC-48 | AC-40..AC-53 trừ AC-50 |

`llm-mock-server` phục vụ: consult advisor (kịch bản thành công, JSON lỗi, timeout, rỗng, finish lỗi), ping keep-warm (không stream nội dung cần), và lời gọi mô hình trong snapshot phiên. Mọi timeout/đồng hồ test dùng fake timer/clock theo `dsh-ci-test-reliability`; không gọi provider thật.

### 7.2 Snapshot phiên keyless

Đặt dưới `snapshots/session/` (theo `snapshots/AGENTS.md`) cùng `snapshot.yml`; mỗi ca có profile/composition ghim, expected output TS và Python SDK cập nhật khi event mới xuất hiện:

| Mã | Kịch bản | Nội dung model-visible cần thấy |
|---|---|---|
| M1 | Nhắc nhịp advisor | `user/message` source `advisor` đúng marker và nội dung nhắc |
| M2 | Cổng hoàn tất/cam kết | thông điệp chặn M2 qua `agent.steer()`; cổng commit chặn tool trước khi chạy |
| M3 | Ghi chú kết quả công cụ | ghi chú kẹt/checkpoint nối byte ổn định vào `tool/result` cũ |
| M4 | Payload từ chối | kết quả tool `advisor` cho các mã T2 |
| M5 | Prompt reviewer | dựng lại byte prompt từ `advisor/consult-prompt` + bằng chứng/sổ |
| M6 | Nội dung bước workflow | `user/message` source `graph-workflow` `kind:'step'` |
| M7 | Lỗi engine workflow | `user/message` source `graph-workflow` `kind:'engine-error'` |
| — | `mark_context_wasted` | tool result + event `context/wasted` + lần dựng request sau `context/wasted-drop` (v1, P2.5) |

### 7.3 Test thuộc tính và đồng thời

- AC-48: bộ sinh đồ thị ngẫu nhiên có chu trình (seeded, deterministic) chạy engine thuần giới hạn `max_events`; khẳng định luôn đạt trạng thái cuối hoặc `cancelled` với lý do ghi rõ, không treo và không đổi trạng thái khi lỗi.
- AC-44/45: bền bằng event log — cắt log tại mọi vị trí, dựng projection và so trạng thái với tiền tố hợp lệ; giả lập restart giữa hai event.
- AC-06/27/32: hai hook đồng thời tăng bước/tăng bộ đếm (dùng agent-loop/testkit hoặc gọi service tuần tự hoá vòng sự kiện), tổng đúng; ở `evidence`, hai `consult` đồng thời cùng scope: một chạy, một `in_flight`; scope luôn nhả ở mọi đường thoát (ném/lỗi/timeout/hủy).
- AC-21: đọc projection hai lần trên session trống không append event nào; đọc snapshot không phát sinh ghi.
- AC-90..AC-94: bảng test thuần cho policy/evaluate/override; test unload plugin huỷ timer/ping đang bay, không còn tác vụ nền.

## 8. P0.7 — Quyết định đặc tả và phạm vi đã ghi vào `09`/`10`/`02`

- D16 (A02): giữ hành vi gốc — phê duyệt gắn `bootId` tiến trình; sau restart review đọc ra chưa duyệt với lý do `restart: a new review is required`, coverage giữ; phê duyệt người dùng khác `bootId` bị bỏ; có test. Đã ghi vào `09` A02, `10` AC-18 và `02` §6.2/§7.7.
- D17 (A12): giữ mặc định `first_consult_gap=2`, `reconsult_gap=12`, cả hai là `Config`; đã bỏ tag [A] ở `10` AC-28 và ghi vào `09` A12.
- D18 (A13): `max_uses=0` bỏ luôn trần theo lượt ở `legacy`; `max_uses>0` áp `max_per_turn` (1–20, mặc định 2) cùng `turn_refill_steps`; `evidence` không có trần lượt; đã ghi vào `09` A13, `10` AC-29 và `02` §2/§4/§7.7.
- D19: LLM proxy ra khỏi v1/v1.1; đánh dấu mục proxy ở `09` §2 và §6, `10` AC-60..AC-73 N/A; giữ AC-01..AC-06 chung cho ba năng lực còn lại.
- D4/D5/D6/D8: đã ghi phạm vi context ở `12` §3–§4; `10` đánh dấu AC-96 hoãn v1.1, AC-80..AC-82 ngoài v1, AC-83 gộp vào AC-92; AC-31 đánh dấu N/A (phòng ngoài v1); AC-50 hoãn theo D10.
- Bundle row mặc định tắt ở §1.2; bề mặt lệnh/tool: `workflow_run` (tool), `advisor` (tool), `mark_context_wasted` (tool ẩn khi tắt), `/cache-keepwarm` (lệnh người dùng); không thêm WebUI.

## 9. P0.3–P0.5 — Đầu ra Agent Note song ngữ

Các Agent Note (proposed, English + 中文 + sidecar) đã tạo trong P0:

- [Graph workflow seam](../../.agents/notes/proposed/architecture/2026-12-17-graph-workflow-seam.md) — seam anh em của `ctx.workflowEngine`, event log-only, projection run/binding, tool `workflow_run`.
- [Advisor service and state](../../.agents/notes/proposed/architecture/2026-12-17-advisor-service-and-state.md) — `ctx.advisor`, event/projection, consult, cổng và restart D16.
- [Cache keep-warm and cache-warm purpose](../../.agents/notes/proposed/architecture/2026-12-17-cache-keepwarm-and-cache-warm-purpose.md) — `ctx.cacheKeepWarm`, purpose `cache-warm`, `GenerateOptions.cacheRetention`, capability route.
- [Context-wasted projection](../../.agents/notes/proposed/architecture/2026-12-17-context-wasted-projection.md) — `wasted_ids` và luật bỏ cặp call/result khi cache nguội.

## 10. Tiêu chí xong P0

P0.1–P0.8 đã có đầu ra trong tài liệu này và các Agent Note liên kết; spike `cacheRetention` đã chạy và ghi kết quả; `09`/`10`/`02` đã cập nhật D16–D19, AC-31 N/A, AC-83 gộp AC-92; không còn câu hỏi thiết kế chặn P1/P2/P2.5; `verify-md-wrap`, `verify-md-links`, `verify-agent-note-format` và các cổng tài liệu nhanh xanh.
