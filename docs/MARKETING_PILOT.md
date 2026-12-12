# Nghiệm thu và pilot Betterwithan

Đây là kịch bản cho issue #13. Pilot thực tế cần một workspace thử nghiệm, quyền
Meta trên tài khoản Threads thử và quyền xem Umami của Betterwithan để nghiệm thu
đo lường. Có thể chạy bước 1–7 trước bước 8. Ghi kết quả sau từng lượt.
[Issue #13](https://github.com/nampq11/thrd/issues/13) · [Đo chuyển đổi với Umami](BETTERWITHAN_ATTRIBUTION.md#pilot-betterwithan-đo-trong-umami)

## Nghiệm thu tích hợp

1. Khởi động ứng dụng bằng `thrd marketing serve`. Mở trang `/`, tạo workspace
   múi giờ `Asia/Ho_Chi_Minh`, kết nối một tài khoản Threads thử và xác nhận đúng
   tên `@tài_khoản` trên web. Xác nhận một hồ sơ sản phẩm, rồi tạo một chiến dịch
   thử. Cấp khóa trợ lý với quyền mặc định qua **Kết nối trợ lý**. Tách khóa worker
   có quyền `post.publish` trên tài khoản thử và chạy `thrd marketing worker`.
2. Chạy kịch bản một lần từ MCP rồi lặp lại từ Agent Skill + CLI với workspace
   hoặc chiến dịch thử riêng. Đặt `THRD_MARKETING_URL` và `THRD_MARKETING_TOKEN`
   cho từng lần. Với MCP, khởi chạy `thrd marketing mcp` và gọi
   `marketing_workspace_status`. Với CLI, dùng `thrd marketing workspace.status
--input '<JSON object>' --json` với `workspaceId` và `accountId` thực tế. Kiểm
   tra đúng tài khoản và quyền đọc, tạo và sửa nháp.
3. Tạo ba nháp bằng `marketing_draft_create` hoặc
   `thrd marketing draft.create --input '<JSON object>' --json`. Dùng ba khóa
   idempotency khác nhau. Gửi lại yêu cầu thứ nhất với cùng khóa và nội dung.
   Kiểm tra ID trả về giống nhau và tổng số vẫn là ba. Lưu ID, `revision`,
   `editUrl` và `contentRevision` của từng nháp.
4. Mở nháp thứ nhất bằng `editUrl` trên web, sửa nội dung và lưu. Nếu nháp dùng
   link Betterwithan, đặt link trong trường **Liên kết** rồi chọn **Dùng URL theo
   dõi** trước khi duyệt. Đọc lại từ phía agent còn lại. Nội dung và revision phải
   trùng với trang xem trước. Thử thao tác bằng revision cũ trên một nháp thử và
   kiểm tra máy chủ trả `REVISION_CONFLICT` khi khóa có quyền tương ứng.
5. Duyệt nháp thứ nhất từ bản xem trước trên web. Chọn **Hẹn giờ** lúc 20:00 ngày
   thử theo `Asia/Ho_Chi_Minh`. Kiểm tra qua web và agent có đúng một bài đã hẹn,
   hai nháp, đúng tài khoản và đúng `contentRevision` đã duyệt. Nếu chọn ngày
   `2030-01-15`, giờ tương ứng là `2030-01-15T13:00:00Z`. Hãy chọn ngày thực tế
   cho lượt có xuất bản.
6. Xác nhận khóa mặc định bị từ chối nếu yêu cầu duyệt hoặc hẹn giờ. Thu hồi khóa
   trợ lý trên web rồi thử lại thao tác đọc từ MCP và CLI. Kiểm tra hai đường đều
   nhận `UNAUTHENTICATED`. Thử đọc workspace thứ hai bằng khóa còn hoạt động của
   workspace đầu tiên và xác nhận bị từ chối.
7. Với tài khoản thử, chờ worker xuất bản, lưu ID, permalink, giờ dự kiến và giờ
   đăng. Tắt và khởi động lại worker để kiểm tra trạng thái bền vững. Mô phỏng mất
   phản hồi sau lệnh publish bằng publisher giả, kiểm tra worker đối chiếu trước
   khi retry và chuyển sang **cần kiểm tra** nếu chưa xác định được kết quả.
8. Nghiệm thu đo chuyển đổi trong Umami (#12). Xác nhận cả landing và app đang
   chạy bản có [Betterwithan PR #155](https://github.com/nampq11/betterwithan.com/pull/155).
   Không cần relay, token collector của thrd hay ID phiên riêng.
   - Dùng hai URL do thrd tạo, có cùng mã chiến dịch và hai mã bài khác nhau.
     Mở mỗi URL trong một phiên trình duyệt mới. Thử đổi VI/EN và chuyển từ
     `betterwithan.com` sang `app.betterwithan.com` qua onboarding; kiểm tra lượt
     đến, lượt mở app và lượt gửi đầu vẫn được quy về đúng bài.
   - Trên môi trường thử, dùng dữ liệu giả để thử gửi lỗi rồi gửi lại thành công.
     Kiểm tra lượt bị từ chối không ghi `first_message_sent`, còn lượt đầu
     được máy chủ xác nhận chỉ ghi một lần, kể cả khi gửi lại hoặc gửi
     thêm lượt. Tên nhập lúc onboarding được tính nếu đó là lượt đầu được
     chấp nhận; ghi rõ cách tính khi báo cáo.
   - Thử thêm một phiên không có UTM và một phiên bật Do Not Track. Phiên không
     có UTM vẫn dùng app bình thường và không được quy về bài nào. Khi bật
     Do Not Track, không ghi dữ liệu quy đổi theo bài.
   - Trong Umami, đối chiếu lượt đến theo UTM `campaign` và `content`; dùng
     `campaign-code` và `post-code` để đối chiếu `open-app` và
     `first_message_sent`. Không đưa nội dung chat, tên, ID tài khoản hoặc ID
     cuộc trò chuyện vào dữ liệu dùng để quy đổi theo bài.

## Pilot với người dùng

Tuyển năm người làm marketing chưa từng dùng CLI. Chuẩn bị tài khoản Threads thử,
quyền Meta và một máy chủ pilot có HTTPS. Đưa mỗi người đường dẫn, khóa thiết lập
và nhiệm vụ. Bắt đầu tính giờ khi họ mở link, dừng khi xác nhận đúng tài khoản,
đúng nháp và lịch xuất bản trên web. Đạt mục tiêu khi ít nhất 4/5 người hoàn thành
trong 15 phút. Ghi thời gian, điểm vướng và trường hợp cần hướng dẫn. Dùng mã
người tham gia thay cho thông tin cá nhân trong bảng kết quả.

Trong hai tuần, chạy sáu bài thử với hai cách mở đầu, ba bài mỗi cách. Giữ cùng mục
tiêu, CTA và trang đích. Chia cả hai cách mở đầu qua các khung giờ tương đương và
gán một mã bài riêng cho từng bài. Công bố kết quả quan sát theo từng bài và gộp
theo cách mở đầu. Với sáu bài, dùng kết quả để đặt giả thuyết cho lượt thử tiếp
theo.

| Chỉ số                          | Cách ghi                                                                                                                                                                                                                       |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Hoàn thành trong 15 phút        | Số người hoàn thành đúng trên 5 người tham gia                                                                                                                                                                                 |
| Phiên đến, mở app, gửi tin đầu  | Số tuyệt đối từ Umami theo từng bài và cách mở đầu                                                                                                                                                                                      |
| Lượt gửi đầu trên 100 phiên đến | Chỉ tính khi số phiên có lượt gửi đầu và số phiên đến đo được trên cùng phạm vi. Nếu không, ghi chưa đủ dữ liệu.                                                                                                                       |
| Dùng lại tuần 2                 | Số người tham gia quay lại và tự hẹn ít nhất một bài trong tuần 2                                                                                                                                                              |
| Đăng đúng giờ                   | Số bài được đăng từ giờ hẹn đến 5 phút sau giờ hẹn, chia số bài đến hạn và chưa hủy. Kèm giờ dự kiến, giờ thực tế và lỗi của từng bài. Lấy từ `publishing` và `publication` trong `report.read` hoặc bảng **Báo cáo** trên web |

Ghi rõ bài chưa có dữ liệu đo lường, bài chưa tới hạn và sự cố phải đối chiếu. Không ghi dữ liệu thiếu thành 0. Lưu
kết quả nghiệm thu cùng ngày chạy, hai đường agent đã thử, ID bài và phiên bản
đã duyệt. Người phụ trách pilot xác nhận số liệu sau tuần 2.
