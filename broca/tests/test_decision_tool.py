"""Tests for the ``decision`` tool (structured decision model with image input)."""

from __future__ import annotations

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest

from broca.components.decision_provider import (
    DecisionQuestion,
    DecisionResult,
    QuestionType,
)
from broca.tools.decision import DecisionTool
from broca.tools.tool import ToolCallContext, ToolStatus
from broca.tools.tool_manager import ToolManager


# ---------------------------------------------------------------------------
# Fixtures / helpers
# ---------------------------------------------------------------------------


@pytest.fixture
def tool() -> DecisionTool:
    return DecisionTool()


@pytest.fixture
def context(tmp_path) -> ToolCallContext:
    ctx = ToolCallContext()
    ctx.workspace = str(tmp_path)
    return ctx


@pytest.fixture
def png_file(tmp_path) -> str:
    p = tmp_path / "img.png"
    p.write_bytes(b"\x89PNG\r\n\x1a\n" + b"\x00" * 64)
    return str(p)


def _make_provider(results, available=True):
    """Fake DecisionProvider with an async decide()."""
    provider = SimpleNamespace(
        is_available=available,
        initialize=AsyncMock(),
        decide=AsyncMock(return_value=results),
    )
    return provider


def _sample_results():
    return [
        DecisionResult(
            question_name="is_damaged",
            type=QuestionType.NOUL,
            answer=True,
            probabilities={"true": 0.9, "false": 0.1},
            confidence=0.9,
            escalate=False,
        )
    ]


# ---------------------------------------------------------------------------
# Metadata / registration
# ---------------------------------------------------------------------------


class TestDecisionToolMetadata:
    def test_name(self, tool):
        assert tool.name == "decision"

    def test_description_mentions_image(self, tool):
        assert "image" in tool.description.lower()

    def test_parameters_schema(self, tool):
        params = tool.parameters
        props = params["properties"]
        assert "state" in props
        assert "questions" in props
        assert "images" in props
        assert params["required"] == ["state", "questions"]

    def test_auto_discovered_and_readonly(self):
        tm = ToolManager()
        assert "decision" in tm.tools
        assert tm.tools["decision"].is_readonly is True
        assert "decision" in ToolManager.READONLY_TOOLS


# ---------------------------------------------------------------------------
# Question parsing
# ---------------------------------------------------------------------------


class TestParseQuestions:
    def test_valid_mixed(self, tool):
        raw = [
            {"name": "is_damaged", "type": "noul", "instructions": "Damaged?"},
            {
                "name": "team",
                "type": "choice",
                "instructions": "Which team?",
                "criteria": {"billing": "Refunds", "tech": "Bugs"},
            },
            {
                "name": "risk",
                "type": "score",
                "instructions": "Risk?",
                "criteria": ["low", "mid", "high"],
            },
        ]
        parsed = tool._parse_questions(raw)
        assert [q.name for q in parsed] == ["is_damaged", "team", "risk"]
        assert parsed[0].type == QuestionType.NOUL
        assert parsed[1].type == QuestionType.CHOICE
        assert parsed[1].criteria == {"billing": "Refunds", "tech": "Bugs"}
        assert parsed[2].type == QuestionType.SCORE
        assert parsed[2].criteria == ["low", "mid", "high"]

    def test_not_a_list(self, tool):
        with pytest.raises(ValueError):
            tool._parse_questions({"name": "x"})

    def test_missing_name(self, tool):
        with pytest.raises(ValueError):
            tool._parse_questions([{"type": "noul", "instructions": "Q?"}])

    def test_invalid_type(self, tool):
        with pytest.raises(ValueError):
            tool._parse_questions(
                [{"name": "q", "type": "boolean", "instructions": "Q?"}]
            )

    def test_missing_instructions(self, tool):
        with pytest.raises(ValueError):
            tool._parse_questions([{"name": "q", "type": "noul"}])

    def test_choice_requires_object_criteria(self, tool):
        with pytest.raises(ValueError):
            tool._parse_questions(
                [{"name": "q", "type": "choice", "instructions": "Q?", "criteria": ["a", "b"]}]
            )

    def test_score_requires_list_criteria(self, tool):
        with pytest.raises(ValueError):
            tool._parse_questions(
                [{"name": "q", "type": "score", "instructions": "Q?", "criteria": {"a": "A"}}]
            )

    def test_noul_criteria_optional(self, tool):
        parsed = tool._parse_questions(
            [{"name": "q", "type": "noul", "instructions": "Q?"}]
        )
        assert parsed[0].criteria is None


# ---------------------------------------------------------------------------
# Image resolution
# ---------------------------------------------------------------------------


class TestResolveImages:
    def test_valid_png(self, tool, png_file):
        sources = tool._resolve_images([png_file], workspace=None)
        assert len(sources) == 1
        assert sources[0].endswith("img.png")

    def test_workspace_relative(self, tool, png_file, context):
        sources = tool._resolve_images(["img.png"], workspace=context.workspace)
        assert len(sources) == 1
        assert sources[0].endswith("img.png")

    def test_missing_file(self, tool):
        with pytest.raises(ValueError):
            tool._resolve_images(["/no/such/file.png"], workspace=None)

    def test_svg_rejected(self, tool, tmp_path):
        svg = tmp_path / "a.svg"
        svg.write_text("<svg></svg>")
        with pytest.raises(ValueError):
            tool._resolve_images([str(svg)], workspace=None)

    def test_non_image_extension(self, tool, tmp_path):
        txt = tmp_path / "a.txt"
        txt.write_text("hi")
        with pytest.raises(ValueError):
            tool._resolve_images([str(txt)], workspace=None)

    def test_not_a_list(self, tool):
        with pytest.raises(ValueError):
            tool._resolve_images("img.png", workspace=None)


# ---------------------------------------------------------------------------
# execute() — full path
# ---------------------------------------------------------------------------


class TestExecute:
    @pytest.mark.asyncio
    async def test_happy_path_no_images(self, tool, context):
        provider = _make_provider(_sample_results())
        args = {
            "state": "The mug arrived cracked.",
            "questions": [
                {"name": "is_damaged", "type": "noul", "instructions": "Damaged?"}
            ],
        }
        with patch.object(tool, "_get_decision_provider", return_value=provider):
            result = await tool.execute(json.dumps(args), context)

        assert result.status == ToolStatus.SUCCESS
        payload = json.loads(result.content)
        assert payload[0]["question"] == "is_damaged"
        assert payload[0]["answer"] is True
        assert payload[0]["confidence"] == 0.9

        # decide() called with parsed questions and images=None
        call_kwargs = provider.decide.call_args.kwargs
        assert call_kwargs["state"] == "The mug arrived cracked."
        assert len(call_kwargs["questions"]) == 1
        assert call_kwargs["images"] is None

    @pytest.mark.asyncio
    async def test_happy_path_with_image(self, tool, context, png_file):
        provider = _make_provider(_sample_results())
        args = {
            "state": "Check the image.",
            "questions": [
                {"name": "is_damaged", "type": "noul", "instructions": "Damaged?"}
            ],
            "images": [png_file],
        }
        with patch.object(tool, "_get_decision_provider", return_value=provider):
            result = await tool.execute(json.dumps(args), context)

        assert result.status == ToolStatus.SUCCESS
        call_kwargs = provider.decide.call_args.kwargs
        assert call_kwargs["images"] is not None
        assert len(call_kwargs["images"]) == 1
        assert call_kwargs["images"][0].endswith("img.png")

    @pytest.mark.asyncio
    async def test_provider_unavailable(self, tool, context):
        args = {
            "state": "x",
            "questions": [{"name": "q", "type": "noul", "instructions": "Q?"}],
        }
        with patch.object(tool, "_get_decision_provider", return_value=None):
            result = await tool.execute(json.dumps(args), context)
        assert result.status == ToolStatus.ERROR
        assert "决策服务不可用" in result.content

    @pytest.mark.asyncio
    async def test_provider_lazy_initialize(self, tool, context):
        provider = _make_provider(_sample_results(), available=False)
        args = {
            "state": "x",
            "questions": [{"name": "q", "type": "noul", "instructions": "Q?"}],
        }
        with patch.object(tool, "_get_decision_provider", return_value=provider):
            result = await tool.execute(json.dumps(args), context)
        assert result.status == ToolStatus.SUCCESS
        provider.initialize.assert_awaited_once()

    @pytest.mark.asyncio
    async def test_decide_returns_empty(self, tool, context):
        provider = _make_provider([])
        args = {
            "state": "x",
            "questions": [{"name": "q", "type": "noul", "instructions": "Q?"}],
        }
        with patch.object(tool, "_get_decision_provider", return_value=provider):
            result = await tool.execute(json.dumps(args), context)
        assert result.status == ToolStatus.ERROR

    @pytest.mark.asyncio
    async def test_invalid_question_returns_error(self, tool, context):
        provider = _make_provider(_sample_results())
        args = {
            "state": "x",
            "questions": [{"name": "q", "type": "bogus", "instructions": "Q?"}],
        }
        with patch.object(tool, "_get_decision_provider", return_value=provider):
            result = await tool.execute(json.dumps(args), context)
        assert result.status == ToolStatus.ERROR
        assert "questions" in result.content

    @pytest.mark.asyncio
    async def test_invalid_image_returns_error(self, tool, context):
        provider = _make_provider(_sample_results())
        args = {
            "state": "x",
            "questions": [{"name": "q", "type": "noul", "instructions": "Q?"}],
            "images": ["/no/such/file.png"],
        }
        with patch.object(tool, "_get_decision_provider", return_value=provider):
            result = await tool.execute(json.dumps(args), context)
        assert result.status == ToolStatus.ERROR
        assert "images" in result.content

    @pytest.mark.asyncio
    async def test_provider_override_passthrough(self, tool, context):
        provider = _make_provider(_sample_results())
        args = {
            "state": "x",
            "questions": [{"name": "q", "type": "noul", "instructions": "Q?"}],
            "provider": "typesafe",
            "model": "jev-latest",
        }
        with patch.object(tool, "_get_decision_provider", return_value=provider):
            await tool.execute(json.dumps(args), context)
        call_kwargs = provider.decide.call_args.kwargs
        assert call_kwargs["provider"] == "typesafe"
        assert call_kwargs["model"] == "jev-latest"
