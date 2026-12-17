# 11 — Anthropic OAuth và patcher: đặc tả tái lập

Baseline nanobot: `b8525312b2a2dc836698c86f0604c0c34c80ad29`.

## 1. Phạm vi, ký hiệu và cảnh báo

Chương này mô tả hành vi quan sát được trong snapshot mã nguồn, không phải đặc tả chính thức của Anthropic. [V] Mục tiêu là tái lập tương thích hành vi của nanobot, kể cả việc request tự nhận là Claude Code; điều đó không chứng minh Anthropic cho phép ứng dụng khác dùng thông tin đăng nhập hay mô phỏng client này. [V] Trước khi triển khai, người vận hành phải tự kiểm tra điều khoản dịch vụ, quyền tài khoản, chính sách nhà cung cấp và có phê duyệt phù hợp; không coi mô tả kỹ thuật là bảo đảm tuân thủ. [A]

- [V] Đã đối chiếu mã hoặc test trong snapshot; test giả lập không chứng minh dịch vụ thật chấp nhận.
- [H] Giả thuyết/suy luận từ hành vi, chưa được xác nhận độc lập.
- [A] Giả định hoặc đề xuất thiết kế cần xác nhận, không phải sự kiện đã kiểm chứng.
- [D] Thông tin từ tài liệu DeepSeek Harness, theo quy ước của bundle.

Docstring module cảnh báo rằng điều khoản Anthropic chỉ cho phép subscription OAuth token trong sản phẩm của Anthropic và ứng dụng bên thứ ba phải dùng Console API key; module được mô tả dành cho nghiên cứu tương tác trên tài khoản của chính mình. [V] Đây là **cảnh báo của mã nguồn**, không phải kết luận pháp lý hay xác minh độc lập điều khoản hiện hành. [A]

Patcher nội bộ khác với LLM proxy công khai ở chương 04: patcher xử lý outbound Anthropic, còn proxy chương 04 là bề mặt phục vụ client. [V] Tài liệu này không yêu cầu phát tán token, không lưu bí mật trong log, và không khẳng định có thể sử dụng subscription trong mọi môi trường. [A]

## 2. Các thành phần và đường đi

1. Provider Anthropic OAuth lấy access token từ kho cục bộ, có thể refresh; factory truyền cấu hình patcher vào provider. [V]
2. Khi patcher được dùng, client gửi HTTP tới proxy loopback; proxy biến đổi JSON và header, chuyển tiếp đến target Anthropic, rồi đảo một phần biến đổi trên response. [V] Default của `PatcherConfig` runtime và `PatcherSettings` schema là `enabled=false`, `tool_policy=passthrough`, `max_tools=140`, port `18793`, target `https://api.anthropic.com`. [V] Riêng default factory của provider `anthropic_oauth` đặt `auth_mode=oauth`, patcher `enabled=true`, `tool_policy=tool_search`, `max_tools=0`. [V] Validator khôi phục cấu hình OAuth sau round-trip: chỉ khôi phục auth mode nếu không được đặt; tạo patcher bật nếu thiếu; nếu patcher đã có thì chỉ bổ sung policy chưa đặt và max_tools chưa đặt khi policy là tool_search, không tự bật lại `enabled=false`. [V] Các giá trị lưu rõ ràng vì vậy có thể khác defaults. [V]
3. Proxy bind `127.0.0.1`, nhận POST mọi path và GET `/health`; ghép target base với path và query gốc. [V] Loopback không tự xác thực caller, do đó local process khác có thể gọi nó nếu có quyền mạng tương ứng. [H]
4. Proxy là singleton trong process, start có khóa chống đua; bind thất bại báo lỗi, dọn tài nguyên; stop đóng session và runner. [V] Cần quản lý vòng đời, xung đột port và ranh giới tin cậy khi tái lập. [A]

## 3. OAuth: đăng nhập, lưu và refresh

### 3.1 Authorization code với PKCE

- Endpoint authorize là `https://claude.ai/oauth/authorize`, token là `https://platform.claude.com/v1/oauth/token`; client ID cố định `9d1c250a-e61b-44d9-88ed-5944d1962f5e`. Scope gồm `user:profile`, `user:inference`, `user:sessions:claude_code`, `user:mcp_servers`, `user:file_upload`. [V] Đây là giá trị trong mã, không phải cam kết ổn định hay giấy phép dùng client ID đó. [A]
- Sinh 32 byte ngẫu nhiên, base64url bỏ padding làm verifier; SHA-256 verifier rồi base64url bỏ padding làm challenge S256. Sinh state ngẫu nhiên độc lập. [V]
- Mở callback server loopback, redirect `http://localhost:<port>/callback`, tạo URL gồm `code=true`, `response_type=code`, client ID, redirect, scope cách nhau bằng dấu cách, state, challenge và method `S256`. Thời gian chờ mặc định 300 giây; có thể mở browser hoặc hoàn tất bằng mã/URL được dán. [V]
- Callback thực có kiểm tra state; nhánh dán URL chỉ từ chối state khi có state nhận được và nó khác state dự kiến; mã trần được chấp nhận. [V] Vì vậy không mô tả mọi đường hoàn tất là bắt buộc có state trả về. [V]
- Đổi mã bằng POST JSON gồm `grant_type=authorization_code`, code, redirect URI, client ID, verifier và state. Lỗi HTTP hoặc JSON/token không hợp lệ được chuyển thành lỗi không chứa credential. [V]

### 3.2 Lưu trữ, vòng đời và đồng bộ

- Token lưu tại `<data-dir>/auth/anthropic.json` với `access`, `refresh` tùy chọn và `expires` epoch mili giây. Ghi atomic, cố gắng chmod thư mục 0700 và tệp 0600; lỗi chmod được bỏ qua, nên không được giả định quyền luôn thực sự được áp dụng. Logout xóa tệp dưới file lock. [V]
- `expires` bằng thời điểm hiện tại cộng `expires_in` rồi trừ 5 phút; TTL thiếu, là số 0 hoặc không chuyển được thành số dùng 8 giờ; chuỗi `"0"` và số âm được kẹp thành 1 giây. Sau khi trừ biên 5 phút, thời điểm hết hạn lưu trữ của trường hợp 1 giây đã nằm trong quá khứ. Mặc định cần token còn hiệu lực hơn 10 phút tính theo `expires` đã trừ biên; proactive refresh cũng nhắm trước `expires` 10 phút. [V] Như vậy so với TTL server thông thường ngưỡng thực tế xấp xỉ 15 phút, phụ thuộc đồng hồ và thời điểm ghi. [H]
- Trước refresh, đọc lại trong file lock timeout 120 giây để tránh hai process cùng xoay refresh token; nếu không ép refresh và process khác đã refresh đủ mới thì dùng bản mới; với `force_refresh=true`, không trả bản mới chỉ vì còn đủ hạn. Không có refresh token: nếu token còn hạn và không ép refresh thì có nhánh tiếp tục dùng; hết hạn cần đăng nhập lại. Sau khi lấy lock, nhánh latest thiếu refresh trả latest trực tiếp; không đồng nhất hai nhánh này. [V]
- Refresh gửi JSON `grant_type=refresh_token`, client ID và refresh token, **không** gửi scope; nếu response không cấp refresh token mới thì giữ token cũ. [V] Với HTTP 400/401/403, chỉ các dấu hiệu invalid grant/token, refresh hết hạn, không tìm thấy hoặc tái sử dụng được phân loại cần đăng nhập lại; 429, 5xx và lỗi chưa nhận diện là tạm thời. [V]
- Bộ làm mới chủ động backoff 5, 10, 20, 40, 60 phút rồi giữ 60 phút; sự kiện trạng thái có thể được chuyển tới WebUI. Access token cũ và mới được ánh xạ trong bộ nhớ để sửa Authorization của request còn giữ token trước rotation; cache có TTL 30 phút và tối đa 32 mục. [V] Không coi ánh xạ in-memory là đồng bộ xuyên process. [H]
- Model catalog có đường lấy từ `/v1/models` và fallback registry; danh sách thực phụ thuộc tài khoản và thời điểm, không thể suy từ fallback rằng model chắc chắn được phép dùng. [V]

## 4. Biến đổi request và giả danh

### 4.1 Identity, attribution và header

Cấu hình mặc định quảng bá version Claude Code `2.1.293`; version lưu thấp hơn phiên bản floor được nâng lên floor, trong khi tag không so sánh được giữ theo logic của bộ so sánh. [V] Đây là giá trị snapshot, không phải phiên bản bảo đảm được Anthropic chấp nhận. [A]

Khi `system` là chuỗi hoặc danh sách block, áp rule system vào text trước. Nếu cả hai anchor đều chưa có, thêm các block đầu theo thứ tự: [V]

1. `You are Claude Code, Anthropic's official CLI for Claude.`
2. `x-anthropic-billing-header: cc_version=2.1.293.a1b; cc_entrypoint=cli; cch=00000;` với version được render từ template.
3. Các block system đã biến đổi, và hint danh sách tool deferred nếu áp dụng.

Kiểm tra prefix trên mọi block để tránh thêm lại anchor tương ứng, nhưng không chuyển anchor đã có lên đầu: nếu identity đã nằm trong block phía sau, attribution mới có thể đứng trước identity. Nếu `system` không là chuỗi hay danh sách thì nhánh này không chèn. [V] Đây là text trong body system, không phải HTTP billing header thực. [V] Builtin rules thay các dấu vết như `OpenClaw`, `nanobot`, `Nanobot` bằng tên Claude Code tại các category tương ứng. [V] Mục đích nhận diện client có thể được suy ra từ identity, user-agent và attribution nhưng không thể từ đó chứng minh cơ chế kiểm tra phía server. [H]

Header được dựng lại từ danh sách chọn lọc: Authorization sau khi giải quyết rotation, `anthropic-version` nếu có, `content-type: application/json`, rồi các header rule có render `{{version}}` và `{{session_id}}`; rule có giá trị rỗng xóa header. Nếu bật `add_session_id`, thêm `x-claude-code-session-id` theo UUID của instance proxy. [V] Bộ rule mặc định có user-agent `claude-cli/{{version}} (external, sdk-cli)` và beta bao gồm `claude-code-20250219`, `oauth-2025-04-20` cùng các cờ tính năng khác; `context-1m-2025-08-07` bị loại khỏi chuỗi mặc định. [V] Các tên beta và version phải lấy nguyên từ snapshot cấu hình nếu cần tái lập byte-for-byte; không mặc định chúng luôn hợp lệ trong tương lai. [A]

### 4.2 Tool, lịch sử và rule

- Rule có category system, tool name, tool description, header, response; cấu hình hợp nhất default với rule lưu, hỗ trợ bật/tắt và tùy biến. Rule áp theo thứ tự; map tên đi và về cần nhất quán. [V]
- `passthrough` giữ danh sách tool; `allowlist` chọn native theo allowlist, native/MCP theo pattern bổ sung, deny ưu tiên; `tool_search` mặc định giữ native và MCP không bị deny nếu không có allow tương ứng. Pattern dùng khớp glob; `max_tools=140` là default schema/runtime, còn provider OAuth mặc định `0` bỏ cap; chỉ cắt MCP, vì vậy nếu native vượt cap thì cap không bảo đảm tổng số. [V] Cap là chính sách client, không phải giới hạn chính thức đã được xác nhận của server. [A]
- Tool name và description được sửa theo rule; với `tool_search`, tên MCP dạng `mcp_<server>_<tool>` chuyển sang dạng wire `mcp__<server>__<tool>` theo tên server đã cấu hình, sanitize server; thêm `defer_loading=true`, bỏ `cache_control`, chèn tool BM25 `tool_search_tool_bm25_20251119` nếu có MCP deferred và chưa có tool tương ứng. [V]
- Các tham chiếu tool trong message history và tên trong response được xử lý theo map tương ứng. Riêng `tool_choice` chỉ được điều chỉnh ở `allowlist` hoặc `tool_search`; khi đó nó bị loại nếu trỏ tool không còn được giữ. Với `passthrough`, rule có thể đổi tên tool nhưng không có bước điều chỉnh `tool_choice` tương ứng. [V] Tên server mơ hồ hoặc va chạm sau sanitize cần có test riêng; không giả định mọi tên đều đảo được duy nhất. [A]
- Nếu upstream trả 400/422 với dấu hiệu từ chối deferred tool search, proxy thử lại một lần với shape eager sau khi loại thành phần deferred; không coi mọi 400/422 đều được retry. [V]

## 5. Response, streaming và lỗi

Response JSON được đảo tên tool, text và tool input theo phạm vi rule; response streaming dùng SSE reframer để xử lý ranh giới frame và event, bao gồm tích lũy `input_json_delta` theo block trước khi áp sửa tool input. [V] Không được giả định một chunk mạng là một SSE event hay một JSON hoàn chỉnh. [A] Các rule text thường áp trên text delta riêng lẻ, vì vậy chuỗi cần thay thế bị chia giữa các delta không nhất thiết được thay. [H]

JSON đầu vào sai hoặc không phải object trả 400; exception khi proxy trả 502 với error đã phân loại; chỉ một số lỗi kết nối được retry tối đa hai lần, không phải retry chung mọi HTTP error. [V] Upstream streaming được nhận diện bằng content-type SSE và request `stream` không bằng false; các header vận chuyển không phù hợp bị lọc khi trả về. [V] Không log token, body nhạy cảm hoặc nguyên văn lỗi upstream chưa kiểm duyệt trong triển khai mới. [A]

Nguồn refresh và SSE là hai đường khác nhau: refresh chủ động phát trạng thái `refreshed`/`reauth_required` qua listener và gateway chuyển `oauth_status_updated` tới WebUI qua WebSocket; lỗi refresh tạm thời đi qua callback log, không có bằng chứng đoạn này phát SSE lỗi refresh. [V] SSE ở đây là response từ upstream được proxy reframing; chưa xác minh được nguồn cụ thể của một sự kiện SSE lỗi refresh hay quy kết lỗi SSE cho refresh. [H]

## 6. Đối chiếu dsh và giới hạn

Tại HEAD của repo dsh (worktree có thay đổi ngoài phạm vi), trong các tệp đã xem, provider `llm-pi-ai` đăng ký Anthropic Messages qua thư viện pi-ai, còn provider data liệt kê `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_OAUTH_TOKEN`, `ANTHROPIC_API_KEY` cùng các biến federation; test `native-auth.spec.ts` so sánh danh sách sinh bởi `generateProviderData()` với các biến đó; hàng provider data được tạo cũng liệt kê các biến này và base URL. [V] Test là assertion trên dữ liệu sinh, không phải thử đăng nhập native thật. [V] Điều này chứng minh một seam cấu hình credential và adapter Messages ở phạm vi các tệp đã kiểm tra, **không** chứng minh dsh có hoặc không có toàn bộ flow PKCE, rotation hay patcher tương đương ở nơi khác hoặc trong dependency. [V] Việc port nguyên giả danh sang dsh là quyết định riêng cần rà soát điều khoản và kiểm thử tích hợp, không phải hệ quả tự động từ đối chiếu này. [A]

## 7. Tiêu chí nghiệm thu và khoảng trống

- [V] Lần chạy trước: **143 passed in 4.51s** cho nhóm test OAuth và patcher, kèm cảnh báo pytest-asyncio; đây là kết quả lịch sử, không chứng minh OAuth thật.
- [A] Tái lập phải kiểm thử PKCE/state, callback và dán code, expiry margin, rotation cạnh tranh, lỗi tạm thời/vĩnh viễn, logout và quyền tệp; không đưa token thật vào fixture.
- [A] Kiểm thử identity/attribution theo đúng thứ tự, header viết hoa/thường, system thiếu, rule trùng, tool choice/history, MCP mapping, fallback deferred, JSON/SSE chia chunk, lỗi bind và đóng proxy.
- [A] Chưa kiểm thử OAuth thật, điều khoản Anthropic hiện hành, dependency pi-ai hoặc toàn bộ mã dsh ngoài các tệp nêu dưới; chưa tái hiện một lỗi refresh trong SSE.
- [A] Khả năng API thật chấp nhận beta, client version, model và các policy tool cần kiểm chứng riêng trên tài khoản được phép; các giá trị có thể đổi mà test mock vẫn xanh.
- [H] Mô phỏng fingerprint làm tăng phụ thuộc vào hành vi không được công bố, nên có nguy cơ hỏng đột ngột hoặc không phù hợp điều khoản; đây là đánh giá rủi ro, không phải kết luận về chính sách hiện hành.

## Phụ lục — Nguồn đã đối chiếu

Đường dẫn nanobot tính từ gốc repository baseline; dsh nằm tại `checkout DeepSeek Harness`. Các khoảng dòng dưới là vị trí tham khảo; checker chỉ kiểm dòng đầu của cite hợp lệ, không kiểm ý nghĩa hay điểm cuối.

- [V] TTL mặc định và biên: `nanobot/providers/anthropic_oauth.py:71–74`; TTL response: `nanobot/providers/anthropic_oauth.py:336–353`; refresh dưới lock: `nanobot/providers/anthropic_oauth.py:465–481`; kiểm tra anchor: `nanobot/providers/patcher/proxy.py:205–212`, `nanobot/providers/patcher/proxy.py:259–266`; policy tool choice: `nanobot/providers/patcher/proxy.py:523–526`, `nanobot/providers/patcher/proxy.py:618–629`.
- [V] Cảnh báo trong module: `nanobot/providers/patcher/__init__.py:8–15`; điều kiện định tuyến: `nanobot/providers/anthropic_provider.py:125–152`; dừng proxy: `nanobot/cli/gateway_runtime.py:1180–1183`.
- [V] Schema default: `nanobot/config/schema.py:254–310`; provider default: `nanobot/config/schema.py:433–439`; migration/validator: `nanobot/config/schema.py:521–560`.
- [V] Gateway nối trạng thái refresh với WebUI: `nanobot/cli/gateway_runtime.py:351–399`.
- [V] OAuth, cảnh báo docstring, PKCE, lưu trữ, refresh, login và catalog: `nanobot/providers/anthropic_oauth.py:1–18`, `nanobot/providers/anthropic_oauth.py:55–231`, `nanobot/providers/anthropic_oauth.py:285–505`, `nanobot/providers/anthropic_oauth.py:510–978`.
- [V] Cấu hình, version, rule và merge: `nanobot/providers/patcher/rules.py:60–109`, `nanobot/providers/patcher/rules.py:129–439`, `nanobot/providers/patcher/rules.py:440–1064`.
- [V] System/tool, request/header, reverse response, deferred fallback và server: `nanobot/providers/patcher/proxy.py:205–431`, `nanobot/providers/patcher/proxy.py:431–666`, `nanobot/providers/patcher/proxy.py:666–916`, `nanobot/providers/patcher/proxy.py:916–1269`.
- [V] SSE: `nanobot/providers/patcher/sse.py:1–168`; factory: `nanobot/providers/factory.py:170–223`; test: `tests/providers/test_anthropic_oauth.py`, `tests/providers/patcher/`.
- dsh: `packages/llm/llm-pi-ai/src/provider.ts:23–51`, `packages/llm/llm-pi-ai/src/provider-data.generated.ts:12`, `packages/llm/llm-pi-ai/tests/native-auth.spec.ts:48–55`.

Giới hạn checker: kiểm dòng đầu các cite mã nanobot có nhãn [V], gồm provider; không kiểm điểm cuối, ngữ nghĩa, test hoặc đường dẫn dsh.
