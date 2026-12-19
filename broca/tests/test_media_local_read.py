"""本地媒体字节读取单测（local ref 读盘）。外部存储已移除，仅保留 local kind。"""

import base64
import hashlib

import pytest

from broca.media.errors import MediaMaterializeError
from broca.media.materializer import MediaMaterializer


def make_config():
    return {
        "prov": {
            "base_url": "https://x",
            "api_key": "k",
            "models": {"m": {"model": "openai/x", "meta": {"modality": {"text": "", "image": {}}}}},
        }
    }


def local_ref(path, data):
    return {
        "kind": "local",
        "path": str(path),
        "url": "/files/raw?path=x",
        "sha256": hashlib.sha256(data).hexdigest(),
        "mime": "image/png",
        "size": len(data),
    }


class TestLocalRead:
    @pytest.mark.asyncio
    async def test_local_reads_bytes_without_network(self, tmp_path, monkeypatch):
        data = b"hello-local-bytes"
        p = tmp_path / "a.png"
        p.write_bytes(data)

        # 任何 httpx 调用都应报错 → 证明 local 不触网
        class BoomClient:
            def __init__(self, *a, **k):
                raise AssertionError("should not create httpx client")

        import httpx
        monkeypatch.setattr(httpx, "AsyncClient", BoomClient)

        mat = MediaMaterializer(make_config())
        out = await mat._read_bytes(local_ref(p, data))
        assert out == data

    @pytest.mark.asyncio
    async def test_local_missing_raises(self, tmp_path):
        mat = MediaMaterializer(make_config())
        ref = local_ref(tmp_path / "nope.png", b"x")
        with pytest.raises(MediaMaterializeError):
            await mat._read_bytes(ref)

    @pytest.mark.asyncio
    async def test_to_base64_integration(self, tmp_path):
        data = b"\x89PNGdata"
        p = tmp_path / "a.png"
        p.write_bytes(data)
        mat = MediaMaterializer(make_config())
        url = await mat._to_base64(local_ref(p, data))
        assert url.startswith("data:image/png;base64,")
        assert base64.b64decode(url.split(",", 1)[1]) == data
