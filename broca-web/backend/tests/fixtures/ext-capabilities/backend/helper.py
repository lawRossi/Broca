"""ext-capabilities 的兄弟模块 —— 供 ``backend/extension.py`` 用 load_sibling_module 加载。

存在的意义：证明「多文件后端扩展」不需要把实现塞进 ``extension.py``，也不需要往
``sys.path`` 里加扩展目录。
"""

#: 由 ``GET /api/capabilities/ping`` 原样返回（证明这个文件真的被加载了）
PING_VALUE = {"from": "helper", "pong": True}
