#!/usr/bin/env bash
# Tải chrome-headless-shell (kênh Stable, Chrome for Testing) vào ./browser — chỉ Linux x64.
# Dùng unzip hệ thống vì trình giải nén của @puppeteer/browsers lỗi trên một số bản Node mới.
set -euo pipefail
cd "$(dirname "$0")/.."
json=$(curl -fsSL https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json)
url=$(node -e 'const j=JSON.parse(process.argv[1]);console.log(j.channels.Stable.downloads["chrome-headless-shell"].find(d=>d.platform==="linux64").url)' "$json")
ver=$(node -e 'console.log(JSON.parse(process.argv[1]).channels.Stable.version)' "$json")
rm -rf browser && mkdir -p browser
curl -fsSL "$url" -o browser/chs.zip
unzip -q browser/chs.zip -d browser && rm browser/chs.zip
echo "chrome-headless-shell $ver -> $(ls -d "$PWD"/browser/*/chrome-headless-shell)"
