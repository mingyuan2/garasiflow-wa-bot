#!/usr/bin/env bash
# Pasang Invoice Raja Foodtray di VPS Ubuntu. Jalankan sebagai root.
set -euo pipefail
REPO="${REPO:-https://github.com/mingyuan2/garasiflow-wa-bot}"
BRANCH="${BRANCH:-raja-foodtray-invoice}"
APP=/opt/raja-foodtray-invoice
PORT="${PORT:-8790}"

export DEBIAN_FRONTEND=noninteractive
command -v git >/dev/null || { apt-get update -y; apt-get install -y git; }
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  apt-get update -y; apt-get install -y curl ca-certificates
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi

if [ -d "$APP/.git" ]; then git -C "$APP" fetch origin "$BRANCH"; git -C "$APP" reset --hard "origin/$BRANCH"
else git clone --depth 1 --branch "$BRANCH" "$REPO" "$APP"; fi
cd "$APP"
npm ci --omit=dev

if [ ! -f .env ]; then
  PIN="$(tr -dc 'a-z0-9' </dev/urandom | head -c 10)"
  printf 'APP_PIN=%s\nPORT=%s\n' "$PIN" "$PORT" > .env
  chmod 600 .env
fi

# Isi awal pengaturan (nama kontak dan rekening) bila diberikan lewat variabel lingkungan.
if [ ! -f data/db.json ] && [ -n "${WA_NAMA:-}${REK1:-}${REK2:-}" ]; then
  mkdir -p data
  node -e 'const e=process.env;require("fs").writeFileSync("data/db.json",JSON.stringify({settings:{perusahaan:"RAJA FOODTRAY",waNama:e.WA_NAMA||"Kontak",waNomor:e.WA_NOMOR||"",rekTonny:e.REK1||"Rekening 1",rekXue:e.REK2||"Rekening 2"},images:{},invoices:{},kiriman:[]}))'
fi

cat > /etc/systemd/system/raja-foodtray-invoice.service <<UNIT
[Unit]
Description=Invoice Raja Foodtray (pengirim WhatsApp)
After=network-online.target
Wants=network-online.target

[Service]
WorkingDirectory=$APP
EnvironmentFile=$APP/.env
ExecStart=$(command -v node) server.js
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now raja-foodtray-invoice
systemctl restart raja-foodtray-invoice
if command -v ufw >/dev/null && ufw status | grep -q 'Status: active'; then ufw allow "$(grep '^PORT=' .env | cut -d= -f2)/tcp"; fi

IP="$(hostname -I | awk '{print $1}')"
echo
echo "Selesai. Buka: http://$IP:$(grep '^PORT=' .env | cut -d= -f2)"
echo "PIN: $(grep '^APP_PIN=' .env | cut -d= -f2)"
echo "Lalu buka tab Pengaturan dan scan kode QR dengan WhatsApp."
