"""槽名 / component token 名与 TS 契约的一致性（唯一来源在 ``@broca/ui``）。

TUI 侧的名字只能是**镜像**：`packages/ui/src/registry/tokens.ts` 是唯一来源。任何一边
新增/改名而另一边没跟上，界面就会出现「贡献点静默失效」——这类 bug 没法靠手工验收发
现，只能靠逐字比对。本用例直接解析 TS 源文件，不复制一份"看起来一样"的常量。
"""

from __future__ import annotations

import re
from pathlib import Path

from broca_tui.plugins import tokens as plugin_tokens

REPO_ROOT = Path(__file__).resolve().parents[2]
TOKENS_TS = REPO_ROOT / "packages" / "ui" / "src" / "registry" / "tokens.ts"


def _ts_array(source: str, name: str) -> list[str]:
    """从 ``export const NAME = [ 'a', 'b' ] as const`` 里取字符串项。"""
    match = re.search(rf"export const {name} = \[(.*?)\]\s*as const", source, re.S)
    assert match is not None, f"{TOKENS_TS} 里找不到 {name}"
    return re.findall(r"'([^']+)'", match.group(1))


def test_tokens_ts_exists():
    """契约文件必须在（路径写错会让下面两条断言变成永远绿）。"""
    assert TOKENS_TS.is_file(), f"找不到契约文件：{TOKENS_TS}"


def test_slot_names_mirror_ts():
    """9 个槽名逐字一致（顺序也一致 —— 顺序是「显式声明处理方式」的对照基准）。"""
    assert list(plugin_tokens.SLOT_NAMES) == _ts_array(TOKENS_TS.read_text(encoding="utf-8"), "SLOT_NAMES")


def test_component_tokens_mirror_ts():
    """6 个 component token 逐字一致。"""
    assert list(plugin_tokens.COMPONENT_TOKENS) == _ts_array(
        TOKENS_TS.read_text(encoding="utf-8"), "COMPONENT_TOKENS"
    )


def test_implemented_and_unsupported_partition_all_slots():
    """每个槽要么「实现」要么「显式声明不支持」，不允许两边都没提到（裁剪缺口）。"""
    implemented = set(plugin_tokens.IMPLEMENTED_SLOTS)
    unsupported = set(plugin_tokens.UNSUPPORTED_SLOTS)
    assert implemented.isdisjoint(unsupported)
    assert implemented | unsupported == set(plugin_tokens.SLOT_NAMES)


def test_default_hosts_do_not_imply_tui():
    """``hosts`` 缺省值仍是 web + vscode：加宿主不该把历史扩展默认纳入 TUI。"""
    assert plugin_tokens.DEFAULT_HOSTS == ("web", "vscode")
    assert plugin_tokens.HOST_KIND == "tui"
    assert plugin_tokens.HOST_KIND not in plugin_tokens.DEFAULT_HOSTS
