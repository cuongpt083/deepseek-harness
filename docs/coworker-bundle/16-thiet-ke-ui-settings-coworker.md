# 16. Thiết kế `ui-settings-coworker`: trang cấu hình tham số cho coworker-bundle

## 1. Mục tiêu và phạm vi

Tạo một package client chuyên biệt `@deepseek-ai/dsh-client-ui-settings-coworker` để cung cấp một trang **Coworker** trong khu vực Settings, gồm nhiều tab cấu hình cho các năng lực mới của `coworker-bundle`: advisor, graph workflow, cache keep-warm, context wasted và context optimizer. Đồng thời tạo bundle package `@deepseek-ai/dsh-coworker-bundle` chứa toàn bộ các package coworker và UI settings này để cài riêng vào một profile `dsh` như một Plugin/bundle độc lập.

Trang Coworker phải cho phép người dùng xem và chỉnh các tham số runtime hiện có của từng năng lực qua giao diện Web/Desktop, thay vì chỉ sửa `cordis.patch.yml` hoặc profile patch bằng tay. Người dùng nhìn thấy giá trị hiện tại, giá trị kế thừa, trạng thái writable, lỗi validation, trạng thái field cần restart và trạng thái năng lực chưa bật.

Phạm vi:

- Package client mới trong `packages/client/ui-settings-coworker/`.
- Một `settings.section` id `coworker` với các tab Advisor, Workflow, Cache keep-warm và Context.
- Bundle package `@deepseek-ai/dsh-coworker-bundle` khai báo `dsh.bundle.patch`, phụ thuộc toàn bộ package thực thi và UI settings, chứa các row của nhóm coworker.
- Các thay đổi Host cần thiết để expose field live qua `dsh-settings` và giữ quyền sở hữu schema/validation tại Host package.
- Tài liệu, locale, test đơn vị, test component, test composition thật và kiểm tra disposal/HMR.
- Tách rõ bật/tắt row khỏi cấu hình tham số; không để client ghi trực tiếp file patch.

Ngoài phạm vi:

- Không tạo một backend cấu hình mới hoặc một transport mới; dùng `ctx.configForms`, `ctx.settings` và `remote.settings` hiện có.
- Không chuyển business logic, default hay validation khỏi các package Host sở hữu `Config`.
- Không thêm sidebar panel mới; dùng `settings.section` của Settings shell.
- Không giữ các row coworker trong `packages/bundle/base/cordis.patch.yml` hoặc thêm row `ui-settings-coworker` vào `packages/bundle/web-app/cordis.patch.yml`; bundle riêng là chủ sở hữu duy nhất của các row này.
- Không cấu hình `toolName`/`distillToolName`/`command_enabled` như field live nếu chúng ảnh hưởng đăng ký tool hoặc command lúc plugin khởi động.
- Không thêm auto-form chung thay cho page chuyên biệt; cơ chế `settings.autoGenerate` hiện chưa có client sử dụng và không phù hợp với các cấu hình lồng nhau phức tạp.

## 2. Hiện trạng và khoảng trống

Các package mới `advisor`, `tool-advisor`, `advisor-driver`, `graph-workflow`, `tool-graph-workflow`, `cache-keepwarm`, `context-wasted`, `tool-context-wasted`, `context-optimizer` đều là Host/Cordis plugin, khai báo `Config` bằng schemastery, nằm trong `packages/bundle/base/cordis.patch.yml` với `disabled: true`, không có `dsh.client`, không có browser entry và không đăng ký slot cấu hình nào.

`dsh-settings` chỉ chiếu các field được khai báo `.volatile()` của entry đang active trong profile. Namespace của form là profile entry id, không phải tên package. Các `Config` hiện tại của nhóm coworker chưa có `.volatile()` nên `settings.describe` không cung cấp form editable cho chúng.

`ui-plugin-manager` chỉ hiển thị trang cấu hình khi plugin tự đăng ký slot như `settings.section`, `plugins.item`, `plugins.bundle.config` hoặc `plugins.row.config`; nó không tự sinh form từ `Config` Host. Màn hình cấu hình của các settings package hiện có (`ui-settings-agent-loop`, `ui-settings-shell`, `ui-settings-subagent`, `ui-settings-web-search`) đều đi theo mô hình package client riêng, bind namespace bằng `ctx.configForms.whileServed([...])` và render bằng `SettingsForm`/`SettingsValueField` hoặc field chuyên biệt.

`packages/bundle/base` nằm trong `HIDDEN_BUNDLES`, nên các row của base bundle không có card/detail trong Plugins page. Vì vậy vị trí màn hình Coworker phù hợp là `settings.section` trong Settings, không phải `plugins.row.config` hay `plugins.bundle.config`.

`docs/coworker-bundle/12-pham-vi-va-lo-trinh-v1.md` ghi quyết định D12 đưa WebUI ra khỏi phạm vi v1/v1.1. Bản thiết kế này là hạng mục UI follow-up, không thay đổi các quyết định hành vi và acceptance criteria hiện có của v1/v1.1.

Hiện chưa có bundle riêng cho coworker: các package mới đang được `packages/bundle/base/package.json` kéo vào và các row đang nằm trực tiếp trong `packages/bundle/base/cordis.patch.yml` với `disabled: true`. Muốn cài riêng theo hướng bundle package, các row và dependency này phải được chuyển sang `@deepseek-ai/dsh-coworker-bundle`; nếu giữ đồng thời hai nơi sẽ sinh row trùng id hoặc mount trùng plugin.

## 3. Quyết định kiến trúc

### 3.1 Package và tên gọi

Tạo hai package độc lập:

```text
packages/client/ui-settings-coworker/
  @deepseek-ai/dsh-client-ui-settings-coworker

packages/bundle/coworker-bundle/
  @deepseek-ai/dsh-coworker-bundle
```

Một package chung cho cả nhóm vì các năng lực cùng nằm trong bundle coworker, cùng trải nghiệm người dùng “Coworker” và có thể dùng chung khung tab, locale, controller cơ sở, test harness và CSS. Khi một năng lực có vòng đời phát hành riêng, nav riêng hoặc màn hình ngoài Settings, lúc đó mới tách thành package client riêng.

Package client theo đúng checklist `packages/client/AGENTS.md`: `package.json` có `dsh.client` (`platform: 'web'`), export `./client`, `tsdown.config.ts` dùng `clientBundle`, `src/index.ts` chỉ là Host no-op apply, `src/client/index.ts` là browser entry.

Bundle package khai báo `dsh.bundle.patch: './cordis.patch.yml'` và export `./cordis.patch.yml`, theo format của một installable bundle (`packages/bundle/base` hoặc `packages/experimental/badge-skill-bundle` làm mẫu). Bundle phụ thuộc trực tiếp vào mọi package nó chèn row (advisor, tool-advisor, advisor-driver, graph-workflow, tool-graph-workflow, cache-keepwarm, context-wasted, tool-context-wasted, context-optimizer, ui-settings-coworker) để runtime resolution của profile bind được các row theo quy tắc `bundlePlugins` của `dsh-app-boot`. Bundle không nằm trong `DEFAULT_PROFILE_BUNDLES`; người dùng cài riêng bằng `dsh plugin --profile <name> add @deepseek-ai/dsh-coworker-bundle` hoặc Plugin Manager.

### 3.2 Vị trí và slot

Đăng ký `settings.section` với:

- `id`: `coworker`
- `order`: đặt sau các section hiện có phù hợp, không đè lên `account`, `general`, `models`, `agent-presets`, `remote-connection`
- `label`: lấy từ dictionary locale
- `locale`: namespace dictionary của package
- nội dung: component `CoworkerPage`

Không đăng ký `plugins.row.config` hoặc `plugins.bundle.config` cho nhóm này; `settings.section` trong Settings là vị trí hiển thị chính. Bundle `@deepseek-ai/dsh-coworker-bundle` là bundle hiển thị trong Plugin Manager; row `ui-settings-coworker` nằm trong patch của bundle đó, không nằm trong `web-app`. Nếu sau này muốn trang cấu hình riêng trên trang bundle, có thể bổ sung `plugins.bundle.config` như một thay đổi riêng.

### 3.3 Namespace và form service

Các tab bind các namespace sau qua `ctx.configForms.get(entryId)`:

| Tab | Namespace | Field nguồn chính |
|---|---|---|
| Advisor | `advisor` | `preset`, `models`, chính sách nhịp, ledger, gate, evidence, consult budgets, `executor_profiles` |
| Workflow | `graph-workflow` | `maxTurns`, `maxRejections`, `strict`, `defaultMaxEvents`, `defaultMaxAttempts`, `defaultStepTimeoutSeconds`, `skillBundleSubdir`, `distill.*` |
| Cache keep-warm | `cache-keepwarm` | `strategy`, `window_minutes`, `max_pings`, `lead_seconds`, `tick_seconds`, `ttl_override_seconds`, `route_families`, `family_policies`, `failure_*` |
| Context | `context-wasted`, `context-optimizer` | `maxIds`, `cold_after_seconds`, `drop_pair`, `optimize`, `trim.*`, `pruning.*`, `freeze_system_prompt`, `freeze_max_hold_minutes`, `cache_ttl_seconds` |

Quy tắc hiển thị namespace:

- `ctx.configForms.whileServed([...])` theo dõi toàn bộ namespace của nhóm.
- Trang Coworker được mount khi có ít nhất một namespace đang được Host serve.
- Tab của namespace chưa được serve hiển thị trạng thái “chưa bật” hoặc bị ẩn theo quyết định UX ở Phase 0; không gọi `mutate` cho namespace không khả dụng.
- Mỗi tab đọc snapshot `status`, `writable`, `revision`, `value`, `base`, `user` từ `ConfigForm`; lỗi validation/write hiển thị tại field hoặc vùng lỗi của tab.

### 3.4 Quyền sở hữu

Host package sở hữu:

- `Config` type và `ConfigSchema`;
- default, min/max, enum, ràng buộc cặp và thông báo lỗi nêu tên field;
- hành vi đọc giá trị live (`Volatile<T>.get()`) và thời điểm áp dụng thay đổi;
- quyết định field nào an toàn để live-edit, field nào chỉ áp dụng khi restart.

Client package chỉ sở hữu:

- bố cục tab, form, editor chuyên biệt, trạng thái dirty/draft/validation hiển thị;
- controller chuyển snapshot `ConfigForm` thành dữ liệu hiển thị, gọi `mutate`/`unset` với revision;
- dictionary 8 ngôn ngữ, metadata hiển thị, test UI và test disposal.

Client không import runtime value từ Host package; tên namespace là hằng chuỗi cục bộ theo tiền lệ `ui-settings-subagent`.

### 3.5 Activation và cấu hình tham số

Bật/tắt row là quyết định của profile patch/Plugin Manager, không phải field `Config` của settings form. Màn hình Coworker không được tự ghi YAML hoặc giả lập trạng thái active bằng local state.

Quyết định mặc định cho v1 của màn hình:

- Bundle `@deepseek-ai/dsh-coworker-bundle` là đơn vị bật/tắt chính trong Plugin Manager; khi bundle được chọn, các row của bundle chạy, gồm cả row `ui-settings-coworker`. Người dùng có thể tắt/bật từng row trên trang bundle của Plugin Manager nếu cần.
- Mỗi tab hiển thị trạng thái active/không active theo namespace tương ứng; nếu row hoặc bundle chưa active, tab hiển thị hướng dẫn và không render form write.
- Không cần switch bật/tắt row riêng trên trang Coworker trong v1; nếu sau này yêu cầu đó xuất hiện, dùng remote/Host service đã được xác minh và không sửa patch trực tiếp từ browser. Command bật/tắt phải có trạng thái busy/lỗi/restart-required.

### 3.6 Bundle package và phạm vi cài đặt

Bundle `@deepseek-ai/dsh-coworker-bundle` sở hữu một patch layer duy nhất chứa toàn bộ row coworker, kể cả row `ui-settings-coworker`. Việc cài bundle vào profile `web` hoặc `desktop` đưa cả Host plugin lẫn browser UI lên cùng lúc; cài vào profile không có Web client (`headless`, `sdk-app`, `acp-app`) chỉ nạp phần Host và không render trang Settings.

Vì `@deepseek-ai/dsh-base` là bundle đầu tiên trong mọi base-backed profile, chuyển hẳn các row và dependency coworker ra khỏi base là cách duy nhất tránh hai nguồn sở hữu row. Sau khi chuyển:

- `packages/bundle/base/cordis.patch.yml` không còn các row `advisor`, `tool-advisor`, `advisor-driver`, `graph-workflow`, `tool-graph-workflow`, `cache-keepwarm`, `context-wasted`, `tool-context-wasted`, `context-optimizer`.
- `packages/bundle/base/package.json` không còn dependency vào các package coworker.
- `packages/bundle/coworker-bundle/cordis.patch.yml` chứa các row tương ứng cùng row `ui-settings-coworker`; `packages/bundle/coworker-bundle/package.json` khai báo dependency vào toàn bộ các package đó.
- `packages/bundle/web-app/cordis.patch.yml` và `packages/bundle/web-app/package.json` không thêm row/dependency `ui-settings-coworker`; Web app chỉ cung cấp shell/slot Settings, còn bundle mới cung cấp tính năng Coworker.

Bundle có thể cấu hình row mặc định để sau khi cài là dùng được ngay (ví dụ các service row active với `Config.enabled` theo mặc định của sản phẩm), hoặc giữ một số tính năng tắt cho đến khi người dùng bật trong trang Coworker. Quyết định này thuộc Phase 0; nếu `tool-graph-workflow`/`tool-context-wasted` đăng ký tool dựa trên `service.enabled` lúc `apply`, cần chốt rằng bật service live có làm tool xuất hiện hay cần restart, và không để UI giả định tool tự đổi khi chưa có cơ chế.

## 4. Xử lý Host: expose field và giữ validation

### 4.1 Cơ chế `.volatile()`

Các field cần live-edit được khai báo bằng `.volatile()` trong `ConfigSchema` của từng Host package. `Config` interface tương ứng dùng `Volatile<T>`; business code đọc `.get()` tại điểm sử dụng thay vì chụp giá trị một lần trong constructor. Field không dùng live thì giữ schema thường và không xuất hiện trong form editable.

Với các Host plugin có page riêng, thêm policy tắt auto-page trong `ctx.inject(['settings'], ...)`:

```ts
ctx.inject(['settings'], (child) => {
  child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
})
```

Việc này không thay đổi khả năng đọc/ghi của settings service; nó chỉ báo cho client rằng page chuyên biệt đã sở hữu hiển thị cho entry đó.

### 4.2 Phân loại field

Phase 0 lập bảng đầy đủ cho từng field; trước khi code phải chốt các nhóm sau:

| Nhóm | Tiêu chí | Hiển thị |
|---|---|---|
| Live editable | Service đọc giá trị tại thời điểm dùng; đổi giá trị có hiệu lực không cần remount plugin, không làm lệch registration đã xảy ra | Form field bình thường, ghi qua `settings.mutate` |
| Validation-only/read-only | Field có schema và giá trị nhưng thay đổi sẽ cần restart hoặc ảnh hưởng đăng ký không thể hoàn tác live | Hiển thị read-only kèm nhãn “restart required” hoặc ẩn khỏi form |
| Row activation | Quyết định plugin có được mount hay không | Chỉ qua Plugin Manager/profile patch hoặc Host capability ở mục 3.5 |
| Derived/diagnostic | Giá trị đọc từ projection/state, không phải cấu hình người dùng | Không đưa vào form |

Ứng viên live ban đầu:

- `advisor`: các ngưỡng chính sách, `review_policy`, `ledger`, `max_uses`, `max_per_turn`, `first_consult_gap`, `reconsult_gap`, `checkpoint_files`, `commit_gate`, các cờ gate/nudge/detection, `max_tokens`, `timeout_seconds`, `discussion_gate`, `discussion_min_chars`, nhóm `evidence_*`/`consult_*`, `models`, `preset`, `executor_profiles` sau khi service đọc lại policy theo lần gọi; cần kiểm tra riêng field ảnh hưởng cách dựng prompt hoặc scope đã ghi.
- `graph-workflow`: `maxTurns`, `maxRejections`, `strict`, `defaultMaxEvents`, `defaultMaxAttempts`, `defaultStepTimeoutSeconds`, `skillBundleSubdir`, nhóm `distill.*` trừ field đăng ký command; `workflowsRoot` chỉ live nếu registry/loader đọc lại mỗi lần resolve, nếu không là restart-required.
- `tool-graph-workflow`: `maxResultChars` là ứng viên live; `toolName`, `distillToolName` là read-only/restart-required.
- `cache-keepwarm`: `enabled`, `strategy`, `window_minutes`, `max_pings`, `lead_seconds`, `tick_seconds`, `ttl_override_seconds`, `route_families`, `family_policies`, `failure_threshold`, `failure_window_seconds` là ứng viên live; `command_enabled` là restart-required.
- `context-wasted`: `maxIds`, `cold_after_seconds`, `drop_pair` là ứng viên live; `enabled` chỉ live nếu cả service và tool registration đọc lại trạng thái động, nếu không dùng row activation.
- `context-optimizer`: `optimize`, `enabled`, `trim.*`, `pruning.*`, `freeze_system_prompt`, `freeze_max_hold_minutes`, `cache_ttl_seconds` là ứng viên live sau khi xác nhận các hook đọc cấu hình theo quyết định mới.
- `tool-advisor` và `tool-context-wasted`: `toolName` là read-only/restart-required; không cần editor phức tạp.

### 4.3 Giữ validation tại Host

Không chuyển validation sang client và không nới lỏng schema để tiện cho form. Host schema vẫn là nguồn kiểm tra cuối cùng cho min/max, enum, default, kiểu dữ liệu và ràng buộc cặp như `review_policy=evidence` với `ledger=false`, `done_gate_done_when=true` với `output_template=false`, `preset` tồn tại trong `models`, `executor_profiles` chỉ nhận khóa cho phép, và ràng buộc `distill.toolResultHeadChars + toolResultTailChars <= toolResultMaxChars`. Client dùng schema được serialize để validate sơ bộ và hiển thị lỗi field; write bị Host từ chối phải hiển thị lỗi nguyên văn đã làm sạch nhưng không làm mất draft.

## 5. Thiết kế giao diện

### 5.1 Cấu trúc trang

`CoworkerPage` có tiêu đề trang, mô tả ngắn, thanh tab và vùng nội dung tab hiện tại. Mỗi tab là một component độc lập, có controller riêng, nhận snapshot và action từ controller đó. Tab không nhận `ctx` trực tiếp; dữ liệu reactive đi qua hook/store của controller theo quy tắc `packages/client/AGENTS.md`.

| Tab | Nhóm hiển thị chính | Editor đặc biệt |
|---|---|---|
| Advisor | Bật/tắt theo preset; Models; Policy & Gates; Evidence & Consult; Advanced | `models` dùng editor danh sách provider/model/reasoningEffort; `executor_profiles` dùng JSON schema-validated hoặc bảng key-value; nhóm evidence/consult đặt trong section Advanced có thể thu gọn |
| Workflow | Giới hạn vòng chạy; Bundle & Registry; Distill; Read-only fields | `distill` là fieldset lồng có nhãn; `workflowsRoot`/command/tool name hiển thị read-only nếu restart-required |
| Cache keep-warm | Runner; Policy mặc định; Family policies; Failure handling; Read-only command | `route_families` và `family_policies` dùng bảng key-value hoặc JSON editor có schema validation |
| Context | Wasted context; Optimizer; Trim; Pruning; Freeze & TTL | `trim` và `pruning` là fieldset lồng; `cache_ttl_seconds` hỗ trợ trạng thái null/override |

Mỗi tab có một Save theo namespace (khuyến nghị) để giữ revision atomic giữa các entry; nếu một tab bind hai namespace như Context, mỗi namespace có vùng Save riêng hoặc thao tác lưu tuần tự có xử lý lỗi từng phần rõ ràng. Không trộn draft của hai namespace vào một revision.

### 5.2 Hành vi field và lỗi

- Field hiển thị giá trị đã resolve, có nhãn nguồn kế thừa nếu khác default, và trạng thái `writable`.
- `dirty` được tính theo draft so với snapshot đã accepted; khi rời tab hoặc đóng Settings phải xác nhận bỏ thay đổi nếu còn dirty.
- Save gửi toàn bộ thay đổi của namespace bằng `mutate` với `expectedRevision`; conflict revision giữ draft, thông báo rõ và cho phép tải lại giá trị mới.
- Reset field gửi `unset` cho path đó; reset toàn bộ namespace dùng `replace`/thao tác tương ứng với xác nhận nếu cần.
- Field read-only/restart-required hiển thị value hiện tại cùng lý do, không đưa vào payload write.
- Lỗi validation hiện gần field; lỗi write hiện trong vùng trạng thái tab, giữ draft và không đổi snapshot accepted.
- Không có secret trong nhóm field này; vẫn giữ nguyên nguyên tắc không ghi log giá trị nhạy cảm nếu sau này thêm field.

### 5.3 Accessibility, responsive và locale

- Dùng các primitive/field chung của `ui-primitives` (`SettingsForm`, `SettingsValueField`, `ConfigField` khi phù hợp) và CSS Modules với token `--dsw-*`; không dùng màu hoặc component library mới.
- Tab hỗ trợ bàn phím theo pattern tablist/tab/tabpanel rõ ràng; label luôn liên kết với control; trạng thái lỗi dùng `role` phù hợp.
- Bố cục responsive theo `dsh-responsive-ui` và hướng dẫn `dsh-client-ui-ux`; trên màn hình hẹp chuyển tab thành danh sách cuộn ngang hoặc dạng section xếp dọc theo thiết kế đã chọn.
- Toàn bộ copy nằm trong dictionary locale của package, đủ 8 ngôn ngữ như các `ui-settings-*` hiện có; metadata `locale/*.json` cũng đủ tiếng Anh, Trung, Nhật, Tây Ban Nha, Pháp, Đức, Nga, Bồ Đào Nha. Không hardcode chuỗi trong JSX/CSS.

## 6. Năm xử lý bắt buộc

1. **Host exposure:** chuyển các field live sang `.volatile()`, kiểu `Volatile<T>`, đọc `.get()` tại điểm dùng và thêm `settings.configure({ auto: false }, ctx.fiber)` cho Host plugin có page riêng.
2. **Schema/validation ownership:** giữ toàn bộ schema, default, ràng buộc cặp và thông báo lỗi tại Host package; client chỉ hiển thị lỗi và gửi write qua `ConfigForm`.
3. **Activation separation:** không trộn bật/tắt row với form tham số; bundle và row được bật/tắt qua Plugin Manager/profile patch; client không ghi patch trực tiếp.
4. **Structured editors:** dùng editor danh sách/key-value/JSON có validate cho `models`, `executor_profiles`, `route_families`, `family_policies`; dùng fieldset lồng cho `distill`, `trim`, `pruning`; không ép cấu hình phức tạp vào flat form.
5. **Locale, controller và kiểm thử:** controller tách khỏi component, dictionary 8 ngôn ngữ, test unit/component, test composition thật qua Loader và kiểm tra disposal khi tắt row/đổi namespace/HMR.

## 7. Kiểm thử và tiêu chí nghiệm thu

Kiểm thử cần có:

- Test bundle package: manifest có `dsh.bundle.patch` hợp lệ, dependency chứa toàn bộ package được row tham chiếu, patch không còn trùng row với base/web-app, cài local/tarball vào profile thử nghiệm thành công qua `dsh plugin --profile ... add` và row được nạp.
- Test schema/validation Host cho từng field được chuyển `.volatile()`, gồm default, range, enum, ràng buộc cặp và thông báo lỗi.
- Test live behavior: đổi field qua settings/gọi service và quan sát hành vi mới áp dụng đúng ở lần dùng kế tiếp; các field restart-required không bị áp dụng live ngoài ý muốn.
- Test controller client: snapshot loading/unavailable/ready, writable false, dirty/discard, Save thành công, conflict revision, reset/unset, lỗi write, lỗi validation từng field.
- Test component: render tab, chuyển tab, điều hướng bàn phím, hiển thị trạng thái chưa bật/restart-required, copy locale, responsive cơ bản.
- Test `apply` client: đăng ký `settings.section` khi một namespace được serve, thu hồi khi không còn namespace nào, đổi locale cập nhật label/title, dispose không để lại listener/subscription.
- Test composition thật qua Loader/app với base bundle và các row được bật; kiểm tra form ghi vào profile patch và reload được giá trị.
- Test field phức tạp: JSON/key-value editor chấp nhận dữ liệu hợp lệ, từ chối dữ liệu sai schema và giữ draft khi lỗi.
- Kiểm tra không hardcoded copy bằng `verify-client-ui-i18n`, đủ locale bằng `check:i18n`, không thêm `as unknown` mới và không vi phạm client export/dependency purity.

Tiêu chí nghiệm thu:

- Package build, bundle cài được vào profile `web`/`desktop` qua `dsh plugin` hoặc Plugin Manager, và hiển thị trang Coworker trong Web/Desktop.
- Cả 4 tab hoạt động với các namespace tương ứng; tab chưa active có trạng thái an toàn, không gọi write.
- Mọi field được phân loại trong bảng Phase 0 đều có hành vi đúng: live-edit thực sự có hiệu lực, read-only/restart-required không gửi write, validation lỗi từ Host được hiển thị rõ.
- Không có ghi trực tiếp YAML từ client; bật/tắt row tách khỏi form tham số.
- Tất cả test, gate tài liệu, locale, client package, build và kiểm tra thủ công Web/Desktop đạt theo lựa chọn tối thiểu của `dsh-pre-push-checks`.

## 8. Rủi ro và quyết định cần chốt

- **Phân loại field live** có thể phát hiện nhiều chỗ service đang chụp cấu hình ở constructor; cần Phase 0 rà từng service trước khi sửa schema để tránh thay đổi nửa vời. Field ảnh hưởng registration phải giữ restart-required.
- **Chuyển row khỏi base bundle** ảnh hưởng dependency graph, cấu hình/snapshot và tài liệu hiện có; phải rà mọi chỗ còn tham chiếu các row coworker trong base và cập nhật test/config catalog cùng PR. Bundle phải là nguồn sở hữu duy nhất, không để base và bundle cùng chèn một row.
- **Bundle chưa được cài** khiến mọi row coworker và `ui-settings-coworker` không tồn tại trong profile; đây là hành vi mong đợi của optional bundle nhưng cần tài liệu rõ và test trường hợp profile không cài bundle.
- **Độ phức tạp của map/policy**: `models` dùng editor structured chọn provider/model/reasoningEffort từ model catalog của Host; `executor_profiles`, `route_families`, `family_policies` vẫn dùng JSON schema-validated editor cho đến khi có yêu cầu chuyển thành bảng structured.
- **Thay đổi `Config` interface** ảnh hưởng config catalog và tài liệu generated; phải cập nhật generator/`doc-sync`, không sửa tay.
- **Quyết định cần chốt trước khi code:** cấu hình row mặc định của bundle (service nào active/disabled khi cài, tool registration tương ứng), có làm switch bật/tắt row trên trang Coworker hay không; danh sách field live/restart-required cho từng namespace; một Save theo namespace hay theo tab; loại editor cho các map phức tạp; có hiển thị các field toolName read-only hay ẩn hoàn toàn; bundle có được đưa vào danh mục official on-demand hay chỉ publish npm/cài tay.

## 9. Quyết định đã chốt trong Phase 0

- **Activation:** bundle `@deepseek-ai/dsh-coworker-bundle` là đơn vị bật/tắt; các row dịch vụ và row `ui-settings-coworker` mặc định active khi cài với cấu hình an toàn (`enabled: false`, advisor `preset: ''`). Trang Coworker không có switch bật/tắt row; field điều khiển đăng ký tool/command hoặc `enabled` ảnh hưởng đăng ký được giữ restart-required và quản lý qua Plugin Manager/profile patch.
- **Bảng field live:** advisor live toàn bộ; graph-workflow live trừ `enabled` và `distill.commandEnabled`; tool-graph-workflow live `maxResultChars`, `toolName`/`distillToolName` restart-required; cache-keepwarm live trừ `command_enabled`; context-wasted live `maxIds`, `cold_after_seconds`, `drop_pair`, `enabled` restart-required; context-optimizer live toàn bộ (gồm `trim`, `pruning`, freeze và TTL); tool-advisor/tool-context-wasted không có field live.
- **Hiển thị restart-required:** field không volatile không xuất hiện trong form; tab hiển thị ghi chú nêu field nào cần restart và quản lý qua row/profile patch.
- **Save:** một Save theo từng namespace; tab Workflow có hai vùng Save (`graph-workflow`, `tool-graph-workflow`), tab Context có hai vùng Save (`context-wasted`, `context-optimizer`). Mỗi vùng dùng revision riêng, giữ draft khi lỗi/conflict và có nút Reload.
- **Editor phức tạp:** `models` dùng danh sách preset với select provider/model/reasoningEffort từ model catalog của Host; `executor_profiles`, `route_families`, `family_policies` dùng textarea JSON được validate bằng schema Host qua `ctx.settingsSchema`; object lồng (`distill`, `trim`, `pruning`) dùng nhóm field theo fieldset; boolean dùng `Switch`; enum dùng select; số nullable cho phép rỗng/`null`.
- **Phát hành bundle:** bundle là optional package ngoài `DEFAULT_PROFILE_BUNDLES`, template profile, `OPTIONAL_BUNDLES` và on-demand catalog trong đợt này; cài bằng `dsh plugin --profile <name> add @deepseek-ai/dsh-coworker-bundle` hoặc Plugin Manager.
