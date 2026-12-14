"""会话列表屏的两个弹窗（从 screens/session_list.py 抽出）。

`CreateSessionDialog`（新建会话）与 `DeleteConfirmDialog`（删除确认）各自独立，
与列表渲染无关。
"""

from __future__ import annotations

from textual.app import ComposeResult
from textual.containers import Horizontal, Vertical
from textual.screen import ModalScreen
from textual.widgets import Button, Input, Label, Select

from broca_tui.api.session import SessionAPI
from broca_tui.config import current_workspace
from broca_tui.core.llm_selection import only_model_id
from broca_tui.widgets.common.select_utils import select_value_or_none


class CreateSessionDialog(ModalScreen):
    """Modal dialog for creating a new session.

    Supports:
    - Optional session name
    - Workspace defaulting to current working directory
    - Session type selection (normal / agent-orchestration)
    - Optional LLM provider and model selection
    """

    def __init__(self, **kwargs):
        super().__init__(**kwargs)
        self._api = SessionAPI()
        self._selected_type = "normal"

    def compose(self) -> ComposeResult:
        """Create the dialog layout."""
        with Vertical(classes="dialog"):
            yield Label("创建新会话", classes="dialog-title")

            yield Label("名称:", classes="dialog-label")
            yield Input(
                placeholder="会话名称（可选）", id="input-name", classes="dialog-input"
            )

            yield Label("Workspace:", classes="dialog-label")
            # 默认 = 当前项目（启动目录），与默认落点/「只看当前项目」同一口径
            yield Input(
                placeholder="工作空间路径",
                value=current_workspace(),
                id="input-workspace",
                classes="dialog-input",
            )

            yield Label("类型:", classes="dialog-label")
            with Horizontal(classes="dialog-type-row"):
                yield Button(
                    "📝 普通会话", id="btn-type-normal", classes="dialog-input selected"
                )
                yield Button(
                    "🤖 Agent 编排", id="btn-type-orch", classes="dialog-input"
                )

            yield Label("LLM 配置（可选，不选则使用默认）", classes="dialog-label")
            with Horizontal(classes="dialog-select-row"):
                yield Select(
                    [("加载中...", "")],
                    id="input-provider",
                    prompt="选择提供商...",
                    classes="dialog-select",
                )
                yield Select(
                    [],
                    id="input-model",
                    prompt="选择模型...",
                    disabled=True,
                    classes="dialog-select",
                )

            with Horizontal(classes="dialog-actions"):
                yield Button("取消", id="btn-cancel", classes="cancel-btn")
                yield Button("创建", id="btn-create", variant="primary")

    async def on_mount(self) -> None:
        """Fetch available LLM providers on mount."""
        try:
            providers = await self._api.get_llm_providers()
            options: list[tuple[str, str | None]] = [("默认", "")]
            for p in providers:
                label = p.get("name", p["id"])
                options.append((label, p["id"]))
            provider_select = self.query_one("#input-provider", Select)
            provider_select.set_options(options)
        except Exception:
            # If can't fetch providers, keep the prompt placeholder
            self.notify("无法加载 LLM 提供商列表", severity="warning", timeout=3)

    async def on_select_changed(self, event: Select.Changed) -> None:
        """Handle Select changes — provider selection triggers model loading."""
        if event.select.id == "input-provider":
            # NoSelection 哨兵（Select.NULL）与空字符串（"默认"）都归一化为 None
            provider: str | None = select_value_or_none(event.value)
            await self._on_provider_selected(provider)

    async def _on_provider_selected(self, provider: str | None) -> None:
        """Fetch models when a provider is selected.

        Args:
            provider: The selected provider ID, or empty string for default.
        """
        model_select = self.query_one("#input-model", Select)

        if not provider:
            # "默认" selected — disable model select
            model_select.disabled = True
            model_select.set_options([])
            return

        # Fetch models for the selected provider
        try:
            model_select.disabled = True
            model_select.set_options([("加载中...", "")])
            models = await self._api.get_llm_models(provider)

            options: list[tuple[str, str | None]] = [("默认", "")]
            for m in models:
                label = m.get("name", m["id"])
                options.append((label, m["id"]))
            model_select.set_options(options)
            model_select.disabled = False
            # 只有一个模型 → 直接回填（对齐 Web/VS Code 的 ``loadModels``）：
            # 用户不用在「默认」之外再点一次那个唯一项。
            only = only_model_id(models)
            if only:
                model_select.value = only
        except Exception:
            model_select.set_options([("无法加载模型", "")])
            model_select.disabled = True
            self.notify(
                f"无法加载 {provider} 的模型列表", severity="warning", timeout=3
            )

    def on_button_pressed(self, event: Button.Pressed) -> None:
        """Handle button presses."""
        btn_id = event.button.id or ""
        if btn_id == "btn-type-normal":
            self._selected_type = "normal"
            self.query_one("#btn-type-normal", Button).classes = "dialog-input selected"
            self.query_one("#btn-type-orch", Button).classes = "dialog-input"
        elif btn_id == "btn-type-orch":
            self._selected_type = "agent-orchestration"
            self.query_one("#btn-type-orch", Button).classes = "dialog-input selected"
            self.query_one("#btn-type-normal", Button).classes = "dialog-input"
        elif btn_id == "btn-create":
            self._do_create()
        elif btn_id == "btn-cancel":
            self.dismiss({"action": "cancel"})

    def _do_create(self) -> None:
        """Collect form values and dismiss with result."""
        name = self.query_one("#input-name", Input).value.strip()
        workspace = self.query_one("#input-workspace", Input).value.strip()
        provider_select = self.query_one("#input-provider", Select)
        model_select = self.query_one("#input-model", Select)

        # provider/model: NoSelection 哨兵（Select.NULL）与空字符串（"默认"）都视为 None。
        # 注意 bool(Select.NULL) 是 True，不能用真值判断；也不要再写 Select.BLANK
        # （Textual 8.0 起它解析到 Widget.BLANK = False，判断会永远失效）。
        provider = select_value_or_none(provider_select.value)
        model = select_value_or_none(model_select.value)

        self.dismiss(
            {
                "action": "create",
                "description": name or None,
                "workspace": workspace or None,
                "category": self._selected_type,
                "provider": provider,
                "model": model,
            }
        )


class DeleteConfirmDialog(ModalScreen):
    """Confirm dialog for deleting a session."""

    def __init__(self, session_name: str, **kwargs):
        super().__init__(**kwargs)
        self._session_name = session_name

    def compose(self) -> ComposeResult:
        with Vertical(classes="dialog dialog-delete"):
            yield Label("⚠️ 确认删除", classes="dialog-title")
            yield Label(
                "确定要删除该会话吗？此操作不可撤销。", classes="dialog-content"
            )
            with Horizontal(classes="dialog-actions dialog-actions-delete"):
                yield Button("取消", id="btn-cancel", classes="cancel-btn")
                yield Button("删除", id="btn-confirm", classes="delete-btn")

    def on_button_pressed(self, event: Button.Pressed) -> None:
        """Handle button presses — dismiss with action result."""
        btn_id = event.button.id or ""
        if btn_id == "btn-confirm":
            self.dismiss({"action": "confirm"})
        elif btn_id == "btn-cancel":
            self.dismiss({"action": "cancel"})
