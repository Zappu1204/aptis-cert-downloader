# Aptis Certificate Downloader

Dán link chứng chỉ **British Council Aptis** (`credentials.britishcouncil.org/…?key=…`) và nhận ảnh PNG **2481 × 3509 px** (A4, 300 dpi) sắc nét để in.

🌐 Dùng ngay: **https://cert.cap2doc.app**

## Cách hoạt động
Trang chứng chỉ được dựng bằng HTML: ảnh nền A4 300 dpi, mã QR SVG, chữ và biểu đồ là lớp phủ HTML trong khung 793.688 × 1122.52 CSS px, rồi bị thu nhỏ bằng `transform: scale(...)`.
App mở trang bằng Chrome headless, tách khung chứng chỉ, bỏ phần thu nhỏ và chụp lại với `deviceScaleFactor = 2481 / 793.688`. Chữ, QR và biểu đồ được vẽ lại ở độ phân giải cao, không phải phóng to ảnh chụp màn hình.

- `render.mjs`: render bằng `puppeteer-core` + `chrome-headless-shell`.
- `server.mjs`: HTTP server không framework, hàng đợi 1 job, giới hạn tần suất theo IP.
- `public/index.html`: giao diện một trang.
- `deploy/`: script cài VPS Ubuntu, systemd, nginx sau Cloudflare. Xem [deploy/HUONG-DAN.md](deploy/HUONG-DAN.md).

## Chạy thử trên máy
```bash
npm install
# Linux: npm run install-browser   |   Windows/macOS: trỏ tới Chrome sẵn có
CHROME_PATH="C:/Program Files/Google/Chrome/Application/chrome.exe" node server.mjs
# mở http://localhost:3000
```

## Quyền riêng tư
Ảnh được tạo trong bộ nhớ và trả thẳng cho người dùng, không lưu lại. Server không ghi link (có `key`) vào log.

> Công cụ cá nhân, không liên quan tới British Council hay Accredible.

MIT License
