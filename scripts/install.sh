#!/usr/bin/env bash
# ============================================================================
# Broca - 一键安装脚本
# ============================================================================
# 本脚本会完成以下操作：
#   1. 检查系统依赖 (Python 3.12+, Node.js/pnpm)
#   2. 安装 broca Python 模块到当前 Python 环境
#   4. 安装前端依赖并构建
#   5. 检测 nginx 情况，配置前端部署方式
#   6. 创建 supervisor 配置，管理后端/前端进程
#   7. 创建日志与运行目录，完成安装
#
# 可选环境变量（默认都不开）：
#   BROCA_INSTALL_FEISHU=true   额外安装 broca-web/backend 的 feishu extra（lark-oapi），
#                               用于飞书桥接扩展 extensions/feishu-bridge。
#                               默认不装：装不上也不影响后端启动，扩展会优雅降级。
#
# 命令行参数：
#   --https                     启用前端 HTTPS（默认禁用，使用 HTTP）
#   --skip-frontend             跳过前端构建与 nginx 部署，仅安装后端
#   --vscode                    额外构建 VS Code 插件（broca-vscode），打包 .vsix
#                               并直接安装到本机 VS Code（需要 code 命令）
#   --desktop                   额外构建桌面应用（Electron 语音悬浮球 broca-desktop），
#                               打包并安装为系统应用（macOS → /Applications，Linux → AppImage + 应用入口）
#   --all                       同时启用 --vscode 与 --desktop
# ============================================================================

set -euo pipefail

# 获取当前用户名（避免 set -u 下 $USER 未定义时触发 "unbound variable"）
# $USER 通常在登录 shell 中已定义，但经 sudo/su/env -i 或容器环境调用时可能缺失，
# 用 id -un 作为可靠回退。
USER="${USER:-$(id -un)}"

# ---- LiteLLM 模型计价表：安装期只用包内本地表 ----
# alembic 迁移会 import broca.session.models → broca.session.__init__ →
# session_manager → litellm；litellm 在 import 时默认联网拉取
# raw.githubusercontent.com 的 model_prices_and_context_window.json。
# 网络受限（SSL 握手失败/代理）时会打 WARNING 并重试，无谓地拖慢安装。
# 安装阶段不需要联网计价数据，与 dev.sh / tests/conftest.py 的做法一致。
# 用 :- 保留用户显式设置（例如调试时想验证远程拉取）。
export LITELLM_LOCAL_MODEL_COST_MAP="${LITELLM_LOCAL_MODEL_COST_MAP:-true}"

# 检测是否为 root 用户（云容器常见：root 但无 sudo）
IS_ROOT=false
if [[ $(id -u) -eq 0 ]]; then
    IS_ROOT=true
fi

# ---- 颜色 ----
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
NC='\033[0m' # No Color

info()  { echo -e "${GREEN}[INFO]${NC} $*"; }
warn()  { echo -e "${YELLOW}[WARN]${NC} $*"; }
error() { echo -e "${RED}[ERROR]${NC} $*"; }
step()  { echo -e "\n${BLUE}==>${NC} $*"; }
prompt() { echo -e -n "${CYAN}==>${NC} $*"; }

# ---- OS 检测 ----
OS="$(uname -s)"
case "$OS" in
    Darwin)
        IS_MACOS=true
        # Homebrew nginx 配置目录 (Apple Silicon / Intel)
        HOMEBREW_NGINX_DIR=""
        if [[ -d "/opt/homebrew/etc/nginx" ]]; then
            HOMEBREW_NGINX_DIR="/opt/homebrew"
        elif [[ -d "/usr/local/etc/nginx" ]]; then
            HOMEBREW_NGINX_DIR="/usr/local"
        fi
        if [[ -z "$HOMEBREW_NGINX_DIR" ]]; then
            # macOS 上 nginx 是可选的，后续会询问是否跳过前端
            NGINX_SITES_DIR="/opt/homebrew/etc/nginx/sites-enabled"
            NGINX_CONF_BASE="/opt/homebrew/etc/nginx"
        else
            NGINX_SITES_DIR="${HOMEBREW_NGINX_DIR}/etc/nginx/sites-enabled"
            NGINX_CONF_BASE="${HOMEBREW_NGINX_DIR}/etc/nginx"
        fi
        NGINX_USER="_www"
        SED_INPLACE=("sed" "-i" "")
        ;;
    *)
        IS_MACOS=false
        NGINX_SITES_DIR="/etc/nginx/sites-enabled"
        NGINX_CONF_BASE="/etc/nginx"
        NGINX_USER="www-data"
        SED_INPLACE=("sed" "-i")
        ;;
esac

# sed -i 跨平台辅助函数
sed_inplace() {
    "${SED_INPLACE[@]}" "$@"
}

# 从 nginx.conf 的 user 指令检测 nginx 实际运行用户
# 容器环境可能以 nginx/http/nginx 等用户运行，不能假设 www-data
detect_nginx_user() {
    local conf_file=""
    for f in /etc/nginx/nginx.conf /usr/local/etc/nginx/nginx.conf /opt/homebrew/etc/nginx/nginx.conf; do
        if [[ -f "$f" ]]; then
            conf_file="$f"
            break
        fi
    done
    if [[ -z "$conf_file" ]]; then
        echo ""
        return
    fi
    # 匹配 "user xxx;" 或 "user xxx yyy;" 行（忽略注释行）
    local user_line
    user_line=$(grep -E '^\s*user\s+' "$conf_file" 2>/dev/null | head -1 | sed 's/^\s*user\s\+//' | awk '{print $1}')
    if [[ -n "$user_line" ]]; then
        echo "$user_line"
    else
        echo ""
    fi
}

# 确保目标路径的所有祖先目录对 other 具备执行（遍历）权限。
# 部分容器镜像会把根目录 / 设为 700，导致 nginx worker（非 root 用户）无法
# 遍历到 /var/www/... 下的静态文件，访问页面报 13: Permission denied / HTTP 500。
# 这里逐级为祖先目录补 o+x（等价于恢复默认 755 的可遍历性）。
ensure_path_traversable() {
    local target="${1%/}"
    local p="$target"
    while [[ -n "$p" && "$p" != "/" ]]; do
        p="$(dirname "$p")"
        if $IS_ROOT; then
            chmod o+x "$p" 2>/dev/null || true
        elif command -v sudo &>/dev/null; then
            sudo chmod o+x "$p" 2>/dev/null || true
        fi
    done
}

# ---- 工具函数 ----
# 前端依赖与构建统一在 $PROJECT_ROOT 的 pnpm workspace 中完成；
# 安装目录只接收构建产物，不再复制前端源码或在安装目录安装依赖。
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
BROCA_HOME="${HOME}/.broca"

# ---- workspace 依赖安装（构建产物的强制前置）----
# 前端与 VS Code 扩展都在 $PROJECT_ROOT 的 pnpm workspace 中构建；原脚本在前端
# 子目录里各自 pnpm install，随 workspace 统一已删除，因此构建前必须在仓库根
# 安装一次依赖。仅当本次安装确实需要构建产物时才执行（预构建产物
# BROCA_WEB_DIST / BROCA_VSIX 齐全，或跳过前端且无需打包扩展时完全不联网）。
# 失败必须给出可操作提示并中止，避免留下半成品部署。
WORKSPACE_DEPS_READY=false
ensure_workspace_deps() {
    if $WORKSPACE_DEPS_READY; then
        return 0
    fi
    cd "$PROJECT_ROOT"

    if [[ ! -f "$PROJECT_ROOT/pnpm-lock.yaml" ]]; then
        error "未找到 lockfile: $PROJECT_ROOT/pnpm-lock.yaml"
        error "前端/扩展构建依赖仓库根的单一 pnpm lockfile（--frozen-lockfile），请确认源码完整"
        exit 1
    fi

    if ! $USE_PNPM; then
        info "正在安装 pnpm（workspace 依赖由 pnpm lockfile 管理）..."
        local pnpm_boot_output
        if ! pnpm_boot_output=$(npm install -g pnpm 2>&1); then
            error "pnpm 安装失败: $pnpm_boot_output"
            error "请先手动安装 pnpm 10.x（corepack enable && corepack prepare pnpm@10.33.0 --activate）后重跑"
            exit 1
        fi
        USE_PNPM=true
        PNPM_MAJOR_VERSION=$(pnpm --version | cut -d. -f1)
    fi

    info "安装 workspace 依赖: pnpm install --frozen-lockfile"
    local install_output
    if ! install_output=$(pnpm install --frozen-lockfile 2>&1); then
        error "workspace 依赖安装失败：仓库根 pnpm install --frozen-lockfile"
        echo "$install_output" | tail -20
        error "常见原因与处理："
        error "  1) 无法访问 npm registry（离线/内网）：先在有网环境 pnpm install，再整体拷贝仓库（含 node_modules）"
        error "  2) lockfile 与 package.json 不一致：先 pnpm install 更新并提交 pnpm-lock.yaml"
        error "  3) 只需部署、不需要构建：用 BROCA_WEB_DIST=<dist 目录> BROCA_VSIX=<.vsix 文件> 传入预构建产物后重跑"
        exit 1
    fi
    echo "$install_output" | tail -5
    WORKSPACE_DEPS_READY=true
    info "workspace 依赖就绪"
}

# ---- 命令行参数 ----
ENABLE_HTTPS="false"   # 默认禁用 HTTPS; 通过 --https 指定为 "true" 启用
ENABLE_DESKTOP=false  # --desktop：额外构建并安装桌面应用（Electron 语音悬浮球）
ENABLE_VSCODE=false   # --vscode：额外构建 VS Code 插件并直接安装到本机 VS Code
for arg in "$@"; do
    case "$arg" in
        --https)
            ENABLE_HTTPS="true"
            ;;
        --skip-frontend)
            SKIP_FRONTEND=true
            ;;
        --desktop)
            ENABLE_DESKTOP=true
            ;;
        --vscode)
            ENABLE_VSCODE=true
            ;;
        --all)
            ENABLE_VSCODE=true
            ENABLE_DESKTOP=true
            ;;
    esac
done

# ---- 端口配置（可通过环境变量覆盖）----
# 后端 HTTP 端口 (默认 9000)
BROCA_BACKEND_PORT="${PORT:-9000}"
# SocketIO 端口 (默认 6868)
BROCA_SOCKETIO_PORT="${BROCA_SOCKETIO_PORT:-6868}"

echo -e "${BLUE}"
echo "==========================================="
echo "       Broca - One-Click Installer"
echo "==========================================="
echo -e "${NC}"

# ============================================================================
# Step 1: 检查系统依赖
# ============================================================================
step "Step 1/8: 检查系统依赖..."

# --- Python ---
PYTHON=""
for cmd in python3.12 python3 python; do
    if command -v "$cmd" &>/dev/null; then
        ver=$("$cmd" --version 2>&1 | grep -oE '[0-9]+\.[0-9]+' | head -1)
        major=${ver%.*}
        minor=${ver#*.}
        if [[ "$major" -ge 3 && "$minor" -ge 12 ]]; then
            PYTHON="$cmd"
            break
        fi
    fi
done

if [[ -z "$PYTHON" ]]; then
    error "需要 Python >= 3.12，请先安装。"
    exit 1
fi
info "Python: $($PYTHON --version)"

# --- pip ---
# 检测 pip：优先使用当前 Python 的 -m pip 模块；
# 若该 Python 未绑定 pip 模块（多版本共存或系统仅提供 pip/pip3 命令），
# 回退到系统 pip / pip3 命令，避免误报"pip 未安装"。
PIP_CMD=""
if $PYTHON -m pip --version &>/dev/null; then
    PIP_CMD="$PYTHON -m pip"
elif command -v pip &>/dev/null; then
    PIP_CMD="pip"
elif command -v pip3 &>/dev/null; then
    PIP_CMD="pip3"
fi

if [[ -z "$PIP_CMD" ]]; then
    error "pip 未安装，请先安装 pip。"
    exit 1
fi
info "pip: $($PIP_CMD --version | awk '{print $2}')"

# --- Node.js / pnpm ---
USE_PNPM=false
PNPM_MAJOR_VERSION=0
HAS_NODE=false
if command -v pnpm &>/dev/null; then
    HAS_NODE=true
    USE_PNPM=true
    PNPM_MAJOR_VERSION=$(pnpm --version | cut -d. -f1)
    info "pnpm: $(pnpm --version) (major v$PNPM_MAJOR_VERSION)"
elif command -v npm &>/dev/null; then
    HAS_NODE=true
    info "npm: $(npm --version) — 将使用 npm 代替 pnpm"
else
    warn "未检测到 Node.js，将跳过前端构建和 VS Code 插件打包。"
    warn "如需前端页面或 VS Code 插件，请先安装 Node.js (推荐 v18+)：https://nodejs.org"
    SKIP_FRONTEND=true
fi

# --- nginx 检测 ---
NGINX_CONF_DIR=""
NGINX_DIST_DIR=""
NGINX_SITE_CONF=""
WEB_DIST_DIR="$BROCA_HOME/frontend-dist"
BROCA_WEB_DIST="${BROCA_WEB_DIST:-}"
BROCA_VSIX="${BROCA_VSIX:-}"
# 如果 Node.js 不可用则已设为 true，否则初始为 false
SKIP_FRONTEND="${SKIP_FRONTEND:-false}"
if ! $SKIP_FRONTEND && command -v nginx &>/dev/null; then
    info "nginx: $(nginx -v 2>&1)"

    # 查找 nginx 配置目录
    NGINX_CONF_DIR=""
    for dir in "$NGINX_CONF_BASE" /etc/nginx /usr/local/etc/nginx /opt/homebrew/etc/nginx; do
        if [[ -d "$dir" ]]; then
            NGINX_CONF_DIR="$dir"
            break
        fi
    done

    if [[ -z "$NGINX_CONF_DIR" ]]; then
        if $IS_MACOS; then
            warn "已检测到 nginx 但未找到配置目录。"
            warn "请先确保 nginx 已正确安装: brew info nginx"
        else
            warn "已检测到 nginx 但未找到配置目录（已安装但未运行？）。"
            warn "请先启动 nginx: sudo systemctl start nginx"
        fi
        echo ""
        prompt "nginx 配置不完整，是否跳过前端部署，仅安装后端？(Y/n) "
        read -r skip_frontend_input
        if [[ ! "${skip_frontend_input:-y}" =~ ^[Nn]([Oo])?$ ]]; then
            SKIP_FRONTEND=true
            warn "将跳过前端部署，仅安装后端"
        else
            error "请修复 nginx 后重新运行安装脚本"
            exit 1
        fi
    else
        info "nginx 配置目录: $NGINX_CONF_DIR"
        # 确保 sites-enabled 目录存在
        if $IS_MACOS && [[ ! -d "$NGINX_SITES_DIR" ]]; then
            mkdir -p "$NGINX_SITES_DIR"
            # 如果 nginx.conf 没有引入 sites-enabled，尝试引入
            if ! grep -q "sites-enabled" "$NGINX_CONF_DIR/nginx.conf" 2>/dev/null; then
                warn "nginx.conf 未包含 sites-enabled 目录，自动添加..."
                sed_inplace -e '/^http {/a\
    include '"$NGINX_SITES_DIR"'/*.conf;' "$NGINX_CONF_DIR/nginx.conf" 2>/dev/null || \
                warn "无法自动修改 nginx.conf，请手动添加: include $NGINX_SITES_DIR/*.conf;"
            fi
        fi
    fi
elif ! $SKIP_FRONTEND; then
    echo ""
    warn "未检测到 nginx，无法部署前端页面。"
    prompt "是否跳过前端，仅安装后端？(Y/n) "
    read -r skip_frontend_input
    if [[ ! "${skip_frontend_input:-y}" =~ ^[Nn]([Oo])?$ ]]; then
        SKIP_FRONTEND=true
        warn "将跳过前端部署，仅安装后端"
        echo "  提示: 安装完成后可使用 VS Code 插件连接后端服务"
    else
        if $IS_MACOS; then
            error "请先安装 nginx: brew install nginx"
        else
            error "请先安装 nginx: sudo apt install nginx"
        fi
        exit 1
    fi
fi

# ============================================================================
# Step 2: 安装 broca Python 模块（虚拟环境感知）
# ============================================================================
step "Step 2/8: 安装 broca Python 模块..."

BROCA_VENV="$BROCA_HOME/venv"
cd "$PROJECT_ROOT"

# 检测是否已在虚拟环境中
IS_IN_VENV=false
if [[ -n "${VIRTUAL_ENV:-}" ]]; then
    IS_IN_VENV=true
    info "检测到已激活的虚拟环境: $VIRTUAL_ENV"
elif $PYTHON -c "import sys; sys.exit(0 if sys.prefix != sys.base_prefix else 1)" 2>/dev/null; then
    IS_IN_VENV=true
    info "检测到当前 Python 已在虚拟环境中"
fi

if $IS_IN_VENV; then
    # 已在虚拟环境中 — 从 venv 路径获取正确的 Python，而非 Step 1 检测的
    if [[ -n "${VIRTUAL_ENV:-}" ]]; then
        BROCA_VENV="$VIRTUAL_ENV"
    else
        BROCA_VENV=$($PYTHON -c "import sys; print(sys.prefix)")
    fi
    BROCA_PYTHON="$BROCA_VENV/bin/python"
    BROCA_PIP="$BROCA_PYTHON -m pip"
    info "直接使用当前虚拟环境: $($BROCA_PYTHON --version)"
    info "虚拟环境路径: $BROCA_VENV"
elif [[ -f "$BROCA_VENV/bin/python" ]]; then
    # 已有 broca 专属虚拟环境 — 验证其有效性
    info "检测到已有的 broca 虚拟环境: $BROCA_VENV"
    VENV_VALID=true

    # 检查 1: Python 可执行
    if ! "$BROCA_VENV/bin/python" --version &>/dev/null; then
        warn "虚拟环境 Python 不可执行"
        VENV_VALID=false
    fi

    # 检查 2: pip 可用
    if $VENV_VALID && ! "$BROCA_VENV/bin/python" -m pip --version &>/dev/null; then
        warn "虚拟环境中 pip 不可用 (venv 可能不完整)"
        VENV_VALID=false
    fi

    if $VENV_VALID; then
        info "虚拟环境有效，复用: $BROCA_VENV"
        BROCA_PYTHON="$BROCA_VENV/bin/python"
        BROCA_PIP="$BROCA_PYTHON -m pip"
    else
        warn "虚拟环境不完整，将重新创建..."
        rm -rf "$BROCA_VENV"
        info "创建 broca 专属虚拟环境: $BROCA_VENV"
        $PYTHON -m venv "$BROCA_VENV" || {
            error "虚拟环境创建失败"
            exit 1
        }
        info "虚拟环境创建成功"
        BROCA_PYTHON="$BROCA_VENV/bin/python"
        BROCA_PIP="$BROCA_PYTHON -m pip"
        info "使用虚拟环境 Python: $($BROCA_PYTHON --version)"
    fi
else
    # 创建 broca 专属虚拟环境
    info "创建 broca 专属虚拟环境: $BROCA_VENV"
    $PYTHON -m venv "$BROCA_VENV" || {
        error "虚拟环境创建失败"
        exit 1
    }
    info "虚拟环境创建成功"
    BROCA_PYTHON="$BROCA_VENV/bin/python"
    BROCA_PIP="$BROCA_PYTHON -m pip"
    info "使用虚拟环境 Python: $($BROCA_PYTHON --version)"
fi

# 验证虚拟环境中 pip 可用；若缺失则用 ensurepip 补齐
# （某些 Linux 发行版若缺 python3-venv/python3-pip 包，python -m venv 创建的 venv 不含 pip）
if ! $BROCA_PIP --version &>/dev/null; then
    info "虚拟环境缺少 pip，尝试使用 ensurepip 补齐..."
    $BROCA_PYTHON -m ensurepip --upgrade 2>&1 || {
        error "虚拟环境 pip 创建失败"
        exit 1
    }
    if ! $BROCA_PIP --version &>/dev/null; then
        error "虚拟环境 pip 仍不可用"
        exit 1
    fi
    info "pip 已通过 ensurepip 补齐: $($BROCA_PIP --version | awk '{print $2}')"
fi

# 升级 pip
info "升级 pip..."
PIP_OUTPUT=$($BROCA_PIP install --upgrade pip setuptools wheel build 2>&1) || {
    error "pip 升级失败"
    echo "$PIP_OUTPUT"
    exit 1
}
echo "$PIP_OUTPUT" | { grep -v -E "^$|Requirement already" || true; }

# 安装 broca 模块
info "安装 broca 模块..."
PIP_OUTPUT=$($BROCA_PIP install "$PROJECT_ROOT" 2>&1) || {
    error "broca 模块安装失败"
    echo "$PIP_OUTPUT"
    exit 1
}
echo "$PIP_OUTPUT" | { grep -v -E "^$|Requirement already" || true; }

# 安装 supervisor (用于进程管理)
info "安装 supervisor..."
PIP_OUTPUT=$($BROCA_PIP install supervisor 2>&1) || {
    error "supervisor 安装失败"
    echo "$PIP_OUTPUT"
    exit 1
}
echo "$PIP_OUTPUT" | { grep -v -E "^$|Requirement already" || true; }

# 安装后端（broca-web/backend）依赖到虚拟环境
#
# 可选 extra：feishu（= lark-oapi，飞书桥接扩展用）。
# 声明在 broca-web/backend/pyproject.toml 的 [project.optional-dependencies]，
# **默认不装**（保持安装轻量）；装不上也不影响后端启动 —— 扩展的 startup()
# 会优雅降级，/api/feishu-bridge/status 的 reason 里说明缺依赖。
# 需要时用 BROCA_INSTALL_FEISHU=true 重跑安装脚本，或事后手动装。
BACKEND_REQ="$PROJECT_ROOT/broca-web/backend"
if [[ "${BROCA_INSTALL_FEISHU:-false}" == "true" ]]; then
    BACKEND_REQ="$PROJECT_ROOT/broca-web/backend[feishu]"
    info "已启用 feishu extra（lark-oapi），飞书桥接扩展可用"
fi
info "安装后端依赖..."
if PIP_OUTPUT=$($BROCA_PIP install "$BACKEND_REQ" 2>&1); then
    echo "$PIP_OUTPUT" | { grep -v -E "^$|Requirement already|poetry.core" || true; }
    info "后端依赖安装完成"
else
    echo "$PIP_OUTPUT" | tail -10
    warn "后端依赖安装失败，可之后手动执行: $BROCA_PIP install $BACKEND_REQ"
    if [[ "${BROCA_INSTALL_FEISHU:-false}" == "true" ]]; then
        warn "feishu extra 装不上不影响后端启动，稍后可单独重试: $BROCA_PIP install 'lark-oapi>=1.4,<2'"
    fi
fi

# 将后续所有 $PYTHON 指向（虚拟环境的）Python
PYTHON="$BROCA_PYTHON"

# 安装 TUI（broca-tui）
if [[ -d "$PROJECT_ROOT/broca-tui" ]]; then
    info "安装 TUI 依赖..."
    if PIP_OUTPUT=$($BROCA_PIP install "$PROJECT_ROOT/broca-tui" 2>&1); then
        echo "$PIP_OUTPUT" | { grep -v -E "^$|Requirement already" || true; }
        info "TUI 依赖安装完成"
    else
        echo "$PIP_OUTPUT" | tail -10
        warn "TUI 依赖安装失败（broca-tui 目录存在但 pip install 出错）"
        warn "可之后手动执行: $BROCA_PIP install $PROJECT_ROOT/broca-tui"
    fi
else
    warn "broca-tui 目录不存在 (未找到 $PROJECT_ROOT/broca-tui)，跳过 TUI 安装"
    warn "如需使用 TUI，请确保 broca-tui 目录存在并手动执行:"
    warn "  $BROCA_PIP install $PROJECT_ROOT/broca-tui"
fi

info "broca 模块安装完成。"

# ============================================================================
# Step 2.5: ASR 语音识别模型（SenseVoiceSmall ONNX + Silero VAD，默认不下载，需要时手动执行）
# ============================================================================
ASR_MODEL_DIR="$BROCA_HOME/models/asr/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17"
ASR_VAD_MODEL="$BROCA_HOME/models/asr/silero_vad.onnx"
if [[ ! -f "$ASR_MODEL_DIR/model.int8.onnx" ]] || [[ ! -f "$ASR_VAD_MODEL" ]]; then
    info "跳过 ASR 模型下载（如需语音输入功能，请手动执行:）"
    info "  $BROCA_PYTHON $PROJECT_ROOT/broca-web/backend/scripts/download_asr_model.py"
fi

# ============================================================================
# Step 3: 同步配置 + 数据库迁移
# ============================================================================
step "Step 3/8: 同步配置并迁移数据库..."

# 配置同步必须**先于**数据库迁移：
#   运行时读写哪个库，完全由 ~/.broca/configs/configs.json 的 database_dir
#   决定（后端 .env 的 BROCA_CONFIG 指向它）。若先迁移后同步，迁移时用户配置
#   还不存在，alembic 会回退到仓库模板 configs/configs.json —— 用户改过
#   database_dir 时就会出现「表建在一个库、运行时读写另一个库」。
# 配置复制/同步统一由独立脚本处理（install.sh 与 install.ps1 复用，跨平台一致）
mkdir -p "$BROCA_HOME/configs" "$BROCA_HOME/data" "$BROCA_HOME/logs"

info "同步配置文件到 $BROCA_HOME ..."
if $BROCA_PYTHON "$SCRIPT_DIR/sync_configs.py" \
    --project-root "$PROJECT_ROOT" \
    --broca-home "$BROCA_HOME"; then
    info "配置文件同步完成"
else
    warn "配置文件同步失败，请检查后手动处理 $BROCA_HOME/configs"
fi

echo ""
echo "  配置文件"
echo "  ────────────────────────────────────────────"
echo "  configs.json   → $BROCA_HOME/configs/configs.json"
echo "  llm_config.json → $BROCA_HOME/configs/llm_config.json"
echo ""
echo "  ────────────────────────────────────────────"
echo ""

cd "$PROJECT_ROOT"

# ---- 解析迁移目标库（必须与运行时读写的库完全一致）----
# 配置是纯文件驱动（不读 os.environ），必须从 configs.json 反解 database_dir
# 再显式传给 alembic，否则迁移会写到运行时不会读的库。
BROCA_DB_DIR=$("$BROCA_PYTHON" - "$BROCA_HOME/configs/configs.json" <<'PYEOF'
import json
import sys
from pathlib import Path

fallback = Path.home() / ".broca" / "data"
try:
    data = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    value = data.get("database_dir") or str(fallback)
except Exception:
    value = str(fallback)
print(Path(value).expanduser().resolve())
PYEOF
)
if [[ -z "$BROCA_DB_DIR" ]]; then
    BROCA_DB_DIR="$BROCA_HOME/data"
    warn "无法从 configs.json 解析 database_dir，回退到 $BROCA_DB_DIR"
fi
mkdir -p "$BROCA_DB_DIR"

BROCA_DB_PATH="$BROCA_DB_DIR/sessions.db"
BACKEND_DB_PATH="$BROCA_HOME/data/backend.db"

info "sessions.db 迁移目标: $BROCA_DB_PATH"
info "backend.db  迁移目标: $BACKEND_DB_PATH"

# ---- 迁移1: broca 主数据库 ----
info "迁移 broca 主数据库..."
if ALEMBIC_OUTPUT=$("$BROCA_PYTHON" -m alembic -c broca/alembic.ini \
        -x "db_url=sqlite:///${BROCA_DB_PATH}" upgrade head 2>&1); then
    echo "$ALEMBIC_OUTPUT" | tail -5
    info "broca 主数据库迁移完成"
else
    echo "$ALEMBIC_OUTPUT" | tail -10
    error "broca 主数据库迁移失败（目标: $BROCA_DB_PATH）"
    error "没有表就无法使用 Web 会话功能；请修复后重新执行: sh scripts/install.sh"
    exit 1
fi

# ---- 迁移2: 后端数据库 ----
info "迁移后端数据库..."
cd "$PROJECT_ROOT/broca-web/backend"
if ALEMBIC_OUTPUT=$("$BROCA_PYTHON" -m alembic \
        -x "db_url=sqlite:///${BACKEND_DB_PATH}" upgrade head 2>&1); then
    echo "$ALEMBIC_OUTPUT" | tail -5
    info "后端数据库迁移完成"
else
    echo "$ALEMBIC_OUTPUT" | tail -10
    error "后端数据库迁移失败（目标: $BACKEND_DB_PATH）"
    error "没有表就无法登录；请修复后重新执行: sh scripts/install.sh"
    exit 1
fi

cd "$PROJECT_ROOT"

echo ""

# ============================================================================
# 部署 Web 代码到 ~/.broca/web/
# ============================================================================
echo ""
echo "  部署后端和前端代码到 $BROCA_HOME/web/ ..."
echo ""

BROCA_WEB_DIR="$BROCA_HOME/web"
mkdir -p "$BROCA_WEB_DIR"

# 复制后端代码
#
# 注意：backend 目录里混着**只属于开发环境**的产物（开发 .env、configs.dev.json、
# dev.db、.local-data、logs/、各种 cache）。它们一旦被搬进安装目录，就有机会被
# 生产实例真的读到 —— 例如部署目录里出现 .env.local（pydantic-settings 的
# env_file 列表里 .env.local 优先级高于 .env），其中若写着
# BROCA_CONFIG=./configs.dev.json，生产后端就会静默改用 dev 配置、把数据写进
# ~/.broca/web/backend/.local-data。所以这里既用 --exclude 挡在源头，
# 也用 purge_backend_dev_artifacts 清掉历史遗留（rsync --delete 不会删除被
# exclude 保护的文件，重装时需要显式清理）。
BACKEND_DEV_ARTIFACTS=(
    configs.dev.json
    .env.local
    .env.production
    .env.development
    .local-data
    dev.db
    test.db
    nohup.out
    logs
    __pycache__
    .pytest_cache
    .mypy_cache
    .ruff_cache
)

# 清理安装目录里的开发产物（保留 .env —— 生成器要靠它复用 JWT_SECRET）
purge_backend_dev_artifacts() {
    local dir="$1"
    [[ -d "$dir" ]] || return 0
    local item
    for item in "${BACKEND_DEV_ARTIFACTS[@]}"; do
        rm -rf "${dir:?}/$item" 2>/dev/null || true
    done
}

if [[ -d "$PROJECT_ROOT/broca-web/backend" ]]; then
    BACKEND_RSYNC_EXCLUDES=()
    for item in "${BACKEND_DEV_ARTIFACTS[@]}"; do
        BACKEND_RSYNC_EXCLUDES+=(--exclude="$item")
    done
    rsync -a --delete "${BACKEND_RSYNC_EXCLUDES[@]}" \
        "$PROJECT_ROOT/broca-web/backend/" "$BROCA_WEB_DIR/backend/" 2>/dev/null || \
        cp -r "$PROJECT_ROOT/broca-web/backend" "$BROCA_WEB_DIR/"
    # 兜底清理：cp 回退路径会全量复制；rsync 的 --delete 也不会删被 exclude 的历史文件
    purge_backend_dev_artifacts "$BROCA_WEB_DIR/backend"
    info "后端代码已部署: $BROCA_WEB_DIR/backend/"
else
    error "后端代码目录不存在: $PROJECT_ROOT/broca-web/backend"
    exit 1
fi

# ---- 部署扩展（extensions/<id>/）----
# 扩展是「前后端同目录」的：前端源码在 src/，后端代码在 backend/。
# 安装目录只收运行期需要的文件，所以排除 node_modules / dist / src。
# 后端代码**不许**放 src/ 下（会被下面的 --exclude 'src' 吃掉），必须在
# extensions/<id>/backend/。仓库里还没有 extensions/ 时不得让安装失败 → -d 守卫。
EXTENSIONS_SRC="$PROJECT_ROOT/extensions"
if [[ -d "$EXTENSIONS_SRC" ]]; then
    rsync -a --delete \
      --exclude 'node_modules' --exclude 'dist' --exclude 'src' \
      "$EXTENSIONS_SRC/" "$BROCA_WEB_DIR/extensions/"
    info "扩展已部署: $BROCA_WEB_DIR/extensions/"
else
    mkdir -p "$BROCA_WEB_DIR/extensions"
    warn "未发现扩展目录，跳过: $EXTENSIONS_SRC"
fi

# 生成后端 .env 文件（纯文件配置，替代环境变量注入）
#
# 注意：生成内容必须满足 app/core/config.py 的生产护栏 ——
# ENV=production 时 JWT_SECRET 不能为空、CORS_ALLOW_ORIGINS 不能是 `*`。
# 否则 Settings() 会在 import 阶段抛 ValidationError，uvicorn 秒退，
# supervisor 变 FATAL，nginx 对 /api/* 全部返回 502（页面打不开）。
# 因此这里交给 scripts/gen_backend_env.py 生成 + 用 App 自身自检；
# 它还会复用已有 .env 里的 JWT_SECRET，避免重装后所有登录态失效。
BACKEND_ENV_FILE="$BROCA_WEB_DIR/backend/.env"
info "生成后端 .env ..."
if ! "$BROCA_PYTHON" "$SCRIPT_DIR/gen_backend_env.py" \
    --out "$BACKEND_ENV_FILE" \
    --backend-dir "$BROCA_WEB_DIR/backend" \
    --broca-home "$BROCA_HOME" \
    --port "$BROCA_BACKEND_PORT" \
    --socketio-port "$BROCA_SOCKETIO_PORT" \
    --jwt-secret "${JWT_SECRET:-}" \
    --cors-origins "${CORS_ORIGINS:-}"; then
    error "后端 .env 生成失败（生产安全护栏自检未通过）"
    exit 1
fi
info "后端 .env 已生成: $BACKEND_ENV_FILE"

# ---- 一致性护栏：迁移用的库必须就是后端运行时读的库 ----
# gen_backend_env.py 是 backend.db 路径的唯一来源（写进 .env 的
# SQLITE_DATABASE_PATH）；Step 3 的迁移按同一公式预先算了一份。
# 任何一边改了公式，这里立刻报错，避免又出现"迁移写 A、运行时读 B"。
ENV_BACKEND_DB=$(sed -n 's/^SQLITE_DATABASE_PATH=sqlite:\/\/\///p' "$BACKEND_ENV_FILE" | head -1)
if [[ -n "$ENV_BACKEND_DB" && "$ENV_BACKEND_DB" != "$BACKEND_DB_PATH" ]]; then
    error "后端 .env 的 SQLITE_DATABASE_PATH ($ENV_BACKEND_DB) 与迁移目标 ($BACKEND_DB_PATH) 不一致"
    error "请同步 scripts/gen_backend_env.py 与 scripts/install.sh 的 backend.db 路径公式"
    exit 1
fi
info "库路径一致性校验通过: $BACKEND_DB_PATH"

# 前端源码保留在仓库/源码目录，安装目录只接收构建产物。

echo ""

# ============================================================================
# Step 4: 前端构建（统一在仓库根执行，产物单一来源）
# ============================================================================
if $SKIP_FRONTEND; then
    info "跳过前端构建（未部署 nginx）"
else
step "Step 4/8: 构建前端（workspace 根只构建一次）..."

if [[ -n "$BROCA_WEB_DIST" ]]; then
    if [[ ! -d "$BROCA_WEB_DIST" ]]; then
        error "BROCA_WEB_DIST 指向的目录不存在: $BROCA_WEB_DIST"
        exit 1
    fi
    WEB_DIST_DIR="$BROCA_WEB_DIST"
    info "使用预构建前端产物: ${WEB_DIST_DIR}（构建次数 0）"
else
    cd "$PROJECT_ROOT"
    # 构建前置：仓库根 workspace 依赖（已预构建产物时该函数不会被调用）
    ensure_workspace_deps
    if ! BUILD_OUTPUT=$(pnpm build:web 2>&1); then
        error "前端构建失败"
        echo "$BUILD_OUTPUT"
        exit 1
    fi
    echo "$BUILD_OUTPUT" | tail -10
    WEB_DIST_DIR="$PROJECT_ROOT/broca-web/frontend/dist"
    info "前端构建完成: $WEB_DIST_DIR"
fi
fi  # SKIP_FRONTEND

# ============================================================================
# Step 7: 打包并安装 VS Code 插件（仅 --vscode，需要 Node.js + code 命令）
# ============================================================================
VSCODE_INSTALLED=false
VSCODE_EXT_PATH=""
if $ENABLE_VSCODE; then
if ! $HAS_NODE; then
    warn "未检测到 Node.js，跳过 VS Code 插件打包"
    warn "如需 VS Code 插件，请安装 Node.js (推荐 v20.19+) 后重新运行: broca service install --vscode"
else
step "Step 5/8: 打包并安装 VS Code 插件..."

VSCODE_DIR="$PROJECT_ROOT/broca-vscode"
VSIX_FILE=""
if [[ -n "$BROCA_VSIX" ]]; then
    if [[ ! -f "$BROCA_VSIX" ]]; then
        error "BROCA_VSIX 指向的 .vsix 不存在: $BROCA_VSIX"
        exit 1
    fi
    VSIX_FILE="$BROCA_VSIX"
    info "使用预构建 VSIX: ${BROCA_VSIX}（构建次数 0）"
elif [[ -d "$VSCODE_DIR" ]] && command -v pnpm &>/dev/null; then
    cd "$PROJECT_ROOT"
    # 打包 .vsix 同样需要 workspace 依赖（SKIP_FRONTEND 但未预置 VSIX 时会走到这里）
    ensure_workspace_deps
    if ! BUILD_OUTPUT=$(pnpm package:vsix 2>&1); then
        warn "VS Code 插件打包失败: $BUILD_OUTPUT"
    else
        VSIX_FILE=$(ls -t "$VSCODE_DIR"/*.vsix 2>/dev/null | head -1 || true)
        if [[ -n "$VSIX_FILE" ]]; then
            info "VS Code 插件已打包: $VSIX_FILE"
        else
            warn "未找到生成的 .vsix 文件"
        fi
    fi
else
    warn "未找到 VS Code 插件目录: $VSCODE_DIR"
fi

# 打包成功后直接安装到本机 VS Code（需要 code 命令）
if [[ -n "$VSIX_FILE" ]]; then
    if command -v code &>/dev/null; then
        info "安装 VS Code 插件到本机 VS Code: $VSIX_FILE"
        if INSTALL_OUTPUT=$(code --install-extension "$VSIX_FILE" --force 2>&1); then
            echo "$INSTALL_OUTPUT" | tail -5
            VSCODE_INSTALLED=true
            VSCODE_EXT_PATH="$VSIX_FILE"
            info "VS Code 插件已安装"
        else
            warn "VS Code 插件安装失败: $INSTALL_OUTPUT"
            warn "可手动安装: code --install-extension \"$VSIX_FILE\""
        fi
    else
        warn "未检测到 code 命令，无法自动安装 VS Code 插件"
        warn "请手动安装: code --install-extension \"$VSIX_FILE\""
        warn "或先安装 VS Code CLI（命令面板 → Shell Command: Install 'code' command in PATH）"
    fi
fi
fi
fi

# ============================================================================
# Step 7b: 构建并安装桌面应用（Electron 语音悬浮球，仅 --desktop）
# ============================================================================
DESKTOP_DIR="$PROJECT_ROOT/broca-desktop"
DESKTOP_INSTALLED=false
DESKTOP_APP_PATH=""      # 最终装到系统的 app 路径（收尾提示用）
if $ENABLE_DESKTOP; then
    step "构建并安装桌面应用 (Electron)..."
    if ! $HAS_NODE; then
        warn "未检测到 Node.js，跳过桌面应用构建"
        warn "如需桌面应用，请安装 Node.js (推荐 v20.19+) 后重新运行: broca service install --desktop"
    elif [[ ! -d "$DESKTOP_DIR" ]]; then
        warn "未找到桌面应用目录: $DESKTOP_DIR"
    else
        cd "$PROJECT_ROOT"
        # 桌面应用在 pnpm workspace 中构建，需先安装 workspace 依赖
        ensure_workspace_deps

        # 防止 Spotlight 索引构建产物：否则 dist/mac-*/Broca Desktop.app 会和已安装到
        # /Applications 的版本同时出现在 Spotlight，出现两个同名 app。
        # 注意：必须在打包之前创建，因为 .metadata_never_index 只对「尚未被索引」的
        # 目录生效，不会追溯清除已存在的索引项——埋得太晚（打包之后才 touch）会导致
        # 构建产物已被 Spotlight 收录，出现两个同名 app。
        mkdir -p "$DESKTOP_DIR/dist" 2>/dev/null || true
        touch "$DESKTOP_DIR/dist/.metadata_never_index" 2>/dev/null || true

        # 1) 构建（electron-vite build → out/）
        # 2) 打包成系统应用（electron-builder 按 electron-builder.yml：
        #    mac → Broca Desktop.app / linux → AppImage；均已 ad-hoc 签名，不依赖 Apple 账号）
        if ! DESKTOP_BUILD_OUTPUT=$(pnpm --filter broca-desktop build 2>&1); then
            warn "桌面应用构建失败: $DESKTOP_BUILD_OUTPUT"
            warn "可手动重试: cd $DESKTOP_DIR && pnpm build"
        elif ! DESKTOP_PKG_OUTPUT=$(pnpm --filter broca-desktop package 2>&1); then
            warn "桌面应用打包失败: $DESKTOP_PKG_OUTPUT"
            warn "可手动重试: cd $DESKTOP_DIR && pnpm package"
        else
            # 3) 安装到系统「应用程序」位置
            if $IS_MACOS; then
                DESKTOP_APP_SRC=$(ls -d "$DESKTOP_DIR"/dist/mac*/"Broca Desktop.app" 2>/dev/null | head -1 || true)
                if [[ -z "$DESKTOP_APP_SRC" ]]; then
                    warn "未找到打包后的 .app（期望 $DESKTOP_DIR/dist/mac*/Broca Desktop.app）"
                else
                    # 拷贝到 /Applications（系统的「应用程序」）。
                    # 不可写（非 admin）时尝试 sudo；仍失败才回退 ~/Applications。
                    DEST_APP="/Applications/Broca Desktop.app"
                    installed=false
                    if [[ -w "/Applications" ]] && rm -rf "$DEST_APP" 2>/dev/null; then
                        cp -R "$DESKTOP_APP_SRC" "$DEST_APP" 2>/dev/null && installed=true
                    fi
                    if ! $installed && command -v sudo &>/dev/null; then
                        sudo rm -rf "$DEST_APP" 2>/dev/null
                        sudo cp -R "$DESKTOP_APP_SRC" "$DEST_APP" 2>/dev/null && installed=true
                    fi
                    if ! $installed; then
                        warn "/Applications 不可写，回退安装到 ~/Applications"
                        mkdir -p "$HOME/Applications"
                        DEST_APP="$HOME/Applications/Broca Desktop.app"
                        rm -rf "$DEST_APP" 2>/dev/null || true
                        cp -R "$DESKTOP_APP_SRC" "$DEST_APP" 2>/dev/null && installed=true
                    fi
                    if $installed; then
                        # 清除隔离属性（本地构建的 .app 一般没有 quarantine；仅顶层 bundle 需要，
                        # 且 xattr 的 -r 并非所有 macOS 版本都支持，故只清顶层并忽略错误）
                        xattr -d com.apple.quarantine "$DEST_APP" 2>/dev/null || true
                        DESKTOP_INSTALLED=true
                        DESKTOP_APP_PATH="$DEST_APP"
                        info "桌面应用已拷贝安装到: $DEST_APP"
                        # 装好后删掉仓库里的构建产物（dist/mac*/Broca Desktop.app）：
                        # 否则它既占空间，又会和 /Applications 的版本同时在 Spotlight 里
                        # 显示成两个同名 app。.metadata_never_index 只能阻止「新」目录被索引，
                        # 对已经被 Spotlight 收录过的旧产物无效，所以这里直接删掉最彻底。
                        rm -rf "$DESKTOP_DIR"/dist/mac*/ 2>/dev/null || true
                    else
                        warn "安装到 /Applications 失败（权限不足？）"
                        warn "可手动复制: cp -R \"$DESKTOP_APP_SRC\" /Applications/"
                    fi
                fi
            else
                # Linux: AppImage 装到 ~/.local/bin，并写 .desktop 入口进应用列表
                DESKTOP_APPIMAGE=$(ls -t "$DESKTOP_DIR"/dist/*.AppImage 2>/dev/null | head -1 || true)
                if [[ -z "$DESKTOP_APPIMAGE" ]]; then
                    warn "未找到打包后的 AppImage（期望 $DESKTOP_DIR/dist/*.AppImage）"
                else
                    DEST_BIN="$HOME/.local/bin/BrocaDesktop.AppImage"
                    mkdir -p "$HOME/.local/bin"
                    cp "$DESKTOP_APPIMAGE" "$DEST_BIN" && chmod +x "$DEST_BIN"
                    mkdir -p "$HOME/.local/share/applications"
                    cat > "$HOME/.local/share/applications/broca-desktop.desktop" <<DESKTOPEOF
[Desktop Entry]
Type=Application
Name=Broca Desktop
Comment=Broca 桌面语音悬浮球
Exec="$DEST_BIN" %U
Terminal=false
Categories=Utility;
DESKTOPEOF
                    DESKTOP_INSTALLED=true
                    DESKTOP_APP_PATH="$DEST_BIN"
                    info "桌面应用已安装: $DEST_BIN（已创建应用列表入口）"
                    # 装好后删掉仓库里的 AppImage 构建产物，避免残留占用空间
                    rm -f "$DESKTOP_APPIMAGE" 2>/dev/null || true
                fi
            fi
        fi
    fi
fi

# ============================================================================
# Step 8: 部署前端
# ============================================================================
if $SKIP_FRONTEND; then
    if $HAS_NODE; then
        info "跳过前端部署（未安装 nginx）"
    else
        info "跳过前端部署和 VS Code 插件打包（未检测到 Node.js）"
    fi
    echo "  提示: 可使用 VS Code 插件连接后端服务"
    echo "  后端服务端口: ${BROCA_BACKEND_PORT}"
else
step "Step 6/8: 配置前端部署方式..."

mkdir -p "$BROCA_HOME"

info "配置 nginx 站点..."

# ---- HTTPS 选择 ----
# 默认禁用 HTTPS（使用 HTTP）。需要 HTTPS（如 iPhone/Android 使用麦克风权限）
# 时通过 --https 参数启用。
if [[ "$ENABLE_HTTPS" != "true" ]]; then
    ENABLE_HTTPS="false"
fi

if $IS_MACOS; then
    # macOS: Homebrew nginx 以 _www 用户运行，家目录默认不可读
    # 需要设置权限让 nginx 能访问前端静态文件
    NGINX_DIST_DIR="$BROCA_HOME/frontend-dist"
    mkdir -p "$NGINX_DIST_DIR"
    # 先清空再拷贝：`cp -r` 只覆盖不删除，旧代的 index-<hash>.js 会一直留着，
    # 被缓存住的旧 index.html 因此仍然能启动（前端「正常」但跑旧代码），
    # 同时 assets 目录随每次安装无限膨胀。
    find "$NGINX_DIST_DIR" -mindepth 1 -maxdepth 1 -exec rm -rf {} +
    cp -r "$WEB_DIST_DIR/"* "$NGINX_DIST_DIR/"
    # 让 _www 用户可以读取前端文件（o+x 可遍历目录，o+r 可读文件）
    chmod o+x "$HOME"
    chmod o+x "$BROCA_HOME" 2>/dev/null || true
    chmod -R o+rX "$NGINX_DIST_DIR"
    info "前端静态文件已部署到: $NGINX_DIST_DIR"
else
    # Linux: nginx worker 以非 root 用户运行，家目录不可读，放到系统路径
    NGINX_DIST_DIR="/var/www/broca/frontend"

    # 从 nginx.conf 自动检测实际运行用户（容器可能不是 www-data）
    DETECTED_NGINX_USER=$(detect_nginx_user)
    if [[ -n "$DETECTED_NGINX_USER" ]]; then
        NGINX_USER="$DETECTED_NGINX_USER"
        info "检测到 nginx 运行用户: $NGINX_USER"
    else
        warn "无法从 nginx.conf 检测运行用户，使用默认: $NGINX_USER"
    fi

    echo ""
    echo "  注意：nginx 以 $NGINX_USER 用户运行，不能读取 ~/.broca/ 下的文件。"
    echo "  静态文件将部署到 $NGINX_DIST_DIR"
    echo ""

    if $IS_ROOT; then
        # root 用户直接操作，无需 sudo（云容器常见场景）
        mkdir -p "$NGINX_DIST_DIR"
        # 先清空再拷贝（理由见 macOS 分支）：避免旧代 chunk 残留让旧入口继续可启动。
        find "$NGINX_DIST_DIR" -mindepth 1 -maxdepth 1 -exec rm -rf {} +
        cp -r "$WEB_DIST_DIR/"* "$NGINX_DIST_DIR/"
        # chown 到 nginx 实际运行用户（若用户不存在会静默失败）
        if id "$NGINX_USER" &>/dev/null; then
            chown -R "${NGINX_USER}:${NGINX_USER}" "$NGINX_DIST_DIR" 2>/dev/null || true
        fi
        # 安全兜底：确保 nginx worker 能遍历到静态文件
        # （覆盖 /、/var、/var/www 等全部祖先目录，容器内安全由容器层保障）
        ensure_path_traversable "$NGINX_DIST_DIR"
        chmod -R o+rX "$NGINX_DIST_DIR"
        info "前端静态文件已部署到: $NGINX_DIST_DIR (root 直接写入, 用户: $NGINX_USER)"
    elif command -v sudo &>/dev/null; then
        sudo mkdir -p "$NGINX_DIST_DIR"
        sudo find "$NGINX_DIST_DIR" -mindepth 1 -maxdepth 1 -exec rm -rf {} +
        sudo cp -r "$WEB_DIST_DIR/"* "$NGINX_DIST_DIR/"
        if id "$NGINX_USER" &>/dev/null; then
            sudo chown -R "${NGINX_USER}:${NGINX_USER}" "$NGINX_DIST_DIR" 2>/dev/null || true
        fi
        # 确保 nginx worker 能遍历到静态文件（覆盖 / 等全部祖先目录）
        ensure_path_traversable "$NGINX_DIST_DIR"
        sudo chmod -R o+rX "$NGINX_DIST_DIR"
        info "前端静态文件已部署到: $NGINX_DIST_DIR"
    else
        warn "未找到 sudo，请手动复制前端文件:"
        echo "    sudo mkdir -p $NGINX_DIST_DIR"
        echo "    sudo find $NGINX_DIST_DIR -mindepth 1 -maxdepth 1 -exec rm -rf {} +"
        echo "    sudo cp -r $WEB_DIST_DIR/* $NGINX_DIST_DIR/"
        echo "    sudo chown -R ${NGINX_USER}:${NGINX_USER} $NGINX_DIST_DIR"
        echo "    sudo chmod o+x / /var /var/www /var/www/broca   # 确保 nginx 可遍历"
        echo "    sudo chmod -R o+rX $NGINX_DIST_DIR"
        # 回退到 ~/.broca/
        NGINX_DIST_DIR="$BROCA_HOME/frontend-dist"
        mkdir -p "$NGINX_DIST_DIR"
        find "$NGINX_DIST_DIR" -mindepth 1 -maxdepth 1 -exec rm -rf {} +
        cp -r "$WEB_DIST_DIR/"* "$NGINX_DIST_DIR/"
        warn "已回退部署到 $NGINX_DIST_DIR"
        echo "  如遇权限错误，运行: chmod o+x ~ ~/.broca $NGINX_DIST_DIR"
    fi
fi

    NGINX_SITE_CONF="$BROCA_HOME/nginx-broca.conf"

    if [[ "$ENABLE_HTTPS" = "true" ]]; then
        # ---- HTTPS 模式：生成自签证书 ----
        NGINX_CERT_DIR="$BROCA_HOME/certs"
        NGINX_CERT="$NGINX_CERT_DIR/broca-cert.pem"
        NGINX_KEY="$NGINX_CERT_DIR/broca-key.pem"
        if [[ ! -f "$NGINX_CERT" || ! -f "$NGINX_KEY" ]]; then
            mkdir -p "$NGINX_CERT_DIR"
            info "生成自签 HTTPS 证书（有效期 10 年）..."
            LOCAL_IP=$(ipconfig getifaddr en0 2>/dev/null || hostname -I 2>/dev/null | awk '{print $1}' || echo "192.168.1.100")
            openssl req -x509 -newkey rsa:2048 \
                -keyout "$NGINX_KEY" -out "$NGINX_CERT" \
                -days 3650 -nodes \
                -subj "/CN=broca/O=Broca" \
                -addext "subjectAltName=DNS:localhost,DNS:*.local,IP:127.0.0.1,IP:${LOCAL_IP}" \
                2>/dev/null
            chmod 600 "$NGINX_KEY"
            info "证书已生成: $NGINX_CERT"
            info "  (如使用 DynDNS/外网域名，请重新生成证书并将域名加入 SAN)"
        else
            info "复用已有证书: $NGINX_CERT"
        fi

        # ---- HTTPS 模式：nginx 配置 (8443 SSL + 5166 重定向) ----
        cat > "$NGINX_SITE_CONF" <<- NGINXEOF
# Broca Web - Nginx 配置
# 由 broca service install 自动生成
# HTTPS (8443) + HTTP 重定向 (5166)

# HTTP -> HTTPS 重定向
server {
    listen       5166;
    server_name  _;
    return 301 https://\$host:8443\$request_uri;
}

# HTTPS 主站点
server {
    listen       8443 ssl;
    server_name  _;

    ssl_certificate     ${NGINX_CERT};
    ssl_certificate_key ${NGINX_KEY};
    ssl_protocols       TLSv1.2 TLSv1.3;

    # 前端静态文件
    root ${NGINX_DIST_DIR};
    index index.html;

    # gzip 压缩
    gzip on;
    gzip_types text/plain text/css application/json application/javascript text/xml application/xml application/xml+rss text/javascript;

    # API 反向代理 (后端, 含 WebSocket)
    location /api/ {
        proxy_pass http://127.0.0.1:${BROCA_BACKEND_PORT};
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_read_timeout 300s;
    }

    # Socket.IO 反向代理
    location /socket.io/ {
        proxy_pass http://127.0.0.1:${BROCA_SOCKETIO_PORT};
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
    }

    # index.html 不带内容 hash：必须每次回源校验。否则浏览器会把旧入口和它引用的
    # 旧 chunk 一起缓存住，新产物上线后页面「照常打开、控制台无报错」，但跑的仍是
    # 旧 JS（回归：公式渲染上线后前端看起来没更新）。
    location = /index.html {
        add_header Cache-Control "no-cache, must-revalidate";
    }

    # /assets 下的文件名带内容 hash，可以长期强缓存。
    location /assets/ {
        add_header Cache-Control "public, max-age=31536000, immutable";
    }

    # SPA 路由: 所有非文件请求返回 index.html
    location / {
        try_files \$uri \$uri/ /index.html;
    }
}
NGINXEOF
        info "已启用 HTTPS (端口 8443)，HTTP (端口 5166) 将自动重定向到 HTTPS"
    else
        # ---- HTTP 模式：nginx 配置 (5166) ----
        cat > "$NGINX_SITE_CONF" <<- NGINXEOF
# Broca Web - Nginx 配置
# 由 broca service install 自动生成
# HTTP (5166)

server {
    listen       5166;
    server_name  _;

    # 前端静态文件
    root ${NGINX_DIST_DIR};
    index index.html;

    # gzip 压缩
    gzip on;
    gzip_types text/plain text/css application/json application/javascript text/xml application/xml application/xml+rss text/javascript;

    # API 反向代理 (后端, 含 WebSocket)
    location /api/ {
        proxy_pass http://127.0.0.1:${BROCA_BACKEND_PORT};
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto http;
        proxy_read_timeout 300s;
    }

    # Socket.IO 反向代理
    location /socket.io/ {
        proxy_pass http://127.0.0.1:${BROCA_SOCKETIO_PORT};
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto http;
    }

    # index.html 不带内容 hash：必须每次回源校验。否则浏览器会把旧入口和它引用的
    # 旧 chunk 一起缓存住，新产物上线后页面「照常打开、控制台无报错」，但跑的仍是
    # 旧 JS（回归：公式渲染上线后前端看起来没更新）。
    location = /index.html {
        add_header Cache-Control "no-cache, must-revalidate";
    }

    # /assets 下的文件名带内容 hash，可以长期强缓存。
    location /assets/ {
        add_header Cache-Control "public, max-age=31536000, immutable";
    }

    # SPA 路由: 所有非文件请求返回 index.html
    location / {
        try_files \$uri \$uri/ /index.html;
    }
}
NGINXEOF
        info "未启用 HTTPS，前端将使用 HTTP (端口 5166)"
    fi

    info "nginx 配置文件已生成: $NGINX_SITE_CONF"

    # 验证 nginx 配置语法（root 直接执行，非 root 尝试 sudo）
    info "验证 nginx 配置语法..."
    if $IS_ROOT; then
        if nginx -t 2>&1; then
            info "nginx 配置语法正确"
        else
            warn "nginx 配置语法有误，请检查: nginx -t"
        fi
    elif command -v sudo &>/dev/null; then
        if sudo -n nginx -t 2>&1; then
            info "nginx 配置语法正确"
        elif sudo nginx -t 2>&1; then
            info "nginx 配置语法正确"
        else
            warn "nginx 配置语法有误，请检查: sudo nginx -t"
        fi
    else
        if nginx -t 2>&1; then
            info "nginx 配置语法正确"
        else
            warn "nginx 配置语法有误，请检查: nginx -t"
        fi
    fi

    # 如果 nginx 已在运行且 broca 站点已启用，自动 reload 使新配置生效
    sites_enabled_dir=""
    for candidate in /etc/nginx/sites-enabled /usr/local/etc/nginx/servers /etc/nginx/conf.d; do
        if [[ -d "$candidate" ]]; then
            sites_enabled_dir="$candidate"
            break
        fi
    done
    broca_link=""
    if [[ -n "$sites_enabled_dir" ]]; then
        for f in "$sites_enabled_dir/broca.conf" "$sites_enabled_dir/broca" "$sites_enabled_dir/broca_site.conf"; do
            [[ -e "$f" ]] && broca_link="$f" && break
        done
    fi

    if [[ -n "$broca_link" ]]; then
        # 站点已启用，尝试 reload nginx
        info "broca 站点已启用，尝试 reload nginx..."
        reloaded=false
        if $IS_ROOT; then
            nginx -s reload 2>/dev/null && reloaded=true
        elif command -v sudo &>/dev/null; then
            sudo -n nginx -s reload 2>/dev/null && reloaded=true
            $reloaded || { sudo nginx -s reload 2>/dev/null && reloaded=true; }
        fi
        if $reloaded; then
            info "nginx 已重载，新配置已生效"
        else
            warn "nginx reload 失败，请手动执行: sudo nginx -s reload"
        fi
    else
        # 仅生成配置，不启用站点（用户通过 broca service start 启用）
        info "nginx 前端配置就绪（未启用，执行 broca service start 后启用）"
    fi
    echo ""
    echo "  可用命令:"
    echo "    broca service start      # 创建 symlink + reload nginx，启用前端"
    echo "    broca service stop       # 删除 symlink + reload nginx，停用前端"
fi  # SKIP_FRONTEND

# ============================================================================
# Step 9: 创建 supervisor 配置
# ============================================================================
step "Step 7/8: 创建 supervisor 进程管理配置..."

SUPERVISOR_DIR="$BROCA_HOME/supervisor"
RUN_DIR="$BROCA_HOME/run"
LOG_DIR="$BROCA_HOME/logs"

mkdir -p "$SUPERVISOR_DIR" "$RUN_DIR" "$LOG_DIR"

# 生成 supervisor 配置
SUPERVISOR_CONF="$SUPERVISOR_DIR/supervisord.conf"

# nginx 代理后端，后端只需监听本机
BACKEND_HOST="127.0.0.1"

cat > "$SUPERVISOR_CONF" << SUPEOF
; Broca - Supervisor 配置
; 由 broca service install 自动生成

[unix_http_server]
file=$SUPERVISOR_DIR/supervisor.sock
chmod=0700

[supervisord]
logfile=$LOG_DIR/supervisord.log
logfile_maxbytes=50MB
logfile_backups=10
loglevel=info
pidfile=$RUN_DIR/supervisord.pid
nodaemon=false
user=$USER

[rpcinterface:supervisor]
supervisor.rpcinterface_factory = supervisor.rpcinterface:make_main_rpcinterface

[supervisorctl]
serverurl=unix://$SUPERVISOR_DIR/supervisor.sock

; ====================
; Backend (FastAPI / Uvicorn)
; ====================
[program:backend]
command=$BROCA_VENV/bin/uvicorn app.main:app --host $BACKEND_HOST --port ${BROCA_BACKEND_PORT} --log-level info
directory=$BROCA_WEB_DIR/backend
user=$USER
autostart=true
autorestart=true
startretries=3
stderr_logfile=$LOG_DIR/backend.err.log
stdout_logfile=$LOG_DIR/backend.out.log
stdout_logfile_maxbytes=20MB
stderr_logfile_maxbytes=20MB
environment=PYTHONPATH="$BROCA_WEB_DIR/backend"
stopasgroup=true
killasgroup=true
SUPEOF

info "supervisor 配置已生成: $SUPERVISOR_CONF"
echo ""
echo "  ----- 管理命令 (通过 broca CLI) -----"
echo "  broca service start     启动所有服务"
echo "  broca service stop      停止所有服务"
echo "  broca service restart   重启所有服务"
echo "  broca service status    查看服务状态"
echo "  -----------------------------------"
echo ""

# ============================================================================
# Step 10: 配置持久化 & 收尾
# ============================================================================
step "Step 8/8: 完成安装..."

# 保存安装信息到 broca home
cat > "$BROCA_HOME/install.json" << JSONEOF
{
  "version": "0.1.0",
  "installed_at": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "python": "$($PYTHON --version 2>&1)",
  "python_path": "$BROCA_PYTHON",
  "venv_path": "$BROCA_VENV",
  "project_root": "$PROJECT_ROOT",
  "has_node": $HAS_NODE,
  "frontend_mode": $([ "$SKIP_FRONTEND" = true ] && echo '"none"' || echo '"nginx"'),
  "frontend_dist": "$WEB_DIST_DIR",
  "nginx_dist_dir": "$NGINX_DIST_DIR",
  "backend_port": ${BROCA_BACKEND_PORT},
  "frontend_port": $([ "$SKIP_FRONTEND" = true ] && echo 'null' || { [ "$ENABLE_HTTPS" = "true" ] && echo '8443' || echo '5166'; }),
  "enable_https": $([ "$SKIP_FRONTEND" = true ] && echo 'false' || echo "$ENABLE_HTTPS"),
  "skip_frontend": $SKIP_FRONTEND,
  "desktop_installed": $DESKTOP_INSTALLED,
  "desktop_dir": "$DESKTOP_DIR",
  "vscode_installed": $VSCODE_INSTALLED,
  "vscode_ext_path": "$VSCODE_EXT_PATH"
}
JSONEOF

# 创建 broca 命令软链接到 PATH 中的目录
BROCA_BIN="$BROCA_VENV/bin/broca"
BROCA_LINK_CREATED=false

# 优先选择可写入且已在 PATH 中的目录
for link_dir in "${HOME}/.local/bin" "${HOME}/bin"; do
    if [[ ":$PATH:" == *":$link_dir:"* ]] && [[ -d "$link_dir" ]]; then
        if ln -sf "$BROCA_BIN" "$link_dir/broca" 2>/dev/null; then
            info "broca 命令已链接到: $link_dir/broca"
            BROCA_LINK_CREATED=true
            break
        fi
    fi
done

# 辅助：检测当前 shell 对应的 rc 配置文件
detect_shell_rc() {
    local shell_name
    shell_name="$(basename "${SHELL:-/bin/sh}")"
    case "$shell_name" in
        zsh)
            echo "${HOME}/.zshrc"
            ;;
        bash)
            if [[ -f "${HOME}/.bashrc" ]]; then
                echo "${HOME}/.bashrc"
            else
                echo "${HOME}/.bash_profile"
            fi
            ;;
        *)
            if $IS_MACOS; then
                echo "${HOME}/.zshrc"
            else
                echo "${HOME}/.bashrc"
            fi
            ;;
    esac
}

# 辅助：确保目录已追加到 shell rc 的 PATH 中（幂等，不会重复追加）
ensure_path_in_rc() {
    local dir="$1"
    local rc_file
    rc_file="$(detect_shell_rc)"
    # 幂等检查：rc 文件中已包含该目录则跳过
    if [[ -f "$rc_file" ]] && grep -qF "$dir" "$rc_file" 2>/dev/null; then
        info "PATH 配置已存在，跳过写入: $rc_file"
        return 0
    fi
    {
        echo ""
        echo "# Added by Broca installer"
        echo "export PATH=\"\$PATH:$dir\""
    } >> "$rc_file"
    info "已自动将 $dir 添加到 PATH ($rc_file)"
    echo "  请执行: source $rc_file  （或重新打开终端窗口）"
}

# 回退：创建 ~/.local/bin 并链接
if ! $BROCA_LINK_CREATED; then
    LOCAL_BIN="${HOME}/.local/bin"
    mkdir -p "$LOCAL_BIN"
    if ln -sf "$BROCA_BIN" "$LOCAL_BIN/broca" 2>/dev/null; then
        if [[ ":$PATH:" == *":$LOCAL_BIN:"* ]]; then
            info "broca 命令已链接到: $LOCAL_BIN/broca"
            BROCA_LINK_CREATED=true
        else
            warn "broca 命令已安装到 $LOCAL_BIN/broca，但该目录不在 PATH 中"
            ensure_path_in_rc "$LOCAL_BIN"
            BROCA_LINK_CREATED=true
        fi
    fi
fi

# 最终兜底：连软链接都创建失败时，把 venv/bin 加入 PATH
if ! $BROCA_LINK_CREATED; then
    warn "无法创建 broca 软链接，将 $BROCA_VENV/bin 添加到 PATH"
    ensure_path_in_rc "$BROCA_VENV/bin"
fi

echo ""
echo -e "${GREEN}============================================${NC}"
echo -e "${GREEN}  Broca 安装完成！${NC}"
echo -e "${GREEN}============================================${NC}"
echo ""
echo "  虚拟环境:   $BROCA_VENV"
echo "  broca 命令: $BROCA_VENV/bin/broca"
echo "  日志目录:   $LOG_DIR"

if $SKIP_FRONTEND; then
    if $HAS_NODE; then
        echo "  前端:       未部署（未安装 nginx）"
        echo "  后端端口:   ${BROCA_BACKEND_PORT}"
        echo ""
        echo "  快速开始:"
        echo "    broca service start      # 启动后端服务"
        echo "    broca service stop       # 停止后端服务"
        echo "    broca service status     # 查看服务状态"
        echo ""
        echo "  访问后端 API: http://localhost:${BROCA_BACKEND_PORT}"
        echo "  如需前端页面，请安装 VS Code 插件或重新安装 nginx 后运行:"
        echo "    sudo apt install nginx   # Ubuntu"
        echo "    brew install nginx       # macOS"
        echo "    broca service install    # 重新安装以启用前端"
    else
        echo "  前端:       未部署（未检测到 Node.js）"
        echo "  VS Code 插件: 未打包（需要 Node.js）"
        echo "  后端端口:   ${BROCA_BACKEND_PORT}"
        echo ""
        echo "  快速开始:"
        echo "    broca service start      # 启动后端服务"
        echo "    broca service stop       # 停止后端服务"
        echo "    broca service status     # 查看服务状态"
        echo ""
        echo "  访问后端 API: http://localhost:${BROCA_BACKEND_PORT}"
        echo "  如需前端页面或 VS Code 插件，请安装 Node.js 后重新运行:"
        echo "    broca service install    # 重新安装"
    fi
else
    echo "  前端模式:   nginx"
    echo "  HTTPS:      $([ "$ENABLE_HTTPS" = "true" ] && echo "已启用 (端口 8443, 5166 自动重定向)" || echo "未启用 (端口 5166, HTTP)")"
    echo ""
    echo "  nginx 前端配置文件已就绪: $NGINX_SITE_CONF"
    echo ""
    echo "  快速开始:"
    echo "    broca service start      # 启动所有服务（后端 + 启用前端站点）"
    echo "    broca service stop       # 停止所有服务"
    echo "    broca service status     # 查看服务状态"
    echo "    broca web                # 启动开发模式 (前后端同时启动)"
    echo ""
    if [[ "$ENABLE_HTTPS" = "true" ]]; then
        echo "  broca service start 后访问: https://localhost:8443"
        echo "  (iPhone 首次访问需信任自签证书)"
        echo "  (访问 http://localhost:5166 将自动重定向到 HTTPS)"
    else
        echo "  broca service start 后访问: http://localhost:5166"
    fi
fi

if $ENABLE_DESKTOP; then
    echo ""
    if $DESKTOP_INSTALLED; then
        echo "  桌面应用:   已安装为系统应用 → $DESKTOP_APP_PATH"
        if $IS_MACOS; then
            echo "    启动:       在「应用程序」中双击 Broca Desktop，或 Spotlight 搜索 \"Broca Desktop\""
        else
            echo "    启动:       在应用列表中找到 Broca Desktop，或直接运行 $DESKTOP_APP_PATH"
        fi
    else
        echo "  桌面应用:   未安装（见上方 WARN；可手动重试: cd $DESKTOP_DIR && pnpm package）"
    fi
fi

if $ENABLE_VSCODE; then
    echo ""
    if $VSCODE_INSTALLED; then
        echo "  VS Code 插件: 已安装 → $VSCODE_EXT_PATH"
    else
        echo "  VS Code 插件: 未安装（见上方 WARN；可手动重试: code --install-extension <vsix>）"
    fi
fi

echo ""
if [[ "${BROCA_INSTALL_FEISHU:-false}" != "true" ]]; then
    echo "  飞书桥接扩展（extensions/feishu-bridge）默认未启用：可选依赖 lark-oapi 未安装"
    echo "    需要时：  $BROCA_PIP install 'lark-oapi>=1.4,<2'   # 装完 ≤30s 自动连上，无需重启"
    echo "    重装启用：BROCA_INSTALL_FEISHU=true broca service install"
    echo ""
fi
echo "  如需手动激活虚拟环境:"
echo "    source $BROCA_VENV/bin/activate"
echo ""