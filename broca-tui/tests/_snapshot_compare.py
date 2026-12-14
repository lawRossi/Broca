"""跨 Textual 版本渲染快照对比（一次性验证脚本，不属于测试门禁）。

用法（在仓库根目录）::

    venv/bin/python broca-tui/tests/_snapshot_compare.py /tmp/snap_v7
    venv/bin/pip install --no-deps textual==8.2.8
    venv/bin/python broca-tui/tests/_snapshot_compare.py /tmp/snap_v8
    venv/bin/python broca-tui/tests/_snapshot_compare.py --diff /tmp/snap_v7 /tmp/snap_v8

每个场景用真实 App + Pilot 渲染，离线桩（FakeBackend）提供数据，
输出 SVG 与"纯文本投影"，用于对比升级前后的界面是否发生功能性变化。
"""

from __future__ import annotations

import asyncio
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import os
import tempfile

# 隔离 HOME（避免读取真实 ~/.broca 配置）
os.environ["HOME"] = tempfile.mkdtemp(prefix="broca-snap-home-")

from broca_tui import config as config_module  # noqa: E402
from broca_tui.api.client import APIClient  # noqa: E402
from broca_tui.app import BrocaTUIApp  # noqa: E402
from broca_tui.config import TUIConfig  # noqa: E402
from broca_tui.screens.chat import ChatScreen  # noqa: E402
from broca_tui.screens.crew_executions import CrewExecutionsScreen  # noqa: E402
from broca_tui.screens.session_list import CreateSessionDialog, SessionListScreen  # noqa: E402
from broca_tui.stores.chat_store import ChatStore  # noqa: E402
from broca_tui.widgets.dialogs.permission_dialog import PermissionDialog  # noqa: E402
from broca_tui.widgets.message.diff_viewer import DiffViewer  # noqa: E402
from conftest import FakeBackend  # noqa: E402

config_module._config_instance = TUIConfig()

BACKEND = FakeBackend()


async def _fake_request(self, method, path, params=None, data=None):
    return await BACKEND.request(method, path, params=params, data=data)


APIClient._request = _fake_request


async def _offline_connect(self, session_id, execution_id=None):
    self.session_id = session_id
    self.execution_id = execution_id
    self.connected = True
    try:
        await self._fetch_runner_status()
    except Exception:
        self.runner_alive = True
    self._notify_change(force=True)


ChatStore.connect = _offline_connect


async def _settle(pilot, predicate=None, attempts: int = 60):
    for _ in range(attempts):
        if predicate is None:
            break
        if predicate():
            break
        await pilot.pause(0.05)
    await pilot.pause(0.2)
    await pilot.pause(0.2)


def _text_projection(svg: str) -> str:
    """从 SVG 里抽取可见文字（每个 <text> 一行），用于跨版本功能性对比。"""
    chunks = re.findall(r"<text[^>]*>(.*?)</text>", svg, flags=re.S)
    lines = []
    for chunk in chunks:
        text = re.sub(r"<[^>]+>", "", chunk)
        text = (
            text.replace("&amp;", "&")
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", '"')
            .replace("&#160;", " ")
        )
        text = text.rstrip()
        if text:
            lines.append(text)
    return "\n".join(lines)


async def scenario_session_list(out: Path):
    app = BrocaTUIApp()
    async with app.run_test(size=(140, 45)) as pilot:
        await _settle(pilot, lambda: isinstance(app.screen, SessionListScreen)
                      and len(app.screen.query("#session-sess-alpha")) > 0)
        svg = app.export_screenshot(title="session_list")
        return svg


async def scenario_chat(out: Path):
    app = BrocaTUIApp()
    async with app.run_test(size=(140, 45)) as pilot:
        await _settle(pilot, lambda: isinstance(app.screen, SessionListScreen))
        app.push_screen(ChatScreen(session_id="sess-alpha"))
        await _settle(
            pilot,
            lambda: isinstance(app.screen, ChatScreen)
            and len(app.screen.query("#turn-area")) > 0
            and len(app.screen.query_one("#turn-area").children) == 2,
        )
        return app.export_screenshot(title="chat")


async def scenario_create_dialog(out: Path):
    app = BrocaTUIApp()
    async with app.run_test(size=(140, 45)) as pilot:
        await _settle(pilot, lambda: isinstance(app.screen, SessionListScreen)
                      and len(app.screen.query("#session-sess-alpha")) > 0)
        await pilot.click("#btn-create-session")
        await _settle(pilot, lambda: isinstance(app.screen, CreateSessionDialog)
                      and len(app.screen.query("#input-provider")) > 0)
        return app.export_screenshot(title="create_session_dialog")


async def scenario_crew_screen(out: Path):
    app = BrocaTUIApp()
    async with app.run_test(size=(140, 45)) as pilot:
        await _settle(pilot, lambda: isinstance(app.screen, SessionListScreen))
        app.push_screen(CrewExecutionsScreen(session_id="sess-alpha"))
        await _settle(pilot, lambda: isinstance(app.screen, CrewExecutionsScreen)
                      and len(app.screen.query("#status-filter")) > 0)
        return app.export_screenshot(title="crew_screen")


async def scenario_permission_dialog(out: Path):
    app = BrocaTUIApp()
    async with app.run_test(size=(140, 45)) as pilot:
        await _settle(pilot, lambda: isinstance(app.screen, SessionListScreen))
        dialog = PermissionDialog(
            message="执行 bash: rm -rf build/",
            request_id="req-1",
            sender_id="agent-main",
            request_type="tool",
        )
        app.push_screen(dialog)
        await _settle(pilot, lambda: len(app.screen.query("#btn-allow-once")) > 0)
        return app.export_screenshot(title="permission_dialog")


async def scenario_diff_viewer(out: Path):
    app = BrocaTUIApp()
    async with app.run_test(size=(140, 45)) as pilot:
        await _settle(pilot, lambda: isinstance(app.screen, SessionListScreen))
        app.push_screen(DiffViewer("x.py", "--- a/x.py\n+++ b/x.py\n@@ -1 +1 @@\n-old\n+new"))
        await _settle(pilot, lambda: len(app.screen.query(".diff-line")) > 0)
        return app.export_screenshot(title="diff_viewer")


SCENARIOS = {
    "session_list": scenario_session_list,
    "chat": scenario_chat,
    "create_session_dialog": scenario_create_dialog,
    "crew_screen": scenario_crew_screen,
    "permission_dialog": scenario_permission_dialog,
    "diff_viewer": scenario_diff_viewer,
}


async def capture(out_dir: Path):
    out_dir.mkdir(parents=True, exist_ok=True)
    import textual

    (out_dir / "_version.txt").write_text(textual.__version__)
    for name, fn in SCENARIOS.items():
        svg = await fn(out_dir)
        (out_dir / f"{name}.svg").write_text(svg)
        (out_dir / f"{name}.txt").write_text(_text_projection(svg))
        print(f"captured {name} ({len(svg)} bytes svg)")


def diff(a_dir: Path, b_dir: Path) -> int:
    import difflib

    va = (a_dir / "_version.txt").read_text()
    vb = (b_dir / "_version.txt").read_text()
    print(f"textual {va}  vs  {vb}\n")
    total_changed = 0
    for name in SCENARIOS:
        ta = (a_dir / f"{name}.txt").read_text()
        tb = (b_dir / f"{name}.txt").read_text()
        same = ta == tb
        print(f"[{'SAME' if same else 'DIFF'}] {name} (text lines {len(ta.splitlines())} vs {len(tb.splitlines())})")
        if not same:
            total_changed += 1
            for line in list(
                difflib.unified_diff(
                    ta.splitlines(), tb.splitlines(), "before", "after", lineterm="", n=1
                )
            )[:60]:
                print("   ", line)
    print(f"\n{total_changed} / {len(SCENARIOS)} 场景文本投影不同")
    return total_changed


if __name__ == "__main__":
    if sys.argv[1] == "--diff":
        diff(Path(sys.argv[2]), Path(sys.argv[3]))
    else:
        asyncio.run(capture(Path(sys.argv[1])))
