"""voice-input 的 TUI 实现入口（``extensions/voice-input/tui/extension.py``）。

激活做两件事，顺序固定（计划 Task 4.2 的关键决策）：1. **启动时探测一次录音能力**（结果被
Task 4.2.1 缓存，后续不再抓设备）：
   - 不可用 → **不注册** ``AudioInput`` 贡献，只在状态栏/设置屏提示一次原因。
     于是输入框渲染成「没有麦克风」——「停用扩展 = 麦克风消失」这条语义由贡献点本身
     承担，核心不需要任何开关或 id 判断（G3 / F7）；
2. 可用 → 注册 ``AudioInput`` 的 component token，实现是一个零参工厂（每次输入框挂载
   造一个新的 ``MicButton``）。

ASR 地址由宿主给的服务基址拼出来（``context.api_base_url`` + ``/api/asr/stream``），
远程部署的令牌来自 ``context.auth_token`` —— 插件不自己读配置、不自己 new HTTP 客户端。
"""

from __future__ import annotations

from typing import Any

from broca_tui.plugins.paths import load_sibling_module

#: 兄弟模块：录音能力层（Task 4.2.1）与 ASR 客户端/麦克风 widget（本任务）。
_recording = load_sibling_module(__file__, "recording")
_audio_input = load_sibling_module(__file__, "audio_input")
_asr = load_sibling_module(__file__, "asr_client")

MicButton = _audio_input.MicButton
build_asr_url = _asr.build_asr_url

__all__ = ["MicButton", "activate"]


def activate(context: Any) -> None:
    """注册麦克风按钮（不可用时安静降级，不注册贡献）。

    Args:
        context: :class:`broca_tui.plugins.context.TuiExtensionContext`。
    """
    probe = _recording.probe_backend()
    if not probe:
        # 提示**一次**即可：输入框不出现麦克风，用户不会被弹窗打扰（G4 / F2 / F10）。
        # 「重启」必须写进文案：探测结果缓存在本进程，首次运行撞上系统授权弹窗时
        # 抓到的帧全是静音，授权后同一进程里不会再探测第二次。
        context.notify(f"语音输入不可用：{probe.reason}（授权后请重启 TUI）", "warning")
        return

    asr_url = build_asr_url(
        getattr(context, "api_base_url", ""),
        token=getattr(context, "auth_token", ""),
    )

    def _factory() -> Any:
        """每次输入框挂载造一个新按钮（Textual widget 不能重新挂载）。"""
        return MicButton(asr_url=asr_url, notify=context.notify)

    context.contributions.component("AudioInput", _factory)
