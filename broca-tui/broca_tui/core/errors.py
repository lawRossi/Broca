"""错误消息清洗 —— broca_tui 内的**唯一**实现。

重构前有 4 份近似复制（``chat_store`` / ``agent_store`` / ``session_store`` /
``crew_store``），各自演化后对同一条后端错误的呈现已不一致。所有 store 必须引用本模块，
不得再新增第二份实现（``tests/test_architecture.py::test_error_cleaning_single_definition``
守卫这条边界）。
"""

import json
import re

__all__ = ["clean_error_message"]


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
