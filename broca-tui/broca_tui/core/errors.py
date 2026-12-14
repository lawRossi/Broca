"""错误消息清洗 —— broca_tui 内的**唯一**实现。

重构前有 4 份近似复制（``chat_store`` / ``agent_store`` / ``session_store`` /
``crew_store``），各自演化后对同一条后端错误的呈现已不一致。所有 store 必须引用本模块，
不得再新增第二份实现（``tests/test_architecture.py::test_error_cleaning_single_definition``
守卫这条边界）。
"""

import json
import re

__all__ = ["clean_error_message", "is_not_found_error"]


def clean_error_message(raw: str) -> str:
    """从 API 错误文本中提取用户可读的错误信息，避免 JSON 原文暴露到 toast。

    处理格式：
    - "Client error 400 for POST /path: {\\"detail\\":\\"msg\\"}"
    - "API error 400: some message"
    - Raw JSON: {"detail": "msg"}
    """
    if not raw:
        return raw
    # 尝试提取 JSON detail
    json_match = re.search(r'\{.*"detail"\s*:\s*"([^"]+)".*\}', raw, re.DOTALL)
    if json_match:
        return json_match.group(1)
    # 尝试提取 "API error N: msg"
    api_msg_match = re.search(r"API error \d+: (.+)", raw)
    if api_msg_match:
        return api_msg_match.group(1).strip()
    # 尝试提取 "Client error N for METHOD path: body"
    client_msg_match = re.search(r"Client error \d+ for [A-Z]+ [^:]+:\s*(.+)", raw)
    if client_msg_match:
        body = client_msg_match.group(1).strip()
        if body.startswith("{"):
            try:
                parsed = json.loads(body)
                if isinstance(parsed, dict):
                    if "detail" in parsed:
                        detail = parsed["detail"]
                        return (
                            "; ".join(str(e) for e in detail)
                            if isinstance(detail, list)
                            else str(detail)
                        )
                    for key in ("message", "error", "msg"):
                        if key in parsed:
                            return str(parsed[key])
            except (json.JSONDecodeError, ValueError):
                pass
        return body
    return raw


def is_not_found_error(error: BaseException) -> bool:
    """该异常是否表示「资源不存在」（HTTP 404 / 本地查不到）。

    为什么需要它：落地决策要区分三种状态——「存在且属于本项目」/「明确不存在」/
    「不知道（网络抖动、5xx）」。后两者一旦混淆，一次网络错误就会把用户的
    「上次会话」记录抹掉、或者把 ``--session <id>`` 打成空态。

    认两种形态：``aiohttp.ClientResponseError`` 的 ``status=404``（生产 REST 客户端），
    以及 ``FileNotFoundError``（假后端 / 本地文件语义）。只按属性判断，因此 ``core/``
    不必 import ``aiohttp``。
    """
    if isinstance(error, FileNotFoundError):
        return True
    return getattr(error, "status", None) == 404
