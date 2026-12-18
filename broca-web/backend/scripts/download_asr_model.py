#!/usr/bin/env python3
"""Download the voice-input ASR models: **SenseVoiceSmall (ONNX)** + **Silero VAD**.

语音输入扩展固定使用「SenseVoiceSmall 非流式 ONNX + Silero VAD」：
  - SenseVoice 模型：``model.int8.onnx``（轻量量化版，~239 MB）+ ``tokens.txt``
  - VAD 模型：``silero_vad.onnx``（~640 KB，轻量端点检测）

用法：
    python download_asr_model.py [--force]

下载源：默认走 **ModelScope**（国内快，实测 30+ MB/s）；失败回退 hf-mirror → 官方
huggingface.co。VAD 模型取自 k2-fsa/sherpa-onnx 的 GitHub release（仅 ~640KB）。

文件落在 ``~/.broca/models/asr/``：
    sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/{model.int8.onnx,tokens.txt}
    silero_vad.onnx
"""

import argparse
import os
import sys
import urllib.request
from pathlib import Path

#: SenseVoiceSmall 模型（扩展默认 model_name）
SENSEVOICE_MODEL = "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17"

#: SenseVoice 的下载源（按优先级）。每个条目 = (显示名, 基础下载函数) 在下方构造。
MODELSCOPE_REPO = "WEAAEW/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17"
HF_REPO = "csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17"

#: SenseVoice 需要拉的文件（ModelScope/HF 仓库里的相对路径）
SENSEVOICE_FILES = ("model.int8.onnx", "tokens.txt")

#: Silero VAD 模型（k2-fsa/sherpa-onnx GitHub release，~640KB）
VAD_URLS = (
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx",
)

MODEL_DIR = Path.home() / ".broca" / "models" / "asr"


def _log(msg: str) -> None:
    print(f"[ASR Download] {msg}", flush=True)


def _download_file(url: str, dest: Path, timeout: int = 60) -> bool:
    """把 url 下到 dest（带粗略进度）。返回 True 表示成功且大小 > 0。"""
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            total = int(resp.headers.get("Content-Length") or 0)
            done = 0
            last_report = 0
            with open(tmp, "wb") as fh:
                while True:
                    chunk = resp.read(1 << 20)  # 1 MiB
                    if not chunk:
                        break
                    fh.write(chunk)
                    done += len(chunk)
                    if total and done - last_report >= 16 << 20:  # 每 ~16MB 报一次
                        last_report = done
                        _log(f"  {dest.name}: {done / 1e6:.0f}/{total / 1e6:.0f} MB")
        tmp.replace(dest)
        return dest.is_file() and dest.stat().st_size > 0
    except Exception as exc:  # noqa: BLE001 - 下载失败要能回退到下一个源
        _log(f"  下载失败 {url}: {exc}")
        try:
            if tmp.exists():
                tmp.unlink()
        except OSError:
            pass
        return False


def _download_sensevoice(dest_dir: Path, force: bool) -> bool:
    """下载 SenseVoice 模型文件（ModelScope → hf-mirror → 官方 HF）。"""
    dest_dir.mkdir(parents=True, exist_ok=True)
    needed = [f for f in SENSEVOICE_FILES if force or not (dest_dir / f).is_file()]
    if not needed:
        _log(f"SenseVoice 已存在：{dest_dir}（无需下载）")
        return True

    # 每个文件依次尝试的 URL 列表
    def sources_for(name: str) -> list[str]:
        return [
            f"https://modelscope.cn/api/v1/models/{MODELSCOPE_REPO}/repo?Revision=master&FilePath={name}",
            f"https://hf-mirror.com/{HF_REPO}/resolve/main/{name}",
            f"https://huggingface.co/{HF_REPO}/resolve/main/{name}",
        ]

    ok = True
    for name in needed:
        _log(f"SenseVoice: 下载 {name} …")
        downloaded = False
        for url in sources_for(name):
            if _download_file(url, dest_dir / name):
                downloaded = True
                break
        if not downloaded:
            _log(f"ERROR: {name} 所有源均下载失败")
            ok = False
    return ok


def _download_vad(force: bool) -> bool:
    """下载 Silero VAD 模型到 ``<model_dir>/silero_vad.onnx``。"""
    dest = MODEL_DIR / "silero_vad.onnx"
    if dest.is_file() and not force and dest.stat().st_size > 0:
        _log(f"VAD 已存在：{dest}（无需下载）")
        return True
    _log("VAD: 下载 silero_vad.onnx …")
    for url in VAD_URLS:
        if _download_file(url, dest):
            return True
    _log("ERROR: silero_vad.onnx 所有源均下载失败")
    return False


def main() -> None:
    parser = argparse.ArgumentParser(
        description="下载 voice-input 的 SenseVoiceSmall（ONNX）+ Silero VAD 模型",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="已存在也强制重新下载",
    )
    args = parser.parse_args()

    dest_dir = MODEL_DIR / SENSEVOICE_MODEL
    ok_sv = _download_sensevoice(dest_dir, args.force)
    ok_vad = _download_vad(args.force)

    if ok_sv and ok_vad:
        _log(f"✅ 完成：SenseVoice → {dest_dir}，VAD → {MODEL_DIR / 'silero_vad.onnx'}")
    else:
        _log("ERROR: 部分模型下载失败，请检查网络后重试")
        sys.exit(1)


if __name__ == "__main__":
    main()
