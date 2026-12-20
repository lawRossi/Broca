"""
ReadImage Tool 单元测试

覆盖：
- 文件校验（不存在 / 非图片格式）
- 本地 ref 构造（read_image 始终走本地 ref，不触网）
- ToolResult extra_context_messages 格式
- 消息序列顺序（tool result 在 user image message 之前）
- build_history_from_session 重建
- parse_message 多模态消息处理
"""

import asyncio
import json
import os
import tempfile
import uuid
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock

import pytest

from broca.tools.tool import ToolCallContext, ToolResult, ToolStatus
from broca.tools.image import (
    ReadImage,
    _generate_unique_filename,
)
from broca.tools.tool_manager import ToolManager


# ── Fixtures ──────────────────────────────────────────────────


@pytest.fixture
def tool():
    return ReadImage()


@pytest.fixture
def context():
    ctx = ToolCallContext()
    ctx.workspace = tempfile.gettempdir()
    return ctx


@pytest.fixture
def mock_agent():
    """Mock agent with image-capable LLM."""
    agent = MagicMock()
    agent.llm_client = MagicMock()
    agent.llm_client.config = {
        "openai": {
            "models": {
                "gpt-4o": {
                    "meta": {"modality": {"text": "", "image": {}}}
                }
            }
        }
    }
    agent.config = MagicMock()
    agent.config.provider = "openai"
    agent.config.model = "gpt-4o"
    return agent


@pytest.fixture
def dummy_image(tmp_path):
    """Create a temporary dummy image file."""
    img = tmp_path / "test.png"
    img.write_bytes(b"\x89PNG\r\n\x1a\n" + b"\x00" * 100)
    return str(img)


@pytest.fixture
def dummy_text(tmp_path):
    """Create a temporary dummy text file."""
    txt = tmp_path / "test.txt"
    txt.write_text("hello world")
    return str(txt)


# ── Helper function tests ─────────────────────────────────────


class TestGenerateFilename:
    def test_basic(self):
        result = _generate_unique_filename("photo.png")
        assert result.endswith(".png")
        parts = result.rsplit("_", 1)
        assert parts[0] == "photo"

    def test_chinese_filename(self):
        result = _generate_unique_filename("图片.png")
        # Should be URL-encoded
        assert "图片" not in result
        assert result.endswith(".png")

    def test_no_extension(self):
        result = _generate_unique_filename("file")
        assert "." not in result[-1:]


# ── Tool metadata ─────────────────────────────────────────────


class TestReadImageMetadata:
    def test_name(self, tool):
        assert tool.name == "read_image"

    def test_description(self, tool):
        assert "image" in tool.description.lower()

    def test_parameters(self, tool):
        params = tool.parameters
        assert "file_path" in params["properties"]
        assert "file_path" in params["required"]

    def test_auto_discovered(self):
        tm = ToolManager()
        assert "read_image" in tm.tools
        assert tm.tools["read_image"].name == "read_image"

    def test_in_readonly(self):
        assert "read_image" in ToolManager.READONLY_TOOLS

    def test_not_in_modify(self):
        assert "read_image" not in ToolManager.MODIFY_TOOLS


# ── File validation ───────────────────────────────────────────


class TestFileValidation:
    @pytest.mark.asyncio
    async def test_file_not_found(self, tool, context):
        result = await tool._execute({"file_path": "/nonexistent/image.png"}, context)
        assert result.status == ToolStatus.ERROR
        assert "文件不存在" in result.content
        assert result.extra_context_messages == []

    @pytest.mark.asyncio
    async def test_non_image_file(self, tool, context, dummy_text):
        result = await tool._execute({"file_path": dummy_text}, context)
        assert result.status == ToolStatus.ERROR
        assert "不是图片文件" in result.content
        assert result.extra_context_messages == []

    @pytest.mark.asyncio
    async def test_workspace_relative_path(self, tool, tmp_path, dummy_image):
        # Place image inside the workspace
        ctx = ToolCallContext()
        ctx.workspace = str(tmp_path)
        # The dummy_image fixture is already in tmp_path
        result = await tool._execute(
            {"file_path": "test.png"}, ctx
        )
        # Workspace-relative path resolves to the existing file → success
        assert result.status == ToolStatus.SUCCESS


# ── Local ref (no external storage) ──────────────────────────


class TestLocalRefDefault:
    @pytest.mark.asyncio
    async def test_always_local_ref(
        self, tool, context, mock_agent, dummy_image
    ):
        """read_image 始终产出 local ref（不依赖任何存储配置，不触网）。"""
        ctx = ToolCallContext()
        ctx.workspace = context.workspace
        ctx.agent = mock_agent

        result = await tool._execute({"file_path": dummy_image}, ctx)
        assert result.status == ToolStatus.SUCCESS
        assert result.extra_context_messages
        from broca.media.ref import decode_media_ref

        url = result.extra_context_messages[0]["llm_message"]["content"][0][
            "image_url"
        ]["url"]
        meta = decode_media_ref(url)
        assert meta is not None and meta["kind"] == "local"
        assert os.path.exists(meta["path"])


class TestLocalRef:
    """Local-ref behavior: no cloud storage, ref kind=local, sha256 correct."""

    @pytest.mark.asyncio
    async def test_local_ref_fields(self, tool, context, mock_agent, tmp_path):
        import hashlib

        img = tmp_path / "local.png"
        content = b"\x89PNG\r\n\x1a\n" + b"\x01\x02\x03" * 50
        img.write_bytes(content)
        expected_sha = hashlib.sha256(content).hexdigest()

        ctx = ToolCallContext()
        ctx.workspace = str(tmp_path)
        ctx.agent = mock_agent

        result = await tool._execute({"file_path": str(img)}, ctx)

        assert result.status == ToolStatus.SUCCESS
        extra = result.extra_context_messages[0]
        from broca.media.ref import decode_media_ref

        url = extra["llm_message"]["content"][0]["image_url"]["url"]
        assert url.startswith("ref://")
        meta = decode_media_ref(url)
        assert meta["kind"] == "local"
        assert meta["sha256"] == expected_sha
        assert meta["size"] == len(content)
        assert meta["path"] == str(img.resolve())

        # data.files carries display url + local_path + sha256 + size
        f = extra["data"]["files"][0]
        assert f["url"].startswith("/api/files/raw?path=")
        assert f["local_path"] == str(img.resolve())
        assert f["sha256"] == expected_sha
        assert f["size"] == len(content)
        assert "storage_key" not in f



# ── Model no-image support ────────────────────────────────────


class TestModelNoImageSupport:
    @pytest.mark.asyncio
    async def test_model_no_image_support(self, tool, context, dummy_image):
        """When model doesn't support image, return text-only URL."""
        mock_agent_no_image = MagicMock()
        mock_agent_no_image.llm_client = MagicMock()
        mock_agent_no_image.llm_client.config = {
            "openai": {
                "models": {
                    "gpt-4o": {
                        "meta": {"modality": {"text": ""}}  # no image
                    }
                }
            }
        }
        mock_agent_no_image.config = MagicMock()
        mock_agent_no_image.config.provider = "openai"
        mock_agent_no_image.config.model = "gpt-4o"

        ctx = ToolCallContext()
        ctx.workspace = context.workspace
        ctx.agent = mock_agent_no_image

        result = await tool._execute({"file_path": dummy_image}, ctx)

        assert result.status == ToolStatus.SUCCESS
        assert "不支持图片输入" in result.content
        assert result.extra_context_messages == []


# ── Message sequence verification ─────────────────────────────


class TestMessageSequence:
    """Verify the message ordering: assistant(tool_call) → tool(result) → user(image)."""

    @pytest.mark.asyncio
    async def test_context_history_order(self):
        """
        Simulate the sequence:
        1. assistant sends tool_call for read_image
        2. tool result is processed (saved + added to context)
        3. extra context message (user image) is injected after tool result
        """
        # Build a minimal context-like object
        history = []

        # Step 1: assistant message with tool_calls
        assistant_msg = {
            "role": "assistant",
            "content": None,
            "tool_calls": [
                {
                    "id": "call_123",
                    "type": "function",
                    "function": {
                        "name": "read_image",
                        "arguments": json.dumps({"file_path": "test.png"}),
                    },
                }
            ],
        }
        history.append(assistant_msg)

        # Step 2: tool result
        tool_result = {
            "role": "tool",
            "tool_call_id": "call_123",
            "content": "图片已读取并上传: https://cdn.example.com/uploads/20261013/test.png",
        }
        history.append(tool_result)

        # Step 3: user image message (injected via extra_context_messages)
        user_image = {
            "role": "user",
            "content": [
                {
                    "type": "image_url",
                    "image_url": {
                        "url": "https://cdn.example.com/uploads/20261013/test.png"
                    }
                },
                {"type": "text", "text": "Image: test.png"},
            ],
        }
        history.append(user_image)

        # Verify ordering
        assert history[0]["role"] == "assistant"
        assert history[1]["role"] == "tool"
        assert history[2]["role"] == "user"
        # The tool result comes BEFORE the user image message
        assert history[1]["role"] == "tool"
        assert history[2]["content"][0]["type"] == "image_url"

    @pytest.mark.asyncio
    async def test_process_tool_call_result_injection_order(self):
        """
        Verify that process_tool_call_result adds extra messages AFTER the tool result
        in context.history.
        """
        from broca.loop_engine import DefaultLoopEngine

        # Create a minimal LoopEngine mock
        engine = MagicMock(spec=DefaultLoopEngine)
        engine.config = MagicMock()
        engine.config.interactive = False
        engine.turn_id = "turn_1"
        engine.agent_id = "agent_1"
        engine.session_id = "session_1"
        engine.step_id = "step_1"
        engine.communicator = AsyncMock()
        engine.session_manager = AsyncMock()
        engine.context = MagicMock()

        # Track what's added to context
        added_messages = []

        async def mock_add_message(msg, db_id=None):
            added_messages.append(msg)

        engine.context.add_message = mock_add_message
        engine.context.format_tool_call_result = lambda m: {
            "role": "tool",
            "tool_call_id": "call_123",
            "content": "tool result here",
        }

        # Mock message service
        mock_db_msg = MagicMock()
        engine.session_manager.message_service.get = AsyncMock(return_value=mock_db_msg)
        engine.session_manager.save_message = AsyncMock(return_value=True)

        # Tool call mock
        tool_call = MagicMock()
        tool_call.id = "call_123"
        tool_call.function = MagicMock()
        tool_call.function.name = "read_image"
        tool_call.function.arguments = '{"file_path": "test.png"}'

        # ToolResult with extra context messages
        extra_msg = {
            "llm_message": {
                "role": "user",
                "content": [
                    {
                        "type": "image_url",
                        "image_url": {"url": "https://cdn.example.com/img.png"},
                    },
                    {"type": "text", "text": "Image: test.png"},
                ],
            },
            "data": {
                "content": "Image: test.png",
                "files": [
                    {"name": "test.png", "url": "https://cdn.example.com/img.png", "type": "image/png"}
                ],
            },
            "role": "user",
        }
        tool_result = ToolResult(
            status=ToolStatus.SUCCESS,
            content="图片已读取",
            extra_context_messages=[extra_msg],
        )

        # Run process_tool_call_result
        result = await DefaultLoopEngine.process_tool_call_result(engine, tool_call, tool_result)

        assert result is True

        # The first message added is the tool result
        assert added_messages[0]["role"] == "tool"
        # The second message added is the user image
        assert added_messages[1]["role"] == "user"
        assert added_messages[1]["content"][0]["type"] == "image_url"

        # save_message should have been called for the extra message
        assert engine.session_manager.save_message.called
        # Verify tool_injected marker is set in the saved data
        save_call = engine.session_manager.save_message.call_args
        saved_data = save_call[1].get("data", {})
        assert saved_data.get("tool_injected") is True

        # No broadcast to frontend (tool_injected messages are internal)
        engine.communicator.send_message.assert_not_called()


# ── parse_message compatibility ───────────────────────────────


class TestParseMessageCompatibility:
    """Verify that the LLM client's parse_message can handle user messages with images."""

    def test_parse_user_message_with_image_files(self):
        """
        Simulate what happens when a user message with image files is parsed.
        The read_image tool's DB data format must be compatible with parse_message.
        """
        from broca.session.models import Message, MessageType

        # Simulate the data that read_image stores in DB
        files = [
            {
                "name": "photo.png",
                "url": "https://cdn.example.com/uploads/20261013/photo.png",
                "type": "image/png",
            }
        ]
        data = {
            "content": "Image: photo.png",
            "files": files,
        }

        # Build a Message object similar to what would be stored
        msg = Message(
            message_id=f"msg_{uuid.uuid4().hex[:16]}",
            session_id="test_session",
            role="user",
            message_type=MessageType.USER_MESSAGE,
            data=data,
        )

        # Use the LLM client's parse_message (real instance so helper methods work)
        from broca.llm import LLMClient

        llm_client = LLMClient(
            config={
                "openai": {
                    "base_url": "https://api.openai.com/v1",
                    "api_key": "sk-test",
                    "models": {
                        "gpt-4o": {
                            "model": "gpt-4o",
                            "meta": {"modality": {"text": "", "image": {}}},
                        }
                    },
                }
            }
        )

        result = llm_client.parse_message(
            provider="openai", model="gpt-4o", message=msg
        )

        assert result["role"] == "user"
        # Content should include image_url parts
        assert isinstance(result["content"], list)
        image_parts = [p for p in result["content"] if p.get("type") == "image_url"]
        assert len(image_parts) == 1
        assert image_parts[0]["image_url"]["url"] == files[0]["url"]


# ── build_history_from_session reconstruction ─────────────────


class TestBuildHistoryReconstruction:
    """Verify build_history_from_session can reconstruct image messages."""

    @pytest.mark.asyncio
    async def test_reconstruct_image_message(self):
        """
        Simulate: a user image message saved by read_image tool is in DB.
        build_history_from_session should reconstruct it correctly.
        """
        from broca.session.models import Message, MessageRole, MessageType

        # The image message as stored by the tool (via process_tool_call_result)
        llm_message = {
            "role": "user",
            "content": [
                {
                    "type": "image_url",
                    "image_url": {
                        "url": "https://cdn.example.com/uploads/20261013/test.png"
                    },
                },
                {"type": "text", "text": "Image: test.png"},
            ],
        }

        # In DB, content is stored as json.dumps(llm_message)
        stored_content = json.dumps(llm_message, ensure_ascii=False)

        db_message = MagicMock(spec=Message)
        db_message.message_id = "msg_test123"
        db_message.message_type = MessageType.USER_MESSAGE
        db_message.is_truncated = False
        db_message.is_expired = False
        db_message.data = {"content": stored_content, "files": []}
        db_message.role = MessageRole.USER

        # Build context with mocked session_manager
        from broca.context import Context
        from broca.agent_configs import AgentConfig

        agent_config = MagicMock(spec=AgentConfig)
        agent_config.workspace = "/tmp"
        agent_config.system_prompt_template = "You are a test agent."
        agent_config.environment = None
        agent_config.role_description = None
        agent_config.skills = []

        session_manager = AsyncMock()
        session_manager.session_id = "test_session"

        # Mock get_messages to return our image message
        async def mock_get_messages(agent_id=None):
            return [db_message]

        session_manager.get_messages = mock_get_messages

        context = Context(agent_config, session_manager)

        # Run build_history_from_session
        await context.build_history_from_session("test_agent")

        # Find the user image message in history
        user_msgs = [m for m in context.history if m.get("role") == "user"]
        # There should be at least one user message (the image)
        assert len(user_msgs) >= 1

        # The last user message should be the image
        image_msg = user_msgs[-1]
        assert isinstance(image_msg["content"], list)
        assert image_msg["content"][0]["type"] == "image_url"
        assert (
            image_msg["content"][0]["image_url"]["url"]
            == "https://cdn.example.com/uploads/20261013/test.png"
        )


# ── Integration: full tool execution ─────────────────────────


class TestFullToolExecution:
    """End-to-end test: tool execution → ToolResult → message structure."""

    @pytest.mark.asyncio
    async def test_full_flow(self, tool, mock_agent, dummy_image):
        """Full flow: validate → build local ref → construct message → ToolResult."""
        ctx = ToolCallContext()
        ctx.workspace = tempfile.gettempdir()
        ctx.agent = mock_agent

        result = await tool.execute(
            arguments=json.dumps({"file_path": dummy_image}),
            context=ctx,
        )

        assert result.status == ToolStatus.SUCCESS
        assert len(result.extra_context_messages) == 1

        # Verify the complete structure
        extra = result.extra_context_messages[0]

        # llm_message: valid LLM API format
        llm = extra["llm_message"]
        assert llm["role"] == "user"
        assert isinstance(llm["content"], list)
        types = [p["type"] for p in llm["content"]]
        assert "image_url" in types
        assert "text" in types

        # data: valid DB format
        assert "content" in extra["data"]
        assert "files" in extra["data"]
        assert extra["data"]["files"][0]["name"] == "test.png"
        assert extra["data"]["files"][0]["type"] == "image/png"

        # role: for DB storage
        assert extra["role"] == "user"

        # to_dict should NOT include extra_context_messages
        d = result.to_dict()
        assert "extra_context_messages" not in d
        assert d["status"] == ToolStatus.SUCCESS


# ── Non-wire image formats (regression: session_04f12050980a4c8b) ──


class TestNonWireImageFormat:
    """SVG（及任何服务商不接受的 mime）必须在注入前被拒绝。

    回归背景：``read_image`` 曾把 ``/tmp/header_120.svg`` 注入为 image_url，物化后
    发送 ``data:image/svg+xml;base64,...``，DeepSeek 系直接返回
    ``400 InvalidParameter.UnsupportedImageFormat``。由于 ref 会持久化进历史，该
    session 之后每个 turn 都在重发这张图 → 会话完全卡死（连续多个 turn 失败，
    undo 也救不回来）。
    """

    @pytest.fixture
    def dummy_svg(self, tmp_path):
        svg = tmp_path / "shot.svg"
        svg.write_text('<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>')
        return str(svg)

    @pytest.mark.asyncio
    async def test_svg_returns_actionable_error(
        self, tool, context, mock_agent, dummy_svg
    ):
        ctx = ToolCallContext()
        ctx.workspace = context.workspace
        ctx.agent = mock_agent

        result = await tool._execute({"file_path": dummy_svg}, ctx)

        assert result.status == ToolStatus.ERROR
        assert "image/svg+xml" in result.content
        assert "PNG" in result.content
        # 关键：绝不能注入 image_url 上下文（那是会话被毒化的来源）
        assert result.extra_context_messages == []

    @pytest.mark.asyncio
    async def test_svg_rejected_before_any_injection(
        self, tool, context, mock_agent, dummy_svg
    ):
        """SVG 在注入前被拒绝：不产生任何 image_url 上下文。"""
        ctx = ToolCallContext()
        ctx.workspace = context.workspace
        ctx.agent = mock_agent

        result = await tool._execute({"file_path": dummy_svg}, ctx)

        assert result.status == ToolStatus.ERROR
        assert result.extra_context_messages == []

    @pytest.mark.asyncio
    async def test_raster_image_still_injected(
        self, tool, context, mock_agent, dummy_image
    ):
        """PNG 等受支持格式行为不变。"""
        ctx = ToolCallContext()
        ctx.workspace = context.workspace
        ctx.agent = mock_agent

        result = await tool._execute({"file_path": dummy_image}, ctx)

        assert result.status == ToolStatus.SUCCESS
        assert len(result.extra_context_messages) == 1
        part = result.extra_context_messages[0]["llm_message"]["content"][0]
        assert part["type"] == "image_url"

    @pytest.mark.asyncio
    async def test_description_warns_about_svg(self, tool):
        """工具描述必须显式警告 SVG 不可用（避免模型再踩同一个坑）。"""
        desc = tool.description.lower()
        assert "svg" in desc
        assert "png" in desc
        param_desc = tool.parameters["properties"]["file_path"]["description"].lower()
        assert "svg" in param_desc


# ── Fire-and-forget upload copy (frontend preview whitelist) ──


class TestUploadCopy:
    """read_image 现在会把图片异步复制进白名单 uploads 目录。

    回归背景：read_image 只产出 ``/api/files/raw?path=<原路径>``，而 ``/files/raw``
    有路径白名单（``~/.broca`` + 已注册 session workspace）。当图片在 /tmp 等
    白名单外路径时，前端 ``<img src>`` 直接 403 → 破图。现在改为 fire-and-forget
    复制到 ``<broca_home>/uploads/YYYYMMDD/`` 并让展示 URL 指向该副本；ref 的
    ``path`` 仍指向原文件（保证 LLM 物化读得到）。
    """

    async def _drain(self):
        from broca.tools import image as image_mod

        if image_mod._upload_tasks:
            await asyncio.gather(*list(image_mod._upload_tasks))

    @pytest.mark.asyncio
    async def test_display_url_points_to_whitelisted_copy(
        self, tool, context, mock_agent, tmp_path
    ):
        from urllib.parse import parse_qs, urlparse

        from broca.media.ref import decode_media_ref
        from broca.tools import image as image_mod

        img = tmp_path / "shot.png"
        content = b"\x89PNG\r\n\x1a\n" + b"\x07" * 40
        img.write_bytes(content)

        ctx = ToolCallContext()
        ctx.workspace = str(tmp_path)
        ctx.agent = mock_agent

        result = await tool._execute({"file_path": str(img)}, ctx)
        assert result.status == ToolStatus.SUCCESS
        extra = result.extra_context_messages[0]

        # ref 的 path 仍指向原文件（LLM 物化读得到），url 指向副本
        meta = decode_media_ref(extra["llm_message"]["content"][0]["image_url"]["url"])
        assert meta["path"] == str(img.resolve())

        # 展示 URL 指向 whitelist 内的 uploads 副本
        file_url = extra["data"]["files"][0]["url"]
        assert file_url.startswith("/api/files/raw?path=")
        copy_path = Path(parse_qs(urlparse(file_url).query)["path"][0])
        uploads_root = image_mod._uploads_root().resolve()
        assert copy_path.resolve().is_relative_to(uploads_root)
        assert copy_path != img.resolve()

        # 等 fire-and-forget 复制完成：副本内容与原图一致
        await self._drain()
        assert copy_path.exists()
        assert copy_path.read_bytes() == content

    @pytest.mark.asyncio
    async def test_no_redundant_copy_when_source_already_in_uploads(
        self, tool, context, mock_agent
    ):
        """源文件已在 uploads 目录内 → 就地引用，不再重复复制。"""
        from urllib.parse import parse_qs, urlparse

        from broca.tools import image as image_mod

        src_dir = image_mod._uploads_root() / "20260101"
        src_dir.mkdir(parents=True, exist_ok=True)
        img = src_dir / "already.png"
        img.write_bytes(b"\x89PNG\r\n\x1a\n" + b"\x01" * 20)

        ctx = ToolCallContext()
        ctx.workspace = str(src_dir)
        ctx.agent = mock_agent

        result = await tool._execute({"file_path": str(img)}, ctx)
        assert result.status == ToolStatus.SUCCESS

        file_url = result.extra_context_messages[0]["data"]["files"][0]["url"]
        copy_path = Path(parse_qs(urlparse(file_url).query)["path"][0])
        assert copy_path.resolve() == img.resolve()
        # 没有排任何后台复制任务
        assert not image_mod._upload_tasks

    @pytest.mark.asyncio
    async def test_known_but_non_wire_format_gets_conversion_hint(
        self, tool, context, tmp_path
    ):
        """比如 .tiff：是图片但不能作为视觉输入，报错应给出转换建议而非"不是图片文件"。"""
        f = tmp_path / "scan.tiff"
        f.write_bytes(b"II*\x00fake-tiff")
        result = await tool._execute({"file_path": str(f)}, context)
        assert result.status == ToolStatus.ERROR
        assert ".tiff" in result.content
        assert "不是图片文件" not in result.content
        assert "PNG" in result.content
        assert result.extra_context_messages == []
