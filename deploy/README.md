# Deploy (CI/CD)

| Repo | CI (mỗi push/PR) | CD (push lên `master` hoặc Run workflow) |
|---|---|---|
| veterinary-clinic-backend | typecheck, eslint, unit test, build, migration, e2e | image `ghcr.io/veterinary-clinic-system/veterinary-clinic-backend` → `deploy.sh api` |
| worker | typecheck, test, build | image `ghcr.io/veterinary-clinic-system/worker` → `deploy.sh worker` |
| veterinary-clinic-ai | pip install, compileall, import thử | image `ghcr.io/veterinary-clinic-system/veterinary-clinic-ai` → `deploy.sh ai` |
| veterinary-clinic-web | typecheck, test, build | Cloudflare Pages tự build nhánh `master` |
| veterinary-clinic-mobile | tsc, expo lint | `eas update` lên channel `preview` (production: Run workflow) |

Máy chủ **không build nữa**: GitHub Actions build image, đẩy lên GHCR, rồi SSH vào EC2 / VPS
chạy `git pull` repo backend + `bash deploy/deploy.sh <service>`. Script kéo image mới, thay
đúng một container (`--no-deps`), chờ healthcheck; lỗi thì in log và làm job đỏ. Migration
vẫn tự chạy khi container api khởi động (`npm run start:prod`).

## Kiến trúc khuyến nghị (EC2 + Neon + Cloudflare R2 + Cloudflare Tunnel)

- **Compute (EC2 / VPS Ubuntu):** chạy Docker Compose (`redis`, `api`, `worker`, `ai`,
  `cloudflared`). Chỉ cần mở cổng `22` (SSH) trong Security Group.
- **Database (Neon PostgreSQL 16 – Singapore `ap-southeast-1`):** dùng **Direct connection
  string** (không có `-pooler`) đặt vào `DATABASE_URL` trong `prod.env` (không bật profile
  `local-db`).
- **Storage (Cloudflare R2):** đặt `S3_ENDPOINT=https://<ACCOUNT_ID>.r2.cloudflarestorage.com`,
  `S3_REGION=auto`, `S3_BUCKET`, `S3_PUBLIC_BASE_URL=https://media.<domain>`,
  `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`.
- **HTTPS / WebSocket (Cloudflare Tunnel):** đặt `COMPOSE_PROFILES=cloudflare`, `TRUST_PROXY=1`,
  `CLOUDFLARE_TUNNEL_TOKEN=<token>`. Trong Cloudflare Zero Trust → Tunnels → Public Hostname,
  trỏ `api.<domain>` về `http://api:3000`.

## Cài đặt một lần

1. **Chuẩn bị máy chủ EC2 Ubuntu mới** (chỉ chạy một lần sau khi SSH vào máy chủ):
   ```bash
   ssh -i KHANH02.pem ubuntu@56.10.188.150
   # Hoặc copy deploy/setup-ec2.sh lên máy chủ rồi chạy:
   bash setup-ec2.sh
   ```
   Script tự cài Docker + Docker Compose plugin, tạo 2 GB swap (quan trọng nếu dùng EC2 1 GB
   RAM như `t3.micro`/`t2.micro`), và tạo thư mục `~/vcms`.
2. **Khoá SSH & Secret/biến trên GitHub** — đặt ở cấp organization `veterinary-clinic-system`
   (Settings → Secrets and variables → Actions) để cả ba repo dùng chung:
   - Secret `LIGHTSAIL_SSH_KEY`: toàn bộ nội dung file `.pem` (ví dụ `KHANH02.pem`).
   - Variable `LIGHTSAIL_HOST`: `56.10.188.150` (IP public / Elastic IP của EC2).
   - Variable `LIGHTSAIL_USER` (tuỳ chọn, mặc định `ubuntu`).
   - Variable `VCMS_DIR` (tuỳ chọn, mặc định `~/vcms/veterinary-clinic-backend`): thư mục
     chứa `docker-compose.prod.yml` trên máy chủ.

   Chưa đặt `LIGHTSAIL_SSH_KEY`/`LIGHTSAIL_HOST` thì job deploy chỉ ghi chú "bỏ qua", không đỏ.
3. **Máy chủ** phải `git pull` được repo backend không cần nhập mật khẩu (deploy key hoặc
   credential đã lưu), và repo ở nhánh `master` không có sửa đổi cục bộ.
4. **Cập nhật các dịch vụ bên ngoài** khi đổi domain API / Media:
   - **Cloudflare Pages (`veterinary-clinic-web`):** `VITE_API_BASE_URL=https://api.<domain>/api/v1`
     (và `VITE_MEDIA_BASE_URL=https://media.<domain>` nếu phục vụ ảnh tĩnh từ R2) → redeploy.
   - **Mobile (Expo EAS):** cập nhật `EXPO_PUBLIC_API_BASE_URL` qua `eas env:update` rồi đẩy
     OTA `eas update`. (Cần secret `EXPO_TOKEN` của repo mobile cho CI.)
   - **SePay (`my.sepay.vn`):** đổi Webhook URL sang `https://api.<domain>/api/v1/billing/sepay/webhook`.
5. (Tuỳ chọn) GitHub → repo → Settings → Environments → `production`: bật *Required
   reviewers* nếu muốn duyệt tay trước mỗi lần deploy.

Lần deploy đầu tiên nên chạy backend trước: nó kéo `docker-compose.prod.yml` mới (có dòng
`image: ghcr.io/...`). `deploy.sh` từ chối chạy nếu service chưa trỏ vào GHCR.

## Rollback

Mỗi image có hai tag: `latest` và SHA của commit. Ghim bản cũ trong `prod.env`, ví dụ
`API_IMAGE=ghcr.io/veterinary-clinic-system/veterinary-clinic-backend:<sha>`, rồi chạy
`bash deploy/deploy.sh api` trên máy chủ (cần `docker login ghcr.io` bằng token
`read:packages` nếu không chạy qua Actions). Xoá dòng đó để quay về `latest`.
