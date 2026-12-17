#!/usr/bin/env bash
# Cài nền tảng cho cert-app trên Ubuntu 24.04 (chạy với sudo)
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

# 1. Swap 2 GB
if ! swapon --show | grep -q /swapfile; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi
echo 'vm.swappiness=10' > /etc/sysctl.d/99-swappiness.conf && sysctl -p /etc/sysctl.d/99-swappiness.conf

# 2. nginx từ nginx.org (stable)
apt-get update
apt-get install -y curl gnupg2 ca-certificates lsb-release ubuntu-keyring
curl -fsSL https://nginx.org/keys/nginx_signing.key | gpg --dearmor --yes -o /usr/share/keyrings/nginx-archive-keyring.gpg
echo "deb [signed-by=/usr/share/keyrings/nginx-archive-keyring.gpg] http://nginx.org/packages/ubuntu $(lsb_release -cs) nginx" > /etc/apt/sources.list.d/nginx.list
printf "Package: *\nPin: origin nginx.org\nPin: release o=nginx\nPin-Priority: 900\n" > /etc/apt/preferences.d/99nginx

# 3. Node LTS từ NodeSource
curl -fsSL https://deb.nodesource.com/setup_lts.x | bash -

apt-get update
apt-get install -y nginx nodejs \
  libnss3 libatk1.0-0t64 libatk-bridge2.0-0t64 libcups2t64 libdrm2 libxkbcommon0 \
  libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 libasound2t64 \
  libpango-1.0-0 libcairo2 libxshmfence1 fonts-liberation

# User chạy app
id certapp >/dev/null 2>&1 || useradd --system --create-home --home-dir /opt/cert-app --shell /usr/sbin/nologin certapp
echo "nginx $(nginx -v 2>&1) | node $(node -v) | npm $(npm -v)"
