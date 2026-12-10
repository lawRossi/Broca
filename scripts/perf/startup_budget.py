#!/usr/bin/env python3
"""启动耗时看门狗 —— 防止包 `__init__` 里再次塞入重依赖。

## 为什么需要它

`broca`（TUI）启动曾经要 4.5~15s，其中 ~93% 是这一条隐式链：

    broca_tui.app → broca.communication.socketio_client → broca.session.models
                  → broca.session.__init__（eager）→ session_manager → litellm

litellm 在 import 时还会同步 HTTP 拉取 model cost map（timeout=5s + 后台重试），
于是「一个纯客户端」被迫付了「整条 LLM 栈 + 一次联网」的钱。

修完之后用两种手段守住：

1. **结构断言（硬门禁，与机器快慢无关）**：某些场景下 `sys.modules` 里不允许
   出现指定顶层包。例如 `import broca_tui.app` 之后不允许有 `litellm` / `openai`。
   这条才是真正的防回归护栏——重依赖一旦回来必定命中，不受 CI 机器负载影响。
2. **耗时预算**：每个场景的 import 耗时（多次取最小值）必须低于预算。
   抓的是「没有单个巨型依赖、但被一堆小东西拖慢」的慢性劣化。

预算默认按本机实测的 3~5 倍留余量；慢机器 / CI 可用
`BROCA_STARTUP_BUDGET_SCALE=2.0` 整体放大，或 `--only` 只跑关心的场景。

## 用法

    python scripts/perf/startup_budget.py              # 门禁模式（超预算 exit 1）
    python scripts/perf/startup_budget.py --report     # 只报告不判失败
    python scripts/perf/startup_budget.py --json       # 机器可读输出
    python scripts/perf/startup_budget.py --repeat 5   # 每场景跑 5 次取最小

退出码：0 全部通过；1 有预算超限或结构断言失败。
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]

# 测量用的子进程模板：跑一段 import，然后输出耗时 + 已加载的顶层包。
_PROBE = """
import json, sys, time
_t0 = time.perf_counter()
{imports}
_elapsed = (time.perf_counter() - _t0) * 1000.0
_top = sorted({{name.split(".", 1)[0] for name in list(sys.modules)}})
print(json.dumps({{"elapsed_ms": _elapsed, "top_level": _top}}))
"""


@dataclass
class Scenario:
    """一个被测的 import 场景。"""

    name: str
    import_code: str
    # 毫秒预算（本机实测值的 3~5 倍）
    budget_ms: float
    # 该场景结束后**不允许**出现在 sys.modules 里的顶层包
    forbidden: frozenset[str] = field(default_factory=frozenset)
    # 依赖的包不存在时是否跳过（而不是失败）
    optional: bool = False


# `broca` 包根应当保持「薄」：只有 env 默认值，不拉任何重依赖。
THIN_ROOT_FORBIDDEN = frozenset({"litellm", "openai", "textual", "sqlalchemy", "sqlmodel", "torch", "boto3"})
# TUI 是纯客户端，不该有任何 LLM / 云 SDK 依赖。
CLIENT_FORBIDDEN = frozenset({"litellm", "openai", "tokenizers", "torch", "boto3"})

SCENARIOS: tuple[Scenario, ...] = (
    Scenario(
        name="import broca",
        import_code="import broca",
        budget_ms=800,
        forbidden=THIN_ROOT_FORBIDDEN,
    ),
    Scenario(
        name="import broca.cli.main",
        import_code="import broca.cli.main",
        budget_ms=1200,
        # CLI 只在真正启动 TUI 时才 import broca_tui / 重依赖
        forbidden=frozenset({"litellm", "openai", "textual"}),
    ),
    Scenario(
        name="import broca.session.models",
        import_code="from broca.session.models import Message, MessageType, Session",
        budget_ms=1500,
        forbidden=CLIENT_FORBIDDEN,
    ),
    Scenario(
        name="import broca_tui.app",
        import_code="from broca_tui.app import BrocaTUIApp",
        budget_ms=3000,
        forbidden=CLIENT_FORBIDDEN,
        optional=True,
    ),
    Scenario(
        name="import broca.agent",
        import_code="import broca.agent",
        budget_ms=5000,
        # agent 运行期确实需要 litellm，只卡「不许多余的云 SDK」
        forbidden=frozenset({"torch", "boto3"}),
    ),
)


def _child_env() -> dict[str, str]:
    """子进程环境：优先用仓库源码（而不是 site-packages 里的副本）。"""
    env = os.environ.copy()
    paths = [str(REPO_ROOT), str(REPO_ROOT / "broca-tui")]
    existing = env.get("PYTHONPATH")
    if existing:
        paths.append(existing)
    env["PYTHONPATH"] = os.pathsep.join(paths)
    return env


def _probe(scenario: Scenario) -> dict:
    """在干净子进程里跑一次场景，返回耗时与顶层包列表。"""
    proc = subprocess.run(
        [sys.executable, "-c", _PROBE.format(imports=scenario.import_code)],
        capture_output=True,
        text=True,
        cwd=str(REPO_ROOT),
        env=_child_env(),
        timeout=180,
    )
    if proc.returncode != 0:
        return {"ok": False, "error": proc.stderr.strip().splitlines()[-1:] or ["import failed"]}
    payload = json.loads(proc.stdout.strip().splitlines()[-1])
    return {"ok": True, **payload}


def _measure(scenario: Scenario, repeat: int, scale: float) -> dict:
    """跑 repeat 次取最小值（避开冷启动 / 系统抖动）。"""
    runs: list[float] = []
    last_top: list[str] = []
    for _ in range(max(1, repeat)):
        result = _probe(scenario)
        if not result["ok"]:
            missing = any("ModuleNotFoundError" in line for line in result["error"])
            if scenario.optional and missing:
                return {"status": "skip", "reason": result["error"][-1]}
            return {"status": "fail", "reason": "\n".join(result["error"])}
        runs.append(result["elapsed_ms"])
        last_top = result["top_level"]

    best = min(runs)
    budget = scenario.budget_ms * scale
    loaded_forbidden = sorted(set(last_top) & scenario.forbidden)
    status = "pass"
    if loaded_forbidden:
        status = "fail"
    elif best > budget:
        status = "fail"
    return {
        "status": status,
        "best_ms": best,
        "runs_ms": runs,
        "budget_ms": budget,
        "forbidden_loaded": loaded_forbidden,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Startup import-time watchdog")
    parser.add_argument("--repeat", type=int, default=3, help="每个场景测量次数（取最小值）")
    parser.add_argument("--scale", type=float, default=None, help="预算整体放大倍数")
    parser.add_argument("--report", action="store_true", help="只报告，不因超预算失败")
    parser.add_argument("--json", action="store_true", help="输出 JSON")
    parser.add_argument("--only", action="append", default=None, help="只跑名字包含该子串的场景")
    args = parser.parse_args()

    scale = args.scale
    if scale is None:
        scale = float(os.getenv("BROCA_STARTUP_BUDGET_SCALE", "1.0"))

    scenarios = SCENARIOS
    if args.only:
        scenarios = tuple(s for s in scenarios if any(k in s.name for k in args.only))
        if not scenarios:
            print(f"没有匹配的场景: {args.only}", file=sys.stderr)
            return 2

    results: dict[str, dict] = {}
    for scenario in scenarios:
        results[scenario.name] = _measure(scenario, args.repeat, scale)

    failures = [name for name, r in results.items() if r["status"] == "fail"]

    if args.json:
        print(json.dumps({"results": results, "failures": failures}, ensure_ascii=False, indent=2))
    else:
        print(f"启动耗时看门狗（每场景 {args.repeat} 次取最小，预算放大 x{scale:g}）\n")
        for scenario in scenarios:
            result = results[scenario.name]
            if result["status"] == "skip":
                print(f"  ⊘ {scenario.name:32s} 跳过（{result['reason']}）")
                continue
            if result["status"] == "pass":
                mark = "✓"
            else:
                mark = "✗"
            line = f"  {mark} {scenario.name:32s} {result['best_ms']:8.0f}ms / 预算 {result['budget_ms']:.0f}ms"
            if result["forbidden_loaded"]:
                line += f"   ← 违规加载: {', '.join(result['forbidden_loaded'])}"
            print(line)
        if failures:
            print("\n失败场景：")
            for name in failures:
                result = results[name]
                if result["forbidden_loaded"]:
                    print(
                        f"  ✗ {name}: 加载了不该出现的包 {result['forbidden_loaded']}"
                        "（检查是否有包 __init__ 在顶部 eager import 重依赖）"
                    )
                else:
                    print(
                        f"  ✗ {name}: {result['best_ms']:.0f}ms 超出预算 {result['budget_ms']:.0f}ms"
                        f"（实测 {['%.0f' % r for r in result['runs_ms']]}ms）"
                    )
        else:
            print("\n全部通过。")

    if failures and not args.report:
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
