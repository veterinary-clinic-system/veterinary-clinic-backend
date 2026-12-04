#!/usr/bin/env bash
# Cai dat mot lan cho may chu EC2 / VPS Ubuntu moi (Docker, Compose, 2 GB swap, thu muc ~/vcms).
# Chay voi tai khoan ubuntu co sudo:
#   bash setup-ec2.sh [repo-url]
set -euo pipefail

REPO_URL="${1:-https://github.com/veterinary-clinic-system/veterinary-clinic-backend.git}"
TARGET_DIR="${VCMS_DIR:-$HOME/vcms/veterinary-clinic-backend}"

echo "==> 1. Cap nhat goi co ban & cai Docker Engine + Compose plugin"
if ! command -v docker >/dev/null 2>&1; then
  sudo apt-get update
  sudo apt-get install -y ca-certificates curl git gnupg
  curl -fsSL https://get.docker.com | sudo sh
fi

if ! id -nG "$USER" | grep -qw docker; then
  sudo usermod -aG docker "$USER"
  echo "Da them $USER vao nhom docker (can dang nhap lai SSH hoac chay 'newgrp docker')."
fi

echo "==> 2. Tao 2 GB swap neu may chua co swap (tranh OOM tren EC2 1-2 GB RAM)"
if ! swapon --show | grep -q '/swapfile'; then
  if [[ ! -f /swapfile ]]; then
    sudo fallocate -l 2G /swapfile || sudo dd if=/dev/zero of=/swapfile bs=1M count=2048
    sudo chmod 600 /swapfile
    sudo mkswap /swapfile
  fi
  sudo swapon /swapfile
  if ! grep -q '^/swapfile ' /etc/fstab; then
    echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
  fi
  echo "Da bat 2 GB swap."
else
  echo "Swap da duoc bat san."
fi

echo "==> 3. Chuan bi thu muc $TARGET_DIR"
mkdir -p "$(dirname "$TARGET_DIR")"
if [[ ! -d "$TARGET_DIR/.git" ]]; then
  git clone "$REPO_URL" "$TARGET_DIR"
else
  git -C "$TARGET_DIR" pull --ff-only origin master
fi

echo
echo "==> Hoan tat cai dat nen tang!"
echo "Cac buoc tiep theo:"
echo "  1. Dang nhap lai SSH de nhan nhom docker (hoac chay: newgrp docker)"
echo "  2. cd $TARGET_DIR"
echo "  3. cp prod.env.example prod.env && nano prod.env   (dien DATABASE_URL Neon, R2, CLOUDFLARE_TUNNEL_TOKEN, ...)"
echo "  4. docker login ghcr.io -u <github-user>          (neu image GHCR dang private)"
echo "  5. docker compose --env-file prod.env -f docker-compose.prod.yml pull"
echo "  6. docker compose --env-file prod.env -f docker-compose.prod.yml up -d"
echo "  7. docker compose --env-file prod.env -f docker-compose.prod.yml ps"
