# CI / 生产环境必需环境变量

> ⚠️ **重要：运行时已不再读取环境变量（纯文件驱动）。**
> `broca/configs.py` 与 `broca-web/backend/app/core/config.py` 都只从
> `configs.json` / `.env` 文件取配置，`os.environ` 会被静默忽略。
> 容器里注入 `BROCA_DATABASE_DIR` / `SQLITE_DATABASE_PATH` 等变量**不会生效**，
> 唯一例外是 `broca/alembic/env.py` 在**迁移**时把 `BROCA_DATABASE_DIR`
> 当兜底（优先级低于 `-x db_url=`）。
> 因此容器化部署请把配置落到文件：
> - `BROCA_CONFIG` → 一个真实的 `configs.json`（`database_dir` 决定 sessions.db 位置）
> - 后端 `.env` → `SQLITE_DATABASE_PATH` 决定 backend.db 位置
> - 迁移时显式传 `-x db_url=sqlite:///<目标库>`，否则会出现
>   「表建在一个库、运行时读写另一个库」。

CI 和容器化部署的推荐做法：把配置**写成文件**（`.env` + `configs.json`），
再用 `alembic -x db_url=...` 显式迁移。下表保留作历史参考，其中
`BROCA_ENV` / `BROCA_LLM_CONFIG` / `BROCA_DATABASE_DIR` 已不再被运行时读取。

## 必需变量

| 变量 | 值 | 说明 |
|------|-----|------|
| `BROCA_ENV` | `production` | 启用生产安全策略（JWT/CORS/log_level 校验） |
| `BROCA_CONFIG` | `/opt/broca/configs/configs.json` | 服务拓扑配置文件路径 |
| `BROCA_DATABASE_DIR` | `/opt/broca/data` | 数据库文件目录 |
| `BROCA_LLM_CONFIG` | `/opt/broca/configs/llm_config.json` | LLM 提供商配置 |
| `PORT` | `9000` | 后端 HTTP API 端口（开发 / worktree 用 9001） |
| `BROCA_SOCKETIO_PORT` | `6868` | SocketIO 端口（开发 / worktree 用 6666） |
| `JWT_SECRET` | `<from-secrets>` | JWT 签名密钥（64 位 hex） |
| `CORS_ALLOW_ORIGINS` | `https://your-domain.com` | 允许的跨域来源（逗号分隔） |
| `SQLITE_DATABASE_PATH` | `sqlite:////opt/broca/data/web.db` | Web 后端 SQLite 路径 |

## 可选变量

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `BROCA_SOCKETIO_ENABLED` | `true` | 是否启用内嵌 SocketIO |
| `BROCA_SOCKETIO_HOST` | `0.0.0.0` | SocketIO 绑定地址 |
| `DATABASE_TYPE` | `sqlite` | 数据库类型 (`sqlite` / `postgresql`) |
| `HOST` | `0.0.0.0` | HTTP 绑定地址 |

## 启动性能相关（由 litellm / 门禁脚本直读，不走 broca 配置体系）

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `LITELLM_LOCAL_MODEL_COST_MAP` | `True`（`broca/__init__.py` 里 `setdefault`） | litellm 在 import 时会同步 HTTP 拉取远程 model cost map（timeout=5s + 后台重试线程）。broca 默认改用 litellm 随包附带的本地价格表，避免每个进程启动多付 3~7s。需要最新价格表时显式设为 `False` |
| `BROCA_STARTUP_BUDGET_SCALE` | `1.0` | `scripts/perf/startup_budget.py` 的预算放大倍数。慢机器 / CI 若出现「耗时超预算但结构断言通过」，把它调大（如 `2.0`）而不是放宽预算常量 |

> 启动耗时门禁：`pnpm verify:startup`（= `poetry run python scripts/perf/startup_budget.py`）。
> 它同时做**结构断言**（`import broca_tui.app` 后 `sys.modules` 里不允许出现
> `litellm` / `openai` / `tokenizers` / `torch` / `boto3`）与**耗时预算**，
> 前者与机器快慢无关，是真正的防回归护栏。

## Docker / Kubernetes 示例

```yaml
# docker-compose.yml 片段
environment:
  BROCA_ENV: production
  BROCA_CONFIG: /opt/broca/configs/configs.json
  BROCA_DATABASE_DIR: /opt/broca/data
  BROCA_LLM_CONFIG: /opt/broca/configs/llm_config.json
  PORT: "9000"
  BROCA_SOCKETIO_PORT: "6868"
  JWT_SECRET: ${JWT_SECRET}
  CORS_ALLOW_ORIGINS: https://app.example.com
  SQLITE_DATABASE_PATH: sqlite:////opt/broca/data/web.db
```

## 生产 configs.json 模板

```json
{
    "socket_server_url": "http://localhost:6868",
    "api_server_url": "http://localhost:9000",
    "database_dir": "/opt/broca/data",
    "log_file": "/opt/broca/logs/agent.log",
    "log_level": "INFO",
    "llm_config_file": "/opt/broca/configs/llm_config.json"
}
```

> **注意**：`log_level` 设为 `DEBUG` 时会被强制降为 `INFO`（生产环境安全护栏）。
