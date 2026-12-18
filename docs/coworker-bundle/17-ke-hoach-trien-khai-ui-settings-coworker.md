# 17. Kế hoạch triển khai `ui-settings-coworker`

## 1. Mục tiêu

Triển khai package `@deepseek-ai/dsh-client-ui-settings-coworker` theo thiết kế tại `16-thiet-ke-ui-settings-coworker.md`: một trang Coworker trong Settings gồm các tab Advisor, Workflow, Cache keep-warm và Context; các Host package của coworker bundle expose field live qua `.volatile()` và settings form; tạo bundle package `@deepseek-ai/dsh-coworker-bundle` chứa toàn bộ package thực thi cùng `ui-settings-coworker` và các row tương ứng để cài riêng như một Plugin/bundle; bật/tắt row được tách khỏi cấu hình tham số; locale, controller, test composition thật và disposal/HMR được hoàn thiện cùng package.

Kế hoạch này là tài liệu thực thi trước khi viết code. Mọi thay đổi code, test và tài liệu đi kèm trong từng phase phải đối chiếu với thiết kế `16` và các quyết định mở ở §7.

## 2. Phạm vi và đầu ra

Đầu ra chính:

- Package client mới `packages/client/ui-settings-coworker/`.
- Bundle package mới `packages/bundle/coworker-bundle/` với tên `@deepseek-ai/dsh-coworker-bundle`, khai báo `dsh.bundle.patch`, dependency vào toàn bộ package coworker và `ui-settings-coworker`, chứa các row coworker và row `ui-settings-coworker`.
- Thay đổi Host trong các package `advisor`, `graph-workflow`, `tool-graph-workflow`, `cache-keepwarm`, `context-wasted`, `context-optimizer` (và package tool nếu cần hiển thị read-only).
- Đăng ký package client trong `tsconfig.client.json`, `tsconfig.base.json` (qua `gen-tsconfig-paths`), `packages/client/README.md` và allowlist Model Experience; đăng ký bundle package trong `tsconfig.host.json` (nếu có Host entry), `packages/bundle/README.md` và quy trình đóng gói/phát hành.
- Chuyển các row coworker và dependency coworker ra khỏi `packages/bundle/base/cordis.patch.yml` / `packages/bundle/base/package.json`; không thêm row `ui-settings-coworker` vào `packages/bundle/web-app` (chỉ cung cấp shell/slot Settings).
- Tài liệu package (README, `.zh.md`, `.i18n.yaml`, locale metadata 8 ngôn ngữ), cập nhật tài liệu Host bị ảnh hưởng, cập nhật config catalog nếu `Config` interface đổi.
- Test đơn vị, controller, component, `whileServed`/disposal và test composition thật qua Loader/app.

Không làm trong đợt này:

- Không đưa bundle coworker vào `DEFAULT_PROFILE_BUNDLES` hoặc bật mặc định trong mọi profile; bundle là optional và chỉ hoạt động sau khi người dùng cài/bật.
- Không giữ lại các row coworker trong base bundle song song với bundle mới; việc chuyển row là một phần bắt buộc của thay đổi này.
- Không thêm transport settings mới, không sửa `dsh-settings`/`config-editor` nếu không phát sinh yêu cầu bắt buộc trong Phase 0.
- Không chuyển logic nghiệp vụ ra khỏi Host package.

## 3. Nguyên tắc thực thi

- Host package sở hữu `Config`, default, validation, thông báo lỗi và quyết định field live/restart-required.
- Client package chỉ đọc snapshot `ConfigForm`, gọi `mutate`/`unset`/`replace` theo revision, hiển thị trạng thái và giữ draft.
- Field live được khai báo `.volatile()` và đọc bằng `.get()` tại điểm sử dụng; không giữ snapshot cũ trong service.
- Client không runtime-import value từ feature package khác; dùng `ctx.configForms`, `ctx.slots`, `ctx.locale` và remote API theo quy tắc `packages/client/AGENTS.md`.
- Không có chuỗi UI hardcoded; mọi copy đi qua dictionary locale của package.
- Không thêm `as unknown` mới; không dùng nested ternary mới; tuân thủ giới hạn export của `/client`.
- Không tự ghi `cordis.patch.yml` từ client; việc bật/tắt row đi qua Plugin Manager/profile patch hoặc Host capability được thống nhất.
- Mỗi phase phải có test/gate tối thiểu tương ứng trước khi chuyển phase; không dồn toàn bộ kiểm tra đến cuối.

## 4. Phase 0 — Chốt quyết định và bằng chứng tiền triển khai

Mục tiêu: chốt các câu hỏi thiết kế chặn code và ghi lại kết quả vào thiết kế/plan.

| Task | Nội dung | Đầu ra / acceptance |
|---|---|---|
| P0.1 | Lập bảng phân loại cho toàn bộ field của `advisor`, `graph-workflow`, `tool-graph-workflow`, `cache-keepwarm`, `context-wasted`, `context-optimizer` | Mỗi field có nhóm: live editable / validation-only read-only / restart-required / row activation / derived; ghi rõ min/max/default, nơi service đọc giá trị hiện tại và test cần thêm |
| P0.2 | Kiểm chứng cơ chế `settings` trong chính composition hiện tại: namespace là entry id; `whileServed` với namespace chưa active; hành vi `settings.describe` khi row disabled | Ghi nhận lệnh/spike và kết quả; xác nhận trang chỉ render form khi namespace được serve |
| P0.3 | Kiểm chứng bật/tắt bundle `@deepseek-ai/dsh-coworker-bundle` và row của bundle trong Plugin Manager qua `setBundleEnabled`/`setPluginEnabled` với profile thử nghiệm; xác nhận row `ui-settings-coworker` xuất hiện/không xuất hiện theo trạng thái bundle/row | Chốt phương án activation; ghi rõ hành vi busy/error/restart-required và trạng thái tab khi bundle/row chưa bật |
| P0.4 | Chốt UX: thứ tự tab, field nào ở nhóm chính/Advanced, cách hiển thị tab chưa active, Save theo namespace hay theo tab, xử lý dirty/discard/conflict, copy key ban đầu | Bản chốt UX gắn vào `16-thiet-ke-ui-settings-coworker.md`; danh sách key copy chuyển cho Phase 2 |
| P0.5 | Chốt chiến lược editor cho cấu hình phức tạp (`models`, `executor_profiles`, `route_families`, `family_policies`, `distill`, `trim`, `pruning`) | Quyết định JSON schema-validated editor hay bảng cấu trúc cho từng map; fieldset cho nested object |
| P0.6 | Chốt manifest và patch của `@deepseek-ai/dsh-coworker-bundle`: danh sách row, dependency, trạng thái `config.enabled` mặc định khi cài, quyền sở hữu row khi chuyển khỏi base, cách publish/cài local/tarball và tên/icon/locale của bundle | Kiểm tra cài thử bằng `dsh plugin --profile <profile> add ./packages/bundle/coworker-bundle` và `dsh --profile <profile> --dump-config` cho thấy layer bundle; chốt bundle không nằm trong default profile tuples |

Tiêu chí xong Phase 0:

- Không còn field chưa phân loại.
- Không còn mơ hồ về activation, Save/revision hoặc định dạng editor phức tạp.
- Các quyết định được ghi trong tài liệu `16`/`17` trước khi sửa code.

Ước lượng: 1–2 ngày.

## 5. Phase 1 — Host settings exposure và kiểm tra live update

Mục tiêu: từng Host package expose đúng field live qua `.volatile()`, giữ validation tại Host và chứng minh thay đổi có hiệu lực đúng.

Công việc theo package:

| Package | Công việc chính | Test/acceptance |
|---|---|---|
| `packages/advisor/advisor` | Chuyển các field policy/budget/model/gate/evidence/consult được chốt sang `.volatile()`; cập nhật `Config` type dùng `Volatile<T>`; cập nhật service, policy, consult, evidence, driver đọc `.get()` tại điểm dùng; thêm `settings.configure({ auto: false }, ctx.fiber)` | Test default/validation từng field, test thay đổi các threshold/flag/model/evidence có hiệu lực ở lần gọi kế tiếp; test ràng buộc cặp vẫn reject khi ghi qua settings |
| `packages/workflow/graph-workflow` | Chuyển `maxTurns`, `maxRejections`, `strict`, `defaultMaxEvents`, `defaultMaxAttempts`, `defaultStepTimeoutSeconds`, `skillBundleSubdir`, nhóm `distill.*` (trừ field đăng ký command/restart-required) sang volatile; giữ `workflowsRoot`/`commandEnabled` theo kết quả P0.1; driver/registry/command đọc live đúng chỗ; thêm policy `auto: false` | Test live threshold/limit/distill behavior; test field restart-required không bị áp dụng live; test validation ràng buộc `toolResultHeadChars + toolResultTailChars` |
| `packages/workflow/tool-graph-workflow` | Chuyển `maxResultChars` live nếu tool đọc mỗi lần gọi; giữ `toolName`/`distillToolName` read-only/restart-required; không tạo form write cho tool name | Test cắt kết quả theo `maxResultChars` sau thay đổi; xác nhận `toolName` không xuất hiện trong form live nếu là restart-required |
| `packages/llm/cache-keepwarm` | Chuyển `enabled`, `strategy`, `window_minutes`, `max_pings`, `lead_seconds`, `tick_seconds`, `ttl_override_seconds`, `route_families`, `family_policies`, `failure_threshold`, `failure_window_seconds` sang volatile; `command_enabled` theo P0.1; đảm bảo scheduler/policy đọc config live; thêm policy `auto: false` nếu cần | Test thay đổi policy/window/strategy áp dụng cho tick kế tiếp; test reset/ghi settings không làm rò timer; test validation enum/range cho route/family policy |
| `packages/context/context-wasted` | Chuyển `maxIds`, `cold_after_seconds`, `drop_pair` live; quyết định `enabled` theo P0.1 (live nếu service/tool đọc động, nếu không để row activation); thêm policy phù hợp | Test thay đổi cold threshold/maxIds/drop_pair có hiệu lực; test `enabled` đúng hành vi đã chốt; test validation range |
| `packages/context/context-optimizer` | Chuyển các field live theo P0.1 (`enabled`, `optimize`, `trim.*`, `pruning.*`, `freeze_system_prompt`, `freeze_max_hold_minutes`, `cache_ttl_seconds`) sang volatile; kiểm tra pre-step/freeze/status đọc giá trị live; thêm policy `auto: false` | Test thay đổi optimize/trim/pruning/freeze/TTL áp dụng ở cold decision kế tiếp; test default/range; test field không live không xuất hiện trong form |
| `packages/advisor/tool-advisor`, `packages/context/tool-context-wasted` | Chỉ kiểm tra/ghi nhận `toolName` read-only; không chuyển live nếu ảnh hưởng registration | Xác nhận không có form write cho `toolName`; test schema vẫn validate như cũ |

Công việc chung Phase 1:

- Cập nhật JSDoc `Config` nêu rõ field nào live, field nào restart-required; giữ thông báo lỗi nêu tên field.
- Chạy generator config catalog khi `Config` interface đổi và kiểm tra tài liệu Host package nếu hành vi đổi.
- Bổ sung test vào từng package Host; không thêm runtime fallback che lỗi schema.

Tiêu chí xong Phase 1:

- `settings.describe` trả schema/form các namespace khi row active.
- Test live update của từng package chứng minh đổi giá trị có hiệu lực đúng.
- Validation, ràng buộc cặp và thông báo lỗi vẫn ở Host; không có field restart-required bị ghi như live.

Ước lượng: 4–6 ngày.

## 6. Phase 2 — Scaffold package `ui-settings-coworker`

Mục tiêu: tạo package client đúng convention, đăng ký vào web app bundle và có khung trang/navigation sẵn sàng cho Phase 3.

Tạo các file:

- `packages/client/ui-settings-coworker/package.json`: tên, exports `.`/`./client`/`./src/*`/`./package.json`/`./locale/*.json`, `dsh.client` (`platform: 'web'` và inject mirror `ui-settings-subagent`), `files` đúng quy định client package.
- `tsconfig.json` extends `tsconfig.base.client.json`, có references cần thiết; `tsdown.config.ts` dùng `clientBundle`; `src/index.ts` Host no-op `apply`; `src/client/index.ts` browser entry.
- `src/client/locales.ts` và `locale/{en,zh,ja,es,fr,de,ru,pt}.json`; metadata package tiếng Anh/Trung và 8 ngôn ngữ.
- `src/client/CoworkerPage.tsx`, các component tab placeholder/trạng thái chưa bật; `css-modules.d.ts` nếu dùng CSS Modules; CSS dùng token `--dsw-*`.
- `README.md`, `README.zh.md`, `README.i18n.yaml`; giới hạn đã biết rõ ràng.

Đăng ký package:

- Thêm reference vào `tsconfig.client.json`.
- Chạy `pnpm run gen-tsconfig-paths` để cập nhật `tsconfig.base.json`.
- Không thêm row/dependency `ui-settings-coworker` vào `packages/bundle/web-app`; row và dependency thuộc bundle coworker.
- Thêm dòng package vào `packages/client/README.md`.
- Thêm entry allowlist `packages/client/ui-settings-coworker` vào `scripts/verify-package-readme-model-experience.ts` với `kind: none` nếu là browser-side settings surface.
- Tạo `packages/bundle/coworker-bundle/package.json`, `cordis.patch.yml`, README/i18n và các file Host no-op theo mẫu bundle hiện có; khai báo toàn bộ dependency thực thi và UI settings.
- Chuyển các row coworker khỏi `packages/bundle/base/cordis.patch.yml` và dependency tương ứng khỏi `packages/bundle/base/package.json`; cập nhật base bundle test/config catalog/tài liệu.
- Kiểm tra `verify-client-packages`, `verify-package-dependencies`, `verify-package-meta`, `verify-cordis-config`, `check:i18n`.

Nội dung `src/client/index.ts`:

- Đăng ký dictionary locale trong `ctx.effect`.
- Tạo controller cho các namespace (placeholder ở phase này); bind bằng `ctx.configForms.get(...)`.
- Dùng `ctx.configForms.whileServed([...], () => ctx.slots.inject('settings.section', ...))` để đăng ký `{ name: 'settings.section', id: 'coworker', order, label: () => t(...), locale, inject }`.
- Đảm bảo disposer của locale, controller, slot đều được thu hồi khi plugin unload/namespace biến mất.

Bundle `packages/bundle/coworker-bundle/src/index.ts` (nếu cần Host entry rỗng theo mẫu bundle) và `cordis.patch.yml` chèn toàn bộ row coworker cùng row `ui-settings-coworker`; package.json khai báo `dsh.bundle.patch`, `files` gồm `cordis.patch.yml`, `lib`, `locale` nếu có metadata; bundle không tự đăng ký vào `DEFAULT_PROFILE_BUNDLES`. Kiểm tra `dsh plugin --profile <test> add <bundle tarball/path>` installs dependency + layer và row hiển thị trong `--dump-config`; test gỡ bundle xóa layer và row.

Test bundle: `tests/bundle-package.spec.ts` hoặc test tương ứng kiểm manifest, dependency closure, patch không trùng row với base/web-app, cài local/tarball vào profile tạm và boot composition thật với `web` profile để thấy `ui-settings-coworker` được nạp.

Test:

- `tests/apply.client.spec.ts`: khi có ít nhất một namespace được serve thì section được đăng ký; khi không có namespace nào thì không đăng ký; khi namespace biến mất/thay đổi thì dispose đúng; đổi locale cập nhật label.
- Test scaffold component render trạng thái loading/unavailable/sẵn sàng cơ bản.

Tiêu chí xong Phase 2:

- Package build và load được; trang Settings có mục Coworker; không rò listener/subscription khi unmount.
- Gate package meta, client package, dependency, locale và export JSDoc đạt.

Ước lượng: 2–3 ngày.

## 7. Phase 3 — Triển khai các tab và editor chuyên biệt

Mục tiêu: hoàn thiện form và hành vi người dùng cho 4 tab, theo thứ tự giảm dần độ phức tạp.

### Task chung cho mỗi tab

- Tạo controller riêng trong `src/client/*-controller.ts` (hoặc tên theo miền) với snapshot `{ status, writable, revision, value, base, user, draft, errors, busy }`.
- Component chỉ nhận snapshot/action đã inject, không nhận `ctx`; dùng `SettingsForm`/`SettingsValueField`/`ConfigField` hoặc primitive chung.
- Hành vi Save/reset/discard/conflict; hiển thị trạng thái `writable=false`, namespace unavailable, lỗi validation, lỗi write; giữ draft khi lỗi.
- Test controller + component; i18n dictionary đầy đủ; CSS responsive/theo token.

### Task theo tab

| Task | Tab | Nội dung | Test/acceptance |
|---|---|---|---|
| P3.1 | Context | `context-wasted`: `maxIds`, `cold_after_seconds`, `drop_pair`, trạng thái `enabled`; `context-optimizer`: `optimize`, `trim.enabled/max_turns`, `pruning.*`, `freeze_*`, `cache_ttl_seconds`, `enabled`; fieldset lồng cho `trim`/`pruning` | Edit/save/reset từng namespace; validation min/max, ratio; conflict revision; hiển thị trạng thái readonly/restart nếu có |
| P3.2 | Cache keep-warm | Các field policy cơ bản dạng form; `route_families`/`family_policies` bằng JSON schema-validated editor hoặc bảng key-value theo P0.5; `command_enabled` read-only nếu restart-required; hiển thị ghi chú `ttl1h` chỉ có hiệu lực route hỗ trợ | Validation enum/range của map/policy; JSON lỗi hiển thị cạnh editor và không gửi write; round-trip dữ liệu hợp lệ |
| P3.3 | Workflow | Các field cơ bản; nested `distill` fieldset; `workflowsRoot`/tool field hiển thị read-only hoặc ẩn theo P0.1; section “Read-only / applies after restart” nếu có | Validation range/fieldset; thay đổi giá trị gửi đúng path; reset fieldset/field |
| P3.4 | Advisor | Nhóm Models (`preset` + `models` editor), Policy & Gates, Evidence & Consult (Advanced), `executor_profiles` editor theo P0.5; hiển thị lỗi ràng buộc cặp từ Host | Test từng nhóm field lớn; test validation `preset`/`models`, pair constraints, conflict, draft retention; test chuyển tab khi dirty |

Tiêu chí xong Phase 3:

- Cả 4 tab cấu hình được các field đã chốt live, hiển thị đúng read-only/restart-required, có Save/reset/discard/conflict và error handling.
- Không có chuỗi hardcoded; đủ 8 locale; component test và controller test đạt.
- Các editor phức tạp validate phía client sơ bộ và chấp nhận/reject đúng theo schema Host.

Ước lượng: 6–9 ngày.

## 8. Phase 4 — Hoàn thiện activation và trạng thái bundle/row

Mục tiêu: hoàn thiện ranh giới giữa bật/tắt bundle/row và cấu hình tham số theo quyết định Phase 0.

Công việc:

- Hiển thị trạng thái chưa active cho từng tab/namespace khi bundle hoặc row tương ứng chưa bật; giải thích bật/tắt bundle/row trong Plugin Manager (không render control giả).
- Nếu Phase 0 xác nhận cần switch tiện lợi trên trang Coworker: dùng remote/Host service đã xác minh (`setBundleEnabled`/`setPluginEnabled` hoặc capability mỏng), thêm busy/error/restart-required state, không gọi trực tiếp YAML; test bật/tắt bundle/row và reload.
- Mặc định v1 không thêm switch riêng trên trang Coworker; bundle và row do Plugin Manager quản lý, trang chỉ phản ánh trạng thái.
- Test khi bundle hoặc row bị tắt giữa lúc trang đang mở: tab/namespace biến mất an toàn, controller dispose, không lỗi console; gỡ bundle làm biến mất toàn bộ trang Coworker.
- Cập nhật copy locale cho trạng thái mới; cập nhật README/known limitations nếu còn giới hạn activation.

Tiêu chí xong Phase 4:

- Hành vi active/disabled của bundle/row đúng thiết kế, không có đường client ghi patch trực tiếp, có test cho cả trường hợp đang mở trang và gỡ bundle.

Ước lượng: 1–2 ngày.

## 9. Phase 5 — Tích hợp, tài liệu và kiểm thử cuối

Công việc:

- Chạy generator tài liệu/config catalog bị ảnh hưởng bởi thay đổi `Config` Host; kiểm tra lại `docs/subsystems/settings.md` và README các package Host nếu hành vi field thay đổi.
- Hoàn thiện README package Coworker và bản Trung, `.i18n.yaml`, locale metadata 8 ngôn ngữ; cập nhật `packages/client/README.md` và `docs/coworker-bundle/README.md` nếu cần liên kết.
- Cập nhật `docs/coworker-bundle/13-ke-hoach-trien-khai-v1.md` hoặc ghi chú tiến độ UI nếu quy ước tài liệu yêu cầu.
- Kiểm tra manual Web/Desktop: mở Settings → Coworker, chuyển tab bằng chuột/bàn phím, sửa/lưu/reset, xem trạng thái chưa bật, kiểm tra responsive và locale (ít nhất tiếng Anh/Trung; kiểm tra metadata các ngôn ngữ còn lại bằng gate).
- Chạy bộ kiểm tra tối thiểu theo `dsh-pre-push-checks`; ghi lại lệnh đã chạy và kết quả.

Ma trận kiểm tra tối thiểu:

| Loại | Trường hợp | Lệnh/gate |
|---|---|---|
| Host unit | Default, range, enum, pair constraints, live update từng package | Vitest package liên quan; `typecheck`; `lint` |
| Client controller/component | Loading/ready/unavailable, dirty/discard, save/reset/conflict, validation, tab navigation, responsive cơ bản | `pnpm run test:gui`; Vitest package |
| Client registration/disposal | `whileServed`, slot register/unregister, locale change, HMR/tắt row | Vitest package client + test composition |
| Composition thật | Base bundle row active/tắt, settings describe/write/reload qua Loader/app | Test composition theo `packages/AGENTS.md`; kiểm tra manual Web/Desktop |
| UI/i18n/docs | Copy dictionary, 8 locale, README pair, config catalog | `verify-client-ui-i18n`, `check:i18n`, `doc-sync`, `verify-translation-pairing` cho tài liệu cặp, `verify-export-jsdoc` |
| Build/package | Client bundle và web app build | `build:artifacts` rồi `build:check`; `verify-client-packages`, `verify-package-dependencies`, `verify-package-meta` |
| Purity/quality | Không `as unknown` mới, không nested ternary mới, không hardcoded copy | `verify-no-unknown-casts`, `verify-no-nested-ternary`, `verify-empty-catch`, `duplication`, `hygiene` |

Tiêu chí xong Phase 5:

- Toàn bộ acceptance criteria trong `16-thiet-ke-ui-settings-coworker.md` được chứng minh bằng test hoặc kiểm tra manual ghi lại.
- Tài liệu, locale, generated catalog và README đồng bộ; không còn công việc dở dang ngoài các giới hạn đã ghi rõ.

Ước lượng: 2–4 ngày.

## 10. Tổng hợp công việc, phụ thuộc và thứ tự

| Phase | Phụ thuộc | Ước lượng | Có thể chạy song song |
|---|---|---|---|
| P0 — Chốt quyết định/spike | Không | 1–2 ngày | Không |
| P1 — Host settings exposure | P0.1, P0.2 | 4–6 ngày | Có thể chia theo package Host nếu đã thống nhất bảng field |
| P2 — Scaffold client + bundle package + chuyển row khỏi base | P0.4, P0.6; không chờ xong toàn bộ P1 nếu dùng fake form trong test, nhưng cần API `ConfigForm` đã rõ | 3–4 ngày | Có thể làm song song sau P0; bundle package cần P0.6 |
| P3 — Các tab | P1, P2, P0.5 | 6–9 ngày | Các tab độc lập tương đối; có thể làm song song nếu cùng convention controller |
| P4 — Activation | P0.3, P2, P3 | 1–2 ngày | Sau P2/P3 |
| P5 — Tích hợp/kiểm thử/tài liệu | P1–P4 | 2–4 ngày | Kiểm thử có thể chạy liên tục từng phase |

Tổng ước lượng thô: 17–28 ngày phát triển một người, chưa kể thời gian review và tuỳ số field phải chuyển `.volatile()`. Đề xuất chia PR theo chuỗi độc lập: (1) Host settings exposure + test, (2) bundle package + chuyển row khỏi base + package client scaffold + 2 tab đơn giản, (3) hai tab còn lại + editor phức tạp, (4) activation + tài liệu/kiểm thử cuối; mỗi PR giữ test/tài liệu của phần mình.

## 11. Quyết định mở cần chốt trước khi viết code

1. **Bundle default config/row activation:** khi cài `@deepseek-ai/dsh-coworker-bundle`, các row service active với `Config.enabled` mặc định nào; tool `workflow_run`/`workflow_distill`/`mark_context_wasted` có xuất hiện ngay không; người dùng bật/tắt từng row qua Plugin Manager hay cần switch trong trang Coworker? Nếu tool đăng ký lúc `apply`, bật service live có cần restart hay không?
2. **Bảng field live chính thức:** xác nhận từng field trong P0.1, đặc biệt `workflowsRoot`, `enabled` của graph-workflow/cache-keepwarm/context-wasted/context-optimizer, `command_enabled`, `preset`/`models` của advisor. Field nào không chắc sẽ là read-only/restart-required.
3. **Save model:** một Save theo từng namespace (khuyến nghị) hay một Save chung cho toàn trang với nhiều lệnh mutate tuần tự?
4. **Editor cho map phức tạp:** JSON schema-validated editor cho `models`/`executor_profiles`/`route_families`/`family_policies` (khuyến nghị trước) hay dựng bảng structured ngay từ đầu?
5. **Hiển thị tool name/restart-required:** hiển thị read-only có chú thích hay ẩn khỏi form? Khuyến nghị hiển thị read-only trong nhóm “Applies after restart” để người dùng biết giá trị hiện tại nhưng không gửi write.
6. **Phạm vi phát hành bundle:** bundle chỉ publish npm/cài tay, hay đưa vào danh mục Official on-demand của `dsh-official-bundles`; có cần icon/metadata hiển thị trên Plugin Manager và locale 8 ngôn ngữ cho bundle không?

## 12. Định nghĩa hoàn thành

- Package `@deepseek-ai/dsh-client-ui-settings-coworker` tồn tại, build và load được trong Web/Desktop khi bundle `@deepseek-ai/dsh-coworker-bundle` được cài.
- Bundle `@deepseek-ai/dsh-coworker-bundle` tồn tại, có `dsh.bundle.patch` chứa toàn bộ row coworker + row `ui-settings-coworker`, dependency đầy đủ, cài/gỡ được bằng `dsh plugin` hoặc Plugin Manager; base/web-app không còn chứa các row/dependency coworker.
- Trang Settings → Coworker có 4 tab hoạt động, bind đúng các namespace và hiển thị trạng thái active/chưa active/read-only/restart-required rõ ràng.
- Field live của các Host package đọc `.get()` đúng chỗ, thay đổi settings có hiệu lực đúng; validation và ràng buộc cặp vẫn do Host sở hữu và được kiểm tra bằng test.
- Client không ghi trực tiếp YAML, không hardcode copy, không vi phạm client package purity, đủ 8 locale và giải phóng sạch slot/controller khi unload hoặc tắt row.
- Test unit/controller/component/disposal/composition thật và các gate tối thiểu đã chạy xanh; tài liệu, README, generated catalog và bản dịch cặp được cập nhật trong cùng thay đổi.

## 13. Trạng thái triển khai và quyết định Phase 0

Đã chốt trong Phase 0 và triển khai trong đợt này:

- **Activation/bundle:** row dịch vụ và `ui-settings-coworker` active khi cài bundle với mặc định an toàn (`enabled: false`, `preset: ''`); row `ui-settings-coworker` nằm trong bundle, base/web-app không còn row/dependency coworker. Bundle không nằm trong default profile, optional bundle hay on-demand catalog; cài bằng `dsh plugin` hoặc Plugin Manager.
- **Field live/restart-required:** xem bảng quyết định tại `16-thiet-ke-ui-settings-coworker.md` §9. Các field restart-required được ẩn khỏi form và nêu trong ghi chú của tab.
- **Save/editor:** Save theo từng namespace; Workflow và Context mỗi tab có hai vùng Save riêng. Map phức tạp dùng JSON schema-validated editor; nested object dùng nhóm field; boolean dùng `Switch`; enum dùng select; nullable number cho phép rỗng/`null`.
- **Phase đã thực hiện:** P0 (chốt quyết định), P1 (volatile + `.get()` + `internal/config` validation + `settings.configure({ auto: false })` cho advisor, graph-workflow, tool-graph-workflow, cache-keepwarm, context-wasted, context-optimizer; test live update từng package), P2 (package `ui-settings-coworker`, bundle package, chuyển row khỏi base, đăng ký tsconfig/README/model-experience), P3 (bốn tab và controller/editor), P4 (trạng thái chưa active, không có switch giả, xử lý conflict/reload), P5 (locale 8 ngôn ngữ, README cặp, locale metadata, config catalog, client catalog, test apply/controller/component/bundle, disposal/HMR).
