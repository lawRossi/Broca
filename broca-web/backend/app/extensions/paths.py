"""扩展根目录怎么算 —— 纯函数，不靠 `parents[N]` 猜。

两种布局（唯一的区别是 dev 仓库根有 `pnpm-workspace.yaml`）::

    dev :  backend_dir = <repo>/broca-web/backend
           parents[1] = <repo> 且 <repo>/pnpm-workspace.yaml 存在
           → <repo>/extensions

    prod:  backend_dir = <broca_home>/web/backend      （无 repo 标记）
           → <broca_home>/web/extensions   (= backend_dir.parent / "extensions")

为什么不能只用 `parents[1]`：它在 dev 下正好是 `<repo>`（对），在生产下是
`<broca_home>`（错，会去 `~/.broca/extensions` 找一个不存在的目录，于是**所有后端
扩展静默不发现**，而 dev / pytest 全绿）。`parents[0]` 反之。用 `pnpm-workspace.yaml`
作为 repo 标记即可确定性二选一。
"""

from pathlib import Path

#: 判定「这是开发仓库而不是安装布局」的标记文件
REPO_MARKER = "pnpm-workspace.yaml"

#: 扩展目录名（相对 repo 根 / `<broca_home>/web`）
EXTENSIONS_DIRNAME = "extensions"


def resolve_extensions_root(backend_dir: str | Path, explicit: str | Path | None = None) -> Path:
    """返回扩展根目录的绝对路径。

    Args:
        backend_dir: 后端代码目录（通常是 ``app.core.config.BACKEND_DIR``）。
        explicit: 显式配置（``BROCA_EXTENSIONS_DIR`` / ``Settings.extensions_dir``），
            优先级最高；空字符串视为未设置。

    Returns:
        扩展根目录（绝对路径）。目录存不存在由调用方判断，本函数不抛。

    """
    if explicit is not None:
        raw = str(explicit).strip()
        if raw:
            return Path(raw).expanduser().resolve()

    backend = Path(backend_dir).expanduser().resolve()
    parents = backend.parents
    if len(parents) > 1:
        repo_root = parents[1]
        if (repo_root / REPO_MARKER).exists():
            return repo_root / EXTENSIONS_DIRNAME

    return backend.parent / EXTENSIONS_DIRNAME
