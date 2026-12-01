"""回归测试：飞书桥接的可选依赖（lark-oapi）必须「声明 + 锁定 + 装得上」。

背景（bug）：
    feishu-bridge 扩展启动时一直报
        feishu-bridge 未启动：缺少可选依赖 lark-oapi，请执行 `poetry install --extras feishu`
    排查发现是三个断点同时存在：
      1. `broca-web/backend/pyproject.toml` 里**已经**声明了
         `[project.optional-dependencies] feishu = ["lark-oapi>=1.4,<2"]`，但
      2. `broca-web/backend/poetry.lock` 从未重新生成（grep 不到 lark-oapi），
         于是照提示跑 `poetry install --extras feishu` 会先因 lock 过期失败；
      3. `scripts/install.sh` 用 `pip install <repo>/broca-web/backend` 装后端，
         **没带 `[feishu]` extra** —— 生产环境 `~/.broca/venv` 永远装不上，
         所以 dev 后端有桥接、`broca service` 起的生产后端没有。

修复：
    - 重新 `poetry lock`（把 lark-oapi 及其依赖锁进 lock，只增不升版本）；
    - `scripts/install.sh` 新增 `BROCA_INSTALL_FEISHU=true` 开关（默认不装，
      保持安装轻量；装不上也不影响后端启动），开启时按
      `broca-web/backend[feishu]` 安装；
    - 安装完成后的提示里给出「装完 ≤30s 自愈」的手动补装命令。

本文件锁定这三条，避免下次改 extra 时又悄悄退化成「只声明、装不上」。
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import tomllib
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
BACKEND_DIR = REPO_ROOT / "broca-web" / "backend"
PYPROJECT = BACKEND_DIR / "pyproject.toml"
LOCK = BACKEND_DIR / "poetry.lock"
INSTALL_SH = REPO_ROOT / "scripts" / "install.sh"

# install.sh 里负责「算出后端安装目标」的那段代码的锚点
_ANCHOR_START = "# 安装后端（broca-web/backend）依赖到虚拟环境"
_ANCHOR_END = 'info "安装后端依赖..."'


def _lock_package_block(lock_text: str, name: str) -> str | None:
    """从 poetry.lock 里抠出某个包的 `[[package]]` 段（找不到返回 None）。"""
    pattern = (
        r'\[\[package\]\]\nname = "' + re.escape(name) + r'"\n(.*?)(?=\n\[\[package\]\]|\Z)'
    )
    match = re.search(pattern, lock_text, re.S)
    return match.group(0) if match else None


def _backend_req_from_install_sh(feishu_env: str | None) -> str:
    """执行 install.sh 中「决定后端安装目标」的那段真实代码，返回 $BACKEND_REQ。

    不跑整个安装脚本（会碰 nginx / supervisor / 真实 venv），只抽取这段赋值逻辑，
    这样断言的是**脚本里的真代码**，而不是测试里复制的一份。
    """
    text = INSTALL_SH.read_text(encoding="utf-8")
    start = text.index(_ANCHOR_START)
    end = text.index(_ANCHOR_END, start)
    snippet = text[start:end]

    script = (
        "set -euo pipefail\n"
        "info(){ :; }\n"
        "warn(){ :; }\n"
        'PROJECT_ROOT="/repo"\n'
        f"{snippet}\n"
        'printf "%s" "$BACKEND_REQ"\n'
    )

    env = os.environ.copy()
    if feishu_env is None:
        env.pop("BROCA_INSTALL_FEISHU", None)
    else:
        env["BROCA_INSTALL_FEISHU"] = feishu_env

    proc = subprocess.run(
        ["bash", "-c", script], capture_output=True, text=True, env=env, timeout=60
    )
    assert proc.returncode == 0, f"install.sh 片段执行失败: {proc.stderr[-2000:]}"
    return proc.stdout.strip()


pytestmark = pytest.mark.skipif(
    not (PYPROJECT.is_file() and LOCK.is_file() and INSTALL_SH.is_file()),
    reason="仓库结构缺失（broca-web/backend 或 scripts/install.sh）",
)


class TestOptionalDependencyDeclared:
    """断点 1：extra 必须在 pyproject 里声明，且**不能**进主依赖。"""

    def test_feishu_extra_declares_lark_oapi(self):
        data = tomllib.loads(PYPROJECT.read_text(encoding="utf-8"))
        extras = data.get("project", {}).get("optional-dependencies", {})
        assert "feishu" in extras, "broca-web/backend 缺少 [project.optional-dependencies].feishu"

        joined = " ".join(extras["feishu"])
        assert "lark-oapi" in joined, f"feishu extra 里没有 lark-oapi：{joined}"
        assert ">=1.4" in joined, f"lark-oapi 版本下限被改动，检查是否与扩展实现兼容：{joined}"

    def test_lark_oapi_is_not_a_main_dependency(self):
        """可选依赖装不上时后端必须照常启动 → 不能写进主依赖。"""
        data = tomllib.loads(PYPROJECT.read_text(encoding="utf-8"))
        main_deps = " ".join(data.get("project", {}).get("dependencies", []))
        assert "lark" not in main_deps.lower(), (
            "lark-oapi 被写进了后端主依赖 —— 装不上时整个后端会起不来"
        )


class TestLockInSync:
    """断点 2：lock 里必须真有 lark-oapi，否则 `poetry install --extras feishu` 直接报错。"""

    def test_lockfile_contains_lark_oapi_marked_as_extra(self):
        block = _lock_package_block(LOCK.read_text(encoding="utf-8"), "lark-oapi")
        assert block, (
            "poetry.lock 里没有 lark-oapi —— 改了 extras 后忘记 `poetry lock`，"
            "照提示跑 `poetry install --extras feishu` 会因 lock 过期失败"
        )
        assert 'markers = "extra == \\"feishu\\""' in block or 'extra == "feishu"' in block, (
            f"lark-oapi 没有标记为 feishu extra，默认安装也会被带上：\n{block}"
        )
        assert "optional = true" in block, f"lark-oapi 在 lock 里不是 optional：\n{block}"

    def test_lockfile_declares_lark_runtime_deps(self):
        """lark-oapi 的运行时依赖要真的被解析出来（缺 pycryptodome 时 import 会炸）。"""
        block = _lock_package_block(LOCK.read_text(encoding="utf-8"), "lark-oapi") or ""
        for dep in ("pycryptodome", "requests", "websockets"):
            assert dep in block, f"lark-oapi 在 lock 里缺少依赖 {dep}：\n{block}"


@pytest.mark.skipif(shutil.which("bash") is None, reason="需要 bash")
class TestInstallScriptPassesExtra:
    """断点 3：生产安装脚本必须能把这个 extra 装上。"""

    def test_default_install_does_not_pull_the_extra(self):
        """默认保持轻量：不设开关时不能带上 [feishu]。"""
        req = _backend_req_from_install_sh(None)
        assert req == "/repo/broca-web/backend", f"默认安装目标被改了：{req}"

    def test_explicit_false_also_skips_the_extra(self):
        req = _backend_req_from_install_sh("false")
        assert "feishu" not in req, f"BROCA_INSTALL_FEISHU=false 仍带上了 extra：{req}"

    def test_enabling_flag_installs_backend_with_feishu_extra(self):
        req = _backend_req_from_install_sh("true")
        assert req == "/repo/broca-web/backend[feishu]", (
            "BROCA_INSTALL_FEISHU=true 没有把 [feishu] extra 传给 pip —— "
            "生产环境仍会缺 lark-oapi"
        )

    def test_script_documents_the_manual_install_hint(self):
        """不装 extra 时必须告诉用户怎么补（且说明装完会自愈）。"""
        text = INSTALL_SH.read_text(encoding="utf-8")
        assert "BROCA_INSTALL_FEISHU" in text, "install.sh 没有暴露 BROCA_INSTALL_FEISHU 开关"
        assert "lark-oapi" in text, "install.sh 的提示里没有给出手动补装 lark-oapi 的命令"
