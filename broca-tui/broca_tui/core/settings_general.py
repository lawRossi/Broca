"""基础配置分区的字段表：与 Web ``GeneralConfigPanel.vue`` 的六个区块一一对应。

区块顺序（= Web）：基础信息 → 执行引擎配置 → Agent 暂停 → Session Runner →
文件上传存储 → 搜索 API。每个字段都带 Web 的同一份文案（标签 / 单位 / 提示 /
枚举取值 / 最小值），界面层只负责摆控件。
"""

from __future__ import annotations

from typing import Iterable

from broca_tui.core.settings_spec import (
    EXECUTION_MODES,
    FETCH_PROVIDERS,
    LOG_LEVELS,
    SEARCH_PROVIDERS,
    STORAGE_BACKENDS,
    TOOL_EXECUTION_MODES,
    FieldSpec,
    Section,
)

__all__ = [
    "GENERAL_EXTRA",
    "GENERAL_FIELDS",
    "GENERAL_OMITTED",
    "GENERAL_SECTIONS",
    "iter_sections",
]


# ---------------------------------------------------------------------------
# 基础配置：六个区块（顺序 = Web GeneralConfigPanel.vue）
# ---------------------------------------------------------------------------

_BASE = Section(
    key="base",
    title="基础信息",
    hint="服务地址、数据库与日志路径（configs.json 顶层字段）",
    fields=(
        FieldSpec(
            "database_dir",
            "数据库目录",
            hint="会话、记忆等数据的存放目录",
            placeholder="如 ~/.broca/data",
        ),
        FieldSpec(
            "log_file",
            "日志文件",
            hint="Broca 运行时日志文件路径",
            placeholder="如 ~/.broca/logs/agent.log",
        ),
        FieldSpec(
            "log_level",
            "日志级别",
            kind="enum",
            hint="日志输出级别（DEBUG 最详细，CRITICAL 最少）",
            options=tuple((level, level) for level in LOG_LEVELS),
        ),
        FieldSpec(
            "llm_config_file",
            "LLM 配置文件",
            hint="LLM 提供商/模型配置所在文件（设置页「LLM 配置」分区编辑该文件）",
            placeholder="如 ~/.broca/configs/llm_config.json",
        ),
        FieldSpec(
            "socket_server_url",
            "SocketIO 服务地址",
            hint="TUI 客户端连接的 SocketIO 服务地址",
            placeholder="http://localhost:6666",
        ),
        FieldSpec(
            "api_server_url",
            "API 服务地址",
            hint="TUI 客户端调用的 REST API 服务地址",
            placeholder="http://localhost:9001",
        ),
    ),
)

_EXECUTION = Section(
    key="execution",
    title="执行引擎配置",
    hint="LLM 重试、工具执行超时、死循环检测等运行参数（configs.json 的 execution 分组）",
    fields=(
        FieldSpec(
            "execution.step_max_errors",
            "LLM 最大重试次数",
            kind="int",
            unit="次",
            minimum=1,
            hint="LLM 调用失败/限流时的最大重试次数",
        ),
        FieldSpec(
            "execution.llm_retry_delay",
            "LLM 重试间隔",
            kind="int",
            unit="秒",
            minimum=0,
            hint="两次 LLM 重试之间的等待时间",
        ),
        FieldSpec(
            "execution.tool_call_timeout",
            "工具执行超时",
            kind="float",
            unit="秒",
            minimum=1,
            hint="普通工具调用超时时间（assign_task 除外）",
        ),
        FieldSpec(
            "execution.agent_pause_min_timeout",
            "暂停最短时长",
            kind="int",
            unit="秒",
            minimum=1,
            hint="agent_pause / /pause 的暂停时长下限：传更小的 timeout 会被抬到该值，不传则按该值暂停",
        ),
        FieldSpec(
            "execution.llm_timeout",
            "LLM 请求超时",
            kind="float",
            unit="秒",
            minimum=1,
            hint="LLM 流式请求总超时（含外层等待）",
        ),
        FieldSpec(
            "execution.llm_first_chunk_timeout",
            "LLM 首块超时",
            kind="int",
            unit="秒",
            minimum=5,
            hint="等待 LLM 返回首块内容的超时时间",
        ),
        FieldSpec(
            "execution.dead_loop_window",
            "死循环判定窗口",
            kind="int",
            unit="步",
            minimum=2,
            hint="最近 N 步工具调用完全相同时判定为死循环",
        ),
        FieldSpec(
            "execution.message_queue_size",
            "消息队列容量",
            kind="int",
            unit="条",
            minimum=1,
            hint="Agent 消息队列最大消息数",
        ),
        FieldSpec(
            "execution.permission_request_timeout",
            "权限请求超时",
            kind="int",
            unit="秒",
            minimum=10,
            hint="等待用户授权/拒绝的超时时间，超时后自动拒绝。服务端消息缓存 TTL 会据此自动对齐",
        ),
        FieldSpec(
            "execution.agent_query_timeout",
            "用户问答超时",
            kind="int",
            unit="秒",
            minimum=30,
            hint="ask_user 等待用户回答的超时时间，超时后返回错误。服务端消息缓存 TTL 会据此自动对齐",
        ),
        FieldSpec(
            "execution.max_parallel_tools",
            "最大并行工具数",
            kind="int",
            unit="个",
            minimum=1,
            hint="并行模式下同时执行的工具数量上限",
        ),
        FieldSpec(
            "execution.tool_execution_mode",
            "工具执行模式",
            kind="enum",
            options=TOOL_EXECUTION_MODES,
            hint="parallel 为并行执行（默认），serial 为串行执行（修改后需重启后端生效）",
        ),
        FieldSpec(
            "execution.execution_mode",
            "Agent 执行模式",
            kind="enum",
            options=EXECUTION_MODES,
            hint="non_blocking 为非阻塞执行（默认），blocking 为阻塞执行（修改后需重启后端生效）",
        ),
    ),
)

_AGENT_PAUSE = Section(
    key="pause",
    title="Agent 暂停",
    hint=(
        "显式暂停（agent_pause 工具 / /pause 命令）与后台命令完成通知；不存在任何自动暂停"
        "（configs.json 的 execution 分组，修改后对新启动的 session 生效）"
    ),
    fields=(
        FieldSpec(
            "execution.agent_pause_enabled",
            "启用暂停机制",
            kind="bool",
            hint="关闭后 agent_pause 工具与 /pause 命令都会被拒绝，agent 状态永不进入 paused",
        ),
        FieldSpec(
            "execution.bash_background_auto_notify",
            "后台完成通知",
            kind="bool",
            hint=(
                "bash 后台命令结束时自动产生一条完成通知（当作普通 AGENT_NOTIFY，可唤醒暂停；"
                "每条命令会多一次 LLM 调用）。关闭后暂停中的等待只能靠超时结束"
            ),
        ),
    ),
)

_RUNNER = Section(
    key="runner",
    title="Session Runner",
    hint="子进程心跳、IPC 背压、日志 GC 等运行参数（configs.json 的 execution 分组，修改后需重启后端生效）",
    fields=(
        FieldSpec(
            "execution.max_concurrent_runners",
            "最大并发 Runner 数",
            kind="int",
            unit="个",
            minimum=1,
            hint="同时运行的 Session Runner 子进程数量上限",
        ),
        FieldSpec(
            "execution.runner_heartbeat_interval",
            "心跳上报间隔",
            kind="int",
            unit="秒",
            minimum=1,
            hint="Runner 子进程向 Manager 上报心跳的间隔",
        ),
        FieldSpec(
            "execution.runner_heartbeat_timeout",
            "心跳超时阈值",
            kind="int",
            unit="秒",
            minimum=2,
            hint="超过此时间未收到心跳则判定 Runner 已崩溃（应 > 心跳间隔）",
        ),
        FieldSpec(
            "execution.runner_heartbeat_check_interval",
            "心跳巡检间隔",
            kind="int",
            unit="秒",
            minimum=1,
            hint="Manager 轮询检查所有 Runner 心跳状态的间隔",
        ),
        FieldSpec(
            "execution.runner_status_persist_interval",
            "状态落库间隔",
            kind="int",
            unit="秒",
            minimum=1,
            hint="心跳状态写入数据库的最小时间间隔（避免频繁写库）",
        ),
        FieldSpec(
            "execution.runner_ipc_queue_size",
            "IPC 队列上限",
            kind="int",
            unit="条",
            minimum=1,
            hint="每个 Session 的 IPC 消息队列上限，队列满时按背压策略丢弃",
        ),
        FieldSpec(
            "execution.runner_log_gc_days",
            "日志保留天数",
            kind="int",
            unit="天",
            minimum=1,
            hint="Per-session Runner 日志目录的 GC 保留天数",
        ),
        FieldSpec(
            "execution.runner_log_gc_interval",
            "日志 GC 间隔",
            kind="int",
            unit="秒",
            minimum=60,
            hint="Runner 日志目录 GC 任务的轮询间隔",
        ),
    ),
)

_STORAGE = Section(
    key="storage",
    title="文件上传存储",
    hint="配置文件上传的 S3 兼容存储后端（configs.json 的 storage 分组，修改后即时生效）",
    fields=(
        FieldSpec(
            "storage.backend",
            "存储后端",
            kind="enum",
            options=STORAGE_BACKENDS,
            hint="选择存储后端以启用文件上传功能（留空 = 不启用）",
        ),
        # ---- Cloudflare R2（storage.backend == cloudflare 时展示）----
        FieldSpec(
            "storage.cloudflare_account_id",
            "Account ID",
            group="cloudflare",
            placeholder="Cloudflare Account ID",
            hint="Cloudflare Dashboard → R2 → 概览页面查看",
        ),
        FieldSpec(
            "storage.cloudflare_access_key_id",
            "Access Key ID",
            group="cloudflare",
            placeholder="API Token Access Key ID",
            hint="Cloudflare Dashboard → R2 → 管理 API 令牌",
        ),
        FieldSpec(
            "storage.cloudflare_secret_access_key",
            "Secret Access Key",
            group="cloudflare",
            placeholder="API Token Secret Access Key",
            secret=True,
            hint="与 Access Key ID 成对使用，保存后即时生效",
        ),
        FieldSpec(
            "storage.cloudflare_bucket",
            "Bucket 名称",
            group="cloudflare",
            placeholder="upload",
            hint="留空默认使用 upload",
        ),
        FieldSpec(
            "storage.cloudflare_public_url",
            "公开访问域名",
            group="cloudflare",
            placeholder="可选，留空自动生成 https://<bucket>.<account>.r2.dev",
            hint="自定义公开访问域名（如使用 Cloudflare 自定义域名时填写）",
        ),
        # ---- Supabase S3（storage.backend == supabase 时展示）----
        FieldSpec(
            "storage.supabase_url",
            "Project URL",
            group="supabase",
            placeholder="如 https://xxx.supabase.co",
            hint="Supabase Dashboard → Settings → API → Project URL",
        ),
        FieldSpec(
            "storage.supabase_s3_access_key_id",
            "S3 Access Key ID",
            group="supabase",
            placeholder="S3 Access Key ID",
            hint="Supabase Dashboard → Storage → Settings → S3 Credentials",
        ),
        FieldSpec(
            "storage.supabase_s3_access_key_secret",
            "S3 Secret Access Key",
            group="supabase",
            placeholder="S3 Secret Access Key",
            secret=True,
            hint="与 S3 Access Key ID 成对使用，保存后即时生效",
        ),
        FieldSpec(
            "storage.supabase_bucket",
            "Bucket 名称",
            group="supabase",
            placeholder="upload",
            hint="留空默认使用 upload",
        ),
    ),
)

_SEARCH = Section(
    key="search",
    title="搜索 API",
    hint=(
        "web_search / web_fetch 工具使用的搜索服务配置"
        "（configs.json 的 search 分组，修改后对新启动的工具调用生效）"
    ),
    fields=(
        FieldSpec(
            "search.default_search_provider",
            "默认搜索 Provider",
            kind="enum",
            options=tuple((value, value) for value in SEARCH_PROVIDERS),
            hint="web_search 工具未指定 provider 时使用",
        ),
        FieldSpec(
            "search.default_fetch_provider",
            "默认抓取 Provider",
            kind="enum",
            options=tuple((value, value) for value in FETCH_PROVIDERS),
            hint="web_fetch 工具未指定 provider 时使用",
        ),
        FieldSpec(
            "search.tavily_api_key",
            "Tavily API Key",
            secret=True,
            placeholder="tvly-...",
            hint="在 https://tavily.com 获取，用于 web_search (provider=tavily)",
        ),
        FieldSpec(
            "search.anysearch_api_key",
            "AnySearch API Key",
            secret=True,
            placeholder="as_sk_...",
            hint="在 https://anysearch.com 获取（可选，匿名可用但限速更低）",
        ),
        FieldSpec(
            "search.anysearch_api_base_url",
            "AnySearch API 地址",
            placeholder="https://api.anysearch.com",
            hint="AnySearch API 基础地址，留空使用默认值",
        ),
    ),
)

#: 基础配置的六个区块（**顺序即界面顺序**）。
GENERAL_SECTIONS: tuple[Section, ...] = (
    _BASE,
    _EXECUTION,
    _AGENT_PAUSE,
    _RUNNER,
    _STORAGE,
    _SEARCH,
)

#: 基础配置展示的全部字段（区块展开；含 storage 的条件字段）。
GENERAL_FIELDS: tuple[FieldSpec, ...] = tuple(
    spec for section in GENERAL_SECTIONS for spec in section.fields
)

#: 基础配置分区中**不展示**的字段 + 理由（必须覆盖全部未展示的 wire key）。
_SEARCH_OVERRIDE = "search.* 的本地服务覆盖项（仅 VS Code 用），TUI 无消费方"
GENERAL_OMITTED: dict[str, str] = {
    "search.api_server_url": _SEARCH_OVERRIDE,
    "search.database_dir": _SEARCH_OVERRIDE,
    "search.llm_config_file": _SEARCH_OVERRIDE,
    "search.log_file": _SEARCH_OVERRIDE,
    "search.log_level": _SEARCH_OVERRIDE,
    "search.socket_server_url": _SEARCH_OVERRIDE,
}

#: Web 面板展示、但**没进生成字段表**（没有 ``data-testid``）的键 —— 本面板也展示，
#: 因此逐个登记来源，守卫测试按「生成表 ∪ EXTRA」核账。
GENERAL_EXTRA: dict[str, str] = {
    "execution.tool_execution_mode": "Web「执行引擎配置」区块的工具执行模式下拉",
    "execution.execution_mode": "Web「执行引擎配置」区块的 Agent 执行模式下拉",
    "storage.backend": "Web「文件上传存储」区块的存储后端下拉",
    "storage.cloudflare_account_id": "Web「文件上传存储」的 Cloudflare 分支",
    "storage.cloudflare_access_key_id": "Web「文件上传存储」的 Cloudflare 分支",
    "storage.cloudflare_secret_access_key": "Web「文件上传存储」的 Cloudflare 分支",
    "storage.cloudflare_bucket": "Web「文件上传存储」的 Cloudflare 分支",
    "storage.cloudflare_public_url": "Web「文件上传存储」的 Cloudflare 分支",
    "storage.supabase_url": "Web「文件上传存储」的 Supabase 分支",
    "storage.supabase_s3_access_key_id": "Web「文件上传存储」的 Supabase 分支",
    "storage.supabase_s3_access_key_secret": "Web「文件上传存储」的 Supabase 分支",
    "storage.supabase_bucket": "Web「文件上传存储」的 Supabase 分支",
    "search.default_search_provider": "Web「搜索 API」区块的默认搜索 Provider 下拉",
    "search.default_fetch_provider": "Web「搜索 API」区块的默认抓取 Provider 下拉",
}


def iter_sections() -> Iterable[Section]:
    """遍历基础配置的区块（供界面与测试复用）。"""
    return iter(GENERAL_SECTIONS)
