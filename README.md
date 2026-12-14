# 123Pan Web Helper

## Deploy trên Render
1. Giải nén thư mục này.
2. Tạo một repository GitHub mới và tải toàn bộ nội dung trong thư mục `123pan-web-helper` lên.
3. Vào Render → New → Blueprint, chọn repository đó.
4. Render đọc `render.yaml`, sau đó bấm Deploy.
5. Mở URL `.onrender.com` Render cấp.

## Giới hạn quan trọng
- Công cụ chỉ đọc metadata chia sẻ và gọi API tải chính thức của 123Pan.
- Không đăng nhập thay người dùng, không vượt xác thực và không tự tạo quyền tải.
- Nếu 123Pan trả mã 5112 hoặc yêu cầu đăng nhập, web sẽ báo lỗi đó.
- Gói Render miễn phí có thể ngủ khi không dùng; lần mở đầu tiên có thể chậm.
- Đây là bản thử nghiệm, chưa xác minh với link cụ thể của bạn.
