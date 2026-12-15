# Không gian marketing Threads

Chủ workspace kết nối tài khoản Threads trên web, xác nhận hồ sơ sản phẩm, tạo
chiến dịch và duyệt đúng phiên bản của bài. Trợ lý dùng cùng bản nháp qua MCP
hoặc Agent Skill + CLI. Worker xuất bản theo giờ đã hẹn.

## Khởi chạy từ mã nguồn

Dùng Node.js 22 LTS và pnpm cho web. Chạy `pnpm install --frozen-lockfile`.
Dùng `pnpm dev:web` khi phát triển, hoặc `pnpm build` rồi
`pnpm --filter @thrd/web start` để chạy bản production. Các lệnh `thrd` dưới đây
tương ứng với `node packages/thrd/dist/index.js` khi chạy từ checkout đã build.

| Biến                                   | Giá trị                                                                                                                                  |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `THRD_MARKETING_SETUP_TOKEN`           | Khóa thiết lập do người vận hành tạo, ít nhất 32 ký tự. Nhập khóa này trên trang tạo workspace.                                          |
| `THRD_MARKETING_ORIGIN`                | Origin HTTPS công khai của web, ví dụ `https://thrd.example.com`. Với localhost dùng thử giao diện, mặc định là `http://127.0.0.1:3000`. |
| `THRD_MARKETING_HOST`                  | Địa chỉ máy chủ HTTP nội bộ. Mặc định là `127.0.0.1`.                                                                                    |
| `THRD_MARKETING_PORT`                  | Cổng nội bộ. Mặc định là `3000`.                                                                                                         |
| `THRD_MARKETING_DATA_DIR`              | Thư mục lưu dữ liệu. Mặc định là `~/.thrd-marketing`. Máy chủ và worker cùng dùng thư mục trên một máy.                                  |
| `THREADS_APP_ID`, `THREADS_APP_SECRET` | Thông tin ứng dụng Meta có quyền Threads cơ bản và xuất bản.                                                                             |

Đặt reverse proxy HTTPS trước máy chủ nội bộ. Đăng ký chính xác
`<THRD_MARKETING_ORIGIN>/oauth/threads/callback` trong Meta và chạy web production.
Lệnh `thrd marketing serve` vẫn chạy giao diện HTML cũ nếu không cài app web.
Chỉ chạy một trong hai trên cùng cổng. Mở `/`, tạo workspace và lưu khóa chủ sở hữu được
hiển thị một lần. Kết nối tài khoản Meta thử, kiểm tra tên `@tài_khoản`, rồi tạo
chiến dịch và soạn bài. Lưu thư mục dữ liệu trên ổ bền vững và giới hạn quyền truy
cập của tiến trình vận hành vì thư mục có thông tin kết nối Meta.

Trang đăng nhập, thiết lập, tổng quan và bản nháp được render bởi `apps/web`.
Các màn hình Hôm nay, hồ sơ, hộp thư, báo cáo và thiết lập đo lường vẫn dùng
HTML hiện có trên cùng origin. Web dùng lại session, OAuth, API và biểu mẫu
ghi dữ liệu từ `packages/thrd`; không cần chạy thêm một máy chủ `thrd marketing serve`.

## Xem trước và quản lý bản nháp

Trong workspace, chọn **Bản nháp** dưới tài khoản Threads muốn đăng bài. Mở một
bản nháp để xem nội dung đã lưu theo bố cục Threads, gồm tên tài khoản, nội dung
và liên kết mở tệp đính kèm nếu có. Khung **Xuất bản** tách riêng trạng thái,
duyệt phiên bản và lịch đăng. Sau khi sửa nội dung, chọn **Lưu thay đổi** để cập
nhật bản xem trước trước khi duyệt.

## Kết nối trợ lý và worker

Ở trang **Kết nối trợ lý**, chọn một tài khoản và tạo khóa. Quyền mặc định là
đọc, tạo và sửa bản nháp. Chủ workspace có thể cấp thêm quyền hoặc thu hồi khóa.
Để dùng lại khóa qua các phiên, thêm mục `marketing` vào `~/.thrd/settings.json`
trên máy chạy CLI hoặc MCP. Giữ nguyên các trường OAuth đã có. Thay URL và
khóa mẫu bằng thông tin trên trang **Kết nối trợ lý**:

```json
{
  "marketing": {
    "url": "https://thrd.example.com",
    "token": "YOUR_ASSISTANT_TOKEN"
  }
}
```

Giới hạn quyền truy cập tệp cho riêng bạn (`chmod 600 ~/.thrd/settings.json`
trên Linux và macOS). Không đưa tệp vào Git hoặc gửi khóa qua chat.
Để ghi đè cấu hình này, đặt cả `THRD_MARKETING_URL` và `THRD_MARKETING_TOKEN`.
Nếu chỉ đặt một biến, thrd báo lỗi thay vì lấy giá trị còn thiếu từ tệp.
Bỏ cả hai biến để dùng lại cấu hình trong tệp.

Cả `thrd marketing mcp` qua stdio và `thrd marketing <operation> --input '<JSON object>' --json`
đều dùng cấu hình trên.
Khóa tự chọn workspace và tài khoản Threads. Chạy `thrd marketing workspace.status --json`
hoặc gọi `marketing_workspace_status` không cần tham số để kiểm tra quyền và lấy ID chiến dịch.
Nếu gửi `workspaceId` hoặc `accountId` tường minh, ID phải đúng với phạm vi của khóa.
[English examples for the Threads skill, CLI, and MCP](../skills/threads/references/usage.md)

Mỗi kết quả có bản nháp kèm `editUrl` của trang bản nháp trên web; `draft.list`
kèm `editUrls` theo ID bản nháp. Gửi liên kết đó cho người dùng khi cần họ xem
hoặc sửa trên web.

Tạo một khóa riêng có quyền **Xuất bản (worker)** cho tài khoản cần đăng. Đặt
`THRD_MARKETING_WORKER_TOKEN` bằng khóa đó và chạy `thrd marketing worker` với
cùng `THRD_MARKETING_DATA_DIR`. Dùng `--once` để xử lý một lượt các lịch đến hạn.
Khi lịch hiện **Cần kiểm tra trên Threads**, chủ workspace mở bản nháp và kiểm
tra tài khoản. Nếu bài đã đăng, dán liên kết Threads hoặc ID dạng số để ghi nhận
bài. Nếu đã xác nhận bài chưa đăng, đóng lịch cũ rồi chọn giờ mới. Nếu worker đã
nhận ID từ Threads, dùng chính bài đó để xác nhận. Lịch sử lưu người và kết quả
xác nhận. Worker thử lại sau khi kết nối lại hoặc hết hạn mức nếu Meta đã trả lời
từ chối rõ ràng.

Để cho trợ lý gửi phản hồi, cấp quyền **Trả lời bài viết** cho đúng tài khoản.
Gọi `marketing_post_reply` qua MCP hoặc `thrd marketing post.reply` qua CLI
với `threadId` dạng số, `text` và `idempotencyKey`.
Nếu ứng dụng Meta cần thêm quyền quản lý phản hồi, đặt
`THRD_MARKETING_REPLY_SCOPES=true` và kết nối lại tài khoản để xin quyền tương ứng.
Khi chưa rõ một lượt gửi đã thành công, kiểm tra Threads trước khi gửi lại bằng
khóa idempotency mới.

Dùng URL theo dõi trong bản nháp trước khi duyệt. **Dùng URL theo dõi** cập nhật
cả trường liên kết và các bản sao của cùng URL trong nội dung bài. Với pilot
Betterwithan, đọc lượt đến, lượt mở app và lượt gửi tin đầu theo bài trong Umami.
Dùng bảng **Báo cáo** của thrd để xem giờ hẹn, giờ đăng và lỗi của từng bài.
Bài đăng trong vòng 5 phút sau giờ hẹn tính là đúng giờ, chia cho số bài đến hạn và chưa hủy.
`report.read` trả cùng số liệu xuất bản trong `publication` của từng bài và `publishing`.
[Đo chuyển đổi với Umami](BETTERWITHAN_ATTRIBUTION.md#pilot-betterwithan-đo-trong-umami) · [Kịch bản nghiệm thu và pilot](MARKETING_PILOT.md)

## Hôm nay, hộp thư và thử nghiệm

Mở **Hôm nay** trong workspace để xem bản nháp cần duyệt, lịch đăng cần chú ý,
kết nối Threads cần kết nối lại hoặc sắp hết hạn trong bảy ngày tới, ưu đãi hết
hạn trong bảy ngày tới và phản hồi chưa xử lý. Các mục mở đúng bản nháp, hồ sơ,
không gian làm việc hoặc phản hồi. Tải lại bảng để thấy thay đổi từ web, CLI hoặc
MCP.
Trang `/demo/today` có dữ liệu mẫu và mở được trước khi đăng nhập.

Trong **Hộp thư** của tài khoản Threads, đồng bộ phản hồi và lượt nhắc tên, phân
loại, giao người xử lý hoặc lưu câu hỏi làm ý tưởng. Hộp thư lấy phản hồi cấp
đầu tiên. Khi còn dữ liệu, chọn **Đồng bộ Threads** để tiếp tục từ vị trí đã lưu. Bật
`THRD_MARKETING_REPLY_SCOPES=true` để xin quyền đọc và quản lý phản hồi và
`THRD_MARKETING_MENTION_SCOPE=true` để xin quyền đọc lượt nhắc tên. Kết nối lại
sau khi đổi quyền OAuth. Chủ workspace xem xét nội dung được bộ lọc hoặc người
xử lý đánh dấu là nhạy cảm trong trình duyệt trước khi phản hồi.

Trong **Thử nghiệm**, tạo hai biến thể cách viết, dùng chung CTA và trang đích,
rồi gắn các bài so sánh. Báo cáo tuần ghi số tuyệt đối, mẫu số, cửa sổ đo sau
đăng (mặc định 168 giờ) và dữ liệu còn thiếu. Lượt đến và lần gửi đầu được ghi
theo thời điểm máy chủ tiếp nhận sự kiện đầu tiên của từng loại. Kỳ thiếu kết nối
đo lường được đánh dấu thiếu dữ liệu. Chỉ số Threads là số tích lũy tại thời điểm đọc. Bật
`THRD_MARKETING_INSIGHTS_SCOPE=true` và kết nối lại để xin quyền đọc chỉ số.
Chủ workspace có thể lưu ghi chú cách viết vào hồ sơ sản phẩm. Trợ lý cần quyền
**Đọc báo cáo** để dùng `experiment.report` qua CLI hoặc
`marketing_experiment_report` qua MCP.
