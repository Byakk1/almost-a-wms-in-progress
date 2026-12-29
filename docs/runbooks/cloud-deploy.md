# Cherry WMS 云端部署手册（阿里云轻量应用服务器 / ECS + Docker + Caddy）

本文档用于将 Cherry WMS（NestJS 后端 + React/Vite 前端）部署到与托管 PostgreSQL / Supabase（例如 `db.your-postgres-host.example.com`）同地域的 Linux 云服务器，支持：
- **先部署构建就绪、暂不启动运行**（`bash deploy/deploy.sh build`）
- **双模式入口无缝切换**：无域名时临时走 `:80` IP 验收，备好域名后仅改一行 `SITE_ADDRESS=wms.yourdomain.com` 即自动签发 Let's Encrypt HTTPS。

---

## 1. 服务器选型与安全组基线

- **地域**：选择与你阿里云托管 Supabase 实例**相同地域**（确保后端与 Postgres 之间往返延迟 1–5ms）。
- **规格**：阿里云轻量应用服务器或 ECS，`2C2G` 起步（推荐 `2C4G`，40GB+ 系统盘），系统选 Ubuntu 24.04 LTS 或 Alibaba Cloud Linux 3。
- **防火墙 / 安全组入方向**：
  - 仅放行：`22`（SSH，建议限制源 IP）、`80`（HTTP / ACME 证书签发）、`443`（HTTPS）。
  - **严禁对外网开放 `3001`（后端 API）或 `5432`**。
- **安装 Docker Engine & Compose v2**（Ubuntu 示例）：
  ```bash
  curl -fsSL https://get.docker.com | sudo sh
  sudo usermod -aG docker "$USER"
  # 重新登录后确认：
  docker --version && docker compose version
  ```

---

## 2. 拉取代码并准备环境变量（严禁提交进 Git）

```bash
git clone https://github.com/Byakk1/almost-a-wms-in-progress.git cherry-wms
cd cherry-wms

# 1. 准备后端生产环境变量（包含密钥，已被 .gitignore 屏蔽）
cp wms-backend/.env.example wms-backend/.env

# 2. 准备边缘代理与运行时配置（已被 .gitignore 屏蔽）
cp deploy/.env.example deploy/.env
```

编辑 `wms-backend/.env`，核对以下必填项：

```env
# 托管 PostgreSQL / Supabase 生产库连接串（必须启用 SSL；生产机不要设置 DATABASE_URL_TEST）
DATABASE_URL="postgresql://<USER>:<PASSWORD>@<DB_HOST>:5432/postgres?sslmode=require"

# 生产独立生成三个互不相同的 64 位随机密钥（不要复用开发机密钥）：
#   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
JWT_SECRET=<64-hex-chars-1>
JWT_REFRESH_SECRET=<64-hex-chars-2>

# 第三方凭据加密主密钥（AES-256-GCM，>= 32 字符；配置 Shippo / EasyPost / Shopify 实盘凭据前必填）：
CREDENTIALS_ENCRYPTION_KEY=<64-hex-chars-3>

# 正式开票前填写 GST/HST 税号（可选）
# BILLING_TAX_REG_NO=123456789RT0001
```

编辑 `deploy/.env`：

```env
# 阶段 A（暂无域名，IP 验收）：保持 :80
# 阶段 B（正式域名上线，自动 HTTPS）：改为你的域名，例如 wms.yourdomain.com
SITE_ADDRESS=:80

# Caddy 直连 backend 为 1 跳；若前方额外套了 Cloudflare Proxy / 阿里云 WAF，改为 2
TRUST_PROXY=1

# 账单与仓租快照时区（主干已完成负时区税率与库龄修复）
BILLING_TIMEZONE=America/Toronto
SNAPSHOT_TIMEZONE=America/Toronto

# 生产默认开启进程内定时任务与每日仓租快照（底层由 Postgres JobLock 分布式租约防重）
SNAPSHOT_JOB=on
# 可选：快照缺口或调度异常主动推送 Webhook（兼容 Slack / 飞书 / 钉钉 / 自定义回调）
# OPS_ALERT_WEBHOOK_URL=https://hooks.example.com/services/xxx
```

> **为什么不需要配置 `EXTRA_CORS_ORIGINS`？**
> 本部署包由 Caddy 同域托管 `/`（前端）与 `/api/*`（后端），浏览器请求天然同源；只有未来把前端拆到独立域名（如 Vercel）时才需在 `wms-backend/.env` 中设置 `EXTRA_CORS_ORIGINS=https://你的前端域名`。

---

## 3. 阶段一：仅部署构建就绪，暂不启动运行

执行前置校验 + 镜像构建（**不会启动任何容器，不会对外监听端口**）：

```bash
bash deploy/deploy.sh build
```

该命令会依次：
1. 校验 Docker/Compose、`wms-backend/.env`、`DATABASE_URL`、两个 JWT 密钥长度（≥ 32）且互不相同；
2. 构建 `wms-backend`（基于 `tsconfig.build.json` 稳定产出 `dist/main.js`，匹配 `Dockerfile` 入口）与 `wms-frontend` 生产静态包镜像；
3. 停留在“镜像已就绪、容器未运行”状态。

---

## 4. 阶段二：准备上线时一键启动与验收

当你决定正式运行服务时：

```bash
# 1. 启动 backend + frontend + caddy
bash deploy/deploy.sh up

# 2. 执行上线冒烟验收（核对 /api/v1/health=200、/api/docs=404、前端 /=200）
bash deploy/deploy.sh smoke

# 如需随时停机（保留 Caddy 证书卷，不删任何数据）
bash deploy/deploy.sh down
```

### 从 `:80` 切换为正式域名自动 HTTPS
1. 在 DNS 服务商（阿里云 DNS / Cloudflare）添加 A 记录：`wms.yourdomain.com -> 你的云服务器公网 IP`；
2. 将 `deploy/.env` 中的 `SITE_ADDRESS=:80` 改为 `SITE_ADDRESS=wms.yourdomain.com`；
3. 执行 `bash deploy/deploy.sh up`（Caddy 自动向 Let's Encrypt 申请并自动续期证书，同时把 HTTP 80 自动 308 跳转至 HTTPS 443）。

---

## 5. 上线后待办备忘（按需后续开启）

1. **每日数据库备份（高优先级）**：托管 PostgreSQL 若无托管 PITR，请使用内置备份容器（`docker compose -f docker-compose.prod.yml --profile backup up -d`）或按 [backup-and-restore.md](./backup-and-restore.md) 配置每日 `pg_dump` + 异地同步，并定期在空库执行恢复演练。
2. **每日仓租快照与缺口告警**：代码与生产编排默认开启 `SNAPSHOT_JOB=on`（由 Postgres `JobLock` 分布式租约防重），每日 `00:05` 自动拍取日快照、`00:30` 自动执行 `storage.snapshot.audit` 7 天连续性巡检；一旦缺失将自动发布置顶站内告警公告，并推送至 `OPS_ALERT_WEBHOOK_URL`（如已配置）。仅当你改用宿主机外部 `cron` / Task Scheduler 运行 `take-storage-snapshot.ts` 时，才需设为 `SNAPSHOT_JOB=off`（详见 [backup-and-restore.md](./backup-and-restore.md)）。
3. **多区域仓库结构化地址**：确保生产库中所有需要本土自动计税的仓库（如加拿大/澳新示例仓）均采用 `CC/REGION/City` 结构化地址前缀（例如 `CA/ON/Toronto`、`AU/VIC/Melbourne`）。
4. **版本化 SQL 增量升级（Migration Ledger）**：升级已有生产库时，严禁手工翻查文件名！请先备份数据库，再运行 `node scripts/migrate-sql.mjs status --allow-prod` 检查待执行脚本，随后运行 `node scripts/migrate-sql.mjs up --allow-prod`（由 `_cherry_sql_migrations` 版本表自动追踪已执行的 SQL 与 SHA-256 校验和，确保零遗漏、零重复）；在干净测试库可直接运行 `node scripts/bootstrap-clean-db.mjs`（自动回放全部 `prisma/sql/*.sql`、登记迁移账本并执行 `check-schema-parity.ts` 零漂移校验）。
