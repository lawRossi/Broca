"""Decision model client based on LiteLLM.

Default implementation of :class:`DecisionProvider` that talks to System One
decision models (Gemini Decision 2/1, TypeSafe Jev, Kev, Laya, OpenRouter,
Cloudflare Clef, Fireworks, Databricks, vLLM, ...) through ``litellm``'s
decisions API (``litellm.asystemone``).

This mirrors ``broca/llm.py`` (LiteLLMClient): LiteLLM is the single unified
client for both generative LLMs and decision models, so any provider LiteLLM
supports works here by changing the model string (e.g. ``gemini/gemini-decision-2``,
``typesafe/jev-latest``, ``openrouter/typesafe/jev-1.14``).

The ``DecisionProvider`` ABC (``broca/components/decision_provider.py``) is the
stable seam: this module only swaps the transport underneath.

Configuration file format (``decision_config.json``)::

    {
        "__default__": {"provider": "gemini", "model": "gemini-decision-2"},
        "gemini": {
            "api_key": "",
            "models": {
                "gemini-decision-2": {
                    "model": "gemini/gemini-decision-2",
                    "timeout": 30
                }
            }
        },
        "typesafe": {
            "api_key": "tsf-xxx",
            "base_url": "https://api.typesafe.ai",
            "models": {
                "jev-latest": {"model": "typesafe/jev-latest", "timeout": 30}
            }
        }
    }

Notes:
- ``models.<alias>.model`` is the LiteLLM model string (must carry the LiteLLM
  provider prefix, e.g. ``gemini/...``).
- ``api_key`` / ``base_url`` may be set at provider or model level. When
  ``api_key`` is empty it is left to LiteLLM's env fallback (e.g.
  ``GEMINI_API_KEY`` for ``gemini/`` models).
- ``base_url`` maps to LiteLLM's ``api_base`` (for self-hosted / gateway
  endpoints, e.g. local Kev).
"""

from __future__ import annotations

import base64
import json
import mimetypes
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

import litellm
from litellm.types.decisions import DecisionsBase64Image

from broca.components.decision_provider import (
    DecisionProvider,
    DecisionQuestion,
    DecisionResult,
    QuestionType,
)
from broca.logging_config import get_logger

logger = get_logger(__name__)


# ---------------------------------------------------------------------------
# Config resolution (mirrors broca.configs.resolve_llm_config_path)
# ---------------------------------------------------------------------------

_PROJECT_ROOT = Path(__file__).resolve().parent.parent


def resolve_decision_config_path(
    explicit_path: str | Path | None = None,
) -> Path:
    """解析 decision_config.json 路径。

    优先级:
    1. BrocaConfig.decision_config_file (显式配置)
    2. 项目 configs/decision_config.json
    3. ~/.broca/configs/decision_config.json
    """
    if explicit_path:
        return Path(explicit_path).expanduser()

    # 1. From BrocaConfig
    try:
        from broca.configs import get_configs

        cfg = get_configs().decision_config_file
        if cfg:
            return Path(cfg).expanduser()
    except Exception:
        pass

    # 2. Project default
    project_config = _PROJECT_ROOT / "configs" / "decision_config.json"
    if project_config.exists():
        return project_config

    # 3. Home directory
    home_config = Path.home() / ".broca" / "configs" / "decision_config.json"
    if home_config.exists():
        return home_config

    # Fallback: project path (file may not exist yet — caller handles it)
    return project_config


def get_decision_defaults() -> tuple[str, str]:
    """读取 decision_config.json 的 __default__ 条目。

    Returns:
        (provider, model) 元组。未配置时返回 ("", "")。
    """
    try:
        path = resolve_decision_config_path()
        if path.exists():
            with open(path) as f:
                config = json.load(f)
            default = config.get("__default__")
            if isinstance(default, dict):
                p = default.get("provider", "")
                m = default.get("model", "")
                return (p or "", m or "")
    except Exception:
        pass
    return ("", "")


# ---------------------------------------------------------------------------
# Exception mapping
# ---------------------------------------------------------------------------

class DecisionError(Exception):
    """决策模型调用错误。"""

    def __init__(
        self,
        message: str,
        *,
        status_code: int | None = None,
        cause: Exception | None = None,
    ):
        self.status_code = status_code
        self.cause = cause
        super().__init__(message)


# ---------------------------------------------------------------------------
# Response field access helper (works on pydantic models and plain dicts)
# ---------------------------------------------------------------------------

def _field(obj: Any, name: str, default: Any = None) -> Any:
    """Read a field from a pydantic model or a mapping, returning ``default``."""
    if obj is None:
        return default
    if isinstance(obj, dict):
        return obj.get(name, default)
    return getattr(obj, name, default)


# ---------------------------------------------------------------------------
# DecisionClient — concrete DecisionProvider implementation
# ---------------------------------------------------------------------------


class DecisionClient(DecisionProvider):
    """Default DecisionProvider: LiteLLM decisions client.

    Wraps ``litellm.asystemone`` (the System One request format: ``state`` +
    a map of ``noul`` / ``choice`` / ``score`` questions) so any decision model
    LiteLLM supports can be called by model string, mirroring how
    ``LiteLLMClient`` (``broca/llm.py``) calls chat models.

    Usage::

        client = DecisionClient()
        await client.initialize()

        results = await client.decide(
            state="用户请求: 我要退款",
            questions=[
                DecisionQuestion(name="is_refund", type=QuestionType.NOUL,
                                 instructions="Is this a refund request?"),
            ],
        )
    """

    name = "decision_client"

    def __init__(self, config: dict | None = None):
        """Initialize DecisionClient.

        Args:
            config: 可选的决策模型配置 dict。未提供时从配置文件加载。
                    测试中可传入 mock 配置避免读文件。
        """
        self._initialized = False
        self._default_provider: str = ""
        self._default_model: str = ""
        self._confidence_threshold: float = 0.75

        if config is not None:
            self.config = config
        else:
            config_file = resolve_decision_config_path()
            try:
                with open(config_file) as f:
                    self.config = json.load(f)
            except (OSError, json.JSONDecodeError, FileNotFoundError) as e:
                logger.warning(
                    f"Failed to load decision config from {config_file}: {e}. "
                    f"DecisionClient will be unavailable."
                )
                self.config = {}

    # ------------------------------------------------------------------
    # Properties
    # ------------------------------------------------------------------

    @property
    def is_available(self) -> bool:
        """Decision service is properly configured and initialized."""
        return self._initialized and bool(self.config)

    # ------------------------------------------------------------------
    # DecisionProvider interface
    # ------------------------------------------------------------------

    async def initialize(self, config: Any = None) -> None:
        """Resolve defaults and confidence threshold from config.

        LiteLLM holds no per-provider client state (each call is stateless), so
        initialization only validates config and records the default target.

        Args:
            config: Optional config override. If provided, replaces
                the config loaded in ``__init__``.
        """
        if config is not None:
            self.config = config

        # Resolve defaults
        if "__default__" in self.config and isinstance(self.config["__default__"], dict):
            default = self.config["__default__"]
            self._default_provider = default.get("provider", "")
            self._default_model = default.get("model", "")

        # Confidence threshold from config or default
        threshold = self.config.get("confidence_threshold")
        if isinstance(threshold, (int, float)):
            self._confidence_threshold = float(threshold)

        self._initialized = True
        providers = [
            name
            for name, cfg in self.config.items()
            if name != "__default__" and isinstance(cfg, dict)
        ]
        logger.info(
            f"DecisionClient initialized (provider={self._default_provider}, "
            f"model={self._default_model}, providers={providers})"
        )

    async def shutdown(self) -> None:
        """Reset state. LiteLLM is stateless so there are no clients to close."""
        self._initialized = False

    async def decide(
        self,
        state: str,
        questions: list[DecisionQuestion],
        *,
        provider: str | None = None,
        model: str | None = None,
        images: Sequence[Any] | None = None,
    ) -> list[DecisionResult]:
        """Send a decision request through LiteLLM's System One API.

        Args:
            state: Context/state text.
            questions: List of typed decision questions.
            provider: Override the default provider (config group name).
            model: Override the default model (config alias).
            images: Optional image inputs. Each item may be a local file path
                (str/Path), a data URI, an http(s) URL, or a
                ``{"content_type", "base64"}`` mapping.

        Returns:
            List of DecisionResult in the same order as ``questions``.
            Returns empty list on failure (logged, not raised).
        """
        provider = provider or self._default_provider
        model = model or self._default_model

        if not provider or not model:
            logger.warning(
                "DecisionClient: no default provider/model configured. "
                "Cannot make decision. Configure decision_config.json."
            )
            return []

        resolved = self._resolve_target(provider, model)
        if resolved is None:
            logger.warning(
                f"DecisionClient: provider/model '{provider}/{model}' not configured. "
                f"Available providers: "
                f"{[n for n in self.config if n != '__default__']}"
            )
            return []

        litellm_model, api_key, api_base, timeout = resolved

        # Build System One question dicts
        sdk_questions = self._build_questions(questions)

        # Normalize image inputs (local path → base64 data; URL/data URI passthrough)
        sdk_images: list[Any] | None = None
        if images:
            try:
                sdk_images = self._normalize_images(images)
            except Exception as e:
                logger.warning(f"DecisionClient image error: {e}")
                return []

        try:
            response = await litellm.asystemone(
                model=litellm_model,
                state=state,
                questions=sdk_questions,
                images=sdk_images,
                api_key=api_key,
                api_base=api_base,
                timeout=float(timeout) if timeout else None,
            )
        except Exception as e:  # litellm maps provider errors to its own types
            logger.warning(f"DecisionClient error: {e}")
            return []

        return self._parse_response(response, questions)

    async def health_check(self) -> bool:
        """Check if the default decision service is reachable.

        Makes a minimal decision call to verify connectivity.
        """
        if not self.is_available or not self._default_provider:
            return False

        resolved = self._resolve_target(
            self._default_provider, self._default_model
        )
        if resolved is None:
            return False
        litellm_model, api_key, api_base, _ = resolved

        try:
            response = await litellm.asystemone(
                model=litellm_model,
                state="health check",
                questions={
                    "ping": {"type": "noul", "instructions": "Is this a health check?"}
                },
                api_key=api_key,
                api_base=api_base,
                timeout=10.0,
            )
            answers = _field(response, "answers", {}) or {}
            return "ping" in answers
        except Exception:
            return False

    # ------------------------------------------------------------------
    # Private helpers
    # ------------------------------------------------------------------

    def _resolve_target(
        self, provider: str, model: str
    ) -> tuple[str, str | None, str | None, float | None] | None:
        """Resolve (provider, model) config group into LiteLLM call params.

        Returns ``(litellm_model, api_key, api_base, timeout)`` or ``None`` when
        the provider/model is not configured.
        """
        provider_cfg = self.config.get(provider)
        if not isinstance(provider_cfg, dict):
            return None
        models = provider_cfg.get("models")
        if not isinstance(models, dict):
            return None
        model_cfg = models.get(model)
        if not isinstance(model_cfg, dict):
            return None

        litellm_model = model_cfg.get("model", model)
        api_key = model_cfg.get("api_key") or provider_cfg.get("api_key") or None
        api_base = (
            model_cfg.get("base_url")
            or model_cfg.get("api_base")
            or provider_cfg.get("base_url")
            or provider_cfg.get("api_base")
            or None
        )
        timeout = model_cfg.get("timeout")
        return litellm_model, api_key, api_base, timeout

    def _normalize_images(self, images: Sequence[Any]) -> list[Any]:
        """Normalize image sources into LiteLLM-accepted forms.

        Accepted inputs:
        - ``DecisionsBase64Image`` → passed through
        - mapping with ``content_type``/``mime_type`` + ``base64``/``data`` →
          converted to ``DecisionsBase64Image``
        - data URI (``data:...``) or http(s) URL → passed through (LiteLLM
          inlines remote URLs for providers that support it)
        - local file path (str/Path) → read bytes, base64-encode, wrapped as
          ``DecisionsBase64Image``
        """
        normalized: list[Any] = []
        for src in images:
            if isinstance(src, DecisionsBase64Image):
                normalized.append(src)
                continue
            if isinstance(src, Mapping):
                content_type = (
                    src.get("content_type") or src.get("mime_type") or src.get("mime")
                )
                b64 = src.get("base64") if "base64" in src else src.get("data")
                if not content_type or b64 is None:
                    raise ValueError(
                        "image mapping requires 'content_type' and 'base64'"
                    )
                normalized.append(
                    DecisionsBase64Image(content_type=str(content_type), base64=str(b64))
                )
                continue
            if isinstance(src, (str, Path)):
                s = str(src)
                if (
                    s.startswith("data:")
                    or s.startswith("http://")
                    or s.startswith("https://")
                ):
                    normalized.append(s)
                    continue
                path = Path(s).expanduser()
                if not path.is_file():
                    raise ValueError(f"image source not found: {s}")
                mime, _ = mimetypes.guess_type(str(path))
                if not mime or not mime.startswith("image/"):
                    raise ValueError(f"not an image file: {s}")
                b64 = base64.b64encode(path.read_bytes()).decode("ascii")
                normalized.append(
                    DecisionsBase64Image(content_type=mime, base64=b64)
                )
                continue
            raise ValueError(f"unsupported image source: {type(src).__name__}")
        return normalized

    def _build_questions(
        self, questions: list[DecisionQuestion]
    ) -> dict[str, Any]:
        """Convert DecisionQuestion list to LiteLLM System One question dicts.

        Maps our abstract types to the System One primitives:
        - QuestionType.CHOICE → {"type": "choice", "instructions": ..., "criteria": {...}}
        - QuestionType.NOUL   → {"type": "noul",   "instructions": ...}
        - QuestionType.SCORE  → {"type": "score",  "instructions": ..., "criteria": [...]}
        """
        sdk_questions: dict[str, Any] = {}

        for q in questions:
            if q.type == QuestionType.CHOICE:
                sdk_questions[q.name] = {
                    "type": "choice",
                    "instructions": q.instructions,
                    "criteria": q.criteria or {},
                }
            elif q.type == QuestionType.NOUL:
                question: dict[str, Any] = {
                    "type": "noul",
                    "instructions": q.instructions,
                }
                if q.criteria:
                    question["criteria"] = q.criteria
                sdk_questions[q.name] = question
            elif q.type == QuestionType.SCORE:
                sdk_questions[q.name] = {
                    "type": "score",
                    "instructions": q.instructions,
                    "criteria": q.criteria or [],
                }

        return sdk_questions

    def _parse_response(
        self,
        response: Any,
        questions: list[DecisionQuestion],
    ) -> list[DecisionResult]:
        """Parse a LiteLLM DecisionsResponse into DecisionResult objects.

        ``response.answers`` is a map of question name → typed answer object
        (NoulAnswer / ChoiceAnswer / ScoreAnswer).
        """
        answers = _field(response, "answers", {}) or {}
        results: list[DecisionResult] = []

        for q in questions:
            answer, probabilities, confidence = self._extract_answer(answers, q)
            escalate = confidence < self._confidence_threshold
            results.append(
                DecisionResult(
                    question_name=q.name,
                    type=q.type,
                    answer=answer,
                    probabilities=probabilities,
                    confidence=confidence,
                    escalate=escalate,
                )
            )

        return results

    @staticmethod
    def _extract_answer(
        answers: dict[str, Any], question: DecisionQuestion
    ) -> tuple[Any, dict[str, float], float]:
        """Extract (answer, probabilities, confidence) for a question.

        Returns a 3-tuple: (answer, probabilities_dict, confidence_float)
        """
        name = question.name
        data = answers.get(name) if isinstance(answers, dict) else None

        if question.type == QuestionType.CHOICE:
            if data is None:
                return "", {}, 0.0
            raw_probs = _field(data, "probabilities", {}) or {}
            probs = {str(k): float(v) for k, v in raw_probs.items()}
            confidence = float(_field(data, "confidence", 0.0) or 0.0)
            return (_field(data, "choice", "") or ""), probs, confidence

        elif question.type == QuestionType.NOUL:
            if data is None:
                return False, {}, 0.0
            # NoulAnswer.noul is the calibrated probability of "yes" (0.0-1.0).
            noul_value = _field(data, "noul", 0.0)
            if isinstance(noul_value, (int, float)):
                p_true = float(noul_value)
                answer = p_true > 0.5
            else:
                answer = bool(noul_value)
                p_true = 1.0 if answer else 0.0
            probs = {"true": p_true, "false": 1.0 - p_true}
            confidence = p_true if answer else (1.0 - p_true)
            return answer, probs, confidence

        elif question.type == QuestionType.SCORE:
            if data is None:
                return 0.0, {}, 0.0
            raw_probs = _field(data, "probabilities", {}) or {}
            probs = {str(k): float(v) for k, v in raw_probs.items()}
            confidence = float(_field(data, "confidence", 0.0) or 0.0)
            return float(_field(data, "score", 0.0) or 0.0), probs, confidence

        return None, {}, 0.0
