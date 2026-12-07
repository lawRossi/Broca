"""静态资源缓存策略的回归测试。

背景（2026-12 回归）：公式渲染上线后，用户 `install.sh` 装完、`broca service restart`
之后仍然「不能渲染」，而产物其实是对的。链路是这样的：

1. `nginx-broca.conf` 完全没有 `Cache-Control`，浏览器对 `index.html` 走启发式缓存，
   可能连请求都不发，一直用旧入口；
2. `install.sh` 用 `cp -r` 覆盖、**不清理**目标目录，于是旧代的 `index-<hash>.js`
   全都还在磁盘上 —— 被缓存住的旧 `index.html` 引用的 chunk 依然可访问，
   旧前端照常启动、控制台一条报错都没有，表现就是「页面正常但没有新功能」。

这两条都不是功能 bug，单元测试照不到，所以在这里把配置钉死：
- `index.html` 必须 `no-cache, must-revalidate`（文件名不带 hash，必须回源校验）；
- `/assets/` 可以长期强缓存（文件名带内容 hash，换版本即换 URL）；
- 部署前必须清空目标目录（否则旧 chunk 残留，旧入口继续可启动）。
"""

from __future__ import annotations

from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
INSTALL_SH = REPO / "scripts" / "install.sh"
SERVICE_MANAGER = REPO / "broca" / "service_manager.py"


@pytest.fixture(scope="module")
def install_sh() -> str:
    return INSTALL_SH.read_text(encoding="utf-8")


@pytest.fixture(scope="module")
def service_manager() -> str:
    return SERVICE_MANAGER.read_text(encoding="utf-8")


class TestNginxCacheHeaders:
    """入口不进缓存、带 hash 的静态资源长缓存。"""

    def test_install_sh_marks_index_html_no_cache(self, install_sh: str):
        # try_files 的 `/index.html` 兜底是一次内部重定向，所以 `location = /index.html`
        # 对 SPA 深链同样生效。
        assert "location = /index.html {" in install_sh
        assert 'add_header Cache-Control "no-cache, must-revalidate";' in install_sh

    def test_install_sh_marks_hashed_assets_immutable(self, install_sh: str):
        assert "location /assets/ {" in install_sh
        assert 'add_header Cache-Control "public, max-age=31536000, immutable";' in install_sh

    def test_both_https_and_http_templates_carry_the_headers(self, install_sh: str):
        # HTTPS 模式与 HTTP 模式是两段独立模板，漏一段就会有一半用户继续吃到旧入口。
        assert install_sh.count("location = /index.html {") == 2
        assert install_sh.count("location /assets/ {") == 2

    def test_windows_nginx_template_carries_the_headers(self, service_manager: str):
        # Windows 走 service_manager 的 nginx 模板，同一套陈旧缓存问题。
        assert "location = /index.html {{" in service_manager
        assert 'add_header Cache-Control "no-cache, must-revalidate";' in service_manager
        assert "location /assets/ {{" in service_manager


class TestDeployPrunesStaleChunks:
    """部署到 nginx 目录前必须先清空，避免旧代 chunk 让旧入口继续可启动。"""

    CP_PATTERN = 'cp -r "$WEB_DIST_DIR/"* "$NGINX_DIST_DIR/"'

    def _copies(self, text: str) -> list[int]:
        return [i for i in range(len(text)) if text.startswith(self.CP_PATTERN, i)]

    def test_every_copy_is_preceded_by_a_prune(self, install_sh: str):
        positions = self._copies(install_sh)
        assert positions, "install.sh 里没有找到前端产物拷贝语句（断言需要跟着改）"

        for pos in positions:
            # 往前找 6 行就够了：清空语句紧贴拷贝语句（中间只有注释）
            head = install_sh[:pos]
            window = "\n".join(head.splitlines()[-6:])
            assert "rm -rf" in window and "$NGINX_DIST_DIR" in window, (
                "拷贝前没有清空目标目录，旧代 index-<hash>.js 会残留 → 被缓存住的旧入口仍能启动"
            )

    def test_manual_sudo_instructions_also_prune(self, install_sh: str):
        # 没有 sudo 的场景会打印手动命令给用户照抄，同样必须带清空步骤。
        assert 'sudo find $NGINX_DIST_DIR -mindepth 1 -maxdepth 1 -exec rm -rf {} +' in install_sh
