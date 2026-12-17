#!/usr/bin/env bash
# Sinh cấu hình nginx từ danh sách IP Cloudflare:
#  - /etc/nginx/cloudflare-realip.conf: lấy IP thật người dùng từ CF-Connecting-IP
#  - /etc/nginx/cloudflare-geo.conf: $from_cloudflare = 1 nếu KẾT NỐI GỐC đến từ Cloudflare
#    (dùng $realip_remote_addr vì real_ip đã thay $remote_addr bằng IP người dùng)
set -euo pipefail
v4=$(curl -fsS https://www.cloudflare.com/ips-v4); v6=$(curl -fsS https://www.cloudflare.com/ips-v6)
{
  echo "# Tự sinh bởi update-cloudflare-ips.sh — $(date -u +%F)"
  for ip in $v4 $v6; do echo "set_real_ip_from $ip;"; done
  echo "real_ip_header CF-Connecting-IP;"
} > /etc/nginx/cloudflare-realip.conf
{
  echo "geo \$realip_remote_addr \$from_cloudflare {"
  echo "    default 0;"
  echo "    127.0.0.1 1;"
  for ip in $v4 $v6; do echo "    $ip 1;"; done
  echo "}"
} > /etc/nginx/cloudflare-geo.conf
rm -f /etc/nginx/cloudflare-allow.conf
nginx -t && systemctl reload nginx
