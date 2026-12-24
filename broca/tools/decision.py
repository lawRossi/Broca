"""Decision Tool

Runs a fast, structured decision model (System One — e.g. Gemini Decision 2,
TypeSafe Jev, ...) via the ``DecisionProvider`` component. Instead of generated
text, the model answers a set of typed questions about a piece of ``state``
(text) and/or one or more images, returning calibrated probabilities.

The tool exposes three question types:

- ``noul``   — yes/no (returns probability of "yes" + confidence)
- ``choice`` — pick one from a fixed ``criteria`` map ``{label: description}``
- ``score``  — rate against an ordered ``criteria`` list ``[level0, level1, ...]``

Images are supported by passing local raster file paths (PNG/JPEG/GIF/WebP/BMP)
via the ``images`` argument. They are read and forwarded to the decision model
as base64; the model provider decides whether it supports image input (Gemini
Decision 2 does; text-only providers reject them).

The decision provider is resolved from the ``ComponentRegistry`` (singleton
scope) and lazily initialized on first use.
"""

from __future__ import annotations

import json
import mimetypes
from pathlib import Path

from broca.components.decision_provider import (
    DecisionProvider,
    DecisionQuestion,
    DecisionResult,
    QuestionType,
)
from broca.components.registry import ComponentRegistry
from broca.logging_config import get_logger
from broca.tools.tool import Tool, ToolCallContext, ToolResult, ToolStatus

logger = get_logger(__name__)


# Question type → enum. Kept local so the tool's JSON schema stays the source
# of truth for the LLM while the client keeps its own enum.
_VALID_TYPES = {"noul", "choice", "score"}


class DecisionTool(Tool):
    """Ask a decision model typed questions (with optional image input)."""

    is_readonly = True

    @property
    def name(self) -> str:
        return "decision"

    @property
    def description(self) -> str:
        return (
            "Run a fast structured decision model that answers typed questions with "
            "calibrated probabilities instead of generating text. Ask yes/no (noul), "
            "single-choice (choice), or rubric-scoring (score) questions about a piece "
            "of text and/or one or more images in a single call. Use this for routing, "
            "classification, gating, or scoring when you need a probability/confidence "
            "rather than prose. Supports local image files (PNG/JPG/JPEG/GIF/WebP/BMP) "
            "via the 'images' argument."
        )

    @property
    def parameters(self) -> dict:
        return {
            "type": "object",
            "properties": {
                "state": {
                    "type": "string",
                    "description": "The shared context/state to judge (text). Required.",
                },
                "questions": {
                    "type": "array",
                    "description": (
                        "One or more typed questions. Each item: "
                        "{name, type: 'noul'|'choice'|'score', instructions, criteria?}. "
                        "For 'choice', criteria is an object {option_label: description}. "
                        "For 'score', criteria is an ordered array [level0, level1, ...]. "
                        "'noul' criteria is optional."
                    ),
                    "items": {
                        "type": "object",
                        "properties": {
                            "name": {
                                "type": "string",
                                "description": "Question id (returned in the result).",
                            },
                            "type": {
                                "type": "string",
                                "enum": ["noul", "choice", "score"],
                                "description": "Question type.",
                            },
                            "instructions": {
                                "type": "string",
                                "description": "The question to evaluate against state/images.",
                            },
                            "criteria": {
                                "type": ["object", "array"],
                                "description": (
                                    "choice: {label: description}; "
                                    "score: [level0, level1, ...]; "
                                    "noul: optional object."
                                ),
                            },
                        },
                        "required": ["name", "type", "instructions"],
                    },
                },
                "images": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": (
                        "Optional list of local raster image file paths "
                        "(PNG/JPG/JPEG/GIF/WebP/BMP), workspace-relative or absolute, "
                        "to include as input."
                    ),
                },
                "provider": {
                    "type": "string",
                    "description": "Optional provider override (config group name).",
                },
                "model": {
                    "type": "string",
                    "description": "Optional model alias override.",
                },
            },
            "required": ["state", "questions"],
        }

    # ------------------------------------------------------------------
    # execution
    # ------------------------------------------------------------------

    async def _execute(self, arguments: dict, context: ToolCallContext) -> ToolResult:
        state = arguments.get("state", "")
        raw_questions = arguments.get("questions")
        image_paths = arguments.get("images") or []
        provider = arguments.get("provider")
        model = arguments.get("model")

        # 1. Parse & validate questions
        try:
            questions = self._parse_questions(raw_questions)
        except ValueError as e:
            return ToolResult(status=ToolStatus.ERROR, content=f"questions 参数错误: {e}")
        if not questions:
            return ToolResult(status=ToolStatus.ERROR, content="questions 不能为空")

        # 2. Resolve & validate images → absolute file paths (client reads bytes)
        try:
            image_sources = self._resolve_images(image_paths, context.workspace)
        except ValueError as e:
            return ToolResult(status=ToolStatus.ERROR, content=f"images 参数错误: {e}")

        # 3. Get (and lazily initialize) the decision provider
        provider_obj = self._get_decision_provider()
        if provider_obj is None:
            return ToolResult(
                status=ToolStatus.ERROR,
                content="决策服务不可用（未找到 DecisionProvider 组件）。",
            )
        try:
            if not provider_obj.is_available:
                await provider_obj.initialize()
        except Exception as e:
            return ToolResult(
                status=ToolStatus.ERROR,
                content=f"决策服务初始化失败: {e}",
            )

        # 4. Call the decision model
        results = await provider_obj.decide(
            state=state,
            questions=questions,
            provider=provider,
            model=model,
            images=image_sources or None,
        )
        if not results:
            return ToolResult(
                status=ToolStatus.ERROR,
                content=(
                    "决策请求失败或未返回结果。请检查 decision_config.json "
                    "与对应的 API Key（如 GEMINI_API_KEY）。"
                ),
            )

        # 5. Format results
        return ToolResult(
            status=ToolStatus.SUCCESS,
            content=self._format_results(results),
        )

    # ------------------------------------------------------------------
    # helpers
    # ------------------------------------------------------------------

    def _get_decision_provider(self) -> DecisionProvider | None:
        try:
            registry = ComponentRegistry.get_instance()
            return registry.get(DecisionProvider)
        except Exception as e:  # pragma: no cover - defensive
            logger.warning(f"DecisionTool: failed to resolve DecisionProvider: {e}")
            return None

    def _parse_questions(self, raw: object) -> list[DecisionQuestion]:
        if not isinstance(raw, list):
            raise ValueError("必须是数组")
        parsed: list[DecisionQuestion] = []
        for i, item in enumerate(raw):
            if not isinstance(item, dict):
                raise ValueError(f"第 {i} 个 question 必须是对象")
            name = item.get("name")
            qtype = item.get("type")
            instructions = item.get("instructions")
            criteria = item.get("criteria")

            if not name or not isinstance(name, str):
                raise ValueError(f"第 {i} 个 question 缺少 name")
            if qtype not in _VALID_TYPES:
                raise ValueError(
                    f"question '{name}' 的 type 非法: {qtype!r}（须为 noul/choice/score）"
                )
            if not instructions or not isinstance(instructions, str):
                raise ValueError(f"question '{name}' 缺少 instructions")

            qt = QuestionType(qtype)
            if qt == QuestionType.CHOICE:
                if not isinstance(criteria, dict) or not criteria:
                    raise ValueError(
                        f"choice question '{name}' 需要非空 criteria 对象 {{label: description}}"
                    )
            elif qt == QuestionType.SCORE:
                if not isinstance(criteria, list) or not criteria:
                    raise ValueError(
                        f"score question '{name}' 需要非空 criteria 数组 [level0, level1, ...]"
                    )
            else:  # NOUL
                if criteria is not None and not isinstance(criteria, dict):
                    raise ValueError(
                        f"noul question '{name}' 的 criteria 必须为对象（可选）"
                    )

            parsed.append(
                DecisionQuestion(
                    name=name,
                    type=qt,
                    instructions=instructions,
                    criteria=criteria,
                )
            )
        return parsed

    def _resolve_images(
        self, image_paths: list, workspace: str | None
    ) -> list[str]:
        """Resolve image paths to absolute file paths and validate them.

        Reuses ``read_image``'s format rules so error messages stay consistent.
        """
        if not isinstance(image_paths, list):
            raise ValueError("必须是字符串数组")

        # Lazy import: avoid pulling media/image modules until an image is used.
        from broca.media.materializer import MediaMaterializer
        from broca.tools.image import (
            NON_WIRE_IMAGE_EXTENSIONS,
            SUPPORTED_IMAGE_EXTENSIONS,
        )

        sources: list[str] = []
        for raw in image_paths:
            if not isinstance(raw, str) or not raw:
                raise ValueError(f"图片路径必须是非空字符串: {raw!r}")
            p = Path(raw)
            if not p.is_absolute() and workspace:
                cand = Path(workspace) / p
                if cand.exists():
                    p = cand
            if not p.exists() or not p.is_file():
                raise ValueError(f"图片不存在: {raw}")
            ext = p.suffix.lower()
            if ext in NON_WIRE_IMAGE_EXTENSIONS:
                raise ValueError(
                    f"{ext} 格式无法作为图片输入（{p.name}），请先转换为 PNG/JPEG/WebP/GIF"
                )
            if ext not in SUPPORTED_IMAGE_EXTENSIONS:
                raise ValueError(
                    f"不支持的图片格式: {ext}（支持: "
                    f"{', '.join(sorted(SUPPORTED_IMAGE_EXTENSIONS))}）"
                )
            mime, _ = mimetypes.guess_type(str(p))
            if not mime:
                mime = "image/png"
            if not MediaMaterializer.is_wire_image_mime(mime):
                raise ValueError(
                    f"模型无法接收 {mime} 格式的图片（{p.name}），请转换为 PNG/JPEG/WebP/GIF"
                )
            sources.append(str(p.resolve()))
        return sources

    def _format_results(self, results: list[DecisionResult]) -> str:
        payload = []
        for r in results:
            payload.append(
                {
                    "question": r.question_name,
                    "type": r.type.value,
                    "answer": r.answer,
                    "confidence": round(r.confidence, 4),
                    "probabilities": {
                        k: round(v, 4) for k, v in r.probabilities.items()
                    },
                    "escalate": r.escalate,
                }
            )
        return json.dumps(payload, ensure_ascii=False, indent=2)
