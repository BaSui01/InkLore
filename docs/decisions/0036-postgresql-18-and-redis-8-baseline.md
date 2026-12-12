# ADR-0036：PostgreSQL 18 与 Redis 8 运行基线

- **状态**：Accepted
- **日期**：2026-12-13
- **决策者**：用户明确要求
- **关联任务**：INK-248
- **替代关系**：Supersedes ADR-0022（仅替代 PostgreSQL 17 主版本选择，单一 PG 权威、pgvector/pg_trgm 扩展及 Redis 缓存/限流/并发租约职责不变；同步将 Redis 主版本从 7 升级至 8）

## 背景（Context）

项目此前通过 ADR-0022 将数据库运行基线从 PG16 调整为 PostgreSQL 17，Redis 沿用 7.x。用户现要求将本地与编排基线统一升级至 PostgreSQL 18 与 Redis 8，并由全新初始化卷启动，无需保留旧开发库数据。

PostgreSQL 18 官方镜像（`pgvector/pgvector:pg18`，基于 Debian PG18）将 `PGDATA` 调整为 `/var/lib/postgresql/18/docker`、`VOLUME` 声明调整为 `/var/lib/postgresql`，不再使用旧版的 `/var/lib/postgresql/data`；同时跨主版本无法直接挂载既有 PG17 数据卷。

## 决策（Decision）

统一将 InkLore 的运行与编排基线升级为 **PostgreSQL 18（`pgvector/pgvector:pg18`）** 与 **Redis 8（`redis:8-alpine`）**：

1. **开发与生产编排**（`docker-compose.dev.yml`、`docker-compose.prod.yml`）：
   - PostgreSQL 镜像切换为 `pgvector/pgvector:pg18`，卷挂载调整为 `ai-novel-postgres-18:/var/lib/postgresql`，避免与旧 PG17 卷 `/var/lib/postgresql/data` 冲突或导致数据未落盘；
   - Redis 镜像切换为 `redis:8-alpine`，卷挂载为 `ai-novel-redis-8:/data`，保持 `--appendonly yes` 与健康检查。
2. **驱动与契约**：
   - Go 端继续使用 `github.com/jackc/pgx/v5`、`gorm.io/driver/postgres` 与 `github.com/redis/go-redis/v9`；
   - `00-CONTRACT-BASELINE.md` 与 `02-TECH-STACK-AND-NAMING-CONVENTIONS.md` 同步更新为 `PG18` 与 `Redis8`。
3. **历史记录保留**：
   - 已接受的 `ADR-0022` 原文保持不变。

## 备选方案（Alternatives）

| 方案 | 优点 | 缺点 | 为什么未采用 |
| --- | --- | --- | --- |
| A：保持 PG 17 + Redis 7 | 无需重建数据卷 | 不符合用户统一升级到 PG 18 + Redis 8 的要求 | 用户明确要求升级 |
| B：复用原 `ai-novel-postgres` 卷名直接切换 PG 18 | 卷名不变 | PG 18 不兼容 PG 17 磁盘格式且挂载路径已变为 `/var/lib/postgresql`，旧环境直接 `up` 会启动失败 | 存在启动失败与数据目录错位风险 |

## 后果（Consequences）

**正面**

- 开发与生产 Compose、基线文档统一到 PostgreSQL 18 与 Redis 8；
- 独立命名卷 `ai-novel-postgres-18` 与 `ai-novel-redis-8` 避免与旧 PG17/Redis7 卷混挂。

**负面 / 代价**

- 全新卷不包含旧 PG17 开发数据，需通过 `go run ./cmd/migrate -cmd up` 重新建表；既有生产或有留存需求的环境迁移前仍需先做 `pg_dumpall` 逻辑备份再导入新卷。

**需要长期承担的义务**

- 后续维护 PG 18 编排时须保留 `/var/lib/postgresql` 挂载约定，不能回退到 `/var/lib/postgresql/data`。

## 验证方式（Verification）

1. `docker compose -f docker-compose.dev.yml up -d --wait` 使 PG 18 与 Redis 8 均进入 `healthy`；
2. `psql` 确认 `PostgreSQL 18.x` 及 `vector`、`pg_trgm`、`pgcrypto` 扩展正常，`redis-server --version` 为 `8.x`；
3. `go run ./cmd/migrate -cmd up` 执行成功；
4. 后端 `GET /healthz` 与 `GET /readyz` 返回 `HTTP 200`（`database: ok`, `state: ready`）。
