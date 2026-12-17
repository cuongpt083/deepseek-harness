# 06. Giao diện: CLI, cấu hình, route HTTP, công cụ, WebUI

Baseline: HEAD `b8525312b`. Tag: [V] = đã đọc đoạn mã hoặc đã kiểm bằng grep trong phiên; [H] = suy từ tên hoặc docstring; [A] = cần xác nhận.

## 1. Dòng lệnh (CLI)

Nhóm lệnh `llm-proxy` gồm bốn lệnh: khởi động server, tạo khóa, liệt kê khóa, xóa khóa. [V] vị trí đăng ký và tên lệnh. Nội dung từng lệnh (tham số, định dạng đầu ra): [H].

## 2. Cấu hình

- `config.json` chỉ có khóa `llm_proxy` (cấu hình proxy). [V]
- Coworker có file cấu hình riêng (`coworker.json`, hoặc đường dẫn lấy từ biến môi trường `NANOBOT_COWORKER_CONFIG`). Các nhóm khóa chính: advisor, room, context, workflows, coding, staging, image, browser, obscura. [V] tên khóa trong lớp cấu hình.
- Coworker không đọc từ `config.json`. [V]

## 3. Route HTTP

**Proxy LLM.** Bảy route trong server proxy: `GET /health` và `GET /healthz` (cùng một xử lý), `GET /v1/models`, `GET /anthropic/v1/models`, `GET /v1/usage`, `POST /v1/chat/completions`, `POST /v1/messages`. Chi tiết ở chương 04. [V] đọc đoạn đăng ký route.

**Workflow (WebUI).** Các route nằm ở lớp WebUI, không nằm trong gói coworker. Mọi route dưới `/api/workflows` cần token API, thiếu thì trả 401. [V] đọc đoạn điều phối.

- Đọc (GET): `/api/workflows` (danh sách), `/graph`, `/validate`, `/runs`, `/runs/trace` (cần `run_id`), `/text`, `/status` (cần `session_key`), `/distill/status` (cần `job_id`). Các route theo workflow nhận tham số `ref`.
- Ghi: `/lint`, `/create`, `/text/update`, `/delete`, `/distill`, và hai thao tác run `/runs/start`, `/runs/control`. Cả bảy route ghi chỉ chạy khi yêu cầu đến qua WebSocket đã xác thực, nếu không trả 405. [V] `lint`, `create`, `text/update`, `delete`, `distill` đọc ở đoạn điều phối; `start` và `control` đọc ở đầu hai hàm xử lý riêng (vị trí ở phụ lục), nơi còn kiểm tra khóa session (thiếu hoặc sai → 400, không phải session WebSocket → 404, thiếu session manager → 503).
- Hành vi bên trong từng route: [H], chỉ đọc docstring.

**Ánh xạ WebSocket sang HTTP.** Bảy thao tác workflow qua WebSocket được chuyển sang các route trên: bắt đầu run, điều khiển run, tạo, cập nhật văn bản, xóa, chưng cất, lint. [V] bảng ánh xạ.

**Cài đặt proxy trong WebUI.** Nhóm route `/api/settings/llm-proxy` gồm trạng thái, `update`, `start`, `stop`, `usage` và bốn thao tác khóa (`keys/create`, `keys/update`, `keys/delete`, `keys/regenerate`). Số liệu sử dụng do một hàm ở lớp cài đặt WebUI trả về. [V] vị trí hàm và bảng route; nội dung payload: [H].

## 4. Công cụ gửi cho LLM

Khối coworker khai báo 17 công cụ dưới dạng hằng tên (đếm ở `08-phu-luc-inventory.md`, phần B, do script sinh). [V] Đây chỉ là số hằng có hậu tố `_TOOL`. Còn có công cụ khác không khai báo bằng hằng này: `agents_list`, `room_delegate`, `room_state`, `agent_notes` (chương 05) và `workflow_run` (có trong danh sách công cụ của advisor). Tổng số công cụ gửi cho LLM vì vậy lớn hơn 17 và chưa được đếm đầy đủ; bản nháp trước ghi 19, con số này chưa kiểm được. [H]

## 5. WebUI

- Workflow: các component danh sách, đồ thị, danh sách run, trình soạn cú pháp, bố cục (năm file, tên ở phụ lục). [V] tên file. Logic: [H].
- Coworker: 14 component (thẻ phê duyệt tác vụ lập trình, điều khiển advisor, lịch sử trao đổi advisor, mục tự tối ưu, chỉ báo cache, mục keep-warm, thẻ số liệu, điều khiển persona và các thẻ khác). [V] tên file; nội dung: [H].
- Hàm xóa cache cấu hình được gọi từ lớp cài đặt coworker phía server (vị trí ở phụ lục). [V] dòng đã đọc; đây là điểm ghi cấu hình phía server, không phải mã WebUI.
- Cài đặt: có component cho coworker (trình duyệt, obscura, cài đặt chung) và cho proxy LLM trong thư mục cài đặt của WebUI. [V] tên file. Việc tab sử dụng proxy gọi route usage: [H], chưa đọc component (route tồn tại phía server).

## 6. Câu hỏi mở

- Đường dẫn route cài đặt coworker trong WebUI: [A].
- Hành vi giao diện khi run bị tạm dừng: [H].
- Khóa cấu hình nào được WebUI ghi lại sau khi thay đổi: [H].

## Phụ lục truy vết

| Mục | Vị trí |
|---|---|
| Lệnh `llm-proxy start` | `nanobot/cli/commands.py:986` [V] |
| Lệnh `llm-proxy create-key` | `nanobot/cli/commands.py:1034` [V] |
| Lệnh `llm-proxy list-keys` | `nanobot/cli/commands.py:1068` [V] |
| Lệnh `llm-proxy delete-key` | `nanobot/cli/commands.py:1093` [V] |
| Đăng ký nhóm lệnh | `nanobot/cli/commands.py:1188` [V] |
| Khóa `llm_proxy` trong schema | `nanobot/config/schema.py:637` [V] |
| Lớp cấu hình coworker | `nanobot/coworker/config.py:347` [V] |
| Module xử lý route workflow | `nanobot/webui/workflow_api.py` (docstring các route, khoảng dòng 97–524) [V] |
| Gọi xóa cache cấu hình | `nanobot/coworker/settings_api.py:588` [V] |
| Điều phối route workflow | `nanobot/webui/ws_http.py:2042–2095` [V] |
| Ánh xạ bảy thao tác WebSocket sang HTTP | `nanobot/webui/ws_http.py:276–282` [V] |
| Xử lý khởi chạy run | `nanobot/webui/ws_http.py:2172–2183` [V] |
| Xử lý điều khiển run | `nanobot/webui/ws_http.py:2237–2248` [V] |
| Bảy route proxy | `nanobot/llm_proxy/server.py:141–147` [V] |
| Route cài đặt proxy | `nanobot/webui/settings_routes.py:142–150` [V] |
| Hàm số liệu usage | `nanobot/webui/settings_api.py:537`, `nanobot/webui/settings_llm_proxy.py:104` [V] |
| Biến môi trường cấu hình | `nanobot/coworker/config.py:365` [V] |
| Component workflow | `webui/src/components/workflows/`: `WorkflowsView.tsx`, `WorkflowGraphView.tsx`, `WorkflowRunsPanel.tsx`, `SyntaxEditor.tsx`, `layout.ts` [V] |
| Component cài đặt | `webui/src/components/settings/capabilities/` (`CoworkerSettings.tsx`, `CoworkerBrowserTab.tsx`, `CoworkerObscuraTab.tsx`, `CoworkerBrowserDaemon.tsx`, `CoworkerObscuraDaemon.tsx`), `webui/src/components/settings/llm-proxy/LlmProxySettings.tsx` [V] |
| Component coworker | `webui/src/components/coworker/` (14 file, vd. `CoworkerAdvisorControl.tsx`, `CoworkerKeepWarmSection.tsx`, `CoworkerMetricsCard.tsx`) [V] |
