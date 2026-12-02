"""让扩展测试对着**工作区源码**跑，而不是 `poetry install` 拷进 site-packages 的快照。

做法与 `broca-web/backend/tests/conftest.py`、`extensions/message-search/backend/tests/`、
`extensions/feishu-bridge/backend/tests/` 完全一致：pytest 会把本测试目录放进 `sys.path[0]`，
于是 `from app...` 会解析到旧副本。

路径推算：本文件 → tests(0) → backend(1) → voice-input(2) → extensions(3) → 仓库根(4)。
"""

import json
import sys
from pathlib import Path
from typing import Any

import pytest

_BACKEND_ROOT = str(Path(__file__).resolve().parents[4] / "broca-web" / "backend")
if sys.path and sys.path[0] != _BACKEND_ROOT:
    sys.path.insert(0, _BACKEND_ROOT)

from app.core.config import settings  # noqa: E402 - 必须在 sys.path 之后
from app.extensions import config as ext_config  # noqa: E402
from app.extensions.host import ExtensionHost  # noqa: E402

VOICE_ID = "voice-input"
STATUS_PATH = f"/api/{VOICE_ID}/status"
ASR_WS_PATH = "/api/asr/stream"
CONFIG_FILENAME = str(Path(VOICE_ID) / "configs.json")
# tests(0) → backend(1) → voice-input(2) → extensions(3)
EXTENSIONS_ROOT = Path(__file__).resolve().parents[3]


@pytest.fixture
def config_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """把扩展配置目录指到 tmp_path，绝不读写真实 ``~/.broca``。"""
    config_path = tmp_path / "configs.json"
    config_path.write_text("{}", encoding="utf-8")
    monkeypatch.setattr(settings, "broca_config", str(config_path))
    monkeypatch.setattr(ext_config, "_logged_paths", set())
    return config_path.parent / "extensions"


@pytest.fixture
def write_extension_config(config_dir: Path):
    """写入 ``<tmp>/extensions/voice-input/configs.json``（只写给的键，其余走默认值）。"""

    def _write(values: dict[str, Any]) -> Path:
        path = config_dir / CONFIG_FILENAME
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(values, ensure_ascii=False), encoding="utf-8")
        return path

    return _write


def load_voice_ext():
    """用**真实** `ExtensionHost` 加载仓库里的 voice-input 扩展。"""
    host = ExtensionHost(root=EXTENSIONS_ROOT, enabled_resolver=lambda ext_id: ext_id == VOICE_ID)
    loaded = [ext for ext in host.load() if ext.manifest.id == VOICE_ID]
    assert len(loaded) == 1, [ext.manifest.id for ext in loaded]
    assert loaded[0].error is None, loaded[0].error
    assert loaded[0].router is not None
    assert loaded[0].ws_router is not None
    return loaded[0]


@pytest.fixture
def voice_ext():
    """已加载的 voice-input 扩展（含 ``.module``，可读兄弟模块与 monkeypatch 类属性）。"""
    return load_voice_ext()
