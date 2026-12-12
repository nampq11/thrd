# Đo lượt bắt đầu trò chuyện của Betterwithan

## Pilot Betterwithan: đo trong Umami

Pilot dùng Umami hiện có của Betterwithan để đo chuyển đổi theo từng bài.
Dùng liên kết theo dõi do thrd tạo: `utm_campaign` là mã chiến dịch và
`utm_content` là mã bài. Đối chiếu lượt đến trong báo cáo UTM và hai sự kiện
`open-app`, `first_message_sent` theo thuộc tính `campaign-code`, `post-code`.
Dùng thrd để xem lịch, trạng thái và kết quả xuất bản.

Xem [bước 8 trong kịch bản nghiệm thu](MARKETING_PILOT.md#nghiệm-thu-tích-hợp)
và [issue #12](https://github.com/nampq11/thrd/issues/12).
Pilot không cần cấu hình collector, relay, token tích hợp, ID phiên riêng hay báo cáo
chuyển đổi trong thrd. Phần dưới chỉ dùng khi triển khai riêng collector của thrd.

## Collector của thrd (tùy chọn, ngoài pilot)

Chủ workspace cấu hình hai origin `https://betterwithan.com` và
`https://app.betterwithan.com` trong thrd. Dùng token tích hợp một lần hiển thị để
cấu hình biến bí mật trên máy chủ Betterwithan. Betterwithan gửi JSON tới
`POST /api/marketing/attribution/events` với `Authorization: Bearer <token>`.
Gửi `{ "event": "connection_check" }` để xác nhận kết nối. Tạo lại token vô hiệu
hóa token cũ và yêu cầu xác nhận kết nối lại.

Chọn link thuộc origin landing đã cấu hình trong bản nháp. Link do thrd tạo giữ
đường dẫn và các tham số khác, rồi gắn `utm_source=threads`,
`utm_medium=organic_social`, `utm_campaign=<campaignCode>` và
`utm_content=<postCode>`. Các mã gắn với bài và giữ nguyên khi sửa bản nháp.
Fixture ghi lại URL của hai origin, phiên mẫu và payload tương ứng.
[Fixture v1](fixtures/betterwithan-attribution-v1.json)

### Tích hợp Betterwithan với collector

1. Ở `apps/web`, đọc mã từ URL đủ bốn tham số UTM và tạo UUID v4 ngẫu nhiên dành
   riêng cho phiên landing. Giữ UUID trong phiên để tải lại, chuyển `vi`/`en` và
   retry dùng cùng một giá trị. Gửi `landing_arrival` một lần qua relay cùng origin
   do Betterwithan vận hành. Relay chỉ forward `landing_arrival` và `open_app`,
   kiểm tra cấu trúc, giới hạn tần suất và giữ token phía máy chủ.
2. Nối các tham số UTM và `thrd_visit=<visitId>` vào link qua `wayIn(lang)` cùng
   với `lang=vi` hoặc `lang=en`. Khi người dùng bấm mở app, gửi `open_app` qua
   relay với `keepalive` để điều hướng không ngắt request. Giữ cách hoạt động cũ
   cho lượt truy cập không có mã. [Hàm dựng link hiện tại](https://github.com/nampq11/betterwithan.com/blob/36846a43021c4baaa2f8ea6d73f4e63557654fe8/apps/web/src/lib/way-in.ts)
3. Ở `apps/app`, nhận mã và UUID từ link rồi giữ qua bước onboarding trong phiên
   app. Xóa các tham số đo lường khỏi thanh địa chỉ sau khi đọc để chúng không
   xuất hiện trong referrer. Khi gửi lượt đầu của một cuộc trò chuyện mới, chuyển
   riêng metadata đó cho máy chủ Betterwithan, song song với giao thức chat.
4. Ở `apps/server`, ghi `first_message_sent` sau khi lượt đầu của cuộc trò chuyện
   mới đã được lưu và nhận vào hàng đợi thành công. Gửi metadata từ máy chủ, dùng
   cùng UUID khi retry, và bỏ sự kiện cho lượt bị từ chối hoặc enqueue lỗi. Dùng
   outbox ghi bền vững để retry phần đo lường độc lập với kết quả chat. Giữ nguyên
   đường xử lý vault. [Điểm nhận lượt chat](https://github.com/nampq11/betterwithan.com/blob/36846a43021c4baaa2f8ea6d73f4e63557654fe8/apps/server/src/chat/chat.routes.ts)

Chỉ gửi `event`, `campaignCode`, `postCode` và `visitId`. UUID dành riêng cho đo
lường. Payload không mang nội dung, bản mã, ID tài khoản, ID cuộc trò chuyện hoặc
cookie đăng nhập. thrd chuẩn hóa UUID thành chữ thường trước khi băm và từ chối
mọi trường ngoài hợp đồng.
Mỗi sự kiện chỉ tính một lần cho mỗi phiên. Phiên chỉ thuộc một bài trong
workspace. Sự kiện app có thể đến trước sự kiện landing, ví dụ khi relay retry.

### Đọc báo cáo của collector

Số lần đến landing là mẫu số. Lượt mở app và lượt gửi tin đầu là số phiên đã đến
landing có sự kiện tương ứng. Tỷ lệ là lượt gửi tin đầu trên 100 phiên đến. Khi
đã xác nhận kết nối và chưa có dữ liệu, số đếm là `0` và tỷ lệ là `null` vì mẫu số
bằng 0. Trước khi xác nhận hoặc sau khi ngắt kết nối, trạng thái là `disconnected`
với các giá trị `null`. Lịch sử có lại sau khi xác nhận kết nối.
