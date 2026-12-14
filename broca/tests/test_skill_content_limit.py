"""回归测试：skill 内容不得被 load_skill 的截断上限砍掉。

背景（bug）：`LoadSkill(max_content_length=45000)` + `Tool._post_process_result`
的「砍中间、保留前后各一半」策略，导致超过上限的 SKILL.md 在被加载时
**静默丢失中间段落**。实际后果（2026-06 修复前）：

- `skills/create-plan/SKILL.md` 47,929 字符 → 丢掉第 242–281 行，
  即 `Gate 2` / `Gate 3` / `Gate 4` / `Gate 5` 四个 AC 关卡（6 个丢了 4 个）
- `skills/review-plan/SKILL.md` 46,111 字符 → 丢掉 `Dimension 2` 与
  `Dimension 3` 的标题段

这类丢失不会报错：模型只是照着残缺流程执行。本测试做三件事：

1. 把上限提高到 60,000（留出增长缓冲，避免下次又踩线）
2. 断言仓库内每个 `skills/*/SKILL.md` 都完整落在上限之内
3. 固定截断机制的行为，防止未来改动让「静默丢中间」变成无声事故
"""

from __future__ import annotations

from pathlib import Path

import pytest

from broca.tools.skill import LoadSkill
from broca.tools.tool import Tool, ToolResult, ToolStatus

# 仓库根目录下的内置 skills（本地开发 / CI 均从仓库根运行）
SKILLS_DIR = Path(__file__).resolve().parents[2] / "skills"

MIN_CAP = 60000


class TestLoadSkillCap:
    """上限本身不得回退。"""

    def test_cap_at_least_60k(self):
        cap = LoadSkill().max_content_length
        assert cap >= MIN_CAP, (
            f"load_skill 上限 {cap} < {MIN_CAP}；两份核心 skill 已接近 48k，"
            "回退会让它们再次被截断"
        )

    def test_bundled_skills_fit_under_cap(self):
        """每个内置 SKILL.md 必须完整可用，否则执行时会被砍掉中间段落。"""
        cap = LoadSkill().max_content_length
        skill_files = sorted(SKILLS_DIR.glob("*/SKILL.md"))
        assert skill_files, f"未找到任何 skill 文件，检查路径：{SKILLS_DIR}"

        oversize = {
            f"{p.parent.name}: {len(p.read_text(encoding='utf-8'))} 字符": f"上限 {cap}"
            for p in skill_files
            if len(p.read_text(encoding="utf-8")) > cap
        }
        assert not oversize, (
            "以下 skill 超过 load_skill 上限，加载时会被静默截断中间段落："
            f"{oversize}"
        )


class _DummyTool(Tool):
    """用于直接测试 _post_process_result 的最小 Tool 实现。"""

    def __init__(self, max_content_length: int):
        super().__init__(max_content_length=max_content_length)

    @property
    def name(self) -> str:
        return "dummy_tool"

    @property
    def description(self) -> str:
        return "dummy"

    @property
    def parameters(self) -> dict:
        return {}

    async def _execute(self, arguments, context):  # pragma: no cover - 不调用
        raise NotImplementedError


class TestTruncationMechanism:
    """固定「超限即砍中间」的行为，让丢失可见而不是静默。"""

    def test_head_and_tail_kept_middle_dropped(self, tmp_path):
        tool = _DummyTool(max_content_length=100)
        content = "A" * 60 + "MIDDLE_MARKER" + "B" * 60
        assert len(content) > 100

        result = tool._post_process_result(
            ToolResult(status=ToolStatus.SUCCESS, content=content), workspace=str(tmp_path)
        )

        assert "MIDDLE_MARKER" not in result.content  # 中间段被丢弃
        assert result.content.startswith("A" * 50)  # 前一半保留
        assert "B" * 50 in result.content  # 后一半保留
        assert "truncated in the middle" in result.content  # 有可见提示
        assert "The full output is saved to" in result.content  # 全文可回读

    def test_content_within_limit_is_untouched(self, tmp_path):
        tool = _DummyTool(max_content_length=1000)
        content = "short content"
        result = tool._post_process_result(
            ToolResult(status=ToolStatus.SUCCESS, content=content), workspace=str(tmp_path)
        )
        assert result.content == content
