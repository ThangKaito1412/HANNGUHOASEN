#!/usr/bin/env bash
# Chạy ở máy phát triển (thư mục dự án): build web rồi đóng gói gọn để đưa lên VPS.
#   bash deploy/vps/dong-goi.sh   ->  deploy/vps/hoasen-vps.tar.gz
set -euo pipefail
cd "$(dirname "$0")/../.."
npm run build
OUT=deploy/vps/.goi
rm -rf "$OUT" && mkdir -p "$OUT/private/aistudio"
cp package.json package-lock.json server.ts "$OUT/"
cp -r server dist "$OUT/"
mkdir -p "$OUT/src/utils" && cp src/utils/speechText.ts "$OUT/src/utils/"   # server.ts dùng chung hàm bỏ số thứ tự
cp private/aistudio/*.json "$OUT/private/aistudio/"   # chỉ nội dung chữ; bỏ PDF/ảnh nặng không dùng
cp deploy/vps/Dockerfile deploy/vps/compose.yml "$OUT/"
tar -czf deploy/vps/hoasen-vps.tar.gz -C "$OUT" .
rm -rf "$OUT"
ls -la deploy/vps/hoasen-vps.tar.gz
