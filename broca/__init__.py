"""Broca - 轻量级 Agent 框架。

这里的模块级副作用只有一个：把 litellm 的 model cost map 默认切到本地副本。
原因见下方注释（必须在任何 ``import litellm`` 之前生效，所以放在包根）。
"""

import os as _os

# litellm 在 import 时会同步拉取远程 model cost map
# （https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json，
# timeout=5s + 后台重试线程）。国内网络下实测把 ``import litellm`` 从 1.5s 拉到 4.6~8.7s，
# 而 broca 的每个 agent / session-runner 子进程启动都要付一次这个成本。
# 这里默认改用 litellm 随包附带的本地副本（model_prices_and_context_window_backup.json）。
# 需要最新价格表时，显式设置环境变量覆盖：
#   LITELLM_LOCAL_MODEL_COST_MAP=False
_os.environ.setdefault("LITELLM_LOCAL_MODEL_COST_MAP", "True")
