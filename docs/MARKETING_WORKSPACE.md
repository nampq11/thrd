# Không gian marketing Threads

Chủ workspace kết nối tài khoản Threads trên web, xác nhận hồ sơ sản phẩm, tạo
chiến dịch và duyệt đúng phiên bản của bài. Trợ lý dùng cùng bản nháp qua MCP
hoặc Agent Skill + CLI. Worker xuất bản theo giờ đã hẹn.

## Khởi chạy từ mã nguồn

Dùng Node.js 18+ và pnpm. Chạy `pnpm install --frozen-lockfile` rồi `pnpm build`.
Các lệnh `thrd` dưới đây tương ứng với `node dist/index.js` khi chạy từ checkout.

| Biến                                   | Giá trị                                                                                                                                  |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `THRD_MARKETING_SETUP_TOKEN`           | Khóa thiết lập do người vận hành tạo, ít nhất 32 ký tự. Nhập khóa này trên trang tạo workspace.                                          |
| `THRD_MARKETING_ORIGIN`                | Origin HTTPS công khai của web, ví dụ `https://thrd.example.com`. Với localhost dùng thử giao diện, mặc định là `http://127.0.0.1:3000`. |
| `THRD_MARKETING_HOST`                  | Địa chỉ máy chủ HTTP nội bộ. Mặc định là `127.0.0.1`.                                                                                    |
| `THRD_MARKETING_PORT`                  | Cổng nội bộ. Mặc định là `3000`.                                                                                                         |
| `THRD_MARKETING_DATA_DIR`              | Thư mục lưu dữ liệu. Mặc định là `~/.thrd-marketing`. Máy chủ và worker cùng dùng thư mục trên một máy.                                  |
| `THREADS_APP_ID`, `THREADS_APP_SECRET` | Thông tin ứng dụng Meta có quyền Threads cơ bản và xuất bản.                                                                             |

Đặt reverse proxy HTTPS trước máy chủ nội bộ. Đăng ký chính xác
`<THRD_MARKETING_ORIGIN>/oauth/threads/callback` trong Meta và chạy
`thrd marketing serve`. Mở trang `/`, tạo workspace và lưu khóa chủ sở hữu được
hiển thị một lần. Kết nối tài khoản Meta thử, kiểm tra tên `@tài_khoản`, rồi tạo
chiến dịch và soạn bài. Lưu thư mục dữ liệu trên ổ bền vững và giới hạn quyền truy
cập của tiến trình vận hành vì thư mục có thông tin kết nối Meta.

## Kết nối trợ lý và worker

Ở trang **Kết nối trợ lý**, chọn một tài khoản và tạo khóa. Quyền mặc định là
đọc, tạo và sửa bản nháp. Chủ workspace có thể cấp thêm quyền hoặc thu hồi khóa.
Cấu hình `THRD_MARKETING_URL` và `THRD_MARKETING_TOKEN` khi chạy
`thrd marketing mcp` qua stdio hoặc `thrd marketing <operation> --input '<JSON object>' --json`.
Dùng `workspace.status` hoặc `marketing_workspace_status` để kiểm tra quyền và
lấy ID chiến dịch. [Ví dụ tiếng Việt cho Skill + CLI và MCP](../skills/threads/references/usage.md)

Tạo một khóa riêng có quyền **Xuất bản (worker)** cho tài khoản cần đăng. Đặt
`THRD_MARKETING_WORKER_TOKEN` bằng khóa đó và chạy `thrd marketing worker` với
cùng `THRD_MARKETING_DATA_DIR`. Dùng `--once` để xử lý một lượt các lịch đến hạn.
Khi lịch hiện **Cần kiểm tra trên Threads**, đối chiếu trên tài khoản trước khi
đăng lại. Worker giữ lịch sử và dừng gửi lại khi kết quả xuất bản chưa xác định.

Dùng URL theo dõi trong bản nháp trước khi duyệt. Bảng báo cáo phân biệt phiên
đến, lượt mở app và lần gửi tin đầu thành công.
[Hợp đồng Betterwithan](BETTERWITHAN_ATTRIBUTION.md) · [Kịch bản nghiệm thu và pilot](MARKETING_PILOT.md)
