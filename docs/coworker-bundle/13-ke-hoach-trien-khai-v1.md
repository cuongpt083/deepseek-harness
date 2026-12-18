# 13. Kế hoạch triển khai v1 và v1.1

Kế hoạch này cụ thể hóa lộ trình ở `12-pham-vi-va-lo-trinh-v1.md` thành công việc, package dự kiến, thứ tự phụ thuộc, tiêu chí hoàn thành và cổng kiểm. v1 gồm workflow đồ thị, advisor, context/keep-warm (bản rút gọn); v1.1 gồm optimizer đầy đủ. LLM proxy ngoài phạm vi theo D19.

## 0. Trạng thái tiến độ hiện tại

Cập nhật theo commit gần nhất trên nhánh `dsh-cuongpt`; trạng thái này chỉ ghi những gì đã nằm trong commit, không ghi công việc đang làm dở.

| Giai đoạn | Trạng thái | Mốc | Ghi chú |
|---|---|---|---|
| P0 — Thiết kế và Agent Note | Hoàn thành | P0 | Đã chốt `14-thiet-ke-p0.md`, bốn Agent Note proposed, D16–D19 và cập nhật `02`, `09`, `10`, `12`, `13`. |
| P1 — Workflow đồ thị | Hoàn thành | P1 | Đã có engine/format/registry/projection/driver/tool `workflow_run`, bundle rows mặc định tắt, catalog, persistence record, snapshot `graph-workflow-step` (M6/M7), test AC-40..AC-53 và AC-50 (distill + `workflow_distill` + `/workflow save`). |
| P2 — Advisor | Hoàn thành | P2 | Đã có `packages/advisor/{advisor,tool-advisor,advisor-driver}`, config/policy/admit/ledger/evidence/consult/projection/driver, event `advisor/*` + message projection `advisor/tool-note`, tool `advisor`, bundle rows mặc định tắt, catalog, persistence record và test unit/tích hợp cho AC-10..AC-32 (trừ AC-31 N/A). Snapshot phiên M1–M4 nằm trong `snapshots/session/advisor-{nudge,gate,tool-note,refusal}`. |
| P2.5 — Context/keep-warm v1 | Hoàn thành | P2.5 | Đã có `packages/llm/cache-keepwarm`, `packages/context/{context-wasted,tool-context-wasted}`, LLM cache-retention seam, bundle rows mặc định tắt, catalog, persistence record, snapshot `context-wasted-mark` và test AC-90..AC-95. |
| P4 — Gia cố và bàn giao | Hoàn thành | M4 | Đã rà ma trận AC, bổ sung snapshot M1–M4, sửa nhận diện lỗi shell `[exit code: N]` cho AC-15/20, ghi tài liệu error text, thêm test config AC-03, cập nhật catalog/tài liệu và chạy đủ cổng kiểm. |
| v1.1 — Optimizer đầy đủ | Hoàn thành | M5 | Đã có `packages/context/context-optimizer` (`ctx.contextOptimizer`), event `context/optimize` + message projection + host projection, freeze theo prompt section, nối `wasted_ids`, bundle row mặc định tắt, persistence record, snapshot `context-optimizer-freeze`, test AC-96 và tài liệu `15-thiet-ke-optimizer-v1.1.md`. |
| UI settings follow-up | Hoàn thành | UI | Đã có `packages/client/ui-settings-coworker`, `packages/bundle/coworker-bundle`, volatile field cho các Host package, test live/controller/component/bundle và tài liệu/locale 8 ngôn ngữ; quyết định ghi ở `16` §9 và `17` §13. |

Ghi chú kiểm chứng AC-50: `vitest` cho `packages/workflow/graph-workflow`, `packages/workflow/tool-graph-workflow`, `packages/advisor/advisor`; snapshot `graph-workflow-step` đã làm mới tool schema; `typecheck`, `lint`, `duplication`, `hygiene`, `doc-sync`, `test:docs`, `verify-export-jsdoc`, `verify-no-unknown-casts`, `build:artifacts` rồi `build:check` đều xanh.

Ghi chú kiểm chứng P5: `vitest` cho `packages/context/context-optimizer`, `packages/context/context-wasted`, `packages/session/session-format-catalog`, snapshot `context-optimizer-freeze`; `typecheck`, `lint`, `duplication`, `hygiene`, `doc-sync`, `test:docs`, `verify-export-jsdoc`, `verify-no-unknown-casts`, `build:artifacts` rồi `build:check` đều xanh.

Ghi chú kiểm chứng P2: `vitest` cho `packages/advisor`, `packages/workflow/tool-graph-workflow`, `packages/session/session-format-catalog` (79 test), `typecheck`, `lint`, `duplication`, `hygiene` (34/34), `doc-sync` (43/44 sau đó sửa nốt JSDoc và kiểm riêng xanh), `build:artifacts` và `build:check` đều xanh.

## 1. Ràng buộc chung

Mọi hạng mục tuân theo `AGENTS.md` của `dsh`: mọi số điều chỉnh được là trường `Config` kiểm khi nạp và lỗi nạp thì nêu rõ trường; lỗi có mã dùng `HarnessError`; id xuyên ranh giới là `Branded`; mọi đầu vào model-visible phải có session event hoặc projection và tái dựng được từ log; đăng ký là effect (`ctx.effect()`/`ctx.on()`); lệnh con đi qua `ctx.subprocess`/sandbox; thao tác trạng thái bền đi qua session event hoặc `storage-domain`; mọi sự kiện mới cập nhật snapshot TS và Python SDK; tài liệu, README, Model Experience và Agent Note đi cùng thay đổi; không dùng `as unknown` mới; mọi cổng kiểm chạy theo `dsh-pre-push-checks`.

Các bất biến hành vi theo từng chương: `02` (advisor), `03` (workflow), `12` §3–§4 (context/keep-warm). Những chỗ đã chốt sửa so với gốc phải được ghi đè lên đặc tả tương ứng trong cùng PR: D16 (A02 giữ hành vi gốc, có test), D17 (A12 mặc định 2/12), D18 (A13 `max_uses=0` bỏ luôn trần theo lượt), D19 (LLM proxy ra khỏi phạm vi), D4/D5/D6/D8 (context).

## 2. Bố cục package đề xuất (tên và nhóm chốt ở P0)

| Nhóm | Package dự kiến | Vai trò | Đăng ký |
|---|---|---|---|
| `workflow/` | `graph-workflow` | Engine máy trạng thái thuần, format/validate/hash, registry, session event + projection cho binding/run, driver binding vào vòng đời agent | `ctx.graphWorkflows` (tên chốt P0) |
| `workflow/` | `tool-graph-workflow` | Công cụ `workflow_run`; có thể thêm lệnh quản lý nếu cần | `ctx.tools` |
| `advisor/` (nhóm mới) | `advisor` | Service Definition + miền thuần: chính sách nhịp, admit, sổ ghi, trạng thái/events/projection, consult (gọi mô hình), gói bằng chứng | `ctx.advisor` |
| `advisor/` | `tool-advisor` | Công cụ `advisor` | `ctx.tools` |
| `advisor/` | `advisor-driver` | Nối vòng đời agent: đếm bước, nhắc nhịp, cổng hoàn tất/cam kết, stuck, checkpoint, nối ghi chú vào kết quả công cụ | `agent/*`, `tools/*` |
| `llm/` | `cache-keepwarm` | Service keep-warm cho agent-session: policy TTL, capture từ session log, runner, suppression khi lượt thật chạy, purpose `cache-warm`, ghi usage qua `token-meter` | `ctx.cacheKeepWarm` (tên chốt P0) |
| `context/` | `context-wasted` | Session event + projection `wasted_ids`, luật bỏ cặp call/result khi cache nguội | `ctx.contextWaste` (nếu cần) |
| `context/` | `tool-context-wasted` | Công cụ `mark_context_wasted` | `ctx.tools` |
| `context/` | `context-optimizer` (v1.1) | Optimizer đầy đủ dạng event + message projection: trim lịch sử, junk prune, rewrite tất định, đóng băng system prompt theo prompt section | `ctx.contextOptimizer` (nếu cần) |

Các package hiện có có thể phải sửa nhỏ: `packages/llm/llm` và `packages/llm/llm-pi-ai` (khai báo/đọc capability retention cache của route và trường per-request nếu P0.3 xác định cần); `packages/compaction/*` chỉ cấu hình; `packages/llm/token-meter` dùng nguyên API; bundle rows (thêm plugin vào bundle mặc định hoặc bundle riêng, chốt ở P0.7). Không sửa `agent-loop`; nếu buộc phải sửa thì cập nhật `docs/architecture.md` trong cùng PR.

## 3. P0 — Thiết kế chi tiết và chứng minh (0,5–1 tuần) — HOÀN THÀNH

Đầu ra P0 đã hoàn tất và chốt trong `14-thiet-ke-p0.md` cùng bốn Agent Note proposed ở `P0.8`; các quyết định D16–D19 đã được ghi vào `02`, `09`, `10`.

| Mã | Công việc | Đầu ra |
|---|---|---|
| P0.1 | Chốt bố cục package, tên `ctx` key, bundle rows và toàn bộ bề mặt `Config` (bảng T3 của `10` trừ mục proxy; mọi số có miền và mặc định; ràng buộc cặp như `review_policy=evidence` + `ledger=false` báo lỗi nạp) | Bảng cấu hình + schema đề xuất |
| P0.2 | Chốt từ vựng session event và projection cho cả ba năng lực: advisor (trạng thái, sổ, review, phê duyệt người dùng, consult prompt/response + bằng chứng để đạt AC-01 M5, ghi chú kết quả công cụ, nudge/gate), workflow (binding, run, bước done/failed, bị từ chối, hàng đợi human), context (`wasted_ids`, override keep-warm theo phiên). Kiểm quy tắc tương thích reader và `persistence-catalog`; xác nhận chỉ dùng event log-only không cần tăng `SESSION_FORMAT_VERSION`; cập nhật expected output TS/Python SDK | Bảng event → payload → projection → AC + quyết định format |
| P0.3 | Thiết kế keep-warm: spike xác nhận `cacheRetention: long` đi qua pi-ai và cách khai báo capability TTL của route; chốt có cần trường per-request `cacheRetention` trong `GenerateOptions` không; scheduler sống theo `ctx.effect`, dựng lại payload từ session log, suppression dựa trên trạng thái lượt/step của agent, purpose `cache-warm` + audit/usage, bề mặt override theo phiên (lệnh hay tool — WebUI ngoài phạm vi) | Ghi chú thiết kế + kết quả spike |
| P0.4 | Thiết kế workflow đồ thị: gốc lưu bundle trong workspace (Config), registry workspace/skill, cú pháp ref, schema công cụ `workflow_run`, binding driver vào `agent/turn-stopping`/`inject`/`steer`, tái dùng sự kiện `workflow/*` và `ctx.jobs`; viết Agent Note cho seam anh em | Agent Note + thiết kế |
| P0.5 | Thiết kế advisor: `ctx.advisor`, ánh xạ "preset model" sang route/provider của `dsh`, gói bằng chứng qua `ctx.subprocess`/sandbox, cổng cam kết trên `tools/pre-execute` + `ctx.approval`, cổng hoàn tất trên `agent/turn-stopping` + `agent.steer()`, stuck, checkpoint, quy tắc restart theo D16; Agent Note cho seam/state | Agent Note + thiết kế |
| P0.6 | Kế hoạch kiểm thử: bộ fixture hành vi chuyển từ test NGTutorBot (policy/ledger/optimizer/keepalive/cache_policy), dùng `llm-mock-server`, danh sách snapshot phiên cho M1–M7, test thuộc tính workflow (AC-48), test đồng thời (AC-06/27/32) | Kế hoạch test |
| P0.7 | Chốt mặc định bật/tắt, bundle rows, lệnh/tool bề mặt, cập nhật đặc tả `09`/`10` cho D16–D19 và đánh dấu AC-31 N/A (phòng ngoài v1), AC-83 gộp vào AC-92 | PR đặc tả + quyết định bundle |
| P0.8 | Viết Agent Note (proposed): seam `graph-workflow`, service keep-warm + `purpose` `cache-warm`, service/events `advisor`, projection `context-wasted` | Các Agent Note song ngữ |

Tiêu chí xong P0: không còn câu hỏi thiết kế chặn P1–P2.5; các spike đạt; Agent Note và bảng event/cấu hình được duyệt; `verify-md-wrap` và các cổng tài liệu nhanh xanh.

## 4. P1 — Workflow đồ thị (3–4 tuần) — HOÀN THÀNH

- P1.1 Engine thuần và format: parse `workflow.md` và `steps/*.md` (frontmatter, `## Next` với `when`, `## Output` schema), kiểm bundle (lỗi chặn/cảnh báo, chế độ strict), chuyển trạng thái (kích hoạt, join, hoàn tất bước, lỗi trước khi đổi trạng thái), `graph_hash`; test AC-40, AC-41, AC-42, AC-43, AC-47, AC-52 và thuộc tính AC-48.
- P1.2 Bền và khôi phục: session event chỉ-thêm cho run/binding, projection dựng lại trạng thái ở mọi điểm cắt, resume, hủy, một run mỗi phiên, lỗi listener được chứa và đếm (AC-44, AC-45, AC-51, AC-53), cổng người dùng kể cả trả lời sớm (AC-46), `invalid_user_quote`, `premature_human_output`.
- P1.3 Driver, registry và bề mặt: chọn bước `focus` theo thứ tự chữ cái, tiêm bước qua `agent.inject()`/steer, đọc khối JSON cuối ở `agent/turn-stopping`, tiêm lại thông điệp lỗi nguyên văn, registry ref `<slug>`/`skill:<skill>/<slug>` (workspace thắng bản đóng gói, bundle lỗi vẫn liệt kê), tool `workflow_run` (AC-49) và distill `workflow_distill` + `/workflow save` (AC-50).
- P1.4 Snapshot và tài liệu: snapshot phiên cho M6 (nội dung bước tiêm) và M7 (thông điệp lỗi tiêm lại); README các package; cập nhật `docs/subsystems/workflow.md`; cổng kiểm của giai đoạn.

Tiêu chí xong P1: AC-40..AC-53 và AC-50 (đã triển khai sau P5) trừ các AC gắn phòng/LLM proxy (không có) đều có test xanh; snapshot phiên cập nhật; `typecheck`, `lint`, `duplication`, `hygiene`, `doc-sync`, `build` xanh.

## 5. P2 — Advisor (6–7 tuần) — HOÀN THÀNH

- P2.1 Miền thuần: phân giải chính sách hiệu lực (toàn cục → profile model → checkpoint), đếm bước làm việc (nhóm công cụ đọc và nhóm không-bằng-chứng), quyết định nhắc (`coding_result`, `first`, `reconsult`, thảo luận), admit `legacy`/`evidence` (D18), sổ ghi (parse, merge, đóng mục bằng bằng chứng, `done_when`), phân loại hành động 5 lớp và lệnh bọc, đánh giá review 5 điều kiện, cổng hoàn tất mục tiêu; test AC-10, AC-11, AC-12, AC-14, AC-24, AC-28, AC-29 và một phần AC-13.
- P2.2 Trạng thái và bền: session event/projection cho trạng thái advisor (preset/mode/epoch, số lượt, sổ, ghi chú, stuck id, lịch sử hỏi–đáp, review, cổng, phê duyệt người dùng, scope đã kết luận, mốc lượt); reset theo transcript khi số tin giảm (AC-23); đọc không tác dụng phụ (AC-21); đồng thời (AC-06, AC-27); quy tắc restart D16 (phê duyệt mất sau restart, coverage giữ, review đọc ra chưa duyệt); AC-32 hai lần admit và in-flight scope.
- P2.3 Consult: dựng transcript (cắt còn 4000→2000+1000, tham số 600, tổng 480 000, dòng báo bỏ), dựng prompt theo thứ tự ổn định, gọi mô hình qua `ctx.llm.stream` với `purpose: advisor`, khóa phiên riêng cho cache, từ chối ngữ cảnh mỏng (AC-16), cầu chì theo khóa mô hình (AC-17), payload từ chối (AC-02, T2), lưu prompt/phản hồi/bằng chứng vào event để AC-01 M5 tái dựng được; mode brainstorm và output template; xử lý hậu kỳ (tách khối JSON, phát hiện "không thấy một phần", lịch sử 6 cặp, ghi số liệu).
- P2.4 Gói bằng chứng: git status/diff, file đã ghi/yêu cầu, đề xuất ghi (staging ngoài v1 nên bỏ mục này, ghi rõ), lệnh kiểm chứng; giới hạn tổng 40 000, mỗi file 8000, 12 file, 6 giây/lệnh, chạy qua `ctx.subprocess`/sandbox; manifest `{root, head, paths}` và `unknown`; ứng viên commit; `evidence_unavailable` khi lỗi/timeout (AC-15, AC-25, AC-30); phạm vi bao phủ sau hai lần cắt.
- P2.5 Cổng và driver: cổng hoàn tất và cổng cam kết (AC-13, AC-14), cổng hoàn tất mục tiêu theo nhịp, ghi chú giữa run, checkpoint `before_write` chặn ở `tools/pre-execute`/`after_exec`/`after_steps` (AC-19), nhận diện lặp lỗi theo chữ ký không phụ thuộc đối số (AC-20), ghi chú gắn kết quả công cụ cũ dạng projection byte ổn định (AC-22), nhắc qua `agent.steer()`/`inject()`; chính sách người dùng qua `ctx.approval`.
- P2.6 Tích hợp, snapshot và tài liệu: snapshot phiên cho M1–M4 (nhắc nhịp, cổng, ghi chú, payload từ chối); README; Agent Note đã viết ở P0; kiểm tra lại A15 (trùng lặp với `goal-round-driver`, `repeat-tool-reminder`, `auto-review`, `ctx.approval`).

Tiêu chí xong P2: AC-10..AC-32 xanh trừ AC-31 (N/A vì phòng ngoài v1) và các mục đã ghi rõ ngoài phạm vi ở P0.7; mọi phép kiểm T2/T3 không proxy có test; snapshot phiên xanh; giai đoạn qua đủ cổng kiểm.

## 6. P2.5 — Context/keep-warm v1 (1,5–2,5 tuần)

- P2.5.1 Keep-warm service: policy TTL/lead/ping_cap theo họ provider/route (bảng AC-90), các hành động `kickstart/rewarm/ping/none` (AC-91), vòng đời ping và đếm token/usage (AC-92), override theo phiên lưu bền (AC-93), capture dựng lại từ session log, suppression khi lượt thật đang chạy, runner sống theo `ctx.effect`, purpose `cache-warm` khai báo trong `LlmRequestPurposeMap`; không đổi transcript và không ghi bản ghi giả vào phiên.
- P2.5.2 `mark_context_wasted`: tool và event/projection `wasted_ids` (AC-94), luật bỏ cặp call/result khi cache nguội (không đụng lượt hiện tại), ẩn tool khi tắt optimize, ghi chú/không ghi chú vào kết quả công cụ.
- P2.5.3 Nối cấu hình dùng lại: `compaction-tool-result-pruner`, `compaction-basic`, `token-meter`, `cacheRetention` của route (AC-95); không thêm kho lưu riêng.
- P2.5.4 Test và snapshot: AC-90..AC-95; AC-83 hợp nhất vào AC-92; snapshot cho hiệu ứng model-visible của `mark_context_wasted`; kiểm tra đọc trạng thái không ghi gì.

Tiêu chí xong P2.5: AC-90..AC-95 xanh; không tăng chi phí/tác động ngoài phạm vi; tài liệu và Agent Note cập nhật; qua cổng kiểm.

## 7. P4 — Gia cố và bàn giao (1–2 tuần) — HOÀN THÀNH

- Rà soát toàn bộ ma trận AC (gồm AC-01..AC-06 chung) và cập nhật `12`/`13` khi có thay đổi.
- Cập nhật expected output TS và Python SDK nếu đã đụng `SessionEventMap`; chạy snapshot phiên đầy đủ; cập nhật `docs/persistence-changes` nếu có thay đổi loại bền.
- Sinh lại catalog (`tool-catalog`, `config-catalog`, `persistence-catalog`, subsystem pages) và chạy `doc-sync`, `test:docs`, `typecheck`, `lint`, `duplication`, `hygiene`, `build` (gồm `build:check` sau `build:artifacts`).
- Rà README, Model Experience, Known Limitations của mọi package mới; kiểm tra không có hằng số điều chỉnh được; kiểm tra không thêm `as unknown`; kiểm tra `verify-export-jsdoc`.
- Chuẩn bị mô tả PR theo `dsh-pr-description`; không có API phá vỡ công khai nên không cần upgrade guide, trừ khi P0.2 phát sinh thay đổi bề mặt công khai.

Kết quả P4:

- Bổ sung bốn snapshot phiên còn thiếu của P2.6: `advisor-nudge` (M1, `advisor/nudge` + `user/message` source `advisor`), `advisor-gate` (M2, cổng cam kết chặn `git push` qua `ctx.approval`), `advisor-tool-note` (M3, `advisor/stuck` + `advisor/tool-note` nối vào kết quả `bash` thất bại), `advisor-refusal` (M4, payload từ chối `insufficient_context`). Snapshot M6/M7 giữ nguyên ở `graph-workflow-step`; M5 đã có test tái dựng byte trong `packages/advisor/advisor/tests/service.spec.ts`.
- Sửa AC-20/AC-15/AC-25 theo công cụ shell thật: `failureSignature` và `recentVerificationCommands` nhận marker `[exit code: N]` / `[killed by signal: SIG]` của `dsh-tool-bash`/`dsh-tool-pwsh` (trước đây chỉ nhận dạng `Exit code:` của executor tuỳ biến), thêm test cho marker thật; bỏ cast `as unknown[]` duy nhất trong `context-wasted`.
- Ghi tài liệu error text nguyên văn cho các mã T2 của advisor và workflow tại `docs/subsystems/advisor.md` và `docs/subsystems/workflow.md` (kèm bản tiếng Trung và pairing record); thêm test AC-03 cho config `context-wasted` và `graph-workflow`; sửa test `maxResultChars` của `tool-graph-workflow` để kiểm cắt thật.
- Không thay đổi `SessionEventMap`/schema bền trong P4 nên không cần bản ghi `docs/persistence-changes` mới; ba bản ghi `2026-12-17-*` từ P1/P2/P2.5 vẫn là đủ. Expected output TS/Python SDK không đổi vì không thêm event mới.
- Các cổng kiểm P4 đã chạy: unit test các package advisor/workflow/context/cache-keepwarm, snapshot phiên đầy đủ, `typecheck`, `lint`, `duplication`, `hygiene`, `doc-sync`, `test:docs`, `verify-export-jsdoc`, `verify-no-unknown-casts`, `build:artifacts` rồi `build:check`.

Tiêu chí xong P4: toàn bộ AC thuộc v1 xanh, cổng kiểm bắt buộc xanh, tài liệu đồng bộ, sẵn sàng phát hành v1.

## 8. v1.1 — Optimizer đầy đủ (3–4 tuần)

- P5.0 Thiết kế: chọn cách biểu diễn thay đổi payload khi cache nguội bằng session event + message projection; nhận diện drift system prompt theo định danh prompt section của `ctx.systemPrompt`; ngưỡng và áp lực theo `token-meter`; phối hợp với `compaction` để không cắt kép; giữ các bất biến AC-96 (chỉ áp khi nguội, rewrite tất định, bảo vệ lượt hiện tại, trần giữ system prompt, cấu hình có mặc định và test).
- P5.1 Hiện thực: block-aligned history trim, junk prune, rewrite tất định (heredoc, kết quả công cụ lớn, bỏ nudge cũ), đóng băng system prompt; kết nối với `wasted_ids` đã có ở v1.
- P5.2 Test: chuyển các ca từ `test_optimizer.py`, `test_auto_optimize.py`; snapshot phiên và test byte-ổn định tiền tố; test thuộc tính rewrite tất định; tài liệu, README, Model Experience.

Tiêu chí xong v1.1: AC-96 và các ca optimizer xanh; không đổi hành vi khi cấu hình tắt; qua đủ cổng kiểm.

## 9. Thứ tự và song song hóa

P0 chặn tất cả. Sau P0, ba luồng P1 (workflow), P2 (advisor), P2.5 (context/keep-warm) độc lập về mã và có thể chạy song song; điểm chạm cần phối hợp là `SessionEventMap`/persistence catalog, fixture snapshot dùng chung và thứ tự cập nhật tài liệu. P2.5 cần kết quả spike P0.3. P4 sau khi cả ba luồng xong. v1.1 sau P2.5 (dùng projection và hạ tầng `token-meter` đã có).

## 10. Ma trận AC → giai đoạn

| AC | Giai đoạn | Ghi chú |
|---|---|---|
| AC-01..AC-06 | P0 thiết kế; P1/P2/P2.5 hiện thực theo năng lực | AC-02 (mã lỗi), AC-03/04 (cấu hình), AC-05/06 (bền, đồng thời) |
| AC-10..AC-32 | P2 | AC-31 N/A (phòng ngoài v1); trừ mục bằng chứng staged đã ghi ở §1 |
| AC-40..AC-53 | P1 | AC-50 distill đã triển khai qua `workflow_distill` và `/workflow save` |
| AC-60..AC-73 | N/A | LLM proxy ngoài phạm vi theo D19 |
| AC-80..AC-83 | N/A | Chương 05 ngoài v1; AC-83 (keep-warm không đè lượt thật) gộp vào AC-92 |
| AC-90..AC-95 | P2.5 | Context/keep-warm v1 |
| AC-96 | v1.1 | Bất biến optimizer |

## 11. Cổng kiểm theo giai đoạn

Mỗi PR/giai đoạn chạy: unit/property test theo AC; snapshot phiên keyless (`pnpm run test:snapshot -t ...`); cập nhật expected output TS/Python SDK khi đụng `SessionEventMap`; `pnpm run typecheck`, `pnpm run lint`, `pnpm run duplication`, `pnpm run hygiene`; `pnpm run doc-sync` (gồm generated catalogs, agent note format, translation pairing); `pnpm run build:artifacts` rồi `pnpm run build:check` trước khi báo xong. Chọn bộ tối thiểu theo `dsh-pre-push-checks` trước khi push; PR tách theo giai đoạn, không gộp nhiều năng lực vào một PR lớn.

## 12. Rủi ro và giảm thiểu

| Rủi ro | Ảnh hưởng | Giảm thiểu |
|---|---|---|
| Thêm nhiều session event và projection | Đụng persistence catalog, expected output 2 SDK, snapshot | Chốt bảng event ở P0.2; giữ event log-only, projection thuần; làm từng luồng và cập nhật expected output ngay trong PR đó |
| Bằng chứng git/shell không chắc trong sandbox | AC-15/25/30 sai hoặc treo | Dùng `ctx.subprocess` + hạn cấu hình; đánh dấu `evidence_unavailable`; test timeout và lỗi rỗng |
| Cổng cam kết lọt lệnh bọc | Hành động không đảo ngược chạy khi chưa review | Không chỉ dựa phân loại chuỗi: kết hợp `tools/pre-execute`, `ctx.approval`, sandbox; fixture A03 |
| Trả lời sớm ở bước `human` / race hàng đợi | Nhầm câu trả lời của bước trước | Event ordering và hàng đợi theo W05; test đồng thời |
| Capability retention khác giữa các route | Keep-warm/ttl1h sai hoặc ping vô ích | Spike P0.3; khai báo capability theo route; mặc định tắt; test bảng AC-90 |
| Scheduler/runtime state rò rỉ khi unload | Tác vụ nền sống sau khi gỡ plugin | Đăng ký qua `ctx.effect`, hủy timer và ping đang bay; test unload |
| Trùng lặp với package sẵn có | Dựng lại chức năng của `goal-round-driver`, `repeat-tool-reminder`, `compaction`, `token-meter` | Rà A15 trước khi dựng từng khối; ghi lý do nếu vẫn tách |
| Trôi phạm vi (kéo LLM proxy hoặc phòng trở lại) | Chậm v1, tăng rủi ro | D19 và AC-31/N/A là chặn; mọi đề xuất thêm phải là phiên quyết định phạm vi riêng |
| Determinism làm vỡ cache | Mất lợi ích prompt cache | Serialize ổn định byte; test dựng lại tiền tố giống từng byte; snapshot |

## 13. Cột mốc và ước lượng

| Cột mốc | Nội dung | Ước lượng |
|---|---|---|
| M0 | Xong P0 (thiết kế + Agent Note + spike) | 0,5–1 tuần |
| M1 | Xong P1 workflow | 3–4 tuần |
| M2 | Xong P2 advisor | 6–7 tuần |
| M3 | Xong P2.5 context/keep-warm v1 | 1,5–2,5 tuần |
| M4 | Xong P4, phát hành v1 | 1–2 tuần |
| M5 | Xong v1.1 optimizer | 3–4 tuần |

Tổng v1: khoảng 12–17 người-tuần một người; có thể ngắn hơn nếu M1 và M3 chạy song song sau M0. v1.1 cộng thêm 3–4 tuần.
