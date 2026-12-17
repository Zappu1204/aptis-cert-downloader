# cert-app: dán link → tải ảnh chứng chỉ Aptis 2481×3509

Web: **https://cert.cap2doc.app**. Người dùng dán link `credentials.britishcouncil.org/…?key=…` và nhận PNG A4 300 dpi.

## Kiến trúc
```
Người dùng → Cloudflare (proxy, SSL Full) → nginx :443 (chỉ nhận IP Cloudflare)
          → Node server.mjs 127.0.0.1:3000 → chrome-headless-shell (puppeteer-core)
```
- `render.mjs`: mở trang chứng chỉ, tách khung A4 (793.688×1122.52 CSS px), bỏ `transform: scale`, chụp với deviceScaleFactor 2481/793.688.
- `server.mjs`: hàng đợi có vé (`POST /api/jobs` → hỏi `GET /api/jobs/:id` → tải `/image`), render `RENDER_CONCURRENCY` ảnh song song (mặc định 1), tối đa `MAX_QUEUE` vé chờ (200), 10 vé/10 phút/IP, timeout 75 s/ảnh. Ảnh giữ trong RAM 5 phút, không ghi đĩa, không log link.
- Muốn render nhiều ảnh song song (VPS ≥ 2 GB RAM): thêm `Environment=RENDER_CONCURRENCY=2` vào `cert-app.service`, tăng `MemoryMax`, rồi `systemctl daemon-reload && systemctl restart cert-app`.
- Chrome tự tắt sau 5 phút rảnh để trả RAM (đỉnh khoảng 470 MB khi render).

## Việc cần làm một lần ngoài VPS
1. **Azure Portal** → VM → Networking → *Add inbound port rule*: TCP **443** và **80**, Source: Any (nginx tự chặn mọi IP không phải Cloudflare).
2. **Cloudflare** → cap2doc.app:
   - DNS → *Add record*: Type `A`, Name `cert`, IPv4 `<IP_VPS>`, **Proxied (đám mây cam)**.
   - SSL/TLS → Overview → chế độ **Full** (không chọn Flexible).

## Cài lại từ đầu trên VPS Ubuntu 24.04 mới
Từ máy có source (thư mục `cert-app`):
```bash
tar --exclude=node_modules --exclude=browser -czf /tmp/cert-app.tgz -C cert-app .
scp /tmp/cert-app.tgz deploy/provision.sh aptis:/tmp/
```
Trên VPS:
```bash
sudo bash /tmp/provision.sh                 # swap 2G, nginx (nginx.org), Node LTS (NodeSource), thư viện Chromium, user certapp
sudo mkdir -p /opt/cert-app && sudo tar -xzf /tmp/cert-app.tgz -C /opt/cert-app && sudo chown -R certapp:certapp /opt/cert-app
sudo apt-get install -y unzip
cd /opt/cert-app
sudo -u certapp -H env HOME=/opt/cert-app npm ci --omit=dev
sudo -u certapp -H env HOME=/opt/cert-app npm run install-browser
sudo install -m644 deploy/cert-app.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now cert-app

# nginx: cert tự ký + danh sách IP Cloudflare TRƯỚC khi bật config
sudo mkdir -p /etc/nginx/ssl
sudo openssl req -x509 -nodes -newkey rsa:2048 -days 3650 -subj "/CN=cert.cap2doc.app" \
  -keyout /etc/nginx/ssl/selfsigned.key -out /etc/nginx/ssl/selfsigned.crt
sudo install -m755 deploy/update-cloudflare-ips.sh /usr/local/sbin/
sudo rm -f /etc/nginx/conf.d/default.conf
sudo install -m644 deploy/nginx-cert-app.conf /etc/nginx/conf.d/cert-app.conf
sudo systemctl enable --now nginx; sudo /usr/local/sbin/update-cloudflare-ips.sh
echo "0 4 * * 1 root /usr/local/sbin/update-cloudflare-ips.sh >/dev/null 2>&1" | sudo tee /etc/cron.d/cloudflare-ips
```

## Cập nhật code
```bash
scp server.mjs render.mjs aptis:/tmp/ && ssh aptis 'sudo install -o certapp -g certapp -m644 /tmp/server.mjs /tmp/render.mjs /opt/cert-app/ && sudo systemctl restart cert-app'
```
Cập nhật Chrome (vài tháng một lần): `cd /opt/cert-app && sudo -u certapp -H env HOME=/opt/cert-app npm run install-browser && sudo systemctl restart cert-app`.

## Kiểm tra và xử lý sự cố
- Trạng thái: `systemctl status cert-app nginx`, `curl -s 127.0.0.1:3000/healthz` (số ảnh đang chạy/chờ, thời gian render trung bình).
- Log (chỉ ghi ok/fail và thời gian, không ghi link): `journalctl -u cert-app -f`.
- Lỗi "Không tìm thấy chứng chỉ": link sai/thu hồi, **hoặc** British Council đổi giao diện. Lúc đó cần sửa selector `[role=tabpanel] .certificate.a4 .certificate-inner` trong `render.mjs`.
- Lỗi "Ảnh ra sai kích thước" hoặc ảnh trắng: xem ghi chú trong `render.mjs`. Phải reset transform SAU khi đổi viewport, và phải chụp bằng cùng một CDP session.
- Chạy local trên Windows: `npm i`, sau đó chạy `CHROME_PATH="C:/Program Files/Google/Chrome/Application/chrome.exe" node server.mjs` → http://localhost:3000
