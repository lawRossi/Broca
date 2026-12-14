"""偏好持久化（``tui.json``）测试 —— 计划 Task 1.4 的五条 AC。

覆盖三层：

1. **取值域与默认值**：``display_mode`` 默认 ``concise``（对齐 Web
   ``packages/features/src/stores/preferences.ts:28``）。
2. **三态状态机**：``follow`` / ``light`` / ``dark`` 是纯函数，可脱离文件与终端单测；
   手动模式必须 detach —— 终端探测结果**不能**改写用户选择（G7 / F7）。
3. **文件层**：跨进程读回、非法内容容错、与 ``extensions.json`` 互不覆盖。

所有用例只碰 ``tmp_path``（``conftest._isolate_tui_home`` 已把 ``HOME`` 指向
fake home），不会读写真实的 ``~/.broca/``。
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from broca_tui.config import (
    get_preferences,
    get_preferences_path,
    save_preferences,
    update_preferences,
)
from broca_tui.core.preferences import (
    DEFAULT_DETECTED_THEME,
    DEFAULT_DISPLAY_MODE,
    DEFAULT_THEME_MODE,
    PREFERENCES_FILENAME,
    Preferences,
    apply_detected_theme,
    normalize_display_mode,
    normalize_theme_mode,
    read_preferences,
    select_theme_mode,
    set_display_mode,
    write_preferences,
)

PACKAGE_ROOT = Path(__file__).resolve().parent.parent


# ============================================================================
# 1. 默认值与取值域
# ============================================================================


def test_display_mode_defaults_to_concise():
    """首次启动（无文件 / 空对象）即「简洁」，且与 Web 的取值域一致（detail 不是 detailed）。"""
    assert DEFAULT_DISPLAY_MODE == "concise"
    assert DEFAULT_THEME_MODE == "follow"
    assert DEFAULT_DETECTED_THEME == "dark"

    for empty in (Preferences(), Preferences.from_dict({}), Preferences.from_dict(None)):
        assert empty.display_mode == "concise"
        assert empty.theme_mode == "follow"
        assert empty.detected_theme == "dark"
        assert empty.last_session_id is None

    # Web 侧 TypeScript 字面量必须是 "detail"；写成 "detailed" 就是跨端语义分叉
    assert normalize_display_mode("detail") == "detail"
    assert normalize_display_mode("detailed") is None
    assert normalize_theme_mode("FOLLOW") == "follow"
    assert normalize_theme_mode("system") is None


# ============================================================================
# 2. 三态状态机（follow / light / dark）
# ============================================================================


def test_manual_mode_is_not_overridden_by_probe():
    """手动选定 dark 后，终端探测到 light **不得**改写用户选择（G7 / F7）。"""
    manual = select_theme_mode(Preferences(), "dark")
    assert manual.theme_mode == "dark"
    assert manual.is_following is False

    after_probe = apply_detected_theme(manual, "light")
    assert after_probe == manual, "手动模式必须 detach：探测事件不能改任何字段"
    assert after_probe.theme_mode == "dark"
    assert after_probe.effective_theme == "dark"

    # 重启后读回仍然是手动 dark，不会被探测结果覆盖
    assert Preferences.from_dict(manual.to_dict()) == manual


def test_follow_mode_resumes_subscription():
    """切回 follow 即恢复订阅：立刻按上次探测结果渲染，并重新接受终端事件。"""
    # 1) follow 初始 → 探测到 light 会更新缓存
    prefs = Preferences()
    assert prefs.is_following is True
    prefs = apply_detected_theme(prefs, "light")
    assert prefs.detected_theme == "light"
    assert prefs.effective_theme == "light"

    # 2) 用户手动锁 dark → 不再跟随，但保留探测缓存
    prefs = select_theme_mode(prefs, "dark")
    assert prefs.is_following is False
    assert prefs.effective_theme == "dark"
    prefs = apply_detected_theme(prefs, "light")
    assert prefs.theme_mode == "dark"
    assert prefs.effective_theme == "dark"

    # 3) 改回 follow → 订阅恢复：下一次探测立刻生效
    prefs = select_theme_mode(prefs, "follow")
    assert prefs.is_following is True
    resumed = apply_detected_theme(prefs, "light")
    assert resumed.detected_theme == "light"
    assert resumed.effective_theme == "light"

    # 4) 非法模式不改写状态（设置屏误传值不能把用户设置搞坏）
    assert select_theme_mode(prefs, "nonsense") is prefs
    assert apply_detected_theme(prefs, "nonsense") is prefs


def test_follow_mode_keeps_detected_theme_as_render_source():
    """follow 模式不写死主题 id：渲染源是「上次探测结果」，探测失败时用它兜底。"""
    prefs = Preferences.from_dict({"theme_mode": "follow", "detected_theme": "light"})
    assert prefs.effective_theme == "light"
    # detected_theme 不接受 "follow"（它描述的是终端的明暗，不是模式）
    assert Preferences.from_dict({"detected_theme": "follow"}).detected_theme == "dark"


# ============================================================================
# 3. 文件层：往返、容错、跨进程
# ============================================================================


def test_display_mode_roundtrip(tmp_path):
    """「简洁 ⇄ 明细」写入后读回一致（重启保持）。"""
    path = tmp_path / "tui.json"
    prefs = set_display_mode(Preferences(), "detail")
    assert write_preferences(path, prefs) is True

    assert json.loads(path.read_text(encoding="utf-8"))["display_mode"] == "detail"
    assert read_preferences(path).display_mode == "detail"

    # 改回简洁同样落盘
    assert write_preferences(path, set_display_mode(prefs, "concise")) is True
    assert read_preferences(path).display_mode == "concise"

    # 非法值不写坏文件：merged 忽略它，盘上仍是原值
    prefs = set_display_mode(read_preferences(path), "detailed")
    assert prefs.display_mode == "concise"


def test_theme_roundtrip_persists_across_process(tmp_path):
    """真正跨进程：父进程写，子进程读回。防止「单例缓存假绿」。"""
    path = tmp_path / "tui.json"
    written = select_theme_mode(Preferences(), "light")
    assert write_preferences(path, written) is True

    code = (
        "import json, sys\n"
        "from broca_tui.core.preferences import read_preferences\n"
        "print(json.dumps(read_preferences(sys.argv[1]).to_dict(), ensure_ascii=False))\n"
    )
    env = dict(os.environ)
    existing = env.get("PYTHONPATH", "")
    # 必须让子进程用仓库里的 broca_tui（site-packages 可能是旧副本）
    env["PYTHONPATH"] = str(PACKAGE_ROOT) + (os.pathsep + existing if existing else "")
    result = subprocess.run(
        [sys.executable, "-c", code, str(path)],
        capture_output=True,
        text=True,
        env=env,
        timeout=60,
    )
    assert result.returncode == 0, result.stderr
    payload = json.loads(result.stdout.strip().splitlines()[-1])
    assert payload["theme_mode"] == "light"
    assert payload["display_mode"] == "concise"


def test_invalid_values_fall_back_to_defaults_without_raising(tmp_path):
    """非法内容一律回落默认且不抛异常（对齐后端 ``extensions/state.py`` 的容错方向）。"""
    path = tmp_path / "tui.json"

    cases = [
        '{"theme_mode":"nonsense","theme":42}',  # AC 里举的例子：未知枚举 + 未知字段
        "not json at all",
        "[]",
        '"a string"',
        "null",
        '{"theme_mode":123,"display_mode":[],"detected_theme":"follow","last_session_id":""}',
        '{"display_mode":"detailed"}',  # 近义但非法（Web 用 "detail"）
        "",
    ]
    for content in cases:
        path.write_text(content, encoding="utf-8")
        prefs = read_preferences(path)  # 不得抛异常
        assert prefs.theme_mode == "follow", content
        assert prefs.display_mode == "concise", content
        assert prefs.detected_theme == "dark", content
        assert prefs.last_session_id is None, content

    # 文件缺失同样回落默认
    assert read_preferences(tmp_path / "missing.json") == Preferences()
    # 单个字段坏掉不影响其它字段
    path.write_text(
        json.dumps({"theme_mode": "dark", "display_mode": 999, "last_session_id": "sess-1"}),
        encoding="utf-8",
    )
    partial = read_preferences(path)
    assert partial.theme_mode == "dark"
    assert partial.display_mode == "concise"
    assert partial.last_session_id == "sess-1"


def test_write_failure_returns_false_instead_of_raising(tmp_path):
    """写不进去（路径被目录占住）时返回 ``False``，启动流程不会被异常打断。"""
    blocked = tmp_path / "tui.json"
    blocked.mkdir()
    assert write_preferences(blocked, Preferences()) is False
    # 临时文件不应残留
    assert not list(tmp_path.glob(".tui.json.*.tmp"))


def test_preferences_path_is_under_fake_home():
    """``config.py`` 只负责拼路径：``~/.broca/configs/tui.json``，且 HOME 已被隔离。"""
    path = get_preferences_path()
    assert path.name == PREFERENCES_FILENAME
    assert path.parent.name == "configs"
    assert path.parent.parent.name == ".broca"
    # conftest 的 _isolate_tui_home 把 HOME 指向 tmp fake home
    assert Path(os.environ["HOME"]) in path.parents


def test_update_preferences_roundtrip_via_config_entry(tmp_path):
    """``config`` 的便捷入口：update → get 的读改写链路可用，且非法值不落盘。"""
    update_preferences(theme_mode="dark", display_mode="detail")
    prefs = get_preferences()
    assert prefs.theme_mode == "dark"
    assert prefs.display_mode == "detail"

    update_preferences(display_mode="detailed")  # 非法 → 保持原值
    assert get_preferences().display_mode == "detail"

    assert save_preferences(select_theme_mode(prefs, "follow")) is True
    assert get_preferences().theme_mode == "follow"


def test_preferences_and_extensions_state_are_independent():
    """``tui.json`` 与 ``extensions.json`` 完全分离：删任一只影响对应设置。"""
    configs_dir = get_preferences_path().parent
    configs_dir.mkdir(parents=True, exist_ok=True)
    extensions_path = configs_dir / "extensions.json"
    extensions_state = {"message-stats": {"enabled": False}}

    # 1) 写偏好，不应产生/改动 extensions.json
    update_preferences(theme_mode="light", display_mode="detail")
    assert not extensions_path.exists(), "写偏好不得顺带创建 extensions.json"

    extensions_path.write_text(json.dumps(extensions_state), encoding="utf-8")
    before = extensions_path.read_text(encoding="utf-8")

    # 2) 删掉 extensions.json → 偏好仍可读出
    extensions_path.unlink()
    prefs = get_preferences()
    assert prefs.theme_mode == "light"
    assert prefs.display_mode == "detail"

    # 3) 反过来：删掉 tui.json → 偏好回落默认，extensions.json 内容不受影响
    extensions_path.write_text(json.dumps(extensions_state), encoding="utf-8")
    get_preferences_path().unlink()
    assert get_preferences() == Preferences()
    assert json.loads(extensions_path.read_text(encoding="utf-8")) == extensions_state
    assert extensions_path.read_text(encoding="utf-8") == before


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ({"theme_mode": " LIGHT "}, "light"),
        ({"theme_mode": "Dark"}, "dark"),
        ({"theme_mode": None}, "follow"),
    ],
)
def test_theme_mode_normalization(raw, expected):
    """大小写与空白被归一化；``None`` 回落默认。"""
    assert Preferences.from_dict(raw).theme_mode == expected
