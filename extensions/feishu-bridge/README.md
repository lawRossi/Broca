# 飞书桥接扩展（feishu-bridge）

把**飞书**里的文本消息单向转发给一个 Broca agent：飞书 WebSocket 长连接收消息 →
（过滤 / 去重）→ 内存队列 → Socket.IO 投递到指定 agent。

> ⚠️ **单向**：只做「飞书 → Broca」。不订阅 agent 的回复，也不会把回复写回飞书。
> 需要双向就在飞书侧另建应用机器人。

## 为什么是扩展而不是脚本

旧的一次性脚本 `feishu_broca_bridge.py` 把 `app_id` / `app_secret` / `agent_id` /
Socket.IO 地址全部硬编码在源码里，只能在终端手工 `python feishu_broca_bridge.py` 跑。
现在：

- **凭据与参数在扩展配置文件里**，改配置不用改代码、不用重新构建；
- **Socket.IO 地址默认取系统配置**（`configs.json` 的 `socket_server_url`）；
- **缺配置 / 缺依赖只影响本扩展**，后端其余接口照常；
- 状态可从 `GET /api/feishu-bridge/status` 查（含 `connected` / `pending` / `dropped` /
  `last_error`），不靠猜；
- **改配置不用重启后端**：守护每 5s 看一眼配置文件，合法就自动启动、变了就热重启、
  变成不合法就停机（详见 §3.1）。

## 1. 安装可选依赖

`lark-oapi` 是**可选依赖**，不在后端主依赖里（装不上时后端必须照常启动）。
它已在 `broca-web/backend/pyproject.toml` 声明为 extra、并已锁进 `poetry.lock`：

```bash
# 开发环境（仓库内）
cd broca-web/backend && poetry install --extras feishu

# 生产环境（~/.broca/venv，`broca service install` 装出来的那个）
BROCA_INSTALL_FEISHU=true broca service install
# 或者只补这一条（最快，装完 ≤30s 扩展自动连上，不用重启后端）：
~/.broca/venv/bin/pip install 'lark-oapi>=1.4,<2'
```

> `install.sh` **默认不装**这个 extra（保持安装轻量）；不装时扩展仍然可被发现、
> `/api/feishu-bridge/status` 仍可达，只是 `running:false`，并在 `reason` 里说明
> 「缺少可选依赖 lark-oapi」。装好后守护逻辑每 30s 重试一次，会**自愈**，无需重启。

## 2. 填配置

配置文件路径（与 `configs.json` 同目录）：

| 场景 | 路径 |
|------|------|
| 生产（`scripts/install.sh`） | `~/.broca/configs/extensions/feishu-bridge/configs.json` |
| 开发（`BROCA_CONFIG` / `configs.json`） | `<configs.json 所在目录>/extensions/feishu-bridge/configs.json` |

文件不存在时**自动按默认值生成**（第一次访问 status 就会落盘），随后手工填即可：

```json
{
  "app_id": "cli_xxxxxxxxxxxx",
  "app_secret": "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
  "agent_id": "agent_xxxxxxxxxxxxxxxx",
  "text_prefix": "[飞书消息] ",
  "dedup_max": 512,
  "queue_maxsize": 0,
  "client_id": "feishu_bridge",
  "socketio_url": ""
}
```

| 字段 | 必填 | 说明 |
|------|:----:|------|
| `app_id` | ✅ | 飞书开放平台 →「凭证与基础信息」→ App ID |
| `app_secret` | ✅ | 同上 → App Secret |
| `agent_id` | ✅ | **目标 agent 连 Socket.IO 时注册的 `client_id`（即 `Agent.agent_id`，`broca/session/models.py:407`）**。从 `GET /api/session/{session_id}/agents`（`api/session.py:216`）查，或从后端日志 `Agent <agent_id> connected to SocketIO`（`session_runner/runner.py:254`）抄。填错只影响本扩展（消息留队 + `last_error=unknown_receiver`） |
| `text_prefix` | | 拼在转发文本前，默认 `"[飞书消息] "` |
| `dedup_max` | | 去重集合上限，默认 512 |
| `queue_maxsize` | | 队列容量，`0` = 按 `dedup_max * 4` 推导 |
| `client_id` | | 本桥接连接 Socket.IO 时用的 `client_id`，默认 `feishu_bridge` |
| `socketio_url` | | 默认空 = 取系统配置（`configs.json` 的 `socket_server_url`）；显式填写则覆盖 |

> **`agent_id` 不是 agent 名字、也不是 session id** —— 它是 Socket.IO 上精确路由用的
> 客户端标识。该客户端不在线时，消息会**留在队列里**（`pending` 上涨、
> `last_error=unknown_receiver`），等它上线后补投。

飞书应用侧还需要：开启「事件订阅 → 接收消息 `im.message.receive_v1`」、把机器人拉进目标
群聊。"长连接"模式下无需公网回调地址。

## 3. 启停

扩展的**启停**与**配置**是两件事（状态在 `extensions.json`，配置在
`extensions/feishu-bridge/configs.json`）。切换开关不会冲掉你填的凭据。

未启用时后端不会装配任何后端路由；启用后后端启动即桥接，关闭后端即释放。

### 3.1 改配置 = 热加载（不用重启后端）

后端启动后会有一个热加载守护（`hot_reload`），**每 5s 只看一次文件的 `(mtime, size)`**
（不解析，所以坏文件不会刷日志）。判定规则：

| 磁盘上的配置 | 当前状态 | 动作 |
|---|---|---|
| 解析不了（JSON 语法错） | 没在跑 | 保持不跑，`reason` 说"配置文件损坏：…"。**修好文件即自动启动** |
| 解析不了 | 在跑 | **继续按旧配置跑**（一次手误不该把可用服务停掉），`config_error` 上报 |
| 合法但缺必填字段 | 在跑 | 停机（不能拿旧凭据假装正常） |
| 合法但缺必填字段 | 没在跑 | 保持不跑，`reason` 点名缺哪个字段 |
| 合法且与在跑的一致 | 在跑 | 什么都不做（否则等于每 5s 断一次线） |
| 合法但与在跑的不同 | 在跑 | **热重启**：停旧组件 → 用新凭据重启，在途/排队消息带到新队列 |
| 合法、没在跑（缺依赖 / 锁被占） | 没在跑 | 每 30s 重试一次，装完 `lark-oapi` 或另一个后端退出后自愈 |

想**立刻**生效不看 5s 窗口，用 `POST /api/feishu-bridge/reload`（脚本化改配置就用它）：

```bash
curl -s -X POST localhost:9001/api/feishu-bridge/reload | jq '{action,running,connected,config_error}'
# {"action":"started","running":true,"connected":false,"config_error":null}
```

需要重启后端的只剩**后端代码升级**：扩展启停开关（`extensions.json`）在运行期即装卸，
停用那一刻飞书桥接的 `/api/feishu-bridge/*` 与 WS 监听就一起消失，重新启用即回来。

## 4. 状态端点

```bash
curl -s localhost:9001/api/feishu-bridge/status | jq
```

| 字段 | 含义 |
|------|------|
| `configured` | 三个必填字段是否齐 |
| `running` | 配置合法**且**组件已启动（进程活着） |
| `connected` | Socket.IO 客户端**此刻真的连着**（`connection_info.connected`）。冷启动竞态下 `running:true, connected:false` 是正常形态 |
| `reason` | 没跑起来的原因（**配置文件损坏** / 缺哪个字段 / 缺依赖 / 锁被占 / 另一个实例在跑） |
| `config_error` | 文件级错误（`JSON 解析失败：Expecting ',' delimiter: line 2 column 35` 等）。**缺字段通常只是它的后果**，排障先看这里 |
| `config_stale` | `true` = 正在跑的还是旧配置（热加载 ≤5s 内会自己重启，或 `POST /reload`） |
| `hot_reload` | 热加载守护是否活着（`false` = 本次进程只能靠重启后端生效） |
| `app_id` | 掩码后的 App ID |
| `socketio_url` | **实际使用**的 Socket.IO 地址 |
| `agent_id` | 目标客户端 id |
| `agent_online` | 该 `client_id` 当前是否在 `get_clients()` 里（`null` = 后端还没起 Socket.IO，纯诊断） |
| `pending` | 未投递条数 = 队列长度 + 正在投递的那 1 条 |
| `dropped` | 因队列溢出被丢弃的累计条数（**不静默丢失**的护栏） |
| `last_error` | 最近一次失败原因（`unknown_receiver` / `not_connected` / `ack_timeout` / 异常类名） |
| `config_path` | 配置文件绝对路径 |

## 5. 排障

| 症状 | 原因 / 处理 |
|------|------------|
| `configured:false`，`config_error` 非 null | **JSON 语法错**（多/少一个引号是高频）。按 `config_error` 给的 line/column 改，存盘后 ≤5s 自动热启动 |
| `configured:false`，`config_error` 为 null，`reason` 含字段名 | 配置缺字段。按 `config_path` 打开文件补上（存盘后自动热启动） |
| `reason` 含 `lark-oapi` / `lark_oapi` | 没装可选依赖：`poetry install --extras feishu` |
| `reason` 含 `another instance holds the lock` | 已有另一个后端进程（dev `--reload` / 多 worker）持锁。这是**特性**：飞书侧去重是进程内的，多实例会双投递 |
| `agent_online:false` 长期不变 | `agent_id` 写错，或目标 agent 没启动。从 `GET /api/session/{id}/agents` 重抄 |
| `last_error: unknown_receiver` | 同一条消息被服务端判为「查无此人」，已**留队**重试；修好 `agent_id` 后重启后端即可（旧消息不会自动补投，见下） |

日志里可见：

- `Feishu bridge started: app_id=cli_ab…, socketio=http://…, agent=…`（**只出现一次**）
- `Feishu → Broca: <文本前 100 字>`（投递成功）
- `Feishu → Broca routing failed (<reason>), kept in queue`（留队）

## 6. 三条必须知道的行为边界

1. **只做单向转发**：飞书 → Broca。回复不会写回飞书。
2. **重连由 `SocketIOClient` 自动完成**（含**首次连接失败**也会退避重试）：后端和
   Socket.IO 谁先起都可以，最长退避 10s。
3. **内存队列在后端重启时清空**：`pending` 归零，重启前的积压**不补投**（非目标，不做
   队列持久化）。需要不丢消息请用别的方式（例如先落库）。
   注意区别：**配置热重启**（改凭据/agent_id）会把手里的在途 + 排队消息带到新队列，
   只有真·后进程序列才丢。

## 7. 开发

```bash
# 后端测试（在仓库根执行，用到 broca-web/backend 的依赖）
poetry run pytest extensions/feishu-bridge/backend/tests -q

# 热加载 / 诊断回归（改配置不重启后端的那套）
poetry run pytest extensions/feishu-bridge/backend/tests/test_hot_reload.py -q

# 运行中的后端（dev 端口 9001；本机请求免鉴权）
curl -s localhost:9001/api/feishu-bridge/status | jq
```

约定：**模块顶层不得 import `lark_oapi`** —— 只能出现在 `FeishuWsWorker.start()` 内部。
否则没装依赖的机器上 `router` 根本不会装配，`/status` 变成 404，而它本该是「报告缺依赖」的入口。
