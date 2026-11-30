"""
进程管理器模块

管理长时间运行的子进程的生命周期。
使用文件重定向捕获输出，通过独立进程组确保进程清理。

跨平台说明：
- POSIX 用 ``start_new_session=True``、Windows 用 ``CREATE_NEW_PROCESS_GROUP``
  建立独立进程组，**不使用** ``preexec_fn``（多线程进程里 ``fork`` 后执行
  Python 回调有文档化的死锁风险，runner 里的 ``to_thread`` 快照线程会触发）。
- TODO(pdeathsig): 旧实现在 Linux 上额外用 ``prctl(PR_SET_PDEATHSIG)`` 做
  「父进程被 kill -9 / 段错误时子进程收到 SIGTERM」的第 2 层兜底。该能力无
  跨平台等价物，已随 ``preexec_fn`` 一起移除；如有需要，应在 Linux 上改用
  单独的 exec-wrapper（prctl 后 exec）而非 ``preexec_fn`` 重新引入。
"""

import asyncio
import json
import os
import signal
import subprocess
import sys
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from enum import Enum
from pathlib import Path
from typing import Dict, List, Optional

from broca.components.process_manager import ProcessManager as ProcessManagerABC
from broca.logging_config import get_logger
from broca.utils.env import build_user_env

logger = get_logger(__name__)


class ProcessStatus(str, Enum):
    """进程状态枚举"""
    RUNNING = "running"
    COMPLETED = "completed"
    FAILED = "failed"
    STOPPED = "stopped"
    KILLED = "killed"


@dataclass
class ProcessInfo:
    """进程信息数据类"""
    process_id: str
    pid: int
    command: str
    status: ProcessStatus
    start_time: datetime
    end_time: Optional[datetime] = None
    exit_code: Optional[int] = None
    stdout_path: Optional[Path] = None
    stderr_path: Optional[Path] = None
    meta_path: Optional[Path] = None
    _process: Optional[asyncio.subprocess.Process] = field(default=None, repr=False)
    _wait_task: Optional[asyncio.Task] = field(default=None, repr=False)


def _spawn_kwargs() -> dict:
    """跨平台「独立进程组」启动参数（与 session_runner/launcher.py 一致）。

    - POSIX: ``start_new_session=True`` —— 在 C 层 exec 前 ``setsid()``，
      子进程成为新 session/进程组 leader，``killpg`` 可清理整棵树；且不经过
      ``preexec_fn``，避免多线程 fork 死锁。
    - Windows: ``CREATE_NEW_PROCESS_GROUP`` —— 配合 ``taskkill /T`` 清理进程树。
    """
    if sys.platform == "win32":
        return {"creationflags": getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)}
    return {"start_new_session": True}


def _kill_process_tree(pid: int, force: bool) -> None:
    """按进程组/进程树杀死后台进程（跨平台）。

    POSIX 上子进程由 ``start_new_session`` 成为进程组 leader（pgid == pid）。
    Windows 上没有 ``killpg``，用 ``taskkill /T`` 按父子关系递归结束整棵树。
    """
    if sys.platform == "win32":
        args = ["taskkill", "/T", "/PID", str(pid)]
        if force:
            args.insert(1, "/F")
        try:
            subprocess.run(args, capture_output=True, timeout=10)
        except (OSError, subprocess.SubprocessError) as e:
            logger.debug(f"taskkill failed for pid {pid}: {e}")
        return
    os.killpg(pid, signal.SIGKILL if force else signal.SIGTERM)


class LocalProcessManager(ProcessManagerABC):
    """进程管理器（单例，默认实现）

    管理所有长时间运行的子进程，包括启动、状态查询、停止和清理。
    输出通过 shell 重定向到文件，不做内存缓冲。
    """

    _instance = None
    OUTPUT_DIR = Path(".broca/process_outputs")
    _CLEANUP_INTERVAL = 3600  # 清理间隔：1小时
    _MAX_PROCESS_AGE = 3600   # 进程记录最大保留时间：1小时

    def __new__(cls):
        if cls._instance is None:
            cls._instance = super().__new__(cls)
        return cls._instance

    def __init__(self):
        if not hasattr(self, "_initialized"):
            self._initialized = True
            self._processes: Dict[str, ProcessInfo] = {}
            self._cleanup_task: Optional[asyncio.Task] = None
            self._cleanup_stale_disk_dirs()
            logger.info("ProcessManager initialized")

    # ─── 公共 API ────────────────────────────────────────────────

    async def start_process(
        self,
        command: str,
        cwd: Optional[str] = None,
        process_id: Optional[str] = None,
    ) -> ProcessInfo:
        """启动一个长时间运行的进程

        Args:
            command: 要执行的 shell 命令
            cwd: 工作目录（默认为当前目录）
            process_id: 自定义进程 ID（可选）。若不提供则自动生成。

        Returns:
            ProcessInfo: 进程信息，包含 process_id
        """
        if process_id is None:
            process_id = f"proc_{uuid.uuid4().hex[:12]}"
        # 解析为绝对路径：进程可能长时间运行，期间 cwd 或 OUTPUT_DIR 可能被
        # 外部改动；固定绝对路径可保证结束时的 meta 写入仍指向同一目录。
        proc_dir = (self.OUTPUT_DIR / process_id).resolve()
        proc_dir.mkdir(parents=True, exist_ok=True)

        stdout_path = proc_dir / "stdout.log"
        stderr_path = proc_dir / "stderr.log"
        meta_path = proc_dir / "meta.json"

        # 写入初始 meta.json
        start_time = datetime.now(timezone.utc)
        self._write_meta(meta_path, {
            "process_id": process_id,
            "command": command,
            "status": ProcessStatus.RUNNING.value,
            "pid": None,
            "start_time": start_time.isoformat(),
            "end_time": None,
            "exit_code": None,
        })

        # 构造包装命令：将 stdout/stderr 重定向到文件
        # 使用 ( ) 确保整个命令的输出被捕获
        wrapped_command = f"({command}) > {stdout_path} 2> {stderr_path}"

        logger.info(
            f"Starting process: {process_id}, command: {command[:100]}..."
        )

        # 构建干净环境：剥离 runner 内部变量 + 恢复 supervisor 原始值 + workspace venv 适配
        # cwd 是工作目录；Scheduler 调用时 cwd=None → build_user_env 回退到 os.getcwd()
        env = build_user_env(cwd)

        try:
            process = await asyncio.create_subprocess_shell(
                wrapped_command,
                shell=True,
                cwd=cwd,
                env=env,
                **_spawn_kwargs(),
                # 不设置 stdout/stderr 管道 — 输出直接写入文件
            )

            # 更新 meta.json 中的 pid
            self._write_meta(meta_path, {
                "pid": process.pid,
            })

            info = ProcessInfo(
                process_id=process_id,
                pid=process.pid,
                command=command,
                status=ProcessStatus.RUNNING,
                start_time=start_time,
                stdout_path=stdout_path,
                stderr_path=stderr_path,
                meta_path=meta_path,
                _process=process,
            )

            self._processes[process_id] = info

            # 后台等待进程结束
            info._wait_task = asyncio.create_task(
                self._wait_process(process_id)
            )

            # 确保清理任务在运行
            self._ensure_cleanup_task()

            logger.info(
                f"Process started: {process_id} (PID: {process.pid})"
            )
            return info

        except Exception as e:
            logger.error(f"Failed to start process {process_id}: {e}")
            # 清理已创建的文件
            import shutil
            shutil.rmtree(proc_dir, ignore_errors=True)
            raise

    def get_status(self, process_id: str) -> Optional[ProcessInfo]:
        """查询进程状态

        Args:
            process_id: 进程 ID

        Returns:
            Optional[ProcessInfo]: 进程信息，不存在则返回 None
        """
        return self._processes.get(process_id)

    async def stop_process(
        self, process_id: str, force: bool = False
    ) -> bool:
        """停止一个进程

        Args:
            process_id: 进程 ID
            force: 是否强制停止（SIGKILL vs SIGTERM）

        Returns:
            bool: 是否成功停止
        """
        info = self._processes.get(process_id)
        if not info:
            logger.warning(f"Process not found: {process_id}")
            return False

        if info.status != ProcessStatus.RUNNING:
            logger.warning(
                f"Process {process_id} is not running (status: {info.status})"
            )
            return False

        sig_name = "SIGKILL" if force else "SIGTERM"
        new_status = ProcessStatus.KILLED if force else ProcessStatus.STOPPED

        logger.info(
            f"Stopping process {process_id} (PID: {info.pid}) with {sig_name}"
        )

        try:
            # 杀整个进程组/进程树（POSIX: killpg；Windows: taskkill /T）。
            # 子进程由 start_new_session / CREATE_NEW_PROCESS_GROUP 成为独立组。
            _kill_process_tree(info.pid, force)
        except ProcessLookupError:
            logger.warning(f"Process {process_id} already dead")
            return False
        except Exception as e:
            logger.error(
                f"Failed to stop process {process_id}: {e}"
            )
            return False

        info.status = new_status
        info.end_time = datetime.now(timezone.utc)
        if info.meta_path is not None:
            self._write_meta(info.meta_path, {
                "status": new_status.value,
                "end_time": info.end_time.isoformat(),
            })

        logger.info(f"Process {process_id} stopped with {sig_name}")
        return True

    def list_processes(self) -> List[ProcessInfo]:
        """列出所有被管理的进程

        Returns:
            List[ProcessInfo]: 进程信息列表
        """
        return list(self._processes.values())

    async def cleanup(self):
        """正常关闭时，清理所有存活进程（第 3 层防御）"""
        cleaned = 0
        for process_id, info in list(self._processes.items()):
            if info.status == ProcessStatus.RUNNING:
                try:
                    # SIGTERM/优雅结束整棵进程树（POSIX: killpg；Windows: taskkill /T）
                    _kill_process_tree(info.pid, force=False)
                    cleaned += 1
                    logger.info(
                        f"Cleaned up process {process_id} (PID: {info.pid})"
                    )
                except (ProcessLookupError, AttributeError) as e:
                    logger.debug(
                        f"Process {process_id} already gone: {e}"
                    )
                except Exception as e:
                    logger.warning(
                        f"Failed to cleanup process {process_id}: {e}"
                    )

        self._processes.clear()
        if self._cleanup_task:
            self._cleanup_task.cancel()
            self._cleanup_task = None

        logger.info(
            f"ProcessManager cleaned up {cleaned} running processes"
        )

    # ─── 内部方法 ────────────────────────────────────────────────

    async def _wait_process(self, process_id: str):
        """后台等待进程结束并更新状态"""
        info = self._processes.get(process_id)
        if not info or not info._process:
            return

        try:
            exit_code = await info._process.wait()
            info.exit_code = exit_code
            info.end_time = datetime.now(timezone.utc)

            if info.status == ProcessStatus.RUNNING:
                # 没有被 stop_process 中断
                if exit_code == 0:
                    info.status = ProcessStatus.COMPLETED
                else:
                    info.status = ProcessStatus.FAILED
            # 如果已经被 stop_process 设置过 STOPPED/KILLED，保留原状态

            # 更新 meta.json
            if info.meta_path is not None:
                self._write_meta(info.meta_path, {
                    "status": info.status.value,
                    "exit_code": exit_code,
                    "end_time": info.end_time.isoformat(),
                })

            logger.info(
                f"Process {process_id} finished: "
                f"status={info.status.value}, exit_code={exit_code}"
            )

        except asyncio.CancelledError:
            logger.debug(f"Wait task cancelled for process {process_id}")
        except Exception as e:
            logger.error(
                f"Error waiting for process {process_id}: {e}"
            )

    def _write_meta(self, meta_path: Path, updates: dict):
        """安全的 meta.json 写入（部分更新）

        输出目录可能被外部清理（如其他实例的启动清理、workspace 清理）而消失。
        写入前重建父目录，避免进程结束时的状态更新因目录不存在而失败。
        """
        try:
            meta_path.parent.mkdir(parents=True, exist_ok=True)
            data = {}
            try:
                with open(meta_path, "r") as f:
                    data = json.load(f)
            except FileNotFoundError:
                pass  # 首次写入或文件被外部删除
            data.update(updates)
            with open(meta_path, "w") as f:
                json.dump(data, f, indent=2, ensure_ascii=False)
        except Exception as e:
            logger.warning(f"Failed to write meta {meta_path}: {e}")

    def _ensure_cleanup_task(self):
        """确保定时清理任务在运行"""
        if self._cleanup_task is None or self._cleanup_task.done():
            self._cleanup_task = asyncio.create_task(
                self._periodic_cleanup()
            )

    def _cleanup_stale_disk_dirs(self):
        """扫描 OUTPUT_DIR，清理 mtime 超过 _MAX_PROCESS_AGE 的残留目录。

        解决重启后内存 _processes 为空、磁盘旧目录永远不被清理的问题。
        在 __init__ 时调用一次。
        """
        import shutil

        if not self.OUTPUT_DIR.exists():
            return

        now = time.time()
        max_age = self._MAX_PROCESS_AGE  # seconds

        cleaned = 0
        for entry in self.OUTPUT_DIR.iterdir():
            if not entry.is_dir():
                continue
            try:
                age = now - entry.stat().st_mtime
                if age > max_age:
                    # 跳过仍在内存中跟踪的进程（正在运行的）
                    process_id = entry.name
                    info = self._processes.get(process_id)
                    if info and info.status == ProcessStatus.RUNNING:
                        continue
                    shutil.rmtree(entry, ignore_errors=True)
                    cleaned += 1
            except OSError:
                continue

        if cleaned:
            logger.info(
                f"Startup cleanup: removed {cleaned} stale process output dir(s)"
            )

    async def _periodic_cleanup(self):
        """定期清理已结束的进程记录和输出文件"""
        while True:
            try:
                await asyncio.sleep(self._CLEANUP_INTERVAL)
                self._cleanup_old()
            except asyncio.CancelledError:
                break
            except Exception as e:
                logger.warning(f"Periodic cleanup error: {e}")

    def _cleanup_old(self):
        """清理已结束超过 1 小时的进程记录和输出目录"""
        now = datetime.now(timezone.utc)
        to_remove = []

        for process_id, info in self._processes.items():
            if info.status == ProcessStatus.RUNNING:
                continue

            if info.end_time:
                age = (now - info.end_time).total_seconds()
                if age > self._MAX_PROCESS_AGE:
                    to_remove.append(process_id)

        for process_id in to_remove:
            info = self._processes.pop(process_id, None)
            if info and info.meta_path:
                # 清理输出目录
                proc_dir = info.meta_path.parent
                import shutil
                shutil.rmtree(proc_dir, ignore_errors=True)
                logger.debug(f"Cleaned up old process: {process_id}")

# Backward-compatibility alias
ProcessManager = LocalProcessManager
