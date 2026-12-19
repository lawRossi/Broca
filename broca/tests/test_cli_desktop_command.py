"""CLI `broca desktop` 子命令测试（桌面语音悬浮球启动入口）。"""

import json
import pathlib
from types import SimpleNamespace

from broca.cli import main as cli


def test_parser_accepts_desktop_subcommand():
    parser = cli.create_parser()
    args = parser.parse_args(["desktop"])
    assert args.command == "desktop"
    assert args.dev is False
    assert args.no_build is False


def test_parser_desktop_flags():
    parser = cli.create_parser()
    assert parser.parse_args(["desktop", "--dev"]).dev is True
    assert parser.parse_args(["desktop", "--no-build"]).no_build is True


def _prep_desktop_dir(tmp_path, monkeypatch):
    vdir = tmp_path / "broca-desktop"
    (vdir / "node_modules").mkdir(parents=True)
    calls = []
    monkeypatch.setattr(cli, "get_desktop_path", lambda: vdir)
    monkeypatch.setattr(cli, "check_pnpm", lambda: True)
    monkeypatch.setattr(cli.subprocess, "run", lambda cmd, **kw: calls.append((cmd, kw)))
    return vdir, calls


def test_cmd_desktop_default_builds_and_starts(tmp_path, monkeypatch):
    vdir, calls = _prep_desktop_dir(tmp_path, monkeypatch)
    cli.cmd_desktop(SimpleNamespace(dev=False, no_build=False))
    assert calls[0][0] == ["pnpm", "start"]
    assert calls[0][1]["cwd"] == str(vdir)


def test_cmd_desktop_dev(tmp_path, monkeypatch):
    _, calls = _prep_desktop_dir(tmp_path, monkeypatch)
    cli.cmd_desktop(SimpleNamespace(dev=True, no_build=False))
    assert calls[0][0] == ["pnpm", "dev"]


def test_cmd_desktop_no_build(tmp_path, monkeypatch):
    _, calls = _prep_desktop_dir(tmp_path, monkeypatch)
    cli.cmd_desktop(SimpleNamespace(dev=False, no_build=True))
    assert calls[0][0] == ["pnpm", "exec", "electron", "."]


def test_cmd_desktop_missing_dir_exits(tmp_path, monkeypatch):
    monkeypatch.setattr(cli, "get_desktop_path", lambda: tmp_path / "nope")
    try:
        cli.cmd_desktop(SimpleNamespace(dev=False, no_build=False))
    except SystemExit as e:
        assert e.code == 1
    else:  # pragma: no cover
        raise AssertionError("expected SystemExit")


def test_cmd_desktop_missing_node_modules_exits(tmp_path, monkeypatch):
    vdir = tmp_path / "broca-desktop"
    vdir.mkdir()
    monkeypatch.setattr(cli, "get_desktop_path", lambda: vdir)
    monkeypatch.setattr(cli, "check_pnpm", lambda: True)
    calls = []
    monkeypatch.setattr(cli.subprocess, "run", lambda cmd, **kw: calls.append(cmd))
    try:
        cli.cmd_desktop(SimpleNamespace(dev=False, no_build=False))
    except SystemExit as e:
        assert e.code == 1
    else:  # pragma: no cover
        raise AssertionError("expected SystemExit")
    assert calls == []


def test_get_desktop_path_falls_back_to_install_json(tmp_path, monkeypatch):
    """pip 拷贝安装（脚本在 site-packages）时回退读 ~/.broca/install.json 的 project_root。"""
    fake_module = tmp_path / "site-packages" / "broca" / "cli" / "main.py"
    fake_module.parent.mkdir(parents=True)
    fake_module.write_text("", encoding="utf-8")
    monkeypatch.setattr(cli, "__file__", str(fake_module))

    project_root = tmp_path / "proj"
    (project_root / "broca-desktop").mkdir(parents=True)
    home = tmp_path / "home"
    (home / ".broca").mkdir(parents=True)
    (home / ".broca" / "install.json").write_text(
        json.dumps({"project_root": str(project_root)}), encoding="utf-8"
    )
    monkeypatch.setattr(pathlib.Path, "home", classmethod(lambda cls: home))

    assert cli.get_desktop_path() == project_root / "broca-desktop"
